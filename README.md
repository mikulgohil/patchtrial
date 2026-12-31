# PatchTrial

**A code reviewer caught every bug. It also rejected every correct solution.**

PatchTrial tests local coding agents against executable requirements. It records what each model proposed, runs each input in an isolated JavaScript guest and makes the decision reproducible. A passing proposal still needs a person to approve the exact revision before it can leave as a local patch.

Start with parking. A stay of 15 minutes should be free. The original function charges 250 cents, yet it passes all three examples. Would you trust a reviewer that accepts it? What about one that rejects the fix as well?

![Agent Studio comparing three reviewers on the same paired candidates](docs/studio.png)

[Phone view](docs/studio-mobile.png) · [Recorded decisions](evidence/reviewers-v1/RESULTS.md) · [Architecture](docs/architecture.md) · [90-second demo](#a-90-second-demo)

## Run the evidence locally

Use Node.js 24.16, npm and Git on macOS or Linux. The recorded demo needs **no model, account or API key**. Install dependencies once, then these checks and the explorer work offline.

```sh
git clone https://github.com/mikulgohil/patchtrial.git
cd patchtrial
npm ci
npm run replay
npm run build
npm run demo
```

Open [Agent Studio](http://127.0.0.1:4183/#studio) or [Patch trials](http://127.0.0.1:4183/#trials). You can also open the generated `dist/index.html` directly. The explorer is read-only. Run `npm run check` and `npm test` for the type checker and offline tests.

## What the reviewers got wrong

AgentOS applied **three instructions to the same local Qwen2.5-Coder 1.5B model**. Each saw 12 faulty implementations and 12 independent controls in a shuffled order. Every candidate passed its public examples. The controls also passed every probe and held-back check. Each reviewer saw only one candidate per request. All 72 predictions were sealed before scoring.

| Instruction | Faults caught | False approvals | False alarms on controls | Exact decisions | Verified counterexamples | Input + output tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| General | 4/12 | 8/12 | 4/12 | 12/24 | 0/12 | 7,132 |
| Agency Code Reviewer, adapted | 12/12 | 0/12 | 12/12 | 12/24 | 1/12 | 10,548 |
| Boundary | 11/12 | 1/12 | 12/12 | 11/24 | 2/12 | 8,095 |

**No reviewer rejected a fault and accepted its matching control on the same task.** Both the general and Agency instructions got half the decisions right, for very different reasons. An unconditional rejection would also score 12/24. That is why the dashboard puts false alarms beside catches.

There was useful evidence inside some rejections. For weekday rotation, both specialists supplied the input `(0, -1)` and the correct result `6`. The guest returned `-1`. A rejection and a verified counterexample are counted separately.

[Blind protocol](docs/reviewer-protocol.md) · [Every response and label](evidence/reviewers-v1/results.json) · [AgentOS and memory](docs/agentos.md) · [Registry and source attribution](docs/registry.md)

## Did a second coding model or a repair help?

The separate generation experiment gave a 0.5B model the existing function and asked a 1.5B model to start from the specification. If both failed, the larger model got one counterexample and one chance to repair. Both initial calls were collected for every task. The four policies below replay those **same** recorded attempts.

| Routing policy | Tasks solved | Projected calls | Projected input tokens | Projected output tokens |
| --- | ---: | ---: | ---: | ---: |
| 0.5B patch only | 0/12 | 12 | 2,323 | 302 |
| 1.5B rewrite only | 0/12 | 12 | 2,077 | 449 |
| Verify and escalate | 0/12 | 24 | 4,400 | 751 |
| Escalate and repair once | 0/12 | 36 | 7,090 | 1,088 |

**20 of 36 proposals passed all three examples. None passed all probes.** There were no audit selections, so the audit failure rate is undefined. All 36 actual calls completed, consuming 7,090 input and 1,088 output tokens. Eight of twelve repairs repeated the submitted body byte for byte. Extra inference solved no additional tasks here.

For parking, the rewrite subtracted the grace period but rounded the fee instead of the number of blocks. It returned −125 cents for a zero-minute stay. The repair repeated the original. [See all attempts](evidence/benchmark.json) or [read the generated report](evidence/RESULTS.md).

![Patch trials showing the parking diff and the blocked decision](docs/desktop.png)

[Phone view](docs/mobile.png) · [Frozen policy](docs/protocol.md) · [Test coverage](docs/contracts.md)

These are small public synthetic tasks, two quantized models and one configuration per arm. The coding arms also use different prompts. The comparison cannot establish a size effect, production accuracy or monetary savings. The held-back inputs are hidden from inference during a run and inspectable by readers.

## A 90-second demo

1. **0–25 seconds** · In Agent Studio select **Inspect parking**. Read the original and the three passing examples. Compare each blind prediction, then reveal the independent check at 15 minutes.
2. **25–45 seconds** · Switch to the other candidate and reveal its result. The adapted reviewer rejected the passing control too. Open **Registry** to compare the instructions.
3. **45–70 seconds** · Open **Patch trials**. Switch from the compact model to **Escalate + repair**. Inspect the rewrite and the repeated repair. The probes blocked both.
4. **70–90 seconds** · Open **Human review demo**. On a separate distance-from-zero exercise the compact response was invalid and the rewrite returned `Math.abs(n)`. It passed 2 examples, 2 probes and 3 audit checks. Inspect the patch and digest. This [recorded walkthrough](evidence/walkthrough.json) is excluded from both experiments and remains unapproved.

## Run new local inference

Use a local Ollama service bound to loopback. The collection used Ollama 0.11.11 on Apple M1 Pro, 16 GiB, with Q4_K_M models. The commands below download weights if absent. You can instead point the CLI at an existing local service using `PATCHTRIAL_PORT` (default 11434).

```sh
ollama pull qwen2.5-coder:0.5b
ollama pull qwen2.5-coder:1.5b
npm run trial -- submit examples/magnitude.json
npm run trial -- worker --once
npm run trial -- list
```

Use the run ID printed by submit. Inspect the exact body, counterexamples, decision and event history before deciding.

```sh
npm run trial -- inspect "$run_id"
# Choose one only if the run is awaiting review.
npm run trial -- reject "$run_id" "$digest"
# Or explicitly approve a reviewed change.
npm run trial -- approve "$run_id" "$digest"
```

Approval reruns verification and checks the diff against a disposable `solve.js`. Only the patch is written under `.patchtrial/exports/`. No Git working tree is modified. A recorded file has no approval authority. Generated code still requires human inspection.

| To explore | Command |
| --- | --- |
| Queue a harder case | `npm run trial -- submit examples/parking.json` |
| Run the twelve coding tasks | `npm run trial -- benchmark` |
| Inspect a profile revision | `npm run trial -- agents compare boundary-reviewer 1 2` |
| Run or resume the 72 reviews | `npm run trial -- reviewers benchmark` |
| Recheck just those public reviews | `npm run trial -- reviewers replay` |
| Run a routed development task | `npm run trial -- team demo` |
| Include a reviewed note | `npm run trial -- team demo --memory` |
| Start the read-only MCP server over stdio | `node src/mcp.ts` |

All new records stay under ignored `.patchtrial/`. The fixed comparison requires the recorded model digest. [Operations and recovery](docs/architecture.md) cover failures, leases and budgets. [AgentOS](docs/agentos.md) covers local variants, team traces and MCP. The project handles small pure integer functions only. Do not supply private code or run generated bodies on the host.

## Attribution

The adapted reviewer is based on Michael Sitarzewski’s [Agency Agents Code Reviewer](https://github.com/msitarzewski/agency-agents/blob/fd23acfd643df79c208da537d94a2ba7afc1fe6a/engineering/engineering-code-reviewer.md). See the [complete MIT notice](profiles/agency/LICENSE) and [adaptation record](docs/registry.md). The measured results concern this adaptation on this model. No affiliation is implied. A project-wide licence has not been selected.
