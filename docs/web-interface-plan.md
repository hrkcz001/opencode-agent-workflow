# Web interface plan

Status: design only. No UI, listener, dependency installation or product execution is authorised by this document.

## Decision

Build a local browser application backed by a small native workflow adapter. Keep OpenCode, Git, worktrees, checks and credentials on the host. Use the existing HTTP API for sessions rather than automating the TUI. The official network client is `@opencode/client`; the distinct `@opencode/sdk` hosts OpenCode in-process with an in-memory router and no HTTP listener.[5][2]

Start with the network client or a narrowly generated client from the installed OpenAPI. Reuse the existing OpenCode service, not a second embedded server with competing ownership. Pin and contract-test the adapter against the installed runtime before upgrading. The inspected local runtime was OpenCode v2.4.3; its OpenAPI describes this surface as experimental. The online API reference is a supporting reference, not a substitute for that version-matched schema.[1]

Suggested stack: TypeScript, React and Vite for the frontend; a small Node host adapter; schema-validated JSON between them. These are proposed engineering choices, not installed dependencies. Keep a framework-independent workflow model and transport layer so a desktop wrapper remains possible later.

## Architecture

    Browser UI
      -> authenticated same-origin native adapter
           -> OpenCode HTTP API
           -> existing workflow/worktree helpers through explicit argv
           -> Git read-only inspection
           -> private command journal and event cursors

The adapter is the only workflow mutation entrypoint for the UI. It must not become a generic shell endpoint. Resolve project roots against an explicit local project registry; reject arbitrary filesystem roots, traversal and shell fragments. Run helper commands with `shell: false`, explicit native cwd and matching native PWD on Windows. Preserve the helper's own repository lock and scope/evidence checks.

Do not expose the runtime database to the browser, mutate the ledger directly or scrape private service-password files. Obtain runtime connectivity through a supported local pairing/authentication mechanism selected during implementation. An unavailable or incompatible auth route is a setup blocker, not permission to publish the service unauthenticated.

## Minimum useful screens

1. Project overview: exact checkout path, branch/HEAD, dirty state, runtime version, loaded integration state and connectivity freshness.
2. Run tree: architect -> tehnician -> worker using actual parent IDs; current active owner; queued, executing, waiting-for-input, interrupted and completed states separately.
3. Ticket board: dependencies, worktree, reserved files/resources, lifecycle state, explicit blocker and links to evidence. A blocked or verified ticket may still reserve files.
4. Review panel: scoped diff, check command/exit, artifact revision, evidence freshness and target integration SHA. Distinguish implemented, independently tested, runtime-verified, integrated and published; no synthetic completion percentage.
5. Attention inbox: permission requests, provider/forms, checkpoint returns and product questions. Ordinary checkpoint notifications must not masquerade as questions for the user.

A compact three-pane layout is sufficient: projects/runs on the left, ticket or transcript in the centre, evidence and actions on the right. Keep transcripts collapsed behind outcomes and blockers rather than making an unfiltered log viewer the main product.

## Runtime contract verified locally

These observations came from `opencode api GET /openapi.json` against the installed v2.4.3 runtime, not an inference run:

- `POST /api/session/{sessionID}/prompt` requires text, queues the message and starts the agent unless `resume` is false. Its acknowledgement is not completion. A supplied message ID is idempotent within its documented scope; reuse across session/kind conflicts.
- Completion is observable through the experimental wait route or `session.execution.*` events, then the session message API.
- `GET /api/event` is explicitly volatile. Slow consumers can overflow; disconnected events are missed.
- `GET /api/experimental/session/{sessionID}/log` supports an exclusive aggregate sequence cursor and `follow=true` for durable replay followed by live events. This is an experimental contract and needs compatibility tests.
- `GET /api/session/active` describes execution in the queried server process. Absence there is not global proof that an owner hosted elsewhere has stopped.
- Dedicated form-reply and permission-reply endpoints exist. Permission decisions and provider-selection forms are different interactions; model them separately.
- Location is explicit. The tested CLI method/path requests required an encoded `location[directory]` query to select the repository reliably; verify the returned `location.directory`, not only the request's cwd.

