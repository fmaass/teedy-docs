# Release contract — teedy-docs

Read by the `/release` skill (Step 0). Facts only; procedure lives in the skill.

## Version-literal manifest

| Surface | Location |
|---|---|
| Root pom | `pom.xml` `<version>` |
| Child pom parents | `docs-core/pom.xml`, `docs-web/pom.xml`, `docs-web-common/pom.xml` — `<parent><version>` |
| Webapp | `docs-web/src/main/webapp/package.json` (+ `package-lock.json` version fields) |
| About dialog | `docs-web/src/main/webapp/src/components/aboutHighlights.ts` `HIGHLIGHTS_VERSION` (guard-tested against root pom) |
| API spec | `docs-web/src/main/webapp/public/apidoc/openapi.json` `info.version` (checked against the root pom by `scripts/check-openapi-parity.mjs`) |
| README | image-pin examples + "Latest stable version" line |
| db.version | `config.properties` in docs-core **and** docs-web dev + prod overlays (3 files, only when a migration ships) |

Check scripts: `scripts/check-version-consistency.sh vX.Y.Z` (tag vs poms vs package.json) and
`scripts/check-db-version.sh` (migration ↔ overlay parity). Both must exit 0.

## Required CI

Authoritative workflow: **`.github/workflows/build-deploy.yml`** ("Build and Publish").
Required jobs, each present and successful for the exact release SHA:
`test`, `test-postgres`, `test-web-postgres`, `docs-importer`, `build`, `codeql`, `trivy-fs`,
`candidate-image`, `trivy-image`, `sbom`, `e2e`, `e2e-new`, `e2e-visual`, `smoke`, and — on a publishing ref —
`publish`. The `build` job runs, in order: the checker self-tests
(`run-checker-self-tests.sh`), version consistency (`check-version-consistency.sh`),
**OpenAPI spec parity** (`check-openapi-parity.mjs`), i18n key parity (`npm run i18n:check`),
frontend lint, the style token lint (`npm run lint:tokens`, after its self-test), the e2e typecheck
(`npm run typecheck:e2e`), frontend unit tests, then the `-Pprod` Maven build; `e2e`/`e2e-new`/`e2e-visual`
run Playwright against the single candidate image, `e2e-new` in the new application shell; `smoke` boots that image; `codeql`/`trivy-fs`/
`trivy-image`/`sbom` are the security gates. The `publish` job (tag/main only) needs
`smoke` + every security gate and promotes the exact signed+verified candidate digest to the release
tag. `e2e-harness` runs but is **non-gating** (#76). Full pipeline runbook: **`docs/ci-pipeline.md`**.

## Mirror gates and the pre-push guardrail

Six gates compare a hand-maintained mirror against its source of truth — five that always run and
one that needs a tag to compare against. None of them can be failed by a unit test:

| Mirror | Source of truth | Gate | Also run by CI |
|---|---|---|---|
| `apidoc/openapi.json` | JAX-RS resource annotations | `scripts/check-openapi-parity.mjs` | yes — `build` job |
| locale JSONs | `en.json` key set | `npm run i18n:check` | yes — `build` job |
| `db.version` (3 overlays) | newest `dbupdate-NNN` migration | `scripts/check-db-version.sh` | yes — `test` job |
| `codeql-known.json` coordinates | the triaged sink lines | `scripts/check-codeql-baseline-drift.mjs` | **no — pre-push only** |
| `Dockerfile` `ENV JETTY_VERSION` | pom `<org.eclipse.jetty.version>` | `scripts/check-jetty-version.sh` | **no — pre-push only** |
| poms + `package.json` | the release tag | `scripts/check-version-consistency.sh vX.Y.Z` | yes — `build` job, tag pushes only |

Each of these checkers has a fixture self-test (`scripts/test-check-*.sh`) that plants a defect and
asserts the checker still fires. The `build` job runs all of them through
`scripts/run-checker-self-tests.sh`, which discovers them by glob (`scripts/test-*.sh`, so the
self-tests of the maintenance tools beside the checkers — `refresh-codeql-baseline`,
`repair-mojibake` — are in the same gate) — a self-test added later joins that gate by existing,
and an empty glob is a failure, not a pass.

The two pre-push-only gates have no CI backstop at all, which is the point: the CodeQL baseline
keyed to line coordinates and the two independent Jetty pins (the pom property governs only the
embedded dev server; production downloads jetty-home from the Dockerfile's own version and checksum)
both drift silently, and a Jetty CVE fix applied to the pom alone would leave the shipped image
inert. Nothing else catches either one.

For the four gates CI does run, drift still stays invisible to local verification until the build
fails — and on a tag push that is a failed release build on an already-public tag. v3.6.7 lost its
first tag exactly this way: the #139 audit-log query params and the #147 `dark_mode` form param were
added to the resources but never mirrored into `openapi.json`, so a fully green local run
(backend suite, frontend unit, lint, i18n) still produced a red release build.

Run all six at once with **`scripts/check-release-mirrors.sh [vX.Y.Z]`** (the tag argument adds
the version-consistency gate; without it that one gate is skipped and the other five still run).
**`.githooks/pre-push`** runs the wrapper automatically on every push and passes the tag name when a
`v*` tag is pushed — so the pre-push hook, not CI, is the only place the full set runs together.
Enable the hook once per clone — `scripts/dev_setup.sh` does it, or
`git config core.hooksPath .githooks`. Deliberate override: `SKIP_RELEASE_MIRRORS=1`.

The hook then runs the **style token lint** as a separate step, under the same override. It needs
the frontend dependencies, so run `npm ci` in `docs-web/src/main/webapp` first. The lint rejects
new hard-coded colours, font sizes, spacing, radii and breakpoints. The ones that predate it are
listed in `docs-web/src/main/webapp/style-baseline/`, and that list may only shrink: after removing
one from the code, run `npm run lint:tokens:prune` and commit the result.

Before tagging, run the issue-close-comment gate: every issue closed by this release must already
carry its close comment. It takes its candidates from GitHub rather than from commit trailers — every
issue closed between the previous release tag and the head ref, plus every issue the delta's commit
messages name by number, because the closing ceremony runs by hand once the tag exists and leaves no
trailer behind. Each candidate is reported as ok, FAIL (closed without a maintainer comment as part
of the close — within fifteen minutes before it, or any time after), pending close (still open) or
skipped (closed before this release's window), and an empty candidate set is stated as such rather
than passing silently.

```
scripts/check-issue-close-comments.sh <prev-release-tag>
```

## Pre-tag regression (standing rule)

Every rc/version closeout runs, in addition to CI: the Playwright suites — the functional one in both
application shells (`E2E_SHELL=old` and `E2E_SHELL=new`) — AND the
browser-harness regression (`scripts/e2e-browser-harness.sh`, via `scripts/e2e-harness-run.sh`)
against a locally-running build. The script is one suite — the CI `e2e-harness` job runs the same
checks but is non-gating and does not satisfy this rule; what this rule adds is a LOCAL, gating,
evidence-recorded run.
The wrapper starts only with the browser-harness version pinned in
`scripts/requirements-browser-harness.txt`; on a mismatch it prints the install command.
Its Chrome runs directly on the host, so a container that starts or stops there can fail a check with
`net::ERR_NETWORK_CHANGED`. The Playwright suites run in a container and are not affected.
Record the harness scenario counts and the script's exit code in the release evidence before
requesting the tag go.

## Dependency currency (informational, non-gating)

Before cutting a release, take a reading of how far the dependency pins have drifted:

```
cd docs-web/src/main/webapp && npm outdated
mvn versions:display-dependency-updates          # ad hoc — deliberately NOT wired into the POM
```

Neither command gates the release; a non-empty `npm outdated` is expected and normal (it exits
non-zero whenever anything is listed, so it must never be used as a pass/fail gate). Record the
resulting delta as a table in the release record page — package, current, latest, and the
disposition (bumped this release, or deferred with the reason). The value is the written disposition: an unbumped major stays a deliberate, dated
decision rather than silent drift, and the next release starts from a known baseline.

Majors are out of scope for a routine pre-release refresh — take patch/minor lines only, and file
an issue for any major worth its own migration.

## Migration mechanism

Custom incremental SQL: `docs-core/src/main/resources/db/update/dbupdate-NNN-0.sql`, applied by
`DbOpenHelper` reading `DB_VERSION` from `T_CONFIG`. Every migration bumps `db.version` in ALL THREE
config.properties overlays. Rehearse on PostgreSQL 17 against populated data (production dump or the
`test-web-postgres` job config); H2-green is not sufficient. Verify necessity against schema history
before shipping.

## Deploy target

- Publish trigger: **tags `v*` only** publish the versioned multi-arch (amd64+arm64) image to
  `ghcr.io/fmaass/teedy-docs`; `release/**` is smoke-boot only, no push.
  A final tag also moves `latest` to the same digest, unless a higher final version tag exists.
  `main` publishes `edge`, never `latest`.
- **Host, stack path, hostnames and addresses are deployment-specific and deliberately not recorded
  here** — this file is public. Operators keep them in their own private notes; for this fork's
  maintainer they live in the untracked project context file.
- Deploy stack: a compose file in the operator's stack repo, rolled with `docker compose up -d <service>`
  in the stack directory — **never `restart`**, which reuses the old image.
- Image: the compose pins a local tag (`teedy-docs:local`) rather than pulling from ghcr directly.
  Deploy a new version by retagging the published CI image:
  `docker pull ghcr.io/fmaass/teedy-docs:vX.Y.Z && docker tag ghcr.io/fmaass/teedy-docs:vX.Y.Z teedy-docs:local`,
  then `up -d --force-recreate`.
- Set `DOCS_CSRF_ENFORCE=true` in the stack env (enabled since v3.6.6).
- The database may live on a different host from the application; a release that ships a migration must
  confirm which instance `DATABASE_URL` actually points at before taking the pre-deploy backup.

## Acceptance probes

1. Running container digest == published manifest digest (`docker inspect` RepoDigests vs
   `docker buildx imagetools inspect`). On the registry, `latest` has the same index digest as
   `vX.Y.Z` (exception: a fix on an older line, where `latest` stays on the highest version).
2. `docker exec teedy curl -s http://localhost:8080/api/app` → `current_version` == release version.
3. `DB_VERSION` row == expected level and document row count intact. The database is not a container on the app host: run the client inside the app container's network namespace, sourcing the stack `.env` silently — `docker run --rm --network container:teedy -e PGPASSWORD="$DB_PASSWORD" postgres:17 psql -h <db-host> -p <db-port> -U "$DB_USER" -d teedy -tAc "select cfg_value_c from t_config where cfg_id_c='DB_VERSION'"` (run `\d t_config` first).
4. Representative real route: `/apidoc/` 200 with correct title, plus one authenticated API read
   exercised in-container.
5. **Verify the served `current_version` through the real proxy, not just inside the container.** An
   in-container probe passes even when the deploy landed on the wrong host or instance — exactly how a
   release once reported a stale version at the public URL while looking correct locally. Where the
   deployment host cannot reach its own proxy address (a common macvlan limitation), resolve the
   hostname to the proxy's container-network address for the probe rather than skipping it.
6. **The browser-harness must never be pointed at a live deployment** — it requires default
   `admin/admin` credentials and seeds documents including a hostile XSS payload. Run it against a
   disposable instance built from the same published image, ideally behind the same proxy
   configuration. See issue #154.
7. **Required: a real login through the identity provider and a saved change**, run against the live
   instance after every release:
   `TEEDY_CHECK_URL=https://<host> TEEDY_CHECK_PROVIDER=https://<login-host> TEEDY_CHECK_VERSION=X.Y.Z TEEDY_CHECK_CREDENTIALS=<file> scripts/release-login-check.mjs`.
   It signs in through Authelia with password and one-time code, checks the version and the account,
   creates a document, edits it, compares it after a reload, deletes exactly that document, signs out
   and checks that the server no longer accepts the session. Exit 0 is the pass; put the printed
   steps in the release evidence. It needs `npm ci` and the Playwright Chromium in
   `docs-web/src/main/webapp`.
   - The account exists only for this check. Unless it is the expected account, is not an
     administrator and has no documents, an empty trash and no tags, the run stops before writing.
     The file has mode 0600; the script's header names its lines. One of them is Teedy's own user
     name for the account, needed when it differs from the login name, as it does by default.
   - The password and the code go only to the address in `TEEDY_CHECK_PROVIDER`, the identity
     provider. A login form or a credential request on any other address fails the run.
   - After a rejected password or code, find the cause before running it again: repeated attempts lock
     the account. Leave a minute between two runs, because a code is accepted only once.
   - It fails if the account has any document left after the deletion, and gives the count. After a
     failure it removes only documents with the unique title of its run, and says when something is
     or may be left. If it is still signed in then, it signs out.
   - Its browser runs directly on the machine that runs the script. If a container or another network
     interface comes or goes there during the run, Chromium drops its open requests
     (`net::ERR_NETWORK_CHANGED`) and the run can fail although the release is fine. The output does not
     name this cause. So run it while nothing on that machine starts or stops containers. If a step
     fails without a rejected password or code, compare its time with `docker events --since 10m`
     before you suspect the release, and run the check again.
   - The change is saved with the app's own requests, so a CSRF check that blocks legitimate changes
     fails the run. That forged requests are refused is not part of it.

   Note: deploying across the credential-epoch (migration 055) forces a one-time global re-login.
