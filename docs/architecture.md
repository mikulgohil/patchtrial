# From a proposal to a decision

The CLI owns mutations. The browser and MCP adapter read static evidence. No model, HTTP handler or imported profile can approve a patch.

```mermaid
flowchart TD
  C[Validated contract] --> Q[(SQLite queue and events)]
  Q --> P[0.5B patch]
  Q --> R[1.5B independent rewrite]
  P --> V[QuickJS examples and probes]
  R --> V
  V -->|both fail| F[One 1.5B repair with one failure]
  F --> G[Check repair]
  V -->|qualified| L[Seal selection]
  G -->|qualified| L
  G -->|failed| B[Blocked]
  L --> A[Held-back audit]
  A -->|failed| B
  A -->|passed| H[Await explicit human decision]
  H -->|reject| X[Rejected]
  H -->|approve digest| T[Reconstruct and retest]
  T --> D[Check patch in temporary fixture]
  D --> E[Create local patch]
  Q -. synthetic runs only .-> S[Evidence and offline replay]
  S --> W[Read-only explorer and MCP]
```

### Work ownership

[Queue](../src/store.ts) uses Node SQLite, WAL, full synchronization, a five-second busy timeout and versioned tables. Each accepted mutation runs inside an immediate transaction. A worker claims a queued or expired run and increments its fencing token. It renews a 15-second lease every five seconds. Writes reload the current snapshot and check the running state, fence and expiry. A late result cannot replace a newer worker’s decision. Event tables reject updates and deletes. This is local coordination, without adversarial protection against an operator who controls the database.

An ordinary submission takes the adaptive route. The worker stops after the first qualifying proposal. The [benchmark](protocol.md) deliberately runs both initial generators. A successful stage is recorded before the next one. The same scoring code drives the worker, approval and replay.

| Interrupted point | Recovery |
| --- | --- |
| After a submission or lost worker | Run `npm run trial -- worker --once` after lease expiry. |
| During the twelve-task collection | Use `npm run trial -- benchmark --resume "$batch"` with the printed batch ID. |
| After dispatch, before persistence | The original reservation remains spent. A restart may repeat that call within the three-call limit. Unaccounted calls prevent a complete score. |
| Response saved, verification interrupted | Reuse the pending response. Completed attempts and selections survive. |
| After verification | A sealed choice cannot switch on an audit failure. A terminal infrastructure error requires a new submission. |
| Export created before a database commit | An identical patch can be reconciled on a repeated explicit decision. Different bytes or a symlink are refused. |

The per-task deadline is five minutes from the first claim, including time spent stopped. Each local provider request has a 90-second ceiling. The generation budget is three reservations per task and 36 per collection. A deliberately terminated child process and a replacement worker exercise recovery in [the tests](../test/engine.test.ts). Repeated model dispatch is possible. Exactly-once delivery is not assumed.

### Audit and approval

The [contract](contracts.md) is frozen before generation. Only a specification, signature, examples and, where applicable, the original body or one failed development case enter the request. The rewrite receives no previous proposal. Each candidate must pass the complete development split. The deterministic tie-break is documented in [the protocol](protocol.md).

The selection seal binds the stage, contract, policy and development outcomes before auditing. The review digest additionally covers source bytes, all recorded attempts, generation settings, test versions and final outcomes. Approval rebuilds the prompts and test results without contacting a model. The operator command compares the entire current snapshot under lock a second time. The export code uses a fixed filename in a disposable directory, calls Git directly without a shell, checks the patch, applies it there and compares the resulting bytes. A create-only link publishes the file locally. No model code executes on the host. A failed test or a stale digest cannot authorize export.

### Replaying a claim

`npm run replay` rebuilds the synthetic inputs, re-executes the recorded JavaScript in isolated workers, reconstructs requests and routing, recomputes the decision tables and compares both generated Markdown reports. It also checks the separate successful walkthrough and both courier traces. A missing task, altered candidate or changed profile fails verification. The [patch recount](../test/recount.test.ts) and [reviewer recount](../test/reviewer-recount.test.ts) independently reconcile raw rows to the reports.

Canonical JSON sorts object keys recursively, retaining array order. SHA-256 checksums detect inconsistencies. They cannot attest to who collected the traces. Replay verifies code and calculations. It cannot regenerate token counts or prove that a fresh model response will match. Ollama reports load duration, which is recorded separately from total request time. A short load does not guarantee a warm model.

### Local boundaries

The only HTTP endpoint serves an in-memory HTML document on an exact IPv4 loopback host and port. GET and HEAD are accepted on the two index paths. The browser receives no provider or queue route. A content security policy permits the bundled script and style by hash, with network requests disabled. The build escapes embedded JSON before inserting it into inert data elements.

The database, export directory and model process belong to one trusted local user. Use a clean project directory and local Ollama weights. Do not expose either service to a network. The [guest limits](contracts.md) constrain small JavaScript programs but provide no general guarantee about hostile code. This release has no repository indexing, package installation from candidates, shell tools, auto-commit, auto-merge or deployment path.
