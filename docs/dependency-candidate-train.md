# Dependency candidate preparation

GitHub prepares one immutable temporary CLI PR per selected coordinated group or legacy wave of Dependabot updates.
It does not access private CI/review APIs, hold internal OAuth credentials, send
notifications, read private document checks or publish npm packages. The separate verified merge
workflow consumes a public exact-train verdict from the trusted verifier App.

## Manual CLI integration

In a supported source PR, comment `/add-to-candidate client#530 liquid#65`.
The command includes the current PR. A space, comma or line break separates references.
Full GitHub PR links in this organization work too. Each operator owns one selection
with at most one PR per repository. Use `/remove-from-candidate` on a source to remove
it, or `/clear-candidate` to reset the list. Repeat the add command to refresh all pins.

Open the latest check linked by the bot and press **Запустить проверку**. Only its
owner may start it. The app checks write access in infra, CLI and every source.
Drafts can be listed. Mark them ready and refresh the list before starting.
The workflow accepts `selection_mode=integration` with a comma-separated
`cohort_prs=repo#PR@headSHA:baseSHA,...`. Both revisions use all 40 hex digits.
Run on master. Dry-run is read-only and shows blockers without issuing a candidate.

Functional changes may accompany dependency changes. The supported build graph,
dependency policy, risk ceiling, holds and exact CI still apply. The live path
can dispatch missing manual Testpack comparisons through the infra App with
Actions write access to Testpack. It verifies the returned runs against the pinned
Testpack revision, source and base, metapackage and profile. Unselected consumers
must match the CLI baseline. This mode never expands the selection or replaces
another active candidate.

After a successful Internal Check, use **Preview candidates** and **Merge candidates**.
The merge checks required CI including CLI Dependency Review, current human approvals,
operator rights and exact source revisions. No automatic approval, automatic merge or
document failure override applies. Merge affects sources only. A multi-repository
merge can stop partway through if a repository changes.

## Supported repositories and waves

`DEPENDENCY_TRAIN_REPOSITORIES=all` inventories registered packages under
`packages/` and `extensions/` using the explicit build model in
`scripts/candidate-train/model.js`. The current metapackage has 25 registered
packages/extensions: **23 are supported; direct CLI and VSC updates remain
excluded**. This is not every organization repository or every npm dependency.
Infrastructure-only repositories require their own verification paths.
An explicit comma-separated allowlist remains valid without the old
three-repository limit.

Direct Dependabot updates in CLI use their original PR. Run Morning with
`repositories: cli` and optionally `pr_number` to see its current base, source
SHA and Internal Check readiness. Runs for `all` show the same information next
to the downstream train. A live manual run on `infra/master`, or a scheduled run
with `DEPENDENCY_TRAIN_MORNING_REFRESH_ENABLED=true`, may rebase one stale,
eligible CLI PR when none is already ready. It verifies the old CI and the
server-side rebase tree, waits for required CI and any deep profile on the new
head, and checks that the dependency changes are identical. Dry runs only
inspect PRs. An authorized contributor starts the existing Internal Check on
the original PR. A linked check or a
generic successful status is not a coordinated train verdict.

The model includes ordinary runtime dependencies, client asset build inputs,
and six packages bundled or copied during CLI build: latex, mermaid, openapi,
page-constructor, search and yfmlint. It does not treat every development tool
as a shipped dependency. The model also declares four opt-in integration roots:
algolia, folding-headings, html and quote-link. Only selected opt-ins add virtual
CLI edges and exact candidate-only archive dependencies; other waves do not
silently acquire these extensions. Canonical source manifests remain unchanged.

Only patch/minor updates qualify. Policy risk measures possible impact on
Diplodoc output and tooling. Major/new/removed/ignored changes need separate
review. Current master bases and green required checks on the exact PR head
are mandatory. When the repository requires a specific App for a check, the
train enforces that binding. A rule set to Any source is also eligible.

| Coordinated selection                                                      | Result                                                                                                            |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `risk_level: auto` with the organization ceiling unset or `low`            | Checks only low-risk groups.                                                                                      |
| `risk_level: auto` with `DEPENDENCY_TRAIN_MAX_RISK=medium\|high\|critical` | Tries complete groups in ascending risk order up to the ceiling.                                                  |
| Manual `risk_level: low\|medium\|high\|critical`                           | Selects groups whose maximum source risk equals the chosen level. Lower-risk PRs of the same group stay included. |

