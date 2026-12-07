# Testing and verification

## Reproduce local checks

From the repository root with Node.js 20 or newer:

    npm test

Runtime tests use temporary Git repositories and real child commands to exercise state transitions, stale evidence, scope/modes, reservations, interruption recovery and timeouts. Set `TMPDIR` to an owned scratch directory before running fixtures; each fixture removes only its own generated repository after the test. On Windows, fixture subprocesses use native absolute cwd and matching `PWD`. Checkpoint tests exercise four successive rounds without a total ceiling. No package installation, credentials, service connection or inference is needed. The suite includes five real worker-alarm callback tests and static workflow tests. The callback adapter registers and invokes the plugin's actual setup hooks; it is not an inference simulator.

The alarm tests cover absence of pre-checkpoint overhead, tool removal at and after 70 with role/session isolation, new-prompt reset isolation, storage reuse across plugin setup reload, and exact hook registration. Storage reuse is not proof of a real server restart.

The optional checkpoint judge (`tools/checkpoint-judge.mjs`) has its own offline tests: the pure decision table (each mandatory-return path, contradictions, low confidence, malformed answers), mock determinism and request shape, the bounded evidence projection with disclosed omissions, live-transport error handling with an injected fetch (no network), Git/registry evidence collection in a temporary repository, CLI verdict output, and plugin integration for `off`, `shadow` and `enforce` including evidence records, re-judging at the next boundary, reload persistence, evidence writer failure, and rejecting storage reads/writes/removes that must resolve with tools disabled and the normal concise CHECKPOINT. Regression tests reproduce ordinary narration plus in-scope progress with unknown lifecycle status, and prevent cached continuation after a persistence failure; unknown counts pause early without claiming request 70. Every test runs with the mock engine and `mode: 'off'` unless it explicitly exercises a judge mode; nothing needs a key or a network call. Shadow and enforce assertions cover what the plugin does to the request, not whether the judge's answers are semantically right.

Static tests check JSON parsing, role frontmatter and ordered delegation permissions, architect shell/edit restrictions, tehnician question denial and direct-edit envelope, worker backstop and Git restrictions, consistent portable bootstrap paths, required seed schema fields, local Markdown links and privacy patterns. Ticket-plan tests check that both roles and bootstrap preserve the pre-dispatch return/approval boundary, acceptance/module coverage, coupled-work exception and sequential execution, and that documentation admits the semantic limit of registration. These are textual contract checks, not a semantic planner or model-obedience test. They are regression guards, not a full YAML parser, complete OpenCode schema validator or security proof.

## Helper maintenance regressions

Run the real-CLI regression slices independently from the repository root:

    node --test --test-name-pattern='WF-01:' tests/runtime.test.mjs
    node --test --test-name-pattern='WF-02:' tests/runtime.test.mjs
    node --test --test-name-pattern='WF-03:' tests/runtime.test.mjs

- WF-01 covers a single leading-space filename and the distinct spaced/unspaced pair. Mutating a
  leading-space file must invalidate evidence, and its unspaced alias must not grant scope.
- WF-02 rejects missing/null/nonstring ticket and check IDs before durable state changes, then proves
  valid string IDs still register and execute their checks.
- WF-03 exercises paused-only additive amendment, durable previous/added files and snapshot history,
  malformed JSON/lists/paths, duplicate-only scope, active reservations, tracked/committed/untracked
  out-of-scope changes, and byte-immutable refusal. Scope-only and repeated amendments must invalidate
  all earlier tehnician evidence; worker evidence cannot replace refreshed tehnician checks.

These are isolated Git/CLI fixtures, not live product runs or session-liveness/release validation.
After targeted checks, run the full `npm test`; do not substitute a filtered pass for suite acceptance.

## Compatibility inspection

The source setup was inspected with the real OpenCode v2.3.0 CLI without model calls. The original publication used a 300-step emergency cap; the current release replaces it with repeatable 70-step review rounds. The inspected workflow had architect, an execution lead and worker, alongside title/summary/compaction helpers; this historical inspection predates the current role contract. Loaded prompt bodies and permission order were inspected; the worker initially had steps 70. Subsequent real inference exposed its conflicting mandatory summary; native steps is now intentionally unset. The local.worker-alarm plugin was independently observed active through /api/plugin after plugin list reconciliation.

The exported configuration and agent frontmatter are additionally validated during publication against the installed server's OpenAPI Config.InfoEncoded and Config.AgentEncoded schemas. The CLI preferences retain the inspected live cli.json content. The hosted JSON-schema URLs rejected automated retrieval with HTTP 403; this is not presented as a hosted-schema validation pass. Publication checks do not install packages or expose credentials.

The export normalizes bootstrap paths to a portable home-relative convention, omits the private shell pin and makes external integrations opt-in. Those changes receive static/path checks. Runtime fixes are backed up and installed into the live configuration only after isolated validation; private config and provider credentials are never published.

## Authorized Windows inference trial

An isolated OpenCode v2.3.0 config was exercised with architect, the then-current execution lead and DeepSeek worker; this predates the current role contract.
The disposable Rust/egui calculator completed bootstrap, implementation, independent fmt/test/build
checks and local integration. All 19 arithmetic/UI-state tests passed; the executable opened.
Interactive GUI clicks were not verified. Production settings were not shortened for this trial.

The original native step cap forced long summaries. Removing it exposed literal DSML at the tool-free
boundary in a minimal probe. Adding a request-local control message after tool results produced a
concise CHECKPOINT; a real execution-lead/worker probe then continued the same child through several rounds.
A stricter probe independently verified three automatic four-request boundaries in the same worker
session, all ten individual shell outputs in order, at most three English bullets per checkpoint,
and no DSML or native maximum-step summaries. The four-request threshold was isolated test-only.
These observations are specific to the tested runtime/provider, not an obedience guarantee.

## Not verified by these checks

- Other provider/model combinations or guaranteed prompt obedience.
- Runtime process cancellation, a real server-restart persistence cycle or every permission spelling.
- Cross-platform shell execution, dependency integration or human product acceptance.

After installation, use the read-only inspection steps in [setup](setup.md). Run a model-based trial only with authorization for the provider costs and project side effects. Keep private outputs outside commits and distinguish built, tested, runtime-verified, integrated and published states.

The canonical role-contract tests are static and offline CLI regressions, not evidence of a new
model run or an installed cutover. They exercise the exact actor set, unmodified actor provenance,
invalid-actor byte-immutable refusal, canonical report seed and checkpoint supervisor message.
The prior inference observations above do not establish current-role live acceptance.
