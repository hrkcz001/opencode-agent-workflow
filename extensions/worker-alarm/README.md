# Worker checkpoint

Dependency-free OpenCode V2 Promise plugin, retaining the `local.worker-alarm` ID for compatibility.

Every 70 worker primary request preparations, tools are removed for that round so the worker yields
to tehnician. Do not set native `steps` on worker: OpenCode injects a mandatory full summary at that
boundary, conflicting with concise review. The plugin is the sole round boundary. There is NO total
ticket step ceiling. Tehnician can continue the same child through any number of reviewed rounds.
A request-local control message after tool results clarifies that unavailable tools must not be
printed as XML/DSML; it is not persisted as user input.

A checkpoint is CHECKPOINT plus at most three short bullets: progress, repeated failure, next action.
Reuse existing evidence links. No full report, new file, special commit or extra acceptance run just
for a checkpoint. Tehnician inspects the incremental diff and evidence; continue if productive, redirect
if the same approach repeats the same failure without a new hypothesis. Full reports are only for
completion or an actual blocker. No warning messages are injected before the boundary.

Only worker context hooks count; title, compaction and auxiliary generation do not. A new prompt resets
that session's round. Counts survive plugin reload when ctx.storage is supplied; tests model storage
reuse, not a real restart. Failed preparations can count, retries reusing a preparation may not.
These are model-step preparations, NOT tool-call counts, wall time or semantic progress measurements.

Storage get/set/remove failures never escape the hooks. Any counter, judge, collection or evidence
persistence error pauses via the same concise CHECKPOINT and revokes cached continuation for that
session. A count lost to a storage error cannot prove request 70: fail closed immediately (possibly
before 70), labelled count unavailable rather than pretending the boundary was reached. Normal
error-free pre-boundary requests and off-mode boundaries are unchanged. A failed prompt reset keeps
the session paused until a later prompt successfully removes both keys. Durable invalidation is
best effort only when storage itself rejects writes; an unavailable store cannot guarantee recovery
across a process restart. Restore storage and successfully reset the round before resuming.

The plugin does not launch tehnician itself: the normal child-idle notification and parent prompt
protocol drive review/continuation. It does not kill processes or cancel background tasks. The plugin
is not an OS sandbox or a guarantee of model obedience. Architect/tehnician have no step cap here.

## Optional checkpoint judge

The core checkpoint plugin works without this module installed. In default off mode it never
imports tools/checkpoint-judge.mjs and needs no JEV service, account, credentials or network access.
The optional module is loaded lazily only at a boundary in shadow/enforce mode. Installing the
core plugin is not permission to enable either mode; leave WORKER_JUDGE_MODE unset or off.

`tools/checkpoint-judge.mjs` can answer four typed yes/no questions about observed evidence and let
the boundary choose continue or return. It never widens scope, commits, merges or accepts work; its
output is routing advice plus a mandatory-return table in code.

Modes, selected by `options.judge.mode`, then `WORKER_JUDGE_MODE`, defaulting to `off`:

- `off`: current behaviour. Every 70-step boundary returns to tehnician. No judge call, no evidence.
- `shadow`: the judge runs and writes its recommendation and inputs to the runtime registry, but the
  decision is NOT applied; the request is still stripped exactly as in `off`. Start here.
- `enforce`: a boundary continues without returning only on a confident `continue` verdict. Every other
  outcome, including any judge error, contradiction, low confidence and missing evidence, still returns
  to tehnician. Enforce is opt-in; set it only after reading shadow records.

With the built-in collector, shadow records will mostly read `missing_evidence`: ordinary narration
cannot establish lifecycle status, so the recommendation is return even when Git changes and check
exits prove activity. Calibrating an automatic continue therefore needs an injected collector or CLI
summary that supplies explicit, evidence-backed lifecycle booleans. The default collector does not
invent a runtime status API to fill that gap.

The judge asks four Noul questions in one request (`stuck`, `outOfScope`, `blockingQuestion`,
`progress`). Thresholds are uncalibrated placeholders: a yes needs a probability >= 0.9, a no <= 0.1,
and anything in between is the low-confidence return path.

Judged:

- files changed since the previous boundary, by content fingerprint, and whether each is an exact
  declared ticket file from the runtime registry;
- executed runtime evidence records (`run ID CHECK`) with exit codes, and the maximum count of identical
  non-zero argv/exit failures within the interval (not necessarily consecutive);
- the ticket's registry state: review/verified/integrated requires return for completion;
  blocked/interrupted requires return for a blocker. `running` means claimed, not a current
  attestation that no blocker, question or completion exists;
