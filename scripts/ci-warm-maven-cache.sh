#!/usr/bin/env bash
#
# Downloads everything the Maven jobs in .github/workflows need into the local repository.
#
# All jobs that use setup-java's `cache: maven` share one cache key, and the first of them to
# finish a cache miss saves the cache for all of them. Surefire resolves its JUnit provider and
# the JUnit launcher only when it actually runs a test, so a cache saved by a job that merely
# compiles or packages lacks them. Every later run then gets a cache "hit" and still has to
# reach Maven Central at test time, where one rate-limit answer fails the suite. Running this
# on a miss makes the saved cache complete, whichever job wins the race.
#
# It drives a real build rather than `dependency:go-offline`, because only a running surefire
# picks and downloads its provider. The build:
#   - works on a throwaway copy of HEAD. Classes left in target/ would turn the CodeQL job's
#     traced compile into a no-op with nothing to analyse, and would leak into the coverage data.
#   - runs one generated test per module instead of the suites, so it depends on no test's name.
#   - reaches `install` so the plugins of every phase the jobs use are loaded, but skips the
#     install itself so no project artifact ends up in the shared cache.
#   - leaves out the prod profile, which adds no plugin of its own but runs the npm build.
#
# Arguments are passed on to Maven, e.g. -Dmaven.repo.local=<empty dir> to try it locally.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work_dir="$(mktemp -d)"
trap 'rm -rf "${work_dir:?}"' EXIT

git -C "${repo_root}" archive HEAD | tar -x -C "${work_dir}"
cd "${work_dir}"

for module in docs-core docs-web-common docs-web; do
  mkdir -p "${module}/src/test/java"
  cat > "${module}/src/test/java/TestWarmMavenCache.java" <<'JAVA'
public class TestWarmMavenCache {
    @org.junit.jupiter.api.Test
    public void startsSurefire() {
    }
}
JAVA
done

# Maven's resolver already retries 429 and 503, but by default only 3 times, waiting 5s longer
# each time: 30s in total, which a rate limit outlasts. 8 retries in 10s steps wait up to 6min.
./mvnw --batch-mode \
  -Daether.connector.http.retryHandler.count=8 \
  -Daether.connector.http.retryHandler.interval=10000 \
  -Dtest=TestWarmMavenCache \
  -Dmaven.install.skip=true \
  "$@" \
  clean install