The official API documentation is available separately.[1] Use the captured installed schema to generate executable contract tests; never silently infer a v1 route or an SDK method name from a similarly named example.

## Command and event reliability

Use a client-generated operation ID for every UI mutation. The adapter keeps a private command journal with explicit states: received, validated, dispatched, acknowledged, observed-complete or uncertain. Runtime message idempotency does not automatically cover helper commands, merges or permission replies.

On reconnect:

1. Mark previously displayed activity stale, not idle or complete.
2. Reload project, ticket, session, pending-input and exact target-ref snapshots.
3. Replay each supported session log after its last stored sequence, deduplicating by session and sequence.
4. Reopen live consumption; persist cursors only after applying an event.
5. Reconcile journal entries with actual runtime/ledger/Git state. Do not resend an uncertain non-idempotent action automatically.

If durable replay is unsupported or fails, fall back to snapshot resynchronisation and visibly mark an event-history gap. Never claim a complete timeline from the volatile stream. The UI must remain correct after a duplicate event, lost connection, adapter restart or a parent becoming idle while a worker remains busy.

## Actions and authority

First ship read-only inspection. Add actions only after their target identity and completion checks are implemented:

- Start/resume an authorised run with the complete authoritative brief and exact project contract revision.
- Reply to a form or permission request addressed by its actual session/request ID.
- Continue/redirect the same checkpoint owner, rather than spawning a competing worker.
- Pause/interrupt a specifically identified session; a stop-chain action enumerates all actual descendants and verifies that none remain busy. Report uncertainty when the runtime cannot establish it.
- Review ticket evidence and request corrections. Internal architect plan approval stays internal; user attention is reserved for product intent, authority, account or budget choices.
- Amend a paused ticket through the helper's tested additive command, recording the reason and requiring fresh verification after changes.

Do not offer a working reservation-release button in the first version. Current helpers do not have a safe release operation. A future release protocol needs owner-to-runtime-process identity plus a fail-closed liveness/lease contract enforced at claim and execution time; it cannot be retroactively established for old tickets from a process-local empty active map. Preserve old reservations and evidence until a separately reviewed recovery mechanism exists. Never simulate release with fake integration.

## Handoff integrity

Display the exact approved brief revision, byte length and digest alongside dispatched text. Treat this as provenance, not semantic validation. Reject known truncation sentinels in dispatch artifacts; render a shortened preview separately from the full immutable payload. Compare every required source, checker, mirror and generated-but-required artifact with the ticket allowlist before execution. Never relax a check to compensate for omitted scope.

Keep the authoritative brief and preview separate. A successful HTTP acknowledgement proves delivery/queueing, not that the correct owner consumed the brief or completed acceptance.

## Security and local deployment

Bind the adapter to loopback by default and serve frontend/API from one origin. Require authenticated mutation requests, strict Origin validation, CSRF protection where cookie authentication applies and a restrictive content policy. Do not enable wildcard credentialed CORS. Keep provider and service secrets server-side; do not place them in localStorage, URLs, frontend bundles, transcripts or exported diagnostics.

Sanitise rendered Markdown and untrusted tool output; never render raw HTML or execute tool markup. Cap event queues and file previews, redact private output, and require explicit scope for evidence export. A loopback listener alone is not an authentication boundary.

Remote access is a later deployment mode requiring explicit authentication, TLS and project access control. Do not expose the local development port to the network as a shortcut.

## Where WebAssembly fits

Do not port the workflow engine into browser WASM for the first version. WebAssembly modules remain inside their host's sandbox and use host APIs for capabilities; they do not gain native subprocess, Git worktree or unrestricted host-filesystem access merely by being compiled to WASM.[6] Browser filesystem integration also has secure-context and compatibility constraints.[4] Therefore WASM would not remove the native adapter that this workflow needs.