Only use the higher levels after deploying the compatible internal builder.
The same ceiling also limits the [separate manual merge](#separate-manual-merge-after-verification).

The default selector groups eligible Dependabot PRs by one changed direct dependency
and its exact stable locked version. Every registered direct consumer must either have
one eligible PR for that version, or already lock it at the frozen current master SHA.
Missing, unhealthy, conflicting or ambiguous consumers block the whole group. Narrow
repository allowlists cannot silently reduce coverage. Already-updated consumers are
recorded in `cohort.baseline` and independently revalidated from canonical locks.
Groups are ordered by maximum source risk, oldest PR, then dependency identity.
`wave` sets the starting group index. Morning can try up to three complete
automatic groups in order. Each attempt runs on a separate runner. Only a
dependency resolution mismatch permits the next attempt. Failed builds and
tests stop the run, as does a mismatch on the last available attempt. Morning
publishes at most one CLI PR, for the first successful attempt, after the
publisher independently rechecks that group's exact sources and payload.
Explicit cohorts and legacy waves still prepare one candidate.

A feature branch in the same repository may already lock the target version.
If a human PR also changes implementation code, both manifests allow that exact
version and the PR is not on hold, Refresh can prepare a separate lock-only
update from current master. The feature branch supplies no files, approvals or
CI evidence. Dependency-only PRs, forks and competing versions still block it.

### Optional batching

After deploying a compatible verifier, set `DEPENDENCY_TRAIN_BATCH_SIZE` on infra
or at organization level. Start with `2` and a dry-run. Unset or `1` keeps
the single-group selector. The maximum is `3`. Other values fail validation.

An untargeted automatic first wave keeps the highest-ranked group (or the
exact Refresh result) and adds only complete low/medium direct updates.
Refresh still prepares one group. Reconciled, linked, transitive and higher-risk
updates run separately. Groups sharing a repository, unchanged consumer or
affected build input outside CLI cannot share a batch. Explicit PR lists,
targets, later waves and individual fallback attempts stay separate.

One schema-2 plan with `cohort.batch: true` binds all exact targets in
`dependency` and `dependency.related`. One candidate covers every source.
The publisher repeats selection and checks every SHA. Existing approval and
merge gates use the highest risk across all sources. Holding a batch pauses
each exact target. Sequential merges across repositories are not atomic.

Lock-only updates can also target a transitive package. Morning groups native
Dependabot PRs that update one package to one stable version across existing,
reachable lock paths. It checks every parent range and npm archive identity.
Different major lines can coexist. For example, a nested minimatch 3 patch
leaves the root minimatch 10 alone. The build checks the installed paths,
versions and dependency trees before and after the package build.

These groups use schema 2 with all sources in `companions` (up to five).
They cover matching eligible PRs, without generating updates for unrelated
transitive copies. Any registered direct consumers must already lock the target
on their frozen master. A lockfile PR aligning a downstream consumer with the
frozen CLI counts toward the same five-PR limit. Morning checks the transitive
paths in the original sources and the exact aligned dependency trees in that
consumer. Mixed direct and transitive updates of the same target still require
a separate pilot.

After deploying the compatible internal verifier, set
`DEPENDENCY_TRAIN_LINKED_UPDATES_ENABLED=true` to admit linked direct changes in
the React/React DOM family or Lodash with its types. Every registered consumer of
any selected input must have one verified PR or already lock the exact versions
of all selected inputs it declares. Build receipts verify each applicable input.
An incomplete linked group does not produce partial candidates or generated
source PRs. Multiple source PRs in the same repository that update the same
group must be combined and rechecked first. Existing risk and major filters
still apply.

Explicit `selection_mode: wave` preserves the legacy low-risk-only independent selector: eligible
PRs are ordered by creation time, repository and PR number, with at most three PRs
and one PR per repository. `train-plan.json`
records the complete eligible/excluded inventory; the summary limits long lists
to 100 waves/exclusions and points to that artifact. More than 2,000 considered
PRs is an explicit error, not a silently partial inventory.

## Trust boundary

1. Select dependency-only patch/minor updates with green exact-head required
   checks from the publishers allowed by the repository rules. For elevated risks
   that require deep verification, require the successful Testpack comparison and
   its exact profile artifact from the same run attempt. New/removed dependencies, major updates,
   unknown evidence and ignored changes fail closed.
2. Freeze infrastructure, metapackage, CLI base and source SHAs. Rebuild affected
   consumers, including client assets for component changes.
3. Build/pack without secrets. Relocatable archives and scoped overrides carry
   source lock versions. Verify the installed CLI archives against their canonical
   locks immediately after installation and again after CLI tests. A mismatch reports
   the source and the expected and installed versions before running CLI build and tests.
   Run CLI typecheck and HTML/Markdown smoke builds. Do not update baselines.
   Resolution proof paths describe runtime dependency chains, not physical
   lockfile directories. Resolve each edge from its installed parent and require
   its exact source-lock version, including source-owned peers and cycle-closing
   edges. External peers use a compatible frozen CLI provider with its exact tree. Optional branches may be absent; present versions must still match.
   Independently compare logical dependency chains with the frozen CLI lock,
   including CLI tooling dependencies. Unselected consumer package versions and
   registry identities, dependency edges and resolutions may not drift merely
   because an archive was rebuilt. Hoisting alone is not a version change.
   Only selected, model-declared opt-in roots may add an exact archive dependency;
   their subtrees must still match canonical source locks.
   Incompatible or ambiguous source locks require an explicit baseline refresh;
   never replace versions while claiming the original schema 1 source-lock proof.
4. On a fresh publisher, independently validate the dependency delta and data against canonical source
   locks. Use the existing CLI-scoped App token and contributor bot credential to
   open one immutable CLI candidate. Never execute candidate code in this job.
5. Stop at **prepared, not verified**. With the private candidate rollout flag enabled,
   the existing Viewer handler starts the exact-head candidate pipeline and retains
   its callback identity. Prerelease document CI starts automatically. The public
   exact-train verdict requires a successful document badge on the stable active diff
   and verified installed trees. Ordinary Internal Check routing is unchanged.

## Opt-in activation coverage

An installed archive is not proof that its feature ran. Preparation builds
separate temporary HTML and Markdown configurations for each selected opt-in.
All selected archives remain installed in the same candidate CLI. Checks require
folding sections, quote-link blocks, sandboxed HTML
iframes, or Algolia provider/local search artifacts as appropriate. Runtime
assets must be attached and match bytes from the installed candidate package.
Algolia smoke does not upload an index: inherited Algolia settings are cleared,
index upload is disabled and the CLI subprocess has a network guard.

Successful fixture checks are recorded separately in `proof.integrations` with
scope `generated-fixture`. The publisher requires the exact selected coverage.
The schema 1 `resolutions` field retains its runtime-chain meaning. Fixtures,
adapters and temporary host links are not published into the CLI source tree.

These checks do not force opt-ins into arbitrary internal documents. That corpus
uses its own configuration; a green generated fixture does not certify a feature
inside every internal document. A full manual downstream pilot remains required
for the expanded build model before relying on its Internal Check handoff.

Published-package probes on 2026-10-28 passed Algolia 0.7.2, folding-headings
0.2.5 and quote-link 0.1.8 against CLI 5.64.0. HTML 2.9.14 fails its default
srcdoc scenario because the CLI's outer sanitizer removes iframe content. The
train retains this failure; it does not disable sanitization to obtain success.
Package support means a runnable check, not a guarantee of a passing baseline.

Independent fixtures do not certify same-page composition. A separate published
folding-headings + quote-link probe found a shared runtime-copy cache key that
drops quote-link assets. Neither existing package integration defect is repaired
by the infrastructure build model.

Internal observation belongs to Viewer operations. Internal API credentials,
endpoints, review links, CA configuration and notification credentials stay
inside the internal infrastructure and its existing secret/notification system.
They must not be configured in GitHub Actions. The observer reads frozen public
candidate data, independently checks installed-version proof and exact document
results, and reports through the existing internal notification transport.
Missing proof, skipped checks or a stale SHA/diff cannot count as success.

## Manual waves without enabling a schedule

Dispatch `dependency-candidate-train.yml` with:

- `selection_mode: cohort` (default) for complete coordinated groups, or `wave` for legacy independent waves;
- `repositories: all` (or empty to use the organization variable);
- `pr_number: 0` for automatic selection;
- `wave: 1`;
- `dry_run: true` for selection only, the default.

After inspecting that exact selection, `dry_run: false` explicitly approves
one preparation of the selected wave. This does not require changing an organization variable.
With one explicitly named repository, `pr_number` can select an exact open
Dependabot PR. An open dependency train blocks another dependency build.
Independent manual integration checks can remain open throughout the run.
If its frozen CLI baseline advanced and the currently eligible plan selects
the same source PRs at the same heads and bases, Morning rebuilds that group
on the current CLI baseline. After publishing and checking the new PR, Morning
closes the old PR without merging or deleting its branch. The new head requires
its own Internal Check. A failed build or PR creation leaves the old PR open.
If closing the old PR fails, the publisher can be retried against the same plan.
A dry-run only reports whether replacement is possible.
Selection/build jobs have no secrets. Publication uses only existing GitHub
credentials (`INFRA_APP_ID`, `INFRA_APP_PRIVATE_KEY`, `INFRA_APPROVER_PAT`).
The public summary and `train-candidate.json` contain only public identities;
they never claim successful Internal verification.

With the Viewer candidate route enabled, Internal Check starts automatically after
preparation. Use the frozen handoff values if an operator needs to observe it manually.
Morning never merges PRs itself. Keep the candidate open for verification and
source merge. A timed-out candidate may remain open for resumed observation. A new train has a new immutable plan.

Each wave is an **independent candidate**, not cumulative validation of earlier
waves. `wave: 2` tests only that wave. After verification, separately merge
approved source PRs, refresh remaining Dependabot bases/CI and run a new dry-run.
Typically continue with wave 1 of the new inventory: wave numbers can change
after merges or source-head updates. Nothing automatically advances or merges.

For example, rebuilding translation for a tabs update must not silently carry
`js-yaml@4.1.1` or downgrade unrelated dependencies. A mismatch with the frozen
CLI baseline blocks preparation; this change does not repair source lockfiles
or hide existing baseline vulnerabilities. Dependency review remains required.

## Bot review pilot

Set the infra Actions variable `DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES`
to a comma-separated list of repository names or to `all`. The `all` value
covers registered repositories supported by the verified CLI build graph.
Both modes exclude `cli`, `vsc` and `infra`. An empty value disables the
writer. The Viewer dispatches approval after the trusted Internal
Check completes successfully. The workflow verifies the latest check, frozen
candidate and group, current baselines and required CI before reviewing exact
source heads through the existing `diplodoc-bot` credential. Every source
repository in the group must be covered by the configured scope. The bot reviews native Dependabot PRs
and verified preparation, alignment and reconciliation PRs from `diplodoc-app[bot]`.
Repository review requirements, including CODEOWNERS, still apply.
The workflow respects change requests and avoids duplicate approvals.

## Automatic merge after verification

Configure these Actions variables on infra or at organization level with access to infra.

| Variable                              | Default | Effect                                                                    |
| ------------------------------------- | ------- | ------------------------------------------------------------------------- |
| `DEPENDENCY_TRAIN_AUTOMERGE_ENABLED`  | `false` | Only `true` enables automatic source merges after approval.               |
| `DEPENDENCY_TRAIN_AUTOMERGE_MAX_RISK` | `low`   | Highest eligible group risk. Accepts `low`, `medium`, `high`, `critical`. |

Keep `DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES` configured for the whole group.
The lower of the automatic ceiling and `DEPENDENCY_TRAIN_MAX_RISK` applies.
For example, set the general ceiling to `high` and the automatic ceiling to
`low` to leave medium and high groups for a manual decision. The independent
`DEPENDENCY_AUTOMERGE_AUDIT_ENABLED` switch has no effect on verified groups.

1. After a successful Internal Check, Viewer dispatches **Approve Verified Dependabot Sources** on infra master.
   Previously opened `diplodoc-bot` PRs keep their original author. For eligible
   groups the App reviews these legacy heads. A repository that requires a
   CODEOWNER may still need a separate human approval on those PRs.
2. After approval, the same run calls **Merge Verified Dependency Train**.
   Preview and live merge require the original CLI SHA, train ID and latest
   successful verifier check ID. They check required CLI statuses and Dependency
   Review, then verify every source's exact automated review, holds, CI, baselines
   and GitHub merge gate. A missing review, pending check or changed input stops
   the operation. Document failures always require a separate human decision.
3. The shared merge workflow updates source repositories in graph order, waits
   for Update Submodules, then closes the temporary CLI PR without merging it.
   Inspect the approval run and its merge progress artifact for partial failures.
   Resolve blockers and use the manual preview to confirm remaining work.

The approval workflow exposes its existing decision to observers. The run title
`Approve candidates #<PR> · check <ID> · <SHA>` identifies the verified CLI
candidate. The `Approve verified candidates` job publishes a versioned
`Dependency train approval` notice with the train ID, group risk and automatic
mode. A successful approval alone does not mean a merge happened. Inspect the
parent attempt and the nested `automatic-merge / finish` result. These fields
are for reporting only and never grant merge authority.

Set the enable switch to `false` to disable new automatic runs. Check active runs
separately. Changing a variable alone does not dispatch a workflow.

## Manual coordinated groups

For an explicit group, dispatch `dependency-candidate-train.yml` with
`cohort_prs` as comma-separated `repo#PR` identities and `dry_run: true`.
One PR per supported registered repository is allowed, up to the graph limit
of 40. Keep `pr_number: 0` and `wave: 1`; independent waves do not apply.
The explicit list supplies the repository scope without changing organization
variables. Sources may be human-authored or Dependabot PRs, but must be open,
same-repository, dependency-only patch/minor updates within the selected risk
policy, with green checks on their exact heads and current master bases. A failure rejects the whole
group instead of silently dropping a member. No source branches are merged.

For a non-Dependabot source that requires a deep profile, run **Dependency Deep Verification**
on Testpack `master` with the repository, exact PR head, PR number and required profile.
Supply its run ID in Morning's `testpack_runs`, for example `tabs-extension#123456`.
Morning verifies the workflow revision registered in the frozen metapackage, the trusted
comparison job for that PR, its base and profile, and the unexpired comparison artifact.
Preview and Merge candidates recheck the same attempt. Rerun all Testpack jobs and
rebuild the candidate if a source, baseline or accepted attempt changes.

Set `cohort_dependency` when updating one dependency across packages. Every
registered direct consumer must be present, except the existing direct CLI/VSC
exclusions, and every canonical source lock must resolve one exact stable
version. An existing direct override may follow only that same dependency's
manifest requirement. Unrelated override or source changes remain forbidden.
VSC still requires its separate standalone checks; a CLI candidate does not
certify the editor extension.

After inspecting the group, repeat the same inputs with `dry_run: false`.
The publisher independently re-derives the group, graph, source manifests,
policy and exact-head CI against the dispatch inputs. A changed member or
baseline requires a new plan. The build checks the common dependency and its
canonical transitive tree even when it is a dev-only build input.
This checks selected package builds; it does not overwrite the frozen CLI
host/tooling dependency tree.

```mermaid
flowchart LR
    P[Explicit PR group and exact-head CI] --> F[Freeze all sources and dependency graph]
    F --> B[Build dependencies before affected consumers]
    B --> C[One CLI candidate with all reviewed archives]
    C --> I[Manual downstream document check]
```

The existing graph includes runtime/optional edges, client asset build inputs,
CLI-bundled inputs and selected opt-in integrations. Every affected consumer is
rebuilt in dependency order; cycles in the affected build graph and missing
graph paths reject preparation.
This is one combined candidate, not several independent green waves.

Manual groups use **plan schema 2**. This is independent of installed peer-proof
schemas 1/2/3, whose version and integrity checks remain unchanged. Merge the
compatible downstream consumer before relying on this producer mode. Older
consumers reject these plans. Automatic coordinated selection also uses schema 2. Its optional baseline-consumer
field requires the compatible private consumer first; older consumers reject it.
Legacy wave mode retains schema 1 and its three-PR limit.

## Scheduled preparation controls

Scheduled preparation requires both organization variables set to the exact string `true`:

- `DEPENDENCY_CANDIDATE_TRAIN_ENABLED`;
- **`DEPENDENCY_TRAIN_AUTOMATIC_GROUPS_ENABLED`**, a new default-off migration gate.

`DEPENDENCY_TRAIN_REPOSITORIES=all` enables the supported registered inventory;
an explicit comma-separated allowlist is still accepted. Repository variables in infra
override organization values, including `false`; source repository variables do not
control this central workflow. No variable is created or changed by this feature.

The cron is 01:00 Europe/Moscow (22:00 UTC on the previous day), with an 08:00
readiness target in the plan. GitHub scheduling and preparation duration do not
provide an 08:00 SLA. Morning can try up to three eligible complete groups and
publish one candidate. Only one dependency train may be open at a time.
Manual integration candidates can coexist with Morning and with each other
when they share no source PRs. The same repository and PR number still overlap
after a rebase. Refresh, preflight and publication read the validated plan
from the bot-owned CLI commit. Unknown candidates still block preparation.
Independent candidates stay open and keep their own checks and merge gates.
For a single bot-owned candidate whose CLI base has changed, Morning can replace
it if the selected group and all source SHAs and bases still match. It closes
the stale PR only after publishing its replacement. For other cases, read the
blocker and per-repository evidence before deciding whether to close the PR.
Manual dispatch defaults to selection-only and needs no enabled schedule variables.
Deploy the compatible private builder and Viewer worker before enabling the private
`enable_dependency_candidate_checks` flag, then validate one complete manual cycle.
Keep both schedule variables off until separately approved. Health audits, distribution
and auto-merge remain independent and are not activated here.

## Pause an exact dependency target

Use **Hold candidates** on the latest verified Internal Check for an open
coordinated CLI candidate. The GitHub App adds `dependency-train:hold` and an
exact-version record to each open source PR after confirming every source SHA
and the operator's write permissions. The temporary CLI PR can then be closed.

Morning and Refresh report the labeled source PR and try the next eligible
group. A single target also pauses linked groups containing that version. A
linked hold applies when all of its exact targets are present together. A label
on a PR without the App's version record is informational only. Remove the
label from the source PRs to allow the update again.

**Merge candidates** and **Merge after failure** read source holds during
preflight and before each source merge. GitHub's manual merge button in source
repositories remains governed by the repository's existing branch rules.
Viewer publishes the merge preflight result for each source and the first
reason the operation stopped, keeping its link to the exact workflow run.

### macOS capacity during Morning

With `MACOS_RUNNER_RETRY_ENABLED=true`, live Morning waits on master can retry a
required GitHub Actions job that never acquired a hosted macOS runner. The App
token is scoped to the source repositories. Morning verifies the cancellation
annotation, empty steps, unassigned runner, current PR and exact head and base.
Only the affected job is retried. The limit of four workflow attempts includes
manual and scheduled retries. The original 40-minute deadline still applies.
A retry never counts as success. The new check must pass on the same SHA.
Dry runs and standalone Refresh do not request retries.

## Source status on the temporary CLI PR

The source table shows CI at selection separately from the last review or merge
check. Preparation and approval read GitHub's review decision for the frozen
head and base. An approved review alone never marks a source ready. A missing
required approval can include a CODEOWNER review even when another account
has already approved.

Use **Preview candidates** to refresh the snapshot after a manual review.
Preview and merge report each source's first blocker and link to the run.
The preview itself stays read-only. A separate reporter can edit only the
marked section of the matching temporary CLI PR using a CLI-scoped token.
A reporting failure cannot authorize or prevent a merge. Every live attempt
checks the entire group again.

## Buttons and slash command on the temporary CLI PR

After a coordinated candidate gets the trusted exact-train verdict, its check offers
**Preview candidates** and **Merge candidates**. These buttons act on the frozen source
PRs, never on the temporary CLI PR. These controls remain available for groups outside automatic merge.

Alternatively, create a new PR comment containing only:

```text
/merge-candidates
```

An optional exact train ID can follow the command. The comment must be unedited,
no more than one hour old, and created after the current verification completed.
Quoted commands, extra prose, bots, obsolete button checks and changed candidate heads
are rejected. The App independently reads the canonical comment/check and current
write permissions for the operator in infra, CLI and every source repository.

Both controls dispatch the same fixed `merge-verified-train.yml` on infra master.
The existing GitHub App writes a short-lived public authorization check binding the
human login/ID, operation, candidate SHA, plan/proof hashes and latest verifier check.
Infra accepts it only from that App's dispatch actor, revalidates the receipt and
current user permissions, then executes all existing group preflights. Preview
receipts cannot authorize writes. Caller-supplied user names or associations are
never merge authority.

Signed webhook deliveries are deduplicated through Temporal, including after
completion. The dispatch activity has one attempt: a lost POST response must not
cause blind redispatch. The observer correlates the exact GitHub run by request ID
and posts public request/result comments with the operator, run link and source merge
states. A partial failure stays partial; an unknown submission or observation timeout
is not success. Audit comments never invoke the slash-command parser.

The App webhook must deliver `check_run.requested_action` and `issue_comment` events.
Deploy the compatible worker before the webhook handler. Reuse the existing default-off
candidate rollout gate; this change configures no App subscription or activation flag.
No private credentials are added to GitHub.

## Separate manual merge after verification

The manual entry point of `merge-verified-train.yml` uses **workflow_dispatch**.
It accepts `candidate_pr`, `dry_run` (default `true`) and `confirm_train_id`.
Start with a preview; then explicitly request a live merge with `dry_run: false` and
the exact train ID shown in the preview. It never enables GitHub auto-merge.

For a live request, the highest risk across the group must be at or below the
effective GitHub Actions variable `DEPENDENCY_TRAIN_MAX_RISK` (`low` when unset).
The variable accepts `low`, `medium`, `high`, or `critical`. The merge job reads it
for the current run. Morning's exact `risk_level` input controls selection for that
preparation run; it does not override the merge ceiling. Preview remains available
for groups above the ceiling.

The workflow accepts only a complete shared-dependency schema 2 group verified by the
latest Internal Check from `diplodoc-app` on the unchanged CLI candidate head.
The check must carry `DEPENDENCY_TRAIN_VERDICT_V1`, binding plan/proof hashes, tooling,
CLI base, every source SHA/base and the private verifier's installed/document evidence.
A generic green, another App, an older successful attempt behind a newer pending or
failed attempt, or an absent/skipped document badge cannot authorize a merge.

**Merge after failure** is a separate manual button for a verified Arcadia document
build failure. The internal verifier must confirm successful CLI preparation, build and
publication, plus a completed check read for the published document PR. Its failed
`ci/build` must be the only unsuccessful required document check. Internal Check stays
red. The App binds the operator's button request to that failed check and exact train.
The same source SHA, baseline, required CI, approval and risk gates apply. The regular
merge button, slash command, direct dispatch and automatic approvals still require a
successful Internal Check.

The preview first obtains a CLI-only read token to verify the canonical group, then
an explicitly read-only token scoped to its sources, CLI, infra and the metapackage.
This is required to query protected cross-repository permission and branch-policy data;
infra's ordinary `GITHUB_TOKEN` cannot read that authorization metadata everywhere.
The live job uses separate read and write tokens. Write scope remains only the source
repositories and CLI; infra/metapackage baseline reads never use that write token.
Candidate package execution remains secretless, and these jobs execute only trusted
infra tooling, not code from candidate archives.

Before any write, and again before each source merge, it verifies the full group:
unchanged source heads/bases, current exact-head CI, required reviews
and GitHub's clean merge gate. The repository's up-to-date branch setting is optional.
CLI and already-updated consumers must retain their frozen master SHAs. If the
metapackage master advances, the train compares the registered `packages/` and
`extensions/` paths, repositories, and gitlink SHAs at the frozen and current
commits. Changes outside those build inputs, such as workflow edits and
`devops/infra` refreshes, do not invalidate the verified group.
Immediately before each merge request, it rereads that source's master SHA, then
calls the normal GitHub merge endpoint with the expected PR head SHA.
Preview and merge both prefer rebase when the repository and branch rules allow it.
A rebased PR must have a linear history rooted at its verified base, and the train
checks every resulting commit's tree against that history. Use squash when rebase
is disabled and the repository and branch rules allow squash.

Cross-repository merges are **not atomic**. `merge-progress.json` records partial
completion even after an error. A rerun verifies actual merged PRs and requires their
masters to remain exactly at those merge commits; changed/reverted group members block
continuation. A source base can still move between the final read and the merge request.
After each merge, the train verifies that the resulting squash commit or rebased
sequence starts at the frozen base and stops further writes on a mismatch. Rebuild
and reverify the group after any drift.

After every source is merged, the workflow dispatches `Update Submodules` on
`diplodoc/master` and waits for that run by ID. After success it closes the temporary
CLI PR, retaining its branch and evidence. If the update fails, the candidate stays
open and the infra summary links to the failed run. Rerun the failed jobs there, then
rerun the failed `finish` job in infra after the update succeeds. That job uses the
same run ID and does not repeat source merges or dispatch another update.
The regular submodule refresh is scheduled for 00:30 Europe/Moscow.

The temporary CLI PR is never merged or released. Keep ordinary source review and
release policies; document verification does not approve a PR.

## Preserving the CLI installation

Intermediate source builds retain scoped canonical runtime overrides and their
existing installation procedure. The exact cohort dependency and its complete
source-lock tree are verified before and after each selected package build.

The final CLI build constructs a scratch candidate lock from the frozen CLI lock and the
canonical archive locks. Unrelated CLI package identities are retained; archive
runtime dependencies get private contexts where needed. No free `npm install`
resolution is used for the CLI. The candidate is checked independently against
both baselines, installed with `npm ci`, and the actual unchanged CLI trees are
checked before and after its build/tests. Source lockfiles and proof digests are
never rewritten. Proof schema 3 distinguishes ordinary source-owned dependencies
from external peers: ordinary trees stay canonical, while an external peer uses
a range-compatible provider from the frozen CLI, including its exact identity
and complete tree. An ambiguous, missing or incompatible provider fails closed.
A new selected opt-in may use an existing CLI root provider, never a new provider.

Schema 3 separately records `builds` receipts for every packed package, including
packages used only to build client assets. Receipts bind source and lock hashes,
archive bytes, direct rebuilt inputs and the exact cohort build dependency.
`packages` covers only archives actually installed in CLI runtime. A components
build receipt is not evidence that components is installed in CLI.

The downstream schema-3 consumer installs the unchanged public candidate lock
with `npm ci` in an isolated CLI package rather than a builder workspace. It
independently derives the graph, verifies actual installed identities and checks
them again before packaging. Deploy that consumer before relying on schema-3
Internal Check; older consumers reject the new evidence. Legacy proof schemas
1 and 2 retain their original validation.

## Legacy optional host peers

An optional peer at the archive root or in a required runtime dependency, missing
from its canonical source lock, may use an existing CLI provider only when its
peer declaration is unchanged from the frozen
CLI baseline. Every original archive context must resolve the same exact provider
identity and dependency tree. New providers, declaration changes and ambiguous
contexts require a separately reviewed baseline update. Ordinary optional and
required dependencies retain their canonical-lock checks.

Such payloads use proof schema 2: `hostPeers` records each package, canonical owner
context and peer name; `cliBaseLockSha256` binds the frozen CLI lock. The publisher independently derives
both from immutable source locks and rejects missing, extra or downgraded evidence.
The build checks the actual installed providers too. Payloads without host peers
retain schema 1. Deploy the downstream schema-2 verifier before merging producer
support; an older consumer rejects schema 2 rather than silently ignoring it.

## Refresh stale Dependabot PRs before Morning

**Refresh Depends** is a separate workflow. The 23:17 Europe/Moscow run requires
`DEPENDENCY_TRAIN_REFRESH_ENABLED=true` and both existing Morning flags. It uses
the same repository scope and automatic risk ceiling as Morning. A manual
`dry_run: true` reports its selection in `dependency-refresh-plan`. Live writes
are available only on `infra/master`.

Refresh chooses one complete dependency and version group with at least one
stale, rebaseable, single-commit source PR. It applies the same source
policy and complete-consumer rules. A native Dependabot PR behind the frozen
master can retry a completed required check failure by rebasing. Every required
applicable check must have finished on the old head with success or failure.
For Node matrix migrations, Refresh reads both workflow revisions and verifies
all three old GitHub Actions jobs. It accepts a missing Build Storybook job
only alongside that migration when its workflow was added after the old base.
Other missing, pending, cancelled and skipped checks block this retry.
For stale PRs, it compares the registered package version with current master,
since that is the destination of the rebase.
Before any write it recomputes the expected Git trees and checks the baseline
and source refs. Only stale PRs receive a server-side GitHub rebase from
`diplodoc-bot`. The new commit must have the expected parent and tree. Conflicts
or changed refs stop the group; further writes also stop on a failed proof.
GitHub may create an unsigned rebased commit, so effective branch rulesets that
require signed commits block the group before any write.

If replaying an eligible source onto the exact current master yields the
identical Git tree, Refresh records it as obsolete and recomputes the group.
It can use an already-updated baseline consumer or proceed to the next eligible
group within the requested scope. The dry run lists these PRs. A live run
rechecks their refs and tree proof before closing them without merging or
deleting branches. Only the final eligible group proceeds to preparation.

Components has one additional retry case. Both corpus builds must fail at the
same ReactCurrentBatchConfig error and stack frames during the failed steps.
All four jobs must match the failed attempt and head. A short-lived App token
with Actions read access to Components is used only for the two logs on
infra master. Unavailable or inconsistent evidence blocks this retry.

For an otherwise eligible stale Dependabot source, Refresh can also use
Testpack's verified baseline mismatch to prepare the group. The finding must
match the exact source, old base, target, metapackage, profile and workflow
attempt. Testpack must have stopped before executing either build. Alternatively,
Refresh can retry a failed trusted comparison if metadata resolution and both
builds succeeded in that exact attempt.

A stale prepared PR has a narrower retry path. Its commit author must match the PR author, including the numeric ID for the App. Required
CI must be green and the metapackage must point to current master. In the
same trusted attempt, metadata, reference, standalone checks and the workspace
build must succeed. Only a failure of the changed package tests in the workspace
with comparison stopped at the complete-build gate allows Refresh to rebase
the existing PR. Other producer failures remain blocked.

In both cases the new head needs fresh green CI and a successful deep
comparison before Morning can build the CLI candidate.

The next Morning independently checks source policy and required checks on the
new heads. Refresh never treats old CI as evidence for the new commits. If the
report says no eligible group, inspect the exclusions in `dependency-refresh-plan`
before concluding that all updates are exhausted. An outdated base, missing
consumer, competing PR, incompatible range or unmet required check can keep an
existing update out of the selection.

### Prepare a group from Morning

Set `DEPENDENCY_TRAIN_MORNING_REFRESH_ENABLED=true` to enable preparation on
scheduled Morning runs. The variable defaults to disabled. A live manual
Morning dispatch on `infra/master`, in automatic cohort mode at `wave: 1`, also
allows preparation. Dry runs only report selection.

Morning prepares one group. It uses the ready discovery group when available,
or selects one group eligible for Refresh under the same scope and risk policy.
On a live manual Morning run, missing-lockfile preparation is included.
Scheduled Morning additionally requires
`DEPENDENCY_TRAIN_PREPARE_MISSING_ENABLED=true` for missing-lockfile preparation.
Apart from independent manual integrations, an open candidate blocks writes unless it is a
bot-owned candidate on an older CLI baseline for the exact group. If Morning
refreshes or replaces source PRs, its workflow receipt binds the previous
source identities and the updated heads. The publisher rechecks the final
group and closes the stale candidate only after publishing its replacement.

Morning keeps the original metapackage SHA and plan ID across metadata-only
commits. Refresh, automatic selection and publication compare every registered
package path, repository and gitlink SHA with the live master using the same
check as Merge candidates. Any changed registration or incomplete tree stops
the run. Rebuild the train on the new baseline after a package change. CLI,
tooling and source head/base SHAs must still match exactly.

The train's GitHub client retries transient GET failures at most twice, with
a total sleep budget of three minutes per request. A 403 needs an explicit
throttling signal. If GitHub asks for a longer wait, retry the failed job
after the limit resets. API writes are never replayed by this retry policy.

Morning waits for CI on the refreshed source SHAs before planning alignment.
It can prepare a source PR for the reviewed `fast-xml-parser` patch when the
same package context in the frozen CLI lock has a newer compatible patch and
its installed child identities are unchanged. The publisher reads the
canonical lockfiles and repeats that comparison. Morning waits again for green
CI on any new source head, then resumes the ordinary build and exact installed
version checks. Both waits use the existing bounded exact-head CI gate. A
failed check, changed source or baseline, or timeout stops preparation. The
separate Refresh schedule is optional. Source merges require an operator
unless the group qualifies for automatic merge.

### Reconcile additional CLI-pinned versions

Set `reconcile: true` on a manual **Refresh Depends** dispatch. Keep
`dry_run: true` to calculate proposals without writes. For a specific group,
supply `reconcile_prs` (one Dependabot PR per source repository) and an exact
`target` such as `algoliasearch@5.60.0`. With both empty the normal priority
order selects one complete automatic group. Existing scheduled Refresh can
also run this step when `DEPENDENCY_TRAIN_RECONCILE_ENABLED=true`; it is off
by default and uses the existing schedule.

The planner reads the seed, current base and CLI lock at their exact SHAs.
It aligns up to five additional package names already in the affected CLI
runtime archives, using exact direct CLI pins or exact, parent-scoped CLI
overrides. Every incoming range to each changed lock entry must admit the
target version. Independent nested providers stay pinned. Changes already in
the original PR, major upgrades, a target with different package metadata,
and changes outside the canonical candidate graph stop preparation. The
artifact records dependency paths, ranges, exact changes and publication
blockers. It does not install or run source package code.

Live Refresh opens a separate source PR with the original diff and the
validated lock entries under `codex/dependency-group-reconcile-*`, using the existing reviewed workflow-tree allowlist
and fresh GitHub evidence. It will not duplicate an open competing dependency
update. A reconciled source replaces its Dependabot seed in Morning's
inventory after exact-head CI succeeds and canonical revalidation passes.
When `DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES` covers the repository and
its reviewed base contains a supported `package-lock.yml` for reconciliation,
Refresh uses the existing `diplodoc-app[bot]` installation to open the PR.
This lets `diplodoc-bot` approve the verified head as a separate reviewer.
The workflow checks the App identity and same-repository reconciliation branch,
then validates the committed lockfile with read-only permissions. Until the
matching template reaches a repository, new reconciliation PRs there use
`diplodoc-bot` and can be verified and reviewed manually.
The original PR is left open. Morning still builds the combined changes and
requires the normal exact-install proof and Internal Check. Merge remains a
separate, explicit action. A group requiring changes to an unselected
canonical source, a deep profile unavailable to the prepared source, or an
unreviewed CI workflow needs a separate review.

### Inspect a blocked group without preparing it

In the Morning workflow, keep `dry_run: true`, select `cohort` mode and set
`proposal_target` to an exact update such as `slugify@1.6.9`. Leave the manual
PR-list inputs empty and choose a risk ceiling that permits the seed. With an
empty target, the dry run uses the selected group or the first incomplete group
already identified by the planner. The proposal is advisory and can inspect a
verified Dependabot diff before its CI is green.

The Summary and the separate `dependency-group-proposal` artifact list current
master locks, reusable PRs, lockfile-only work and exact pins that would need
manifest review. They show CLI and VSC separately. If a consumer is already
ahead, propose the lowest compatible version evidenced by a current lock or a
matching Dependabot diff in the same major. A major mismatch, incompatible
range or out-of-scope update remains a blocker. The report is read-only.
Preparation, publishing and merge still use their existing exact-evidence gates.

### Prepare missing source PRs

If Morning already has a complete eligible group, Refresh leaves it ready for
Morning or refreshes its stale sources. Otherwise Refresh can complete **one**
group seeded by a real Dependabot PR. Before running npm, it checks the pinned
baseline, the declared ranges, and open PRs in every missing repository. It
generates changes for that group only and preserves unrelated lock entries.
When a stale single-commit Dependabot PR has a confirmed merge conflict,
Refresh can use its target to prepare a replacement on current master. The
root lockfile must change. A matching root manifest change may narrow one
existing caret or tilde range to the target within that range, or move an
unregistered exact pin by a patch while keeping it exact. The declaration
must be unchanged on master. Refresh regenerates both files and binds the
replacement commit to the original PR and SHA. Refresh checks the author and
parent of the exact commit. It never writes to the original branch or accepts its
CI as proof. The new bot PR needs its own checks and matching archive integrity.

Lock-only direct updates must still satisfy the current manifest. For a transitive
update, only a single reachable leaf at the root of node_modules can be
rebuilt. Refresh resolves it independently from npm and checks every parent
range. An older parent PR can remain open if its upgrade requires the leaf to
advance and accepts this target. It is not part of the replacement. Nested
copies, new paths, incompatible parents and ambiguous updates remain blocked.

The Refresh artifact lists individual pilot reasons with the affected package
and versions. The no-selection summary counts each PR once, prioritizing
ignored versions and major changes over added or removed lock paths.

An older lock-only Dependabot PR can be superseded by a newer compatible target
in the same major when every other entry it changed already matches master.
Refresh proves this during planning and repeats the proof before publication.
If a consumer already uses a newer stable version in the same major, automatic
Refresh takes the highest installed version across current group consumers as
the minimum target. It can reuse matching PRs and keeps unchanged consumers
at their exact submodule commits. An explicit target stays exact. It may also
select a higher version already locked by the CLI for that dependency.
A separate Dependabot tooling PR can coexist if the tool itself newly requires
a higher version of the dev dependency and its declaration is unchanged.
That independent PR stays open and supplies no candidate evidence.

A replacement bot commit records the original PR number and SHA. Only after
the whole group merges, the merge job rechecks the original lock-only diff,
head and merged version before closing the superseded PR with a comment.
Changed, held, draft or ambiguous originals remain open.

An unchanged manifest can require up to five extra lock entries to advance.
Each must be an existing transitive provider whose old version fails a new
required range along a chain from the target. All incoming ranges must admit
the new provider. New paths, unrelated changes, direct companions and major
upgrades are rejected. Risk and CI are evaluated on the resulting diff.
Normal preparation keeps manifest ranges. For an explicit `target` with one
verified Dependabot PR that updates an unregistered exact pin within one minor
series, Refresh may use that PR to identify the version even when its CI is red.
It prepares new bot PRs on current master, changes incompatible exact pins from
the same minor series to `^target`, and locks the exact target in all affected
packages. Registered pins, incompatible peer ranges and competing open PRs still
block preparation. The original seed supplies no verification evidence.

To run this path through Morning, set `target` (for example `slugify@1.6.9`),
select automatic `cohort` mode and leave `cohort_prs` empty.
With `dry_run: false`, Morning asks
Refresh to prepare that target and waits for required CI and the selected deep
profile on each published SHA. Deep candidates require the reviewed
`dependency-risk-assessment.yml` caller in each target repository before writes.

To inspect a group, manually dispatch **Refresh Depends** with
`dry_run: true` and `prepare_missing: true`. Optionally set `target` to an exact
version such as `esbuild-sass-plugin@3.7.0`. The `dependency-refresh-plan`
artifact includes the candidate lockfiles. A dry run works before the target
repositories have deployed the reviewed candidate workflows.

Live preparation supports the reviewed workflow trees for `ajv`, `algolia-extension`,
`client`, `components`, `liquid`, `mermaid-extension`, `openapi-extension`,
`tabs-extension`, `transform` and `translation`. The existing `diplodoc-app[bot]`
installation creates commits, branches and PRs in the selected original
repositories. Its token needs contents and pull requests write access.
Distribute the updated `package-lock.yml` and `dependency-risk-assessment.yml`
before preparing new groups. The writer validates the complete plan, reviewed
workflow trees, exact App lockfile caller and any required deep caller before
the first write. The older reconciliation-only lockfile caller remains valid
only for reconciliation. The temporary CLI PR still uses `diplodoc-bot`.
Refresh also checks the new base workflow tree before rebasing a prepared PR.
A change under `.github/workflows` requires reviewing and registering that
repository's new tree in `scripts/reviewed-workflow-trees.json`. The Integration
Test diff report previews the exact workflow trees produced by distribution for
already enrolled repositories and proposes additions based on reviewed current
trees. An unregistered current tree requires its own review. Review the
workflow changes, then add the proposed trees alongside the previously approved
ones before merging distribution PRs. For App reconciliation, confirm that the
distribution also copies the exact lockfile workflow template. If a target has
advanced since the preview, recalculate and review its resulting tree before
merging its distribution PR. Remove the previous trees once rollout finishes.
Changes outside this directory do not affect this check.

Candidate CI runs tests and uploads their artifacts with read-only repository
permissions. Privileged report publication skips candidate branches.
A closed prepared PR
is never recreated for the same exact version. Automatic selection keeps a
pending viable group ahead of starting another.

Use `dry_run: false` on `infra/master` to apply the plan once. To allow
scheduled Refresh to prepare missing PRs, set
`DEPENDENCY_TRAIN_PREPARE_MISSING_ENABLED=true` alongside the existing Refresh
and Morning switches. The new switch defaults to disabled. Morning admits
prepared PRs only when its existing checks are green on their exact heads.
Preparation grants no merge approval.

### Align an unchanged consumer with the frozen CLI

Before building, Morning compares unchanged consumer runtime locks with the frozen
CLI. It proposes only non-major upgrades of direct registry dependencies when
every incoming range permits the exact CLI provider, every CLI context agrees,
and the rest of the runtime tree still passes the strict comparison. An engine
change must preserve the consumer's declared Node range. This also covers
published `@diplodoc/*` packages. CLI itself and packages built as candidate
archives cannot be substituted with registry versions.

The `dependency-baseline-alignment` artifact contains the exact lockfile proposals.
From trusted infra master with preparation enabled, Morning can open one lock-only
PR per affected repository as `diplodoc-app[bot]` after validating its reviewed workflows.
It waits for exact-head CI and includes the PRs in the same CLI candidate.
The publisher reconstructs the companion lockfiles from the frozen baseline.
Automatic merge requires an independent `diplodoc-bot` approval on each new
App-authored source head and the repository's required reviews.
Preview, approval and Merge candidates use the same complete list. If the repository
already has a selected source, reconciliation must put the combined change in that
one source PR. An unresolved conflict blocks the group before a merge.
A feature-branch dry run produces the plan and performs no writes.

## Lockfile recovery and manual migrations

Refresh can group parallel release lines of a single transitive package.
Each changed path must advance within its major, agree with other targets on that
line and satisfy every parent range. The highest changed version is the selection
key. The original SHA binds all other paths. Installation verifies the providers
and their trees at every reachable location. A direct lock-only upgrade can add
or remove up to five exclusive registry leaves with unchanged surrounding edges.
Shared, optional, platform-specific and scripted leaves require separate review.

A stale native PR with a failed GitHub Actions lock-maintenance job can supply an
exact transitive leaf target. Refresh builds a replacement on current master and
verifies the registry identity. The replacement needs fresh CI, including its
required deep profile. Transform's e2e and playground projects are reported using
their own workflow results at the source SHA and stay outside root selection.

### Optional manual peer review

Set `DEPENDENCY_TRAIN_PEER_REVIEW_ENABLED=true` on infra to allow one draft after
Refresh exhausts the ordinary groups. The default is off. Require automatic risk
selection, a high or critical ceiling and missing PR preparation. To preview, use
Refresh Depends with `dry_run=true`, `prepare_missing=true` and an optional exact
`target` such as `vitest@5.0.2`. Inspect the plan artifact and job summary.

The reviewed families are Vitest and its adapters, Mermaid and layout-elk,
TypeScript ESLint, Rspack and Stylelint with the Gravity preset. Only Vitest and
TypeScript ESLint can infer an adapter release from its host. The packages must
already be declared. An exact common release or an explicit compatible pair,
a real peer edge, a reviewed workflow tree and a successful npm resolution are
required. Refresh tries up to three installations without lifecycle scripts.
A live run on master may open one draft through the same GitHub App as other
prepared PRs. Both the App-aware lock workflow and the reviewed deep caller
are required. AJV must also have read-only schema verification on candidate
branches before its workflow tree is eligible. The draft produces no train
receipt or automatic approval and leaves the original PRs open. Review full CI
and downstream compatibility before merging a migration.
