# What the verifier measures

At 15 minutes the original parking function returns 250 cents. The correct fee is zero. It passes every public example because the fees at 0, 20 and 80 minutes happen to match either way. Run `node --test test/verifier.test.ts` to reproduce this failure, verify every label and see a second regression that only the audit catches.

## Authoring a contract

Copy [the parking example](../examples/parking.json) and edit the UTF-8 JSON. Keep it within 256 KiB and use synthetic inputs. Each contract contains exactly these fields.

| Field | Meaning and constraints |
| --- | --- |
| `id` | 2–40 lowercase ASCII letters, digits or hyphens, starting with a letter |
| `title` | Nonblank label up to 120 UTF-16 code units |
| `requirement` | Plain-language specification up to 2,400 units |
| `params` | 1–8 unique names, each an ASCII letter or underscore followed by up to 30 letters, digits or underscores. Strict-mode and module reserved words, `arguments` and `eval` are excluded. |
| `original` | Existing JavaScript function body up to 2,400 units |
| `visible` | Examples included in the prompt |
| `probes` | Development checks used in selection. A single counterexample from development can reach the repair prompt. |
| `audit` | Held-back cases evaluated only for candidates selected by a locked policy |

Each split has 1–200 rows like `{"args":[15],"expected":0}`. Supply one argument per parameter in order. All arguments and labels must be safe integers, with unique argument tuples across the entire contract. Validation checks the structure and freezes the values. Authors are responsible for label correctness and for representing the requirement accurately. A custom task does not enter the published benchmark.

## Coverage of integers-v1

The twelve built-in contracts have 36 public examples, 65 boundary probes and 576 audit cases. [Independent controls](../test/verifier.test.ts) use separate algorithms, such as summing individual billable units instead of applying a tiered closed-form expression. All 677 labels must agree. Each original must also pass all three examples and fail a probe with a wrong numeric answer.

The table gives representative assertions. Tuples follow the [parameter order in the suite](../src/contracts.ts).

| Contract | Boundary evidence | Probes |
| --- | --- | ---: |
| Parking | 15 → 0, 16 → 250, 45 → 250, 46 → 500, 225 → 1750, 226 → 1800 and 900 → 1800 | 7 |
| Backoff | (0, 0) → 250. At attempts 7 and 40, zero retry-after yields 30000. (8, 58000) → 58000 overrides the cap. | 5 |
| Overtime | 40 → 800, 41 → 830, 50 → 1100, 51 → 1140 and 60 → 1500 | 6 |
| Rotation | (6, 2) → 1, (0, −1) → 6, (0, −7) → 0, (5, −780) → 2 and (2, 0) → 2 | 5 |
| Refund | (91, −1) → 91 and (1999, 31) → 0 exercise clamping. (101, 1) → 97 checks rounding after multiplication. | 5 |
| Window | 1380–60 includes 1380 and 45, excludes 60. Equal endpoints exclude even the opening instant. 500–800 excludes 800. | 6 |
| Seats | (5, 2) → 0, (9, 1) → 1200, (9, 0) → 2400 and (9, 20) → 0 | 5 |
| Credits | (150, 10, 50) → 150 caps before adding. (10, 20, 180) → 180 floors before adding. (100, 0, 1) → 101 preserves the grant. | 5 |
| Batches | (1, 10, 0) → 1 and (10, 30, 1) → 2 use inclusive endpoints. Reversed and excessively skipped ranges both yield 0. | 5 |
| Overflow | (9, 1, 0) → 0, (10, 1, 1) → 1, (17, 1, 2) → 2 and (18, 1, 2) → −1 | 5 |
| Rollover | Friday plus 1 or 2 days → day 7. Weekend starts with zero term also move to Monday. (13, 7) → 21 preserves absolute weeks. | 5 |
| Tariff | (100, 1) → 0, (500, 0) → 1200, (501, 0) → 1201, (501, 1) → 401 and (101, 1) → 0 | 6 |

Each task's audit seed is the first eight hexadecimal digits of SHA-256 over the UTF-8 JSON encoding of its ID, including the quotes. Parking starts at `0x0dda90d6`. Each draw advances the state with `(1664525 × state + 1013904223) mod 2³²`. A coordinate is `floor(state × (max + 1) / 2³²)` using its task's inclusive maximum. Rotation offsets then shift by −80 and refund days by −10, covering −80…80 and −10…45 respectively. The sample includes 25 negative offsets and 9 negative days used. Reject duplicate tuples and previously seen development inputs until each task has 48 audit rows.

The suite is fixed before generation. The public source and replay bundle make these cases inspectable. Holding them back from inference tests a decision on additional inputs, without establishing general correctness, model superiority on other tasks or performance on real repositories.

## Execution and failure handling

1. The host sends only the exported module text and integer argument tuples into a Node worker. The worker receives no answer keys or environment variables. A three-second host timeout covers parsing, Wasm initialization and execution of the entire development group or audit group. Expiry fails the group.
2. Acorn parses the exact export and requires one named `solve` declaration spanning the module. This rejects bodies that close the function prematurely. Candidate text is limited to 3,000 UTF-16 units. Formatting preserves multiline literals.
3. Each tuple gets a fresh QuickJS/Wasm runtime and context with no host callbacks available to the guest, no file or network APIs, 4 MiB of guest memory, a 128 KiB guest stack limit and a 50 ms worker CPU interrupt deadline (independent of the group wall clock). Time and randomness from `Date` and `Math.random` are disabled. The runner calls the exported function synchronously with numbers.
4. Only a primitive safe integer can pass. Syntax errors, exceptions, invalid types, uncaught resource errors and timeouts fail. The host compares each answer with its label and keeps the first failure in declared order per split. Unexpected worker crashes abort verification.

A finite check cannot establish that arbitrary code is safe. The error category for a thrown object is diagnostic only. Code can fabricate an error message or catch its own exceptions. The worker bounds execution and the guest limits access, but this is a local evaluation harness for small pure functions. Inspect generated code before approving it or using it in any other environment.
