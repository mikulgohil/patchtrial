# AgentOS in PatchTrial

AgentOS asks two separate questions. Can a different reviewer instruction distinguish wrong implementations from passing controls? Can a team route a verified failure to a repair model without handing that model the final decision?

## The blind comparison

```mermaid
flowchart LR
  I[12 faults and 12 controls] --> P[Validate pairs and freeze order]
  P --> G[General]
  P --> A[Agency adaptation]
  P --> B[Boundary]
  G --> S[Seal 72 responses]
  A --> S
  B --> S
  S --> V[Join labels and verify witnesses]
  V --> T[Paired table and Agent Studio]
```

Each arrow to a reviewer represents a fresh conversation with the same local 1.5B model. Requests are sequential. No other prediction, memory, repair feedback or hidden label is added. The public [manifest and responses](../evidence/reviewers-v1/results.json) include the exact versions and source hashes, options, order, prompt hashes, raw replies, measured durations, token counts, execution results and scoring seal. The [protocol](reviewer-protocol.md) specifies how to interpret the [results](../evidence/reviewers-v1/RESULTS.md).

The reviewer returns a verdict, a reason and an optional counterexample. The decoder checks fields, lengths, integer arity and truncation. An omitted witness is flagged while preserving the decision. A developer-written boundary probe is separate evidence. A reviewer gets witness credit only for a known input with the right expected answer and a different numeric result from the candidate. A plausible argument in prose earns no witness credit. The labels are finite, so an unknown input remains unverified.

```sh
npm run trial -- reviewers replay
npm run trial -- reviewers benchmark
```

Replay uses the public data offline. Benchmark starts or resumes local inference. Preflight requires the Q4_K_M tag digest `d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668`. If a tag now points to other weights, the fixed experiment refuses to substitute them. The worker reserves each call in SQLite, writes the terminal response under its case and profile digest, and persists a seal before scoring. A new process can take over the same manifest after lease expiry. An interrupted reservation consumes one of six extra delivery slots. A completed verdict, including a malformed response, is never retried.

The ledger intentionally reuses terminal rows. Partial evidence has no claim to a complete comparison. A fresh checkout with an empty local store can collect a separate run after resolving a terminal infrastructure failure. The published collection had zero retries. The two preliminary schema checks on absolute value are outside the comparison.

### Try a reviewed revision

Follow the [registry instructions](registry.md) to preview, save and activate a local Markdown profile. An imported definition has no authority to enable itself. After activation, these commands use the example ID.

```sh
npm run trial -- team demo --reviewer local-unit-reviewer
npm run trial -- reviewers benchmark --reviewer local-unit-reviewer
npm run trial -- reviewers replay "$manifest_id"
```

The local comparison replaces the third instruction, with its own manifest and budget. Use the 64-character filename stem printed by the benchmark as the manifest ID. Replay looks up the historical profile digest even if a different version is active. New records remain in the ignored local store. The web explorer loads only the checked-in public comparison.

## Routed development task

A courier charges a base fee plus a surcharge per started weight band. A deterministic rule selects a boundary reviewer for rounding, wraparound, inclusive ranges and similar thresholds. Otherwise it chooses the general reviewer. An explicit choice must be active and support review. If the specialist is unavailable the general fallback is recorded.

```sh
npm run trial -- team demo
npm run trial -- team demo --memory
npm run trial -- team replay
npm run trial -- team inspect "$id"
npm run trial -- team resume "$id"
```

Both [recorded demonstrations](../evidence/team.json) used two generation calls and a separate reviewer call per run. Memory off, the 0.5B patch kept the original and the reviewer accepted it. At one gram the verifier got 300 cents instead of 375. Memory on, a reviewed note from a different carton-count exercise went to the patch agent. That patch charged 375 at zero grams and the reviewer rejected it. The 1.5B repair in each run failed the one-gram test. Neither reached audit or approval. This pair illustrates retrieval and a blocked handoff. It cannot measure a memory benefit.

- **Memory** stores the namespace, family, source run, author, status, capability and evidence digest. Retrieval checks a pre-reviewed allowlist against an independently executed development example and returns at most two notes. The demo has one reviewed lesson. New failure notes are proposals only. No automatic promotion or use of benchmark answers is permitted.
- **Verification** checks the reviewer’s proposed witness against development cases only, then executes the independent tests. Only one actual development failure reaches repair. The reviewer cannot override the checks. A passing implementation skips repair. Selection is sealed before a held-back audit.
- **Recovery** reuses completed stages and validates their prompt hashes. A crash during an unrecorded dispatch spends that stage’s allowance. A resumed team refuses to duplicate it. A separate run can be started explicitly.
- **Decision** is local. If a future run passes, inspect it before using `npm run trial -- team approve "$id" "$digest"` or `npm run trial -- team reject "$id" "$digest"`. The digest binds the team, notes, code, checks and review. The implementation replays the evidence under an exclusive lease before recording the operator’s decision.

## Read-only MCP

Launch `node src/mcp.ts` from the project root as an MCP stdio subprocess. A client using a different working directory can invoke Node with the absolute path to that file. No HTTP service, API keys or model process are needed. The server uses the [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and reads fixed public files relative to its own module.

| Tool | Input | Evidence |
| --- | --- | --- |
| `list-profiles` | Empty object | Published instructions, capabilities, provenance and task IDs |
| `explain-run` | `{"task":"parking"}` or `{"task":"courier"}` | Recorded checks, routing, budgets used and outcomes |
| `compare-reviewed-results` | Empty object or `{"task":"rotation"}` | Summary plus the two candidate classes, decisions and witness status |

The adapter checks file consistency, without executing proposals. Use `npm run replay` for independent execution. Strict schemas reject paths, arbitrary IDs and extra parameters. [The subprocess test](../test/mcp.test.ts) connects a client from an empty working directory. [Evaluation questions](../test/mcp-evaluation.xml) are prompts for a future client study, with reference answers. No external assistant is used to evaluate them.
