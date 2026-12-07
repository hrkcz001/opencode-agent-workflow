# Local workflow runtime

Create ticket worktrees through the installed path-checking helper before registering a spec:

    node /absolute/config/tools/worktree.mjs --repo /absolute/project create --path /absolute/worktree --branch ticket-branch --base BASE_SHA

On Windows it converts MSYS drive paths to native paths and verifies the actual Git root and common
directory. Existing paths are refused; verification failures preserve the created tree for inspection.
For launching OpenCode itself from Windows Bash, use a native drive-rooted PWD as well as cwd.
A native cwd alone can still inherit `/c/...` through PWD and fail before creating a session.
Launch via a subprocess with an explicit native cwd and env PWD set to that same forward-slash path;
verify the command exit code directly rather than the last command in a logging pipeline.

The registry helper below requires Node 20+ with no dependencies. It has no daemon, model calls,
package install, automatic dispatch or Git mutation; the separate worktree helper above creates branches/worktrees. All commands return JSON. Use an absolute script path and explicit repository:

    node /absolute/config/tools/workflow.mjs --repo /absolute/project help

State and evidence live under `git rev-parse --git-common-dir` in `workflow-runtime/`, shared across
linked worktrees but never committed. Do not delete the repository's Git directory while work is
pending. Logs may contain application secrets: they are private, not automatically redacted.

## Ticket specification

After Architect approves the compact ticket plan, tehnician creates the assigned worktree and writes
an approved JSON spec outside the product worktree, then calls `add SPEC.json`. Registration validates
execution metadata, not semantic decomposition or plan approval. Required fields:

    {
      "id": "T1",
      "workdir": "/absolute/assigned-worktree",
      "base": "exact-full-HEAD-SHA",
      "files": ["src/module.js"],
      "dependsOn": [],
      "resources": ["test-db"],
      "checks": [{"id": "test", "command": ["node", "--test"], "timeoutMs": 600000}]
    }

Ticket and check IDs must be explicit JSON strings matching the helper's ID syntax; missing, null,
numeric, array and object IDs are refused before registration changes durable state.
Paths and SHA above are explanatory placeholders, not runnable facts. Register prerequisites first;
this prevents cycles. Verified prerequisites are frozen while dependents run; do not reopen or edit
them under an active dependent. The helper checks recorded states, not semantic dependency freshness. Exact relative files only; no globs. Dependencies must be verified/integrated
before claim. Record dependent worktree BASE from the reviewed prerequisite commit. The helper does
not create worktrees or infer how several dependency commits should be combined.

Check commands are argv arrays, not implicit shell strings. For shell syntax explicitly name the
host shell and its flags. On Windows use `node` plus an npm CLI path or an explicit shell for .cmd
wrappers. Default timeout is 10 minutes; maximum configurable timeout is one hour. A timeout stops
the direct process, not guaranteed descendants; do not use this runner for background servers.
Use project-approved prepare-worktree/smoke scripts where needed, not arbitrary generated installers.

## Lifecycle

- `add SPEC.json`: validate a clean same-repository worktree and exact base, register ready ticket.
- `ready`: list candidates and blocking dependencies/files/resources. This is NOT a disjoint batch:
  claim sequentially so later candidates see reservations. File conflicts are conservative across
  this repository's tickets; resources are explicit project-wide exclusive names.
- `claim ID --session CHILD`: reserve worktree/files/resources before dispatch.
- `review ID`: completed worker round enters final review, not automatic success.
- `run ID CHECK --by tehnician`: independently execute an approved check and retain stdout/stderr,
  exit, argv, cwd and before/after fingerprints. `--by worker` is available but cannot satisfy review.
  Failed checks preserve evidence and return a nonzero exit. Check output is streamed to disk.
- `verify ID`: reject scope violations and missing/failed/stale evidence, then mark verified.
- Stage/commit reviewed code yourself. `integrate ID --target REF` records integration only if that
  exact target is the committed verified content. It does not merge or push. A combined merge result
  requires its own integration ticket/checks in its worktree; an ancestor's tests are not sufficient.
- `status`: all durable ticket data and storage location.
- `reconcile`: inspect current worktrees, dirty state and verification freshness. Read-only report;
  does not query OpenCode, claim session death, release reservations or launch anything.
- `interrupt ID --reason TEXT` / `block ID --reason TEXT`: retain work and reservations.
- `amend ID --files-from JSON_ARRAY_FILE --reason TEXT`: add exact relative paths to a blocked or
  interrupted ticket's allowlist. Existing paths are retained and duplicates deduplicated; at least
  one new path is required. Refuse malformed lists, unsafe paths, reservation conflicts and current
  changes outside the proposed allowlist without rewriting durable state. Record previous/added
  files, reason and current snapshot in history. Keep the ticket paused and its owner unchanged.
