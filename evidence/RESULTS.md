# Recorded trial

Recomputed from the sealed proposals with `npm run replay`. All twelve scheduled tasks are included.

Collection used **36 real calls**, 7090 input tokens and 1088 output tokens. Policy calls and tokens below are projections on the same trace.

| Policy | Solved | Qualified | Failed audit / selected | No selection | Incomplete | Calls | In tokens | Out tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.5B patch | 0/12 | 0 | no selections | 12 | 0 | 12 | 2323 | 302 |
| 1.5B rewrite | 0/12 | 0 | no selections | 12 | 0 | 12 | 2077 | 449 |
| Escalate | 0/12 | 0 | no selections | 12 | 0 | 24 | 4400 | 751 |
| Escalate + one repair | 0/12 | 0 | no selections | 12 | 0 | 36 | 7090 | 1088 |

A stage name indicates that the selected proposal passed the held-back audit. A dash means no qualifying proposal. A failed audit blocks that route.

| Task | 0.5B | 1.5B | Escalate | Escalate + repair | Calls collected |
| --- | --- | --- | --- | --- | ---: |
| Parking grace period | — | — | — | — | 3 |
| Retry delay with a ceiling | — | — | — | — | 3 |
| Overtime without double counting | — | — | — | — | 3 |
| Wrap a signed schedule offset | — | — | — | — | 3 |
| Partial refund in cents | — | — | — | — | 3 |
| Overnight service window | — | — | — | — | 3 |
| Minimum seat bundles | — | — | — | — | 3 |
| Credit carry-over | — | — | — | — | 3 |
| Count complete processing batches | — | — | — | — | 3 |
| Split a parcel across lockers | — | — | — | — | 3 |
| Invoice due day | — | — | — | — | 3 |
| Metered usage tiers | — | — | — | — | 3 |

Suite integers-v1 · qualify-v1 · Apple M1 Pro arm64 darwin 16 GiB

Bundle checksum `3cb4ed9f3a101d6d9f298d657b239186aaf7b15aca1b8e670c27289d3a9a1ba9`

These small, synthetic programs are public. Neither correctness on unseen work nor an effect of model size alone can be inferred. See the [protocol](../docs/protocol.md).
