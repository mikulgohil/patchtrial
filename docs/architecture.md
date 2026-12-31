# From a proposal to a decision

The CLI and live workspace have separate local queues. Both require the operator to confirm a specific patch before export. The evidence explorer and MCP adapter read static evidence.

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

The selection seal binds the stage, contract, policy and development outcomes before auditing. The review digest additionally covers source bytes, all recorded attempts, generation settings, test versions and final outcomes. Approval rebuilds the prompts and test results without contacting a model. The operator command compares the entire current snapshot under lock a second time. The export code uses a fixed filename in a disposable directory, calls Git directly without a shell, checks the patch, applies it there and compares the resulting bytes. A create-only link publishes the file locally. JavaScript candidates run in QuickJS. A failed test or a stale digest cannot authorize export.

### Replaying a claim

`npm run replay` rebuilds the synthetic inputs, re-executes the recorded JavaScript in isolated workers, reconstructs requests and routing, recomputes the decision tables and compares both generated Markdown reports. It also checks the separate successful walkthrough and both courier traces. A missing task, altered candidate or changed profile fails verification. The [patch recount](../test/recount.test.ts) and [reviewer recount](../test/reviewer-recount.test.ts) independently reconcile raw rows to the reports.

Canonical JSON sorts object keys recursively, retaining array order. SHA-256 checksums detect inconsistencies. They cannot attest to who collected the traces. Replay verifies code and calculations. It cannot regenerate token counts or prove that a fresh model response will match. Ollama reports load duration, which is recorded separately from total request time. A short load does not guarantee a warm model.

### Python repository repairs

The [repository workflow](python.md) has its own run table in the live database. It shares the server’s single active trial slot and approval-only file publisher. The [snapshot](../src/repo/snapshot.ts) binds Git metadata and tracked working bytes. The [Python runner](../src/repo/python.ts) executes the project’s suite in a macOS sandbox. The [orchestrator](../src/repo/service.ts) keeps test results, edits and the diff together, then rechecks both versions before export. This workflow has no bearing on the function or reviewer benchmarks.

### Live workspace

Run `npm start` at the project root. The [browser app](../web/live/index.html) uses the [loopback server](../src/live/server.ts) on `127.0.0.1:4184`. Set `PATCHTRIAL_WEB_PORT` to choose another port. Use this on your own machine with small synthetic [integer functions](contracts.md). You can load an example, edit its requirement and body, or paste the complete JSON contract. Draft edits last until the tab reloads. **Run checks** uses QuickJS for examples and probes and makes no model request. The operator can inspect test inputs. The audit is withheld from generation.

An existing Ollama service can listen on `127.0.0.1:11434` or the port specified by `PATCHTRIAL_PORT`. With a private cache, use the following command to start a temporary Ollama process on a free loopback port.

```sh
PATCHTRIAL_MODELS=/path/to/ollama/models npm start
```

The cache must already have a `manifests` directory and downloaded weights. Alternatively, put just its directory path in the ignored file `.patchtrial/models-path`. An explicit `PATCHTRIAL_PORT` takes precedence. Stop the app with Ctrl+C. The launcher stops its own child and removes its temporary home, leaving the model files intact. Without a provider you can still edit, check and inspect saved runs.

Each submitted trial gets a new UUID in `.patchtrial/live/queue.db`. One model trial runs at a time per server. Reopen it from **History** after navigating away or reloading. After a crash, restart the app and open the interrupted trial. **Resume trial** appears once the previous lease expires. Completed responses survive restart. A reserved call lost in flight still counts toward the three-call budget. A run past its deadline or without enough remaining calls can fail on resume.

Blind review uses the active versions of the three built-in reviewer IDs. Restart the app after changing their activation. Each sees the same submitted function, requirement and examples in a fresh request. The [workspace](../src/live/workspace.ts) locks all responses before scoring verdicts and proposed counterexamples. A review never authorizes export. **Compare versions** pairs a completed run with the newest different body among the 100 most recent other completed reviews sharing the contract, ordered profile digests, model digests and runtime versions. Agreement means a verdict matches the supplied tests. Passing finite tests cannot establish correctness for all inputs.

To export, inspect the proposed code, test results and review digest. Choose **Review export** and explicitly confirm. The shared approval routine rechecks the candidate and writes a create-only `.patchtrial/live/exports/<run-id>.patch`. It leaves the working tree alone. Rejection closes the review and retains the evidence. Live runs have no effect on the fixed benchmarks or offline reports.

### Local boundaries

The read-only demo (`npm run demo`) serves an in-memory HTML document on an exact IPv4 loopback host and port. GET and HEAD are accepted on the two index paths. The browser receives no provider or queue route. A content security policy permits the bundled script and style by hash, with network requests disabled. The build escapes embedded JSON before inserting it into inert data elements.

The live API checks the exact loopback Host, browser Origin and a random per-server token on every request. It accepts a fixed set of JSON actions, up to 256 KiB each. Reload the tab after restarting the server to refresh the token. The live page permits same-origin requests. Its separate `/recorded` page uses the read-only explorer’s restrictive policy and receives no token. These controls assume the local account and its processes are trusted.

The database, export directory and model process belong to one trusted local user. Use a clean project directory and local Ollama weights. Do not expose either service to a network. The [guest limits](contracts.md) constrain small JavaScript programs but provide no general guarantee about hostile code. Repository trials scan only the chosen project. There is no package installation from candidates, shell tool, auto-commit, auto-merge or deployment path.