A useful later WASM boundary is a pure, measured CPU-heavy operation over data already authorised for display: a large diff parser, syntax analysis or dependency-graph computation. Run it in a Web Worker, expose a small versioned data interface and retain a JavaScript fallback. The WebAssembly JavaScript API supplies module loading and instantiation facilities.[3]

Only add this after profiling representative large runs. Compare latency, transfer overhead, bundle size and memory against the JavaScript implementation; do not assume a speedup. No WASM benchmark or prototype was performed for this plan.

An offline imported-run viewer could use browser storage and optional WASM independently, but it would be a viewer, not a replacement for the native executor.

## Delivery stages and acceptance

### Stage 1: Read-only vertical slice

Deliver one real project from native adapter to browser: exact project identity, session tree, ticket reservations, scoped diff and check evidence. Require a real installed-runtime read plus a browser render; deterministic fixtures alone do not establish the live path. No agent execution or ledger writes.

### Stage 2: Reconnect and recovery

Add persistent cursors, snapshot resynchronisation and uncertain-operation handling. Exercise dropped streams, duplicate events, server/adapter restarts, stale evidence, unsupported replay and idle-parent/busy-child cases. The UI must never turn a disconnect into a success badge.

### Stage 3: Controlled execution

Add one bounded start/continue path, pending forms/permissions and explicit stop targets. Test duplicate clicks/retries, full brief delivery, exact request IDs and post-action read-back. Complete one authorised architect -> tehnician -> worker fixture with independent checks and no extra human engineering approval. Keep real provider usage separately authorised and counted.

### Stage 4: Review and delivery controls

Add scope amendment and verified integration visibility. Test mismatched HEAD, out-of-scope mirror files, whitespace filenames, stale evidence and blocked reservations. Mutation refusal must preserve ledger state and user work. Release remains unavailable until its separate ownership contract passes review and adversarial fixtures.

### Stage 5: Optional acceleration and packaging

Profile first, then decide whether any pure operation merits WASM. If a desktop wrapper or reusable installed utility is later approved, distribute through the existing release/Scoop convention and clean only owned regenerable build outputs after verification. Neither packaging nor a new UI implementation is part of the current maintenance work.

## Non-goals

No browser-hosted shell, custom Git implementation, replacement model-provider stack, automatic approval of product decisions, experimental checkpoint-judge deployment, pretend acceptance from green mocks, direct SQLite/ledger writes, or migration of unfinished BI-KOM work.

## Sources

[1] https://opencode.ai/docs/server — OpenCode API
[2] https://opencode.ai/docs/build/sdk — OpenCode SDK
[3] https://developer.mozilla.org/en-US/docs/WebAssembly/JavaScript_interface — WebAssembly JavaScript API
[4] https://developer.mozilla.org/en-US/docs/Web/API/File_System_API — File System API
[5] https://opencode.ai/docs/build/client — OpenCode network client
[6] https://webassembly.org/docs/security — WebAssembly security model

## Narrow user-authorized requirements addition

The web UI must let the user independently assign models to `architect`, `tehnician` and `worker`.
Treat saving those assignments as a separate authenticated settings mutation, not a generic read-only
API and not agent start/resume. Preserve every other configuration field, validate the exact target
and model choices, and read back the saved assignments. Stage 1 remains read-only except for this
explicitly authorized settings operation; no other mutations or later execution stages are unlocked.

Plan delivery through the established Scoop bucket, `https://github.com/hrkcz001/scoop_bucket`, using
the effective `environment-hub` guidance. Reload that skill and its concept/Scoop references before
major edits or handoffs; load packaging guidance when actual packaging is assigned. Keep the utility
standalone: this does not add a hub dependency, choose new hosting or authorize a migration. Package
build, release, bucket changes and installation are separate delivery work, not this maintenance task.
