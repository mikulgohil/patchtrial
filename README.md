# PatchTrial

An independent AI engineering project by [Mikul Gohil](https://github.com/mikulgohil).

**Can an AI reviewer tell a fix from the bug it replaces?**

I built PatchTrial to put that question to a test. For each bug, I gave the same local model two implementations in separate conversations. Both passed the public examples. Only one passed the boundary checks. Across 12 pairs, one reviewer caught every bug and rejected every correct fix.

Take parking. The first 15 minutes are free. The faulty function charges 250 cents at minute 15, yet it gets all three examples right. Open **Inspect parking** to see which reviewers accepted it, then switch to the passing implementation.

![Agent Studio comparing three reviewers on the same paired candidates](docs/studio.png)

[Phone view](docs/studio-mobile.png) · [Recorded decisions](evidence/reviewers-v1/RESULTS.md) · [Architecture](docs/architecture.md) · [90-second demo](#a-90-second-demo)

## What I built

- **Agent Studio** pairs each faulty function with a passing control, records blind reviews and checks the model’s counterexamples by executing the code.
- **The repair workflow** routes a task from a small patch model to an independent rewrite and, if needed, one repair. A SQLite event log lets another worker resume after a crash.
- **The approval gate** binds a human decision to the exact code and test results. It reruns the checks in QuickJS before exporting a local patch.

[Explore the architecture](docs/architecture.md) · [Read the experiment design](docs/reviewer-protocol.md) · [Inspect the verifier](src/guest.ts)

## Repair a Python repository

On macOS, run `npm ci` and `npm start` from this checkout. Open [Repositories](http://127.0.0.1:4184/#repositories). Try the included example or select a trusted Git project with Python 3.10+ and a runnable pytest or unittest suite.

PatchTrial reproduces the failure on a copy, tests proposed multi-file edits and shows which changes came from a local model or a rule-based search. You can also verify your own replacements. Inspect the diff and approve a local patch export. Your project stays untouched. See the [Python setup, limits and patch instructions](docs/python.md).

## Try a live function trial

With Node.js 24.16, npm and Git installed, run `npm ci` in this checkout, then `npm start`. Open the [live workspace](http://127.0.0.1:4184/). You can edit and check a function offline. For live generation, [set up the two local Ollama models](#run-new-local-inference). Check the model indicator in the header.

1. Load **Distance from zero**. Both examples pass, yet `solve(-1)` returns `-1`. Edit the body or use **Edit contract** to change the test data.
2. Choose **Blind review** and run it. The three reviewers see the same examples and code. Their answers stay hidden until all three are recorded and independently checked.
3. Select **Edit and rerun** and switch to **Repair**. Inspect each candidate and any failed cases. A qualifying candidate still needs your approval to export.
4. Choose **Open candidate in blind review**, then run the reviewers again. **Compare versions** shows how each verdict changed against the same checks. New model outputs may differ from the recorded results.

Browser trials stay under `.patchtrial/live/`. [History](http://127.0.0.1:4184/#history) lists the latest 100 runs. The [workspace guide](docs/architecture.md#live-workspace) covers local model caches, recovery and export.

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

**No reviewer rejected a fault and accepted its matching control on the same task.** The general reviewer gave the same verdict to both programs in every pair. The Agency instruction rejected all 24 programs. An unconditional rejection would also score 12/24. That is why the dashboard puts false alarms beside catches.

There was useful evidence inside some rejections. For weekday rotation, both specialists supplied the input `(0, -1)` and the correct result `6`. The guest returned `-1`. A rejection and a verified counterexample are counted separately.

[Blind protocol](docs/reviewer-protocol.md) · [Every response and label](evidence/reviewers-v1/results.json) · [AgentOS and memory](docs/agentos.md) · [Versioned profiles](docs/registry.md)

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

Use a local Ollama service bound to loopback. The collection used Ollama 0.11.11 on Apple M1 Pro, 16 GiB, with Q4_K_M models. The pull commands download weights if absent. The workspace and CLI both accept `PATCHTRIAL_PORT` for an existing local service (default 11434).

```sh
ollama pull qwen2.5-coder:0.5b
ollama pull qwen2.5-coder:1.5b
```

Start the browser workspace with `npm start` or submit a separate CLI job.

```sh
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

All new records stay under ignored `.patchtrial/`. The fixed comparison requires the recorded model digest. [Operations and recovery](docs/architecture.md) cover failures, leases and budgets. [AgentOS](docs/agentos.md) covers local variants, team traces and MCP. The fixed experiment handles small pure integer functions. Python repository trials use their own verifier and history. Keep credentials out of all trials.

---

[Third-party notices](docs/registry.md#agency-agents-attribution-and-adaptation) · [Reviewer profile licence](profiles/agency/LICENSE)
