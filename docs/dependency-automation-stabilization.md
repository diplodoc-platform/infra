# Dependency Automation Stabilization

This runbook records the safety switches that intentionally remain disabled
while testpack and dependency distribution are being stabilized. Do not treat
them as dead code or remove the guards without completing the activation gates
below.

## Where to start

| Area                                                 | Source of truth                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dependabot config, risk and exact pins               | [Generated config template](../scaffolding/.github/dependabot.yml), [dependency policy](../dependency-policy.yml) and [SVGO patch notes](svgo-exception-tagging.md). Keep pin review dates, expiry, evidence and exit criteria together.                                                                                                                                                                                                                                                                     |
| Deep verification and test maintenance               | [Testpack verification](https://github.com/diplodoc-platform/testpack/blob/master/VERIFICATION.md), [fixture maintenance contract](https://github.com/diplodoc-platform/testpack/blob/master/AGENTS.md#testpack-maintenance-contract) and [reproducer fixtures](https://github.com/diplodoc-platform/testpack/blob/master/REPRODUCER_FIXTURES.md). Testpack owns cross-package behavior through the CLI. Keep package-local coverage upstream and use minimal Testpack fixtures for integration regressions. |
| Refresh, Morning, exact CLI evidence and group merge | [Candidate train runbook](dependency-candidate-train.md) and the [workflow definitions](../.github/workflows/). GitHub consumes the exact-train verdict. Deployment, document CI and private notifications belong to the internal operations runbook.                                                                                                                                                                                                                                                        |
| Published versions, drift and major releases         | [Metapackage Release Train](https://github.com/diplodoc-platform/diplodoc/blob/master/scripts/release-train/README.ru.md). This process coordinates published packages. Candidate Train instead verifies an unpublished dependency group in an exact CLI build.                                                                                                                                                                                                                                              |
| Infra release and required checks                    | [Distribution checklist](#stable-infra-distribution-checklist), [distribution config](../distribution.yml) and [CI rulesets](../adr/ADR-002-dynamic-ci-gate.md).                                                                                                                                                                                                                                                                                                                                             |

For a Testpack golden difference, inspect the semantic diff and exact candidate
evidence. Follow the current reviewed digest procedure in Testpack for expected
changes. Check that the review still covers the PR head and comparison digest
after any rebase. A passing retry does not erase a failed first attempt when
investigating a flaky fixture.

## Defaults and activation state

The table describes repository defaults. Check live organization and infra
repository Actions variables and the workflow's exact ref before diagnosing a
missed run or describing an activation as live. An unset or inaccessible
organization variable falls back to the workflow default. An explicit infra
repository override of `false` takes precedence over the organization value.

| Mechanism                                                                                | Current behavior                            | Deliberately disabled                              |
| ---------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------- |
| [Verified train merge](dependency-candidate-train.md#automatic-merge-after-verification) | Manual or opt-in after approval             | Automatic merge off by default                     |
| Dependency auto-merge audit                                                              | Manual dispatch, audit-only                 | Schedule, live merge, issue publication by default |
| Dependency health audit                                                                  | Manual dispatch, `dry_run: true` by default | Weekday schedule, issue creation, owner assignment |
| CI gate synchronization                                                                  | Manual dispatch, `dry_run: true` by default | Weekly schedule, ruleset create/update             |
| Infrastructure distribution                                                              | Release/manual PR creation and auto-merge   | Auto-approval and auto-merge for Testpack          |

The stable GitHub release event still starts infrastructure distribution for
all configured repositories. Do not publish the stable release until the
prerelease pilots below have passed.

The separate [candidate train](dependency-candidate-train.md) prepares temporary
CLI PRs for automatic document validation. With scheduling enabled, preparation
starts at 01:00 Europe/Moscow with an 08:00 readiness target. Scheduled preparation
stays disabled unless explicitly enabled. An operator can approve one manual
preparation without enabling the schedule.
GitHub does not observe private document checks or send private notifications:
hand off the exact CLI PR/SHA and tooling SHA to the internal operations system.
Complete a manual pilot there, including installed-version proof, before enabling
scheduled preparation. Coordinated preparation additionally requires the new default-off
`DEPENDENCY_TRAIN_AUTOMATIC_GROUPS_ENABLED` gate. Deploy the compatible private consumer
and candidate-only Viewer route first. Manual verified-group merge is a separate
workflow dispatch, defaults to preview and never activates automatic merge. This is not the health or auto-merge audit; deployment
does not activate either audit schedule, live merge, publication or distribution.

## Required evidence before activation

1. Merge the reviewed testpack helpers into `master` before distributing infra
   callers. By the owner's decision, the reusable caller uses `@master` and
   Actions use version tags, not commit hashes. A new run can pick up a newer
   reviewed workflow; within that run its tools use the resolved workflow SHA.
   Keep the separately pinned trusted policy/publisher source commit available
   on GitHub, including after a rebase or squash merge. Keep any branch anchoring
   that SHA indefinitely, or until a separately reviewed pin update replaces
   every reference in infra, scaffolding and already distributed consumer
   workflows. Do not rely on GitHub retaining an otherwise unreachable commit.
2. Observe green testpack `master` Quality runs on Ubuntu, macOS, and Windows.
3. Run the reusable downstream check against exact candidate SHAs for at least:
   - a light extension update such as `tabs-extension` with
     `document-transform`;
   - a parser/transform update such as `transform` with
     `document-rendering`;
   - a grouped production update in `cli` with `ecosystem`.
4. Inspect the uploaded HTML and Markdown corpus comparisons. Do not approve
   unexplained rendering or asset differences by updating expected artifacts.
5. Run the dependency auto-merge and health workflows manually in dry-run mode
   and inspect their JSON and Markdown artifacts.
6. Run CI gate synchronization in dry-run mode for one pilot repository. Verify
   that jobs with `paths` filters or job-level `if` conditions cannot become
   permanently required when GitHub legitimately skips them.
7. Publish an infra prerelease from a simple branch name and distribute it to
   `tabs-extension`, then `transform`, one target at a time. Generated PRs must
   remain unmerged; verify their diffs and CI before closing the pilots.
8. Confirm the GitHub App permissions and create the labels used by mutating
   reporting before enabling publication: `dependency-health`, `summary`,
   `sla-breach`, and `auto-merge`.

## Activation order

Enable one capability per reviewed pull request so each step has an independent
rollback point:

1. Allow optional tracking-issue publication on manual audit runs.
2. Run dependency health manually with `dry_run: false` and verify issue and
   assignment behavior on real data.
3. Apply CI gate synchronization to one pilot repository only. Recheck both a
   dependency PR and an unrelated PR before expanding the target set.
4. Restore the dependency health schedule only after several clean manual runs.
   The previous proposed cadence was weekdays at `07:00 UTC`.
5. Restore the CI gate schedule only after all conditional-context defects are
   fixed. The previous cadence was Monday at `06:00 UTC`.
6. Publish the stable infra release and distribute to all targets. Merge the
   generated PRs in waves, with core packages (`components`, `transform`,
   `cli`) last.
7. Consider live auto-merge only after the full observation period. Restore its
   live execution path and schedule in a separate reviewed change; the current
   workflow cannot pass `--enabled`. The original proposal was a 4–6 week
   observation period with a 24-hour CI soak requirement.

## Security hardening and accepted risk (2026-09-30)

- Policy classification/enforcement reads tooling and the registry from a
  reviewed immutable infra SHA under `trusted-infra`. It never installs or
  executes PR dependencies. A policy update must deliberately refresh that SHA
  after review; do not resolve policy code from candidate `node_modules`.
- The decision schema checks boolean/count consistency, allowed profiles/risks
  and exact head SHA. An unknown profile is an error, not a skipped deep check.
- Auto-merge requires a successful check with the required context, publisher
  App ID and exact head SHA. Candidate train verifies the same context and SHA
  and accepts Any source rules. The native GitHub Actions publisher is
  App ID 15368. Ruleset sync preserves unrelated rules and manual settings.
  Validate a pilot publisher binding before applying it broadly; external
  status-only integrations require their own reviewed handling.
- Future auto-merge derives section/version/added package identities from full
  base/head manifests and lockfiles at immutable SHAs. Missing/truncated API
  data, unsupported lock formats, multiple direct updates, nondependency manifest
  changes and inconsistent lock roots fail closed. Audit-only remains mandatory.
- Risk comments check the current open PR head twice and edit only their own
  stable marker. Artifacts remain untrusted text; no candidate code is executed.
- Node/npm setup uses the shared `diplodoc-platform/setup-node-action@v1`
  with `cache: ''` and `run-install: 'false'`. The shared action owns the
  minimum npm version; YAML does not duplicate its npm upgrade logic.
  Tool installation remains a separate `npm ci --ignore-scripts` step.
  Policy jobs install only under `trusted-infra`, never in the PR checkout.
- Local `infra sync --target ... --dry-run` previews a copy of the dirty working
  tree. It never resets/cleans the source. Symlink-containing targets fail safely;
  remote previews use unique temporary roots, not a caller-owned cleanup folder.

The owner explicitly accepted the App installation-token permission breadth
(security-review item 5). This change does not narrow App permissions/repository
scope or split read/write tokens. Record that residual risk when activating any
future scheduled or mutating path. All schedules, live auto-merge and automatic
distribution approval remain disabled. Do not publish a stable infra release as
part of these security fixes.

Local validation for this hardening: 650 unit tests and 17 integration tests
passed, along with lint, JavaScript syntax checks, package build and workflow
actionlint validation (without shellcheck). Testpack's focused repository suite
passed 156 tests with 2 existing skips. Hosted isolated-job pilots are still
pending publication of the reviewed commits. Replaying saved corpus artifacts
with the strengthened comparator found seven previously excluded client JS/CSS
changes, including OpenAPI layout changes; review those differences before
treating that candidate as approved. Components and search corpus replays passed.

## Workflow readability and version policy (2026-10-03)

The owner requested version tags for Actions and `@master` for the reusable
testpack caller. Tags and branches are mutable: this accepts the residual risk
that their contents can change without a diff in this repository. A major tag
is not a guarantee of compatibility. Do not silently reintroduce Action SHA
pins; keep exact candidate, policy and comparison source revisions intact.

Large JavaScript blocks now live in independently tested modules:
`scripts/dependency-verification-decision.js` exports validated classifier
outputs, and `scripts/publish-dependency-risk-comment.js` publishes only a
current, correctly bound artifact to its own marked comment. The privileged
publisher checks out a reviewed immutable infra revision separately from the
artifact; it never loads code from the PR or the artifact. Root and distributed
comment workflows use the same publisher implementation.

`scripts/workflows/` also contains the health/auto-merge summaries, PAT rotation
alert and CI-gate/distribution report adapters. YAML passes the GitHub clients
to these modules in two lines. Report-only jobs explicitly check out their own
workflow revision before reading status artifacts. Adapter tests use mocked
files and APIs; they do not publish issues or change rulesets.

Removing the npm cache remains intentional: baseline and candidate must not
share a cache populated by candidate lifecycle scripts. The cost is a slower
clean install, not a change to the dependency versions under test.

Follow-up validation (2026-10-03): 658 unit tests and 17 integration tests passed,
as did lint, syntax checks, package build, normal pre-commit hooks and actionlint
1.7.12 (without shellcheck). The npm package contains all extracted adapters.
Hosted reusable pilots, release/distribution and live ruleset checks are still
separate activation gates, not claimed by these local results.

## Deep verification caller contract

The distributed deep-verification caller is automatic only for PRs authored by
`dependabot[bot]`. It checks the PR author, not `github.actor`, so a human rerun
of a Dependabot PR keeps the same selection. Ordinary PRs may still receive the
cheap risk/policy assessment, but cannot start this deep caller. Manual engine
pilots continue through testpack's separate `workflow_dispatch` entry point.

The classifier and decision exporter share
`scripts/dependency-verification-profiles.js`. `standard` and `toolchain` are
valid policy outcomes that do not invoke testpack; `standard-ci` remains a
non-deep compatibility alias for earlier assessment artifacts.
`document-transform`, `document-rendering`, and `ecosystem` invoke testpack only
when the assessment contains dependency changes. This does not change risk
classification or make a devDependency automatically low risk.

Risk categories describe output impact, not the installation section. Anchor/URL
generators (`slugify`, `github-slugger`) are high risk even in `devDependencies`:
they may be bundled into runtime code or generate document anchors. Lockfile-only
updates (including entries marked `dev: true`) use the same classification, and
grouped tooling changes must not lower the highest risk. This is a reviewed
name-based ruleset, not automatic bundle analysis: newly introduced output-affecting
libraries need an appropriate category or explicit policy entry.

DOMPurify updates need browser coverage, including lock-only updates through
`isomorphic-dompurify`. When the selected profile is `document-transform`, a
high-risk DOMPurify change upgrades it to `document-rendering`. This also applies
when grouped with a registry entry selecting transformation; critical changes
retain the broader `ecosystem` profile. This selection does not enable a schedule,
distribution, auto-merge or an Internal Check: those remain separate gates.

`test/integration/dependency-verification-contract.test.js` exercises both real
CLI processes with base/head manifests and v3 lockfiles, then reads the JSON
artifact and GitHub output files. It covers unrelated edits, low/dev-only,
medium toolchain, high/critical production, registry overrides, and lockfile-only
changes. Workflow tests require author guards on the decision export and reusable caller. Unknown
profiles, malformed evidence, and mismatched SHAs must still fail closed.

After modifying this contract, refresh the caller's immutable trusted policy
revision to a commit containing both the exporter and the shared profile module.
Local tests of an unpinned working tree are not evidence that a deployed caller
uses the fix. Publication, hosted caller validation, and distribution remain
separate gates; this contract does not enable schedules, merging, or releases.

## Consolidated dependency checks

The distributed `Dependency Risk Assessment` workflow now exports its existing
assessment to the deep-verification decision helper. It has one optional
`Run Selected Deep Profile` job, guarded by the Dependabot PR author and the
validated exact-head decision. There is no separate `Classify Dependency Diff`
job or duplicate classifier install. Its existing manifest path filters remain,
so unrelated PRs do not gain additional checks. The root infra workflow retains
assessment only; it is not a testpack caller target.

The assessment artifact, metadata binding and privileged comment publisher are
unchanged. Since the comment workflow observes workflow completion, the risk
comment now waits for any selected deep profile to finish. Assessment results
remain available in the first job's summary and artifact while tests run.

Scaffolding retires the exact unmodified 2.3.0 standalone deep workflow after
copying the replacement. Custom files and symlinks are preserved with a warning;
migrate them manually to avoid duplicate checks. Excluding the replacement
preserves the predecessor. Legacy exclusions for
`.github/workflows/dependency-deep-verification.yml` remain compatibility opt-outs
for the combined workflow's optional deep job, including central and local
blacklists; risk assessment still runs. This preserves the five previously
excluded repositories and does not broaden integration coverage.

Merge and release/distribution are separate steps: consumers keep their current
workflow until infrastructure is updated. No schedule, auto-merge, token scope
or private integration is enabled by this consolidation.

## Managed infrastructure pins (2026-10-06 pilot fix)

Distribution intentionally uses an exact `@diplodoc/infra` version so its tool
and generated scaffolding stay together. DEP-0003 records this centrally with
`pin-policy: managed-infra`, rather than adding an exception for each release.
Only `devDependencies`, explicitly listed distribution repositories, numeric
stable versions and the infra publisher's `-rc-<branch>-<run-id>` versions match.
The current rule expires on 2027-02-01. Unscoped, malformed or expired rules fail closed.
Runtime/peer/optional infra pins and unrelated new pins still require their own
entries. The risk remains high and human review remains required.

This permits the pin, not the author or artifact: it does not prove npm
provenance, allow auto-merge, ignore Dependabot versions, or trust a policy file
from the candidate. The distributed policy workflow must be deliberately pinned
to the source commit containing this implementation and registry before the next
single-repository prerelease pilot. Keep that source commit reachable after merge.

## Distribution preflight safeguards (2026-10-21)

Preserve custom consumer `prepare` scripts: they may perform required runtime or
build preparation, not only hook installation. Add the standard Husky hook when
missing and migrate only recognized standalone Husky commands. Do not replace or
append commands to an arbitrary custom lifecycle hook; warn and leave it intact.

Root and distributed risk assessments must use the same reviewed immutable
classifier revision as the deep-verification caller. Otherwise a published risk
summary can report a low-risk anchor generator or omit sanitizer browser coverage
while the deep caller uses the corrected rules. The privileged comment publisher
retains its separately reviewed source revision. These safeguards do not activate
distribution, schedules, live merge, or CI-gate mutations.

## Stable infra distribution checklist

1. Inspect the current release PR against `infra/master`. Run the Integration
   Test preview across `distribution.yml` and review consumer overrides and
   stateful files. For example, Notes owns its release manifest and keeps a
   local policy with two matching workflow pins through `.infrarc.yml`
   ([Notes #13](https://github.com/diplodoc-platform/notes-extension/pull/13)).
   A package prerelease version can differ from the last stable release manifest.
2. For any enrolled repository whose workflow tree changes, follow the
   [workflow tree rollout](dependency-candidate-train.md#prepare-missing-source-prs).
   Keep the previous and new reviewed trees during the rollout. Check that
   trusted tooling commits referenced by distributed workflows stay reachable
   and that managed-infra exceptions are valid for the planned release date.
3. Merge the reviewed Release Please PR to publish the stable release. The
   published GitHub release starts [Distribute Infrastructure](../.github/workflows/distribute-infra.yml).
   It waits for the exact version in npm and opens the consumer PRs. Use a manual
   dispatch with the exact published version and target for recovery or an
   explicitly scoped rollout. GitHub auto-merge uses rebase and waits for
   required checks and reviews. Set `auto_merge: false` for a repository
   requiring manual review. Testpack uses this override.
   Follow the issue linked by **Prepare repository list** in infra. Each job
   reports its result there. GitHub renders the referenced PRs with their live
   states, including later manual merges. The Actions summary is a snapshot.
   A rerun reuses the open issue for that run. Close it when the rollout is done.
   A tracking error does not change the distribution or its merge policy.
4. Review the actual consumer diffs and lockfiles and check CI on each PR head.
   If a required check stays `Expected`, compare the effective ruleset and check
   contexts with the workflow triggers. Required jobs need a result even on a
   PR with no matching dependency paths. Notes runs its required risk assessment
   on every PR, with its reviewed policy unchanged.
5. Refresh existing dependency or release-train PRs after the relevant
   distribution PRs merge. Before starting a major release train, verify CI
   again on the new heads and confirm the package order against its release graph.

### Transform 5 policy before distribution

The policy registry carries the exact stable parser versions tested in Transform 5
and the patched dependency used by Directive. Use normal version ranges for
published Diplodoc packages. The temporary beta exceptions stay on their
historical branches for consumers that still checkout those immutable revisions.

### Preserve trusted workflow pins

These refs retain the commits used by the infra templates or the Notes
exception during the 2.4.0 rollout. Keep them reachable while any consumer
still uses the pin.

| Workflow tooling                                                       | Pinned commit | Retaining branch in infra             |
| ---------------------------------------------------------------------- | ------------- | ------------------------------------- |
| Exact-pin enforcement and risk assessment after the 2.4.0 distribution | `2770bc7`     | `codex/transform5-stable-parser-pins` |
| Risk assessment and deep profile selection                             | `eb3a8c6`     | `codex/infra-audit-correctness`       |
| Exact-pin policy enforcement                                           | `31bdd5e`     | `codex/register-runtime-baseline`     |
| Privileged risk-comment publisher                                      | `73f63f0`     | `codex/security-hardening`            |
| Notes policy and risk assessment                                       | `b4304bb`     | `codex/register-notes-extension`      |

Check current workflow refs before pruning branches. A durable tag can also
retain a commit. Keep the workflow checkout pinned to the reviewed commit and
verify previously distributed consumer workflows before retiring its last ref.

## Release-audit corrections (2026-10-23)

Grouped updates combine all registry verification requirements, independent of
package order; lower-risk entries cannot reduce required document coverage.
Inventory and policy review share version/risk classification. Exact-pin
exceptions, including ordinary entries, require a valid unexpired deadline;
valid npm ranges are not exact pins.

Health, summary and assignment can share one scoped inventory snapshot. Missing
or malformed mandatory manifests and incomplete inventory fail the audit and
block issue/assignment publication; only an optional manifest's HTTP 404 means
absence. An explicit auto-merge `--dry-run` overrides live environment flags.

Scaffolding generators respect both local and central blacklists, including
excluded files that do not exist yet. Existing candidate PRs must match their
frozen CLI parent, canonical branch/base and complete permitted file tree;
source and candidate heads are checked again before handoff.

Regression tests keep root/distributed workflow copies in sync and validate the
npm package's CLI dependency closure. Root-only candidate preparation and workflow
adapters are excluded from npm; public audit commands remain available. This
changes the earlier package-content note, not the activation policy. Distribution,
schedules and live auto-merge must still not be launched without separate approval.

## Rollback procedure

- Remove or disable the newly restored schedule first.
- Set distribution `defaults.auto_merge` back to `false` before changing any
  individual repository overrides.
- Revert ruleset changes on the pilot repository before expanding CI gate
  synchronization.
- Revert already merged dependency updates through reviewed pull requests; do
  not force-push protected default branches.

Keep this runbook linked from `AGENTS.md` and update it whenever an activation
gate is completed or a proposed cadence changes.