- `resume ID --session CHILD --reason TEXT`: after inspecting child liveness/diff, continue the same
  task with a recorded reason. Dirty partial work is preserved. Evidence is revalidated at review.

For an approved scope extension, pause the existing owner, write the additional paths as a JSON array
outside the product worktree, then call `amend`. Inspect the result, resume the same owner, enter review
and rerun every registered check as tehnician before verification. Amendment clears stale verification;
old evidence is retained for diagnosis but cannot satisfy the amended scope, even when no bytes or
HEAD changed. Amendments do not remove paths, release reservations or change pause/resume transitions.

Every 70 worker model steps, pause for a lightweight tehnician review. Keep the ticket running; this
is not a lifecycle transition and needs no ledger entry, new document, commit, full report or extra
acceptance run. Worker gives at most three bullets, tehnician inspects incremental progress and sends
one short continue/redirect message to the same child. Repeat as needed without a total step ceiling.
The checkpoint plugin is the sole round boundary. Leave native worker `steps` unset: its mandatory
full-summary instruction conflicts with the lightweight checkpoint protocol. The optional checkpoint
judge in `tools/checkpoint-judge.mjs` defaults to `off`; in `shadow` it records a recommendation under
`workflow-runtime/checkpoints/` without changing the request, and only `enforce` may continue without a
review, and then only on a confident verdict backed by observed files and check exits. Every error,
contradiction, low-confidence answer or missing evidence still returns to tehnician.

## Evidence validity and recovery

Fingerprint covers tracked and nonignored untracked file bytes, paths and modes, plus HEAD. NUL-delimited
Git filename records preserve whitespace exactly: ` source.txt` and `source.txt` are distinct for both
fingerprints and scope checks. Scalar Git output still receives normal whitespace normalization. Ignored
build outputs/environment are not fingerprinted: evidence does not prove reproducibility against a
changed SDK, external database or service. Record those separately in project acceptance. Symlinks,
submodules and an unmerged index fail closed in this first version. Checks modifying source cannot
pass verification until rerun on stable source. Git status/snapshots are not an OS filesystem freeze.

A per-repository lock serializes commands, including checks. Worker implementations may run in
parallel, but evidence commands serialize; this deliberately avoids concurrent ledger writes. If the
runner is killed, inspect `lock/owner.json` and confirm the process/children stopped before removing
ONLY that lock directory. Stale locks are never auto-broken. State writes use atomic rename, not a
transaction with Git. Malformed state errors rather than resetting. Inspect retained evidence after
an interrupted check; never infer success from a missing result.

No `release` command is supported. Blocked, interrupted and verified tickets retain reservations;
never record a fake integration merely to unlock files or hand-edit the ledger. An empty
`/api/session/active` map describes only the queried server process, not all possible owners, and is
not sufficient proof that a recorded owner has stopped. Safe release needs a separate owner/process
and fail-closed liveness design; until then, retain the reservations and report the blocker.

No automatic deletion, reset, force removal, push or restart. A dirty interrupted tree is retained
in place. Resume after review or leave blocked with path/reason; cleanup follows the existing clean,
owned, integrated-only policy. Role labels are cooperative metadata, not authentication. This helper
is a local coordination tool, not a sandbox or tamper-proof audit system.

## Borrowed mechanisms

The implementation is original; these designs informed the small subset selected:
- Durable work/session/worktree mapping: https://github.com/code-yeongyu/oh-my-openagent/blob/dev/packages/boulder-state/AGENTS.md
- Explicit claims/resources and reconciliation: https://github.com/openai/symphony/blob/main/SPEC.md
- Evidence before task closure: https://github.com/code-yeongyu/oh-my-opencode/blob/dev/docs/guide/orchestration.md
- Project startup scripts and progress recovery: https://www.anthropic.com/research/effective-harnesses-for-long-running-agents

## Current actor and evidence contract

`run ID CHECK --by worker|tehnician` accepts exactly those case-sensitive actor values and stores
the supplied value unchanged. There are no actor aliases. Worker checks are useful evidence but
cannot satisfy independent verification. Existing records under other identities are retained,
not relabelled or trusted. Status and failed verification do not rewrite stored evidence.

For each registered check, verification uses the latest `tehnician` entry at or after `evidenceStart`
(default zero). A later failed, tree-mutating or stale entry cannot borrow an earlier passing entry.
Every additive amendment moves `evidenceStart` to the current evidence length, even when the tree
is unchanged; rerun every check after every amendment. Scope, base ancestry, review state and exact
snapshot checks still apply. No ledger/session migration or reservation recovery is provided.
