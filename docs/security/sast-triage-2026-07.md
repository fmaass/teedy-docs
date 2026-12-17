# SAST triage — CodeQL, July 2026 (#104)

- **Analyzed ref/commit:** `refs/heads/release/3.6.5` @ `d3103f327d88c70d07ca5996fc6253ecf3b14211`
- **CodeQL analysis:** run [29443262525](https://github.com/fmaass/teedy-docs/actions/runs/29443262525)
  (analysis id 1483998669, 24 results, gate green against the pre-triage baseline)
- **Triage date:** 2026-07-16
- **Dispositions:** 24 alerts total — **1 FIXED**, **23 ALREADY-MITIGATED**, 0 FALSE-POSITIVE, 0 ACCEPTED

Every open code-scanning alert on the ref was dispositioned individually (same-line alerts get
separate rows). `baseline_id` is the identity in `.github/baselines/codeql-known.json` under the
current gate scheme (`<ruleId>@<uri>:<line>:<col>`); FIXED findings are remediated in code and are
not baselined. Rationales state the neutralizing control or fix — they intentionally do not
enumerate attack mechanics.

## Gate identity model (repaired in this triage)

The previous gate identity hashed CodeQL `partialFingerprints` (line-content hash + column
fingerprint). That scheme was not one-to-one with alerts: byte-identical flagged lines in
*different files* collapsed into a single identity (alerts #14 and #16 below shared one baseline
entry — 23 baseline ids for 24 alerts), and the fingerprints exist only inside the CI run (the
code-scanning API strips the column fingerprint), so identities could not be reproduced or audited
locally. The gate in **both** workflow jobs (`build-deploy.yml`, `regression.yml`) now derives one
identity per result from its primary physical location — injective across all 24 alerts, auditable
against the code-scanning UI, and locally computable. The P1 merge's edit near the alert #6 anchor
did **not** re-anchor its content fingerprint (the pushed gate on `d3103f32` stayed green with the
old baseline), so the scheme change is a repair, not an incident response.

## Dispositions

| # | baseline_id | Rule (severity) | Location | Disposition | Public rationale | Verification | Private advisory |
|---|-------------|-----------------|----------|-------------|------------------|--------------|------------------|
| 1 | — (fixed, not baselined) | java/implicit-cast-in-compound-assignment (high 8.1) | AppContext.java:375 `getQueuedTaskCount` | FIXED | Queued-task sum now accumulates and returns `long`; the `int` compound-assignment narrowing is gone. API meaning unchanged (`queued_tasks` remains a number). | RED `TestQueuedTaskCount.survivesCountsBeyondIntRange` (expected 5500000000, got 1205032704) → GREEN; alert closes on this branch's pushed CodeQL run | N/A |
| 2 | java/command-line-injection@…/VideoFormatHandler.java:36:48 | java/command-line-injection (critical 9.8) | VideoFormatHandler.java:36 `generateThumbnail` | ALREADY-MITIGATED | `ProcessBuilder` argv with constant binary (`ffmpeg`) and constant flags; the only variable element is a server-side absolute file path passed as a discrete argument; no shell, and neither MIME, metadata, nor logical filename becomes command syntax. Invocation deliberately unchanged. | Invariant verified against source (argv built at :33-35, executed :36-37); N/A (no code change) | N/A |
| 3 | java/regex-injection@…/RegexRulePolicy.java:114:43 (sink relocates there from TagMatchRuleResource.java:184 on this branch) | java/regex-injection (high 7.5) | TagMatchRuleResource.java:184 `test` | ALREADY-MITIGATED | Admin-only endpoint. Patterns compile exclusively through the shared `RegexRulePolicy`, which keeps the **`java.util.regex` engine deliberately — rule semantics stay exactly as historically authored, by construction** (no engine translation, no dialect divergence). The input-driven DoS risk is contained by BOUNDING: admission requires compilation + a 1000-char pattern cap; evaluation caps the content to the leading 512 KiB, and a 2 s wall-clock deadline is checked as the matcher reads input, which bounds backtracking over the input; a timeout or matcher stack exhaustion (StackOverflowError is caught tightly at the match call and converted to the policy abort exception) surfaces as 400 on this endpoint. Residual (stated 2026-12-17): zero-width work that reads no input — nested counted repetition of an empty group — is not bounded by the deadline; only an administrator can author or test such a pattern (see the 2026-12-17 re-triage below). The compile sink stays visible to the analyzer by design. | `TestRegexRulePolicy` (byte-identical-semantics battery vs direct `java.util.regex`; RED `execution timed out after 10000 ms` on unbounded evaluation → GREEN deadline abort ~2 s on an empirically catastrophic pattern, `(.*a){15}b`; RED raw `StackOverflowError` → GREEN policy abort on `(x|y)*` vs 5000 chars); endpoint timeout and stack exhaustion → 400 in `testHostilePatternsAreBoundedNotReinterpreted` | N/A |
| 4 | java/regex-injection@…/RegexRulePolicy.java:92:29 (sink relocates there from TagMatchRuleResource.java:192 on this branch) | java/regex-injection (high 7.5) | TagMatchRuleResource.java:192 `validateRegex` | ALREADY-MITIGATED | Same shared bounded policy on the validation path (add/update endpoints, admin-only): syntax + length admission; runtime evaluation of persisted rules is stack-bounded and, for backtracking that reads input, deadline-bounded, with fail-safe skip (`ruleMatches`) and a bounded QUARANTINE keyed on rule id + pattern — a rule that timed out, exhausted the matcher stack, or failed to compile is skipped WITHOUT re-evaluation (and without re-logging) until its pattern changes, so a rule whose cost comes from backtracking over input cannot stall file processing, tax every upload, or amplify logs. Residual (stated 2026-12-17): a rule whose cost is zero-width work (nested counted repetition of an empty group) is not stopped by the deadline and can hold a file-processing thread; such a rule can only be persisted by an administrator (see the 2026-12-17 re-triage below). Historical semantics guaranteed — a legacy backreference rule keeps matching exactly as it always did (pinned in `TestTagRuleEvaluationFailSafe`). | Same suites as #3 plus `persistedCatastrophicRuleCannotStallEvaluation`, `stackExhaustingRuleIsSkippedNotFatal` (sibling rules unaffected) and `quarantinedRuleIsNotReEvaluated` (RED: second evaluation took 2000 ms → GREEN: skipped without evaluation) | N/A |
| 5 | java/polynomial-redos@…/ValidationUtil.java:101:36 | java/polynomial-redos (high 7.5) | ValidationUtil.java:101 `validateEmail` | ALREADY-MITIGATED | Sole production caller (user registration, `UserResource`) requires the ADMIN base function and length-caps the input to 100 characters *before* the regex runs; no uncapped or low-privilege input reaches it. | Caller audit: exactly one production call site (`UserResource.java:111`), cap at :108, admin check at :101; N/A (no code change) | N/A |
| 6 | java/path-injection@…/EncryptionUtil.java:79:52 | java/path-injection (high 7.5) | EncryptionUtil.java:79 `decryptFile` | ALREADY-MITIGATED | Source is a server storage path (UUID file id under the app data directory); destination is a JVM-generated temp from `FileService.createTemporaryFile`. No request-derived string participates in either path. | Invariant verified against source; fingerprint did not re-anchor under P1's adjacent edit (pushed gate green on `d3103f32`); N/A | N/A |
| 7 | java/path-injection@…/RasterGenerationUtil.java:174:95 | java/path-injection (high 7.5) | RasterGenerationUtil.java:174 | ALREADY-MITIGATED | Temp output path is `storageDir.resolve(fileId + "_web." + token + ".tmp")`: `fileId` is a server-generated UUID (`FileDao`), reachable only via `[a-z0-9-]`-constrained, DAO-authorized endpoints; `token` is `UUID.randomUUID()`; suffixes are literals; storage dir is app-owned (web users cannot create entries or symlinks there). | Invariant verified against source (:141, :169-171); N/A | N/A |
| 8 | java/path-injection@…/RasterGenerationUtil.java:178:95 | java/path-injection (high 7.5) | RasterGenerationUtil.java:178 | ALREADY-MITIGATED | Same invariant as #7 for the `_thumb` temp path. | Invariant verified against source; N/A | N/A |
| 9 | java/path-injection@…/RasterGenerationUtil.java:221:24 | java/path-injection (high 7.5) | RasterGenerationUtil.java:221 (move source) | ALREADY-MITIGATED | `Files.move` source is the app-created web temp (#7); both endpoints of the move are storage dir + server UUID + literal suffix. | Invariant verified against source (:142-143, :221); N/A | N/A |
| 10 | java/path-injection@…/RasterGenerationUtil.java:221:32 | java/path-injection (high 7.5) | RasterGenerationUtil.java:221 (move target) | ALREADY-MITIGATED | `Files.move` target is `storageDir.resolve(fileId + "_web")` — server UUID + literal suffix. | Invariant verified against source; N/A | N/A |
| 11 | java/path-injection@…/RasterGenerationUtil.java:223:24 | java/path-injection (high 7.5) | RasterGenerationUtil.java:223 (move source) | ALREADY-MITIGATED | `Files.move` source is the app-created thumb temp (#8); same invariant. | Invariant verified against source; N/A | N/A |
| 12 | java/path-injection@…/RasterGenerationUtil.java:223:32 | java/path-injection (high 7.5) | RasterGenerationUtil.java:223 (move target) | ALREADY-MITIGATED | `Files.move` target is `storageDir.resolve(fileId + "_thumb")` — server UUID + literal suffix. | Invariant verified against source; N/A | N/A |
| 13 | java/path-injection@…/RasterGenerationUtil.java:257:34 | java/path-injection (high 7.5) | RasterGenerationUtil.java:257 | ALREADY-MITIGATED | `Files.deleteIfExists` on one of the app-created temp paths above. | Invariant verified against source; N/A | N/A |
| 14 | java/path-injection@…/DocxFormatHandler.java:62:65 | java/path-injection (high 7.5) | DocxFormatHandler.java:62 | ALREADY-MITIGATED | The handler's `Path` parameter is created by `Files.createTempFile` in the app-owned temp directory. The uploaded logical filename DOES flow into the temp-file *suffix* (`FileResource.java:153` → `FileService.createTemporaryFile(name)`, `FileService.java:107`), but the JDK resolves prefix + random component + suffix as a single path element and throws `IllegalArgumentException` ("Invalid prefix or suffix", `java.nio.file.TempFileHelper.generatePath`, `name.getParent() != null`) for any value introducing a path component — verified empirically on JDK 21 (`../../etc/passwd`, `x/y.pdf`, `/abs.pdf` all rejected; a backslash is a literal filename character on the POSIX runtime, not a separator). The random middle component prevents prediction; storage-directory variants of the parameter are server UUIDs. | Invariant verified against source AND JDK behavior (empirical check 2026-07-16); N/A. Shared one hashed identity with #16 under the old scheme — now a distinct baseline id | N/A |
| 15 | java/path-injection@…/ImageFormatHandler.java:42:61 | java/path-injection (high 7.5) | ImageFormatHandler.java:42 | ALREADY-MITIGATED | Same handler-input invariant as #14. | Invariant verified against source; N/A | N/A |
| 16 | java/path-injection@…/OdtFormatHandler.java:62:65 | java/path-injection (high 7.5) | OdtFormatHandler.java:62 | ALREADY-MITIGATED | Same handler-input invariant as #14. | Invariant verified against source; N/A. Shared one hashed identity with #14 under the old scheme — now a distinct baseline id | N/A |
| 17 | java/path-injection@…/PdfFormatHandler.java:43:61 | java/path-injection (high 7.5) | PdfFormatHandler.java:43 | ALREADY-MITIGATED | Same handler-input invariant as #14. | Invariant verified against source; N/A | N/A |
| 18 | java/path-injection@…/TextPlainFormatHandler.java:50:60 | java/path-injection (high 7.5) | TextPlainFormatHandler.java:50 | ALREADY-MITIGATED | Same handler-input invariant as #14. | Invariant verified against source; N/A | N/A |
| 19 | java/path-injection@…/PptxFormatHandler.java:75:65 | java/path-injection (high 7.5) | PptxFormatHandler.java:75 | ALREADY-MITIGATED | Same handler-input invariant as #14. | Invariant verified against source; N/A | N/A |
| 20 | java/path-injection@…/FileResource.java:419:42 | java/path-injection (high 7.5) | FileResource.java:419 | ALREADY-MITIGATED | Path is a server temp produced by decrypting `storageDir.resolve(id)`; the `id` path parameter is regex-constrained to `[a-z0-9-]` and the file record is DAO-loaded and permission-checked before any path is built. | Invariant verified against source (:355, :363, :393-396); N/A | N/A |
| 21 | java/path-injection@…/FileResource.java:525:34 | java/path-injection (high 7.5) | FileResource.java:525 | ALREADY-MITIGATED | Same invariant as #20 for the orphan decrypted temp cleanup. | Invariant verified against source; N/A | N/A |
| 22 | java/path-injection@…/FileResource.java:811:31 | java/path-injection (high 7.5) | FileResource.java:811 | ALREADY-MITIGATED | Path is `storageDir.resolve(fileId + "_" + size)`: `fileId` regex-constrained and DAO-authorized (READ permission checked at :794); `size` allow-listed to `web`/`thumb`/`content` (:789) before the path is built. | Invariant verified against source; N/A | N/A |
| 23 | java/path-injection@…/FileResource.java:813:67 | java/path-injection (high 7.5) | FileResource.java:813 | ALREADY-MITIGATED | Reads a bundled classpath resource `/image/file-<size>.png` with `size` allow-listed to `web`/`thumb`; not a user-controllable filesystem path. | Invariant verified against source; N/A | N/A |
| 24 | java/path-injection@…/ThemeResource.java:211:37 | java/path-injection (high 7.5) | ThemeResource.java:211 | ALREADY-MITIGATED | The `type` path segment is constrained by the JAX-RS route regex to exactly `logo\|background\|favicon` (:194) and the endpoint requires the ADMIN base function (:201); no traversal value can bind. | Invariant verified against source; N/A | N/A |

`baseline_id` paths are abbreviated with `…` for readability; the full ids in
`.github/baselines/codeql-known.json` use the complete artifact uri.

## Regex approach note (engine retained, input-reading evaluation bounded)

An engine substitution (RE2/J) was prototyped and deliberately **rejected**: successive review
rounds kept finding constructs the two engines parse differently (class intersection, quoted
regions, bare-dot line-terminator behavior, case-folding tables, anchor placement) — a growing
translation surface with silent-semantic-change risk. Keeping `java.util.regex` preserves
historically authored rule semantics **by construction**; the protection against input-driven
ReDoS is enforced by bounds (admission syntax + length cap; per-evaluation content cap +
wall-clock deadline with fail-safe skip and once-per-rule logging). The deadline is checked as the
matcher reads input, so it bounds backtracking over the input but not zero-width work that reads
none; that residual is administrator-only and is stated in the 2026-12-17 re-triage below. Consequence: the regex-injection *sink* remains in
code and CodeQL keeps flagging it — those two findings are governed by the baseline, not fixed
away. The sink relocates from `TagMatchRuleResource.java` to the shared `RegexRulePolicy` on this
branch. The baseline carries ONLY the relocated anchors computed from source
(`RegexRulePolicy.java:92:29`, `:114:43`) — the old `TagMatchRuleResource` anchors are deliberately
NOT retained: a stale allowance there would let a regression that restores a direct
`Pattern.compile` at those exact coordinates pass the gate silently, and historical commits carry
their own committed baseline. This is fail-closed in both directions: if the analyzer places the
relocated sink at different coordinates, the pushed gate turns red with the actual coordinates and
the entry is re-anchored per the runbook (`docs/ci-pipeline.md` §5d). NOTE: these two anchors
track `RegexRulePolicy.java` source lines — ANY future edit that shifts them must re-anchor the
baseline entries; pushed CI enforces this fail-closed.

## Verification limits

- The baseline + identity-scheme change is **only provable on pushed CI**: local proof here is
  (a) this alert→identity mapping and (b) a dry-run of the exact committed gate script against the
  `d3103f32` SARIF — which flagged **exactly three** unlisted identities: the FIXED implicit-cast
  and the two regex-injection results at their OLD `TagMatchRuleResource` coordinates. All three
  are expected against that pre-change SARIF: the fix and the sink relocation are not analyzed
  yet, and the legacy coordinates are deliberately not baselined (see the approach note). On this
  branch's pushed analysis all three results disappear and the relocated anchors take over.
- The FIXED alert (#1) closes when GitHub processes the CodeQL analysis of this branch's push; the
  23 baselined alerts remain open in code-scanning by design (the baseline governs them, with
  `expires: 2026-10-15` forcing re-triage). The two regex alerts (#3/#4) close at their old
  locations and reopen at the relocated `RegexRulePolicy` sink, covered as described above.

## Re-triage 2026-12-17 (expiry 2026-10-15 → 2027-03-17)

- **Trigger:** every baseline entry carried `expires: 2026-10-15`, so `scripts/codeql-gate.py`
  refused the baseline before comparing anything and the CodeQL job failed on every push and on the
  scheduled run.
- **Analysis re-triaged against:** code-scanning analysis 2426352151 (CodeQL, `refs/heads/main` @
  `a5953d0c`, 23 results). No analysis existed yet for `87a65f7a`; the `a5953d0c..87a65f7a` delta
  touches no Java source (dependency/base-image versions only), so every sink read below is
  byte-identical on both commits.
- **Mapping (SARIF ↔ baseline, gate identity `<ruleId>@<uri>:<line>:<col>`):** 23 matched,
  0 baseline-only, 0 SARIF-only. No new finding of any severity; every result scores ≥ 7.0.
  `node scripts/check-codeql-baseline-drift.mjs` confirmed every stored `sink_line` is
  byte-identical at its coordinate, so no coordinate was remapped.
- **Method:** each disposition was re-proved from the current source, never carried forward:
  the sink line, the origin of every path/pattern/argv value reaching it, and the guard the
  disposition relies on. Line numbers below are the current tree's.
- **Runtime check:** the handler-input invariant (#14–#19) rests on the JDK refusing a temp-file
  suffix that introduces a path component. Re-verified on the runtime JDK (25.0.4, inside the
  released image): `Files.createTempFile(dir, "sismics_docs", s)` rejects `../../etc/passwd`,
  `x/y.pdf`, `/abs.pdf` and `/..` with "Invalid prefix or suffix"; `..`, `a\b.pdf` and `-flag`
  are accepted only as literal characters of a single file name directly inside `dir`.
- **Result:** all 23 dispositions still hold → `expires` set to 2027-03-17. No entry removed,
  no coordinate changed. The two regex-injection entries stay ALREADY-MITIGATED for input-driven
  ReDoS, but their earlier claim that every evaluation is deadline-bounded was wrong; they now state
  an explicit, administrator-only residual (see their rows). The six format-handler entries' stale
  `FileResource.java:153` reference was corrected to the current lines.

| baseline_id (abbreviated) | Invariant re-checked | Read (current tree) |
|---|---|---|
| java/command-line-injection@…/VideoFormatHandler.java:45:48 | `ProcessBuilder` argv list (no shell): constant `ffmpeg -i`, the file's absolute path as one discrete element (always begins with `/`, so it cannot parse as an option), constant flags. The `Path` is always an app-created temp (see #14). | VideoFormatHandler.java:41-46; caller RasterGenerationUtil.java:155 |
| java/path-injection@…/EncryptionUtil.java:79:52 | Source is `storageDir.resolve(id)` at every caller, with `id` from a `[a-z0-9-]`-constrained route segment or a DAO-loaded record; destination is `createTemporaryFile()` with no argument. | EncryptionUtil.java:72-80; FileService.java:212-213; callers FileResource.java:300/502/641, PdfUtil.java:140, ExportUtil.java:77, ProcessFilesAction.java:37/49, FileReconciliationService.java:210/278 |
| java/path-injection@…/FileUtil.java:427:59 | `plaintextFile` is the `decryptFile` temp of the attach endpoint (`id` route-regex `[a-z0-9-]`, file DAO-loaded for the principal, WRITE on the target document); sole caller. | FileUtil.java:422-427; FileResource.java:265-283, 300-310 |
| java/path-injection@…/RasterGenerationUtil.java:174:95 | `webTemp = storageDir.resolve(fileId + "_web." + UUID + ".tmp")`; `fileId` is DAO-loaded (async listener) or route-regex constrained and WRITE-checked (rotation). | RasterGenerationUtil.java:141-143, 169-174; FileProcessingAsyncListener.java:353; FileResource.java:464-472, 519 |
| java/path-injection@…/RasterGenerationUtil.java:178:95 | Same as the row above for `thumbTemp`. | RasterGenerationUtil.java:171, 178 |
| java/path-injection@…/RasterGenerationUtil.java:221:24 | `move()` is private, called only with the app-created temps as source. | RasterGenerationUtil.java:190, 193, 215-221 |
| java/path-injection@…/RasterGenerationUtil.java:221:32 | `move()` targets are only `storageDir.resolve(fileId + "_web"/"_thumb")`. | RasterGenerationUtil.java:142-143, 190, 193, 221 |
| java/path-injection@…/RasterGenerationUtil.java:223:24 | Non-atomic fallback of the same `move()`; same sources. | RasterGenerationUtil.java:219-223 |
| java/path-injection@…/RasterGenerationUtil.java:223:32 | Same targets as :221:32. | RasterGenerationUtil.java:223 |
| java/path-injection@…/RasterGenerationUtil.java:257:34 | `deleteQuietly()` is private, called only on `webTemp`/`thumbTemp`. | RasterGenerationUtil.java:206-207, 252-257 |
| java/path-injection@…/DocxFormatHandler.java:63:69 | Handler input `file` is always an app-created temp: `createTemporaryFile(name)` for uploads (name is only a suffix, JDK-checked above), `createTemporaryFile()` everywhere else (decrypt, e-mail attachments, page operations, duplication). | DocxFormatHandler.java:58-63; FileResource.java:161, 178; EmailUtil.java:220, 251; PdfPageOperationService.java:143; DocumentDuplicationService.java:266 |
| java/path-injection@…/OdtFormatHandler.java:63:69 | Same handler-input invariant as Docx. | OdtFormatHandler.java:58-63 |
| java/path-injection@…/PptxFormatHandler.java:75:65 | Same handler-input invariant as Docx. | PptxFormatHandler.java:73-75 |
| java/path-injection@…/PdfFormatHandler.java:43:61 | Same handler-input invariant; also fed the no-argument conversion temp of Docx/Odt/TextPlain. | PdfFormatHandler.java:42-43; FormatConversionUtil.java:38 |
| java/path-injection@…/ImageFormatHandler.java:43:61 | Same handler-input invariant as Docx. | ImageFormatHandler.java:42-43 |
| java/path-injection@…/TextPlainFormatHandler.java:51:64 | Same handler-input invariant as Docx. | TextPlainFormatHandler.java:42-51 |
| java/path-injection@…/FileResource.java:528:42 | Deletes the rotation endpoint's `decryptFile` temp, never the stored file (`!unencryptedFile.equals(storedFile)`); `id` route-regex constrained, WRITE-checked via `findFile`. | FileResource.java:464-472, 502-528 |
| java/path-injection@…/FileResource.java:693:34 | `deleteOrphanTemp()` is private, called only with `decryptFile` temps (attach, process); refuses the stored file. | FileResource.java:304, 328, 645, 657, 687-693 |
| java/path-injection@…/FileResource.java:1003:31 | `storageDir.resolve(fileId + "_" + size)`: `fileId` route-regex constrained and READ-checked by `findFile`; `size` allow-listed to `web`/`thumb`/`content`, and `content` returns before any path is built. | FileResource.java:953-966, 994-1003 |
| java/path-injection@…/FileResource.java:1005:67 | Bundled classpath resource `/image/file-<size>.png`, `size` ∈ {`web`,`thumb`} at that point. | FileResource.java:961, 1005 |
| java/polynomial-redos@…/ValidationUtil.java:112:36 | Sole production caller is user registration: ADMIN base function, then a 100-character length cap, then the regex. | ValidationUtil.java:19, 112; UserResource.java:107, 114, 117 |
| java/regex-injection@…/RegexRulePolicy.java:92:29 | Admission compile: reached only through the admin-only `TagMatchRuleResource` add, update and test endpoints, after the 1000-character cap; patterns are persisted only through add and update. Same residual as the next row. | RegexRulePolicy.java:87-92; TagMatchRuleResource.java:66/79/91, 109/133/143, 177-181, 194-195 |
| java/regex-injection@…/RegexRulePolicy.java:114:43 | Evaluation compile: input capped at 512 KiB; the 2 s deadline is checked inside the wrapping `CharSequence.charAt`, on every 1024th character read; `StackOverflowError` caught at the match call; persisted rules evaluated fail-safe with quarantine. ALREADY-MITIGATED for input-driven ReDoS. **Accepted residual:** the deadline is only checked when input is read, so zero-width work is unbounded — nested counted repetition of an empty group, e.g. the 28-character `(?:(?:(?:){999}){999}){999}x` against `abc`, ran about 4.1 s on JDK 21.0.11 and 4.3 s on JDK 25.0.4 with 3 character reads, and one more nesting level (37 characters) did not finish within a 60 s limit on JDK 21. Such a pattern can hold the request thread (test endpoint) or a file-processing thread (persisted rule) past the deadline. Only an administrator can author or test a pattern, so this is self-inflicted; no anonymous or ordinary-user path reaches it. | RegexRulePolicy.java:109-124, 142-149; FileProcessingAsyncListener.java:467-480, 512-514; TagMatchRuleResource.java:66, 91, 109, 143, 177-187 |

Row #24 of the original table (ThemeResource) and the FIXED row #1 have no baseline entry and no
result in this analysis. The `FileUtil.java` entry has no row in the 2026-07 table: it was added to
the baseline on 2026-07-21 with its invariant stated in the entry's `compensating_control`, and is
re-proved above.
