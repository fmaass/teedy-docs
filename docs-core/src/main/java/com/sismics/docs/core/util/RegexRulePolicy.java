package com.sismics.docs.core.util;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BooleanSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * Single regex policy for user-authored matching rules (tag-match rules).
 *
 * <p>Every place that compiles a rule pattern — the admin add/update/test endpoints AND the
 * runtime evaluation of persisted rules — must go through this class, and only this class, so the
 * accepted dialect and the evaluation bounds are decided in exactly one place.
 *
 * <p>The engine is deliberately {@code java.util.regex}: rules have always been authored and
 * evaluated in that dialect, so keeping it preserves historical semantics BY CONSTRUCTION — no
 * engine-translation layer, no dialect-divergence class (class intersection, {@code \Q..\E}
 * regions, bare-dot line-terminator behavior, case-folding tables, anchor placement) to chase.
 *
 * <p>Admission ({@link #validate}) checks syntax and limits patterns to {@value #MAX_PATTERN_LENGTH}
 * characters. Evaluation ({@link #find}) uses the first {@value #MAX_EVALUATED_LENGTH} characters
 * of the target. The caller waits at most {@value #EVALUATION_DEADLINE_MS} ms for compilation and
 * matching on a low-priority daemon thread. Input reads check the same deadline so backtracking
 * usually stops on its own.
 *
 * <p>Work that reads no input can continue after the caller leaves. At most
 * {@value #MAX_ABANDONED_WORKERS} such workers can remain. While one is still running, the same
 * pattern is unavailable. Persisted rules are skipped on abort and the test endpoint reports a
 * validation error.
 *
 * @author fmaass
 */
public final class RegexRulePolicy {

    /**
     * Maximum admitted pattern length. Bounds pattern-compilation cost and keeps the worst-case
     * state space of a single rule small; generous versus every documented rule example.
     */
    public static final int MAX_PATTERN_LENGTH = 1000;

    /**
     * Only this many leading characters of the target text are evaluated. Rule targets are titles,
     * filenames and extracted content; half a megabyte of leading text is far beyond any sane
     * matching prefix while bounding the per-rule work on huge OCR extractions.
     */
    public static final int MAX_EVALUATED_LENGTH = 512 * 1024;

    /**
     * Per-evaluation wall-clock deadline.
     */
    public static final long EVALUATION_DEADLINE_MS = 2_000;

    private static final int MAX_ABANDONED_WORKERS = 4;
    private static final List<Evaluation> running = new ArrayList<>();

    private RegexRulePolicy() {
    }

    /**
     * Thrown when a rule evaluation could not be completed.
     */
    public static class EvaluationAbortedException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        public EvaluationAbortedException(String message) {
            super(message);
        }
    }

    /**
     * Thrown when a rule evaluation exceeds {@link #EVALUATION_DEADLINE_MS}.
     */
    public static class EvaluationTimeoutException extends EvaluationAbortedException {
        private static final long serialVersionUID = 1L;

        public EvaluationTimeoutException(String message) {
            super(message);
        }
    }

    /**
     * A temporary refusal or interruption gives no reason to quarantine the rule.
     */
    public static class EvaluationUnavailableException extends EvaluationAbortedException {
        private static final long serialVersionUID = 1L;

        private EvaluationUnavailableException(String message) {
            super(message);
        }
    }

    /**
     * Validate a rule pattern for admission, returning a human-readable rejection reason.
     *
     * @param pattern Rule pattern
     * @return {@code null} when the pattern is accepted, otherwise the rejection description
     */
    public static String validate(String pattern) {
        if (pattern.length() > MAX_PATTERN_LENGTH) {
            return "pattern exceeds the maximum length of " + MAX_PATTERN_LENGTH + " characters";
        }
        try {
            Pattern.compile(pattern, Pattern.CASE_INSENSITIVE);
            return null;
        } catch (PatternSyntaxException e) {
            return e.getDescription();
        }
    }

    /**
     * Evaluate a rule pattern against a target text (case-insensitive find, bounded).
     *
     * @param pattern Rule pattern
     * @param text Target text
     * @return True when the pattern occurs in the evaluated prefix of the text
     * @throws PatternSyntaxException When the pattern is invalid
     * @throws EvaluationUnavailableException When no worker is available or the caller is interrupted
     * @throws EvaluationAbortedException When evaluation times out or exhausts the matcher stack
     */
    public static boolean find(String pattern, String text) {
        long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(EVALUATION_DEADLINE_MS);
        CharSequence bounded = text.length() > MAX_EVALUATED_LENGTH
                ? text.subSequence(0, MAX_EVALUATED_LENGTH)
                : text;
        return evaluate(pattern, deadlineNanos, () -> match(pattern, bounded, deadlineNanos));
    }

    static boolean evaluate(String pattern, long deadlineNanos, BooleanSupplier match) {
        Evaluation evaluation = new Evaluation(pattern, match);
        try {
            evaluation.reserve(deadlineNanos);
            try {
                Thread.ofPlatform().name("tag-rule-match").daemon(true).priority(Thread.MIN_PRIORITY)
                        .inheritInheritableThreadLocals(false).start(evaluation);
            } catch (RuntimeException | Error e) {
                evaluation.cancel(false); // Release the reservation if the thread could not start.
                throw e;
            }
            return evaluation.get(deadlineNanos - System.nanoTime(), TimeUnit.NANOSECONDS);
        } catch (TimeoutException e) {
            evaluation.abandon();
            throw timeout();
        } catch (InterruptedException e) {
            evaluation.abandon();
            Thread.currentThread().interrupt();
            throw new EvaluationUnavailableException("Rule evaluation interrupted");
        } catch (ExecutionException e) {
            if (e.getCause() instanceof Error error) {
                throw error;
            }
            throw (RuntimeException) e.getCause();
        }
    }

    private static final class Evaluation extends FutureTask<Boolean> {
        private final String pattern;
        private boolean abandoned;

        Evaluation(String pattern, BooleanSupplier match) {
            super(match::getAsBoolean);
            this.pattern = pattern;
        }

        void reserve(long deadlineNanos) throws InterruptedException {
            // Any running match could outlive its caller. Reserve before starting so even
            // simultaneous timeouts cannot exceed the hard limit of four abandoned workers.
            synchronized (running) {
                while (true) {
                    if (Thread.interrupted()) {
                        throw new InterruptedException();
                    }
                    int abandonedCount = 0;
                    for (Evaluation other : running) {
                        if (!other.abandoned) {
                            continue;
                        }
                        if (other.pattern.equals(pattern)) {
                            throw new EvaluationUnavailableException("This pattern is still running");
                        }
                        abandonedCount++;
                    }
                    long remaining = deadlineNanos - System.nanoTime();
                    if (abandonedCount == MAX_ABANDONED_WORKERS || remaining <= 0) {
                        throw new EvaluationUnavailableException("Rule evaluation unavailable");
                    }
                    if (running.size() < MAX_ABANDONED_WORKERS) {
                        running.add(this);
                        return;
                    }
                    TimeUnit.NANOSECONDS.timedWait(running, remaining);
                }
            }
        }

        void abandon() {
            synchronized (running) {
                abandoned = true;
                running.notifyAll();
            }
        }

        @Override
        protected void done() {
            synchronized (running) {
                running.remove(this);
                running.notifyAll();
            }
        }
    }

    private static EvaluationTimeoutException timeout() {
        return new EvaluationTimeoutException("Rule evaluation exceeded " + EVALUATION_DEADLINE_MS + " ms");
    }

    private static boolean match(String pattern, CharSequence bounded, long deadlineNanos) {
        Matcher matcher = Pattern.compile(pattern, Pattern.CASE_INSENSITIVE)
                .matcher(new DeadlineCharSequence(bounded, deadlineNanos));
        try {
            return matcher.find();
        } catch (StackOverflowError e) {
            // The recursive matcher can exhaust its stack in milliseconds on adversarial
            // pattern/input combinations — an Error that would sail past the callers'
            // catch(Exception) fail-safes. The catch is deliberately tight around the match
            // call: a genuine VM-level stack overflow anywhere else still propagates.
            throw new EvaluationAbortedException("Rule evaluation exhausted the matcher stack");
        }
    }

    /**
     * Check every 1024 reads to stop input-driven backtracking with little overhead.
     */
    private static final class DeadlineCharSequence implements CharSequence {
        private final CharSequence inner;
        private final long deadlineNanos;
        private int reads;

        private DeadlineCharSequence(CharSequence inner, long deadlineNanos) {
            this.inner = inner;
            this.deadlineNanos = deadlineNanos;
        }

        @Override
        public char charAt(int index) {
            if ((++reads & 0x3FF) == 0 && System.nanoTime() - deadlineNanos >= 0) {
                throw timeout();
            }
            return inner.charAt(index);
        }

        @Override
        public int length() {
            return inner.length();
        }

        @Override
        public CharSequence subSequence(int start, int end) {
            return new DeadlineCharSequence(inner.subSequence(start, end), deadlineNanos);
        }

        @Override
        public String toString() {
            return inner.toString();
        }
    }
}