- conservative English blocker, completion and question regexes over assistant text visible in the
  current prepared context. Matches only escalate toward return; nonmatches remain `null` (unknown),
  never `false`. Any nonempty narration, including 'Continuing implementation.', is not lifecycle evidence.

Not judged, and therefore never treated as evidence of progress: the worker's own claims of success,
whether a command was reasonable, semantic quality of the diff, wall time, cost, token usage, whether
the ticket is actually done, or whether an out-of-scope file was justified. Unavailable collection
(no unique claimed registry ticket or unreadable worktree) returns to tehnician. Missing lifecycle
information stays unknown even when Git changes and successful checks prove activity. The current
collector has no trusted structured current signal covering all three lifecycle flags, so it does
not set `statusKnown` and cannot automatically continue in enforce mode. No runtime status API is
assumed or invented. A caller-supplied CLI summary or injected collector is a trusted adapter boundary:
it may supply `statusKnown: true` only with explicit boolean complete/blocker/question evidence, not
heuristic absence in prose. Synthetic healthy summaries exercise routing in tests; they do not
prove that the default collector can obtain such an attestation.

Evidence per boundary is one JSON file under `workflow-runtime/checkpoints/` in the Git common
directory: mode, decision, reason, boolean `applied`, error code, numeric answers, thresholds, and a
bounded projection of the inputs (at most 48 file and 48 command entries, with omitted counts).
Paths are replaced by SHA-256 digests; raw paths, argv, command output, worker prose and credentials are
never written. Records are created with a temporary file and an atomic rename. Projection is structural,
not a silently truncated text summary: retain the first 48 file entries and last 48 command entries,
all hazard/progress aggregates and flags; discard all free-form notes with their original character
count recorded as `omitted.noteChars`. Scope violations are counted across the whole ticket diff,
including outside-scope changes unchanged since the previous boundary. Digests permit equality checks,
not semantic code review. Evidence file size is bounded; record count grows with reviewed rounds.

Transport uses one typed POST to `<baseURL>/v1/systemone`. `baseURL` defaults to the public API and is
configurable; the model defaults to `jev-latest`; the key is read at request time from the environment
variable named by `apiKeyVar` (default `TYPESAFE_API_KEY`), never from this repository or a config
file, and it is never logged or written to evidence. A live error is returned as an explicit error and
the boundary returns to tehnician; there is no silent fallback to the mock engine.

The default `mock` engine is deterministic and offline: it derives answers from the projected summary
with the same request shape as the live transport, which makes tests and local dry runs key-free.

Cost per boundary: the projected state is at most about 16k characters (~4k tokens) for a fully
saturated boundary and usually far less; four questions add instructions. At the quoted
42 USD per billion billed input tokens, 2,000-5,000 billed tokens cost 0.000084-0.00021 USD;
20,000 billed tokens cost 0.00084 USD. These are estimates, not measured live usage: tokenization,
question accounting and provider billing can differ. Output is free at the quoted price.

Enable shadow mode for a configuration root by either adding `options.judge.mode = "shadow"` where the
plugin is instantiated, or exporting `WORKER_JUDGE_MODE=shadow` for the OpenCode server process; set
`WORKER_JUDGE_ENGINE=live` and `TYPESAFE_API_KEY` only when you intend real requests. Then inspect the
newest files under `workflow-runtime/checkpoints/` and compare the recorded recommendation with what
tehnician would have done. Switch to `enforce` only for rounds where those records agreed.

Command-line dry run from the repository root:

    node tools/checkpoint-judge.mjs --summary SUMMARY.json --mode shadow --json

The CLI reads a summary file you supply, uses the same bounded projection, and prints the verdict. It
does not collect evidence itself and never writes into a repository.

Run from repository root:

    node --test extensions/worker-alarm/plugin.test.mjs tests/checkpoint.test.mjs tests/checkpoint-judge.test.mjs tests/checkpoint-judge-transport.test.mjs tests/checkpoint-judge-plugin.test.mjs

Callback tests cover yield/reset, persistence, isolation and repeated rounds beyond 210 steps. Judge
tests cover the pure decision table, mock determinism, bounded projection, transport errors, shadow and
enforce behaviour and the evidence shape. No inference is used. See ../../docs/testing.md for
verification boundaries.

V2 loading requires the package directory with package.json exports, not a direct index.mjs path.
Confirm active registration via `opencode api GET /api/plugin` after reload reconciliation.

References:
https://github.com/anomalyco/opencode/blob/dev/packages/plugin/src/promise/session.ts
https://opencode.ai/docs/agents/
https://docs.typesafe.ai/primitives/noul.md
