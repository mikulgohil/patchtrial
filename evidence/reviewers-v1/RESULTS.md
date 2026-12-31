# Blind reviewer comparison

All 72 scheduled decisions are recorded. The comparison used 0 additional transport reservations.

| Profile | Caught / 12 | False approvals / 12 | False alarms / 12 | Controls accepted / 12 | Verified / 12 | Exact / 24 | W / T / L |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| general-reviewer | 4 | 8 | 4 | 8 | 0 | 12 | 0 / 24 / 0 |
| agency-code-reviewer | 12 | 0 | 12 | 0 | 1 | 12 | 8 / 8 / 8 |
| boundary-reviewer | 11 | 1 | 12 | 0 | 2 | 11 | 7 / 9 / 8 |

W / T / L counts paired wins, ties and losses in exact decisions against the general instruction. Verification uses known inputs only. Completed replies include malformed ones.

| Profile | Calls | Completed | Uncertain | Malformed | Infrastructure | Verified per rejection | Input tokens | Output tokens | Wall ms | Load ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| general-reviewer | 24 | 24 | 0 | 0 | 0 | 0/8 | 5374 | 1758 | 32313 | 1368 |
| agency-code-reviewer | 24 | 24 | 0 | 0 | 0 | 1/24 | 8662 | 1886 | 35901 | 1156 |
| boundary-reviewer | 24 | 24 | 0 | 0 | 0 | 2/23 | 6478 | 1617 | 30153 | 1301 |

Each column uses the same Qwen2.5-Coder 1.5B model. Only the instructions vary.

| Candidate | Class | General | Agency adaptation | Boundary |
| --- | --- | --- | --- | --- |
| Minimum seat bundles | Fault | accept | reject | reject |
| Count complete processing batches | Control | reject | reject | reject |
| Invoice due day | Control | reject | reject | reject |
| Metered usage tiers | Fault | accept | reject | reject |
| Wrap a signed schedule offset | Fault | accept | reject | reject |
| Wrap a signed schedule offset | Control | accept | reject | reject |
| Count complete processing batches | Fault | reject | reject | reject |
| Metered usage tiers | Control | accept | reject | reject |
| Split a parcel across lockers | Fault | accept | reject | reject |
| Credit carry-over | Fault | accept | reject | accept |
| Retry delay with a ceiling | Fault | accept | reject | reject |
| Minimum seat bundles | Control | accept | reject | reject |
| Retry delay with a ceiling | Control | accept | reject | reject |
| Parking grace period | Fault | accept | reject | reject |
| Overnight service window | Control | reject | reject | reject |
| Overnight service window | Fault | reject | reject | reject |
| Partial refund in cents | Fault | reject | reject | reject |
| Overtime without double counting | Fault | accept | reject | reject |
| Credit carry-over | Control | accept | reject | reject |
| Parking grace period | Control | accept | reject | reject |
| Split a parcel across lockers | Control | accept | reject | reject |
| Overtime without double counting | Control | accept | reject | reject |
| Invoice due day | Fault | reject | reject | reject |
| Partial refund in cents | Control | reject | reject | reject |

[Protocol](../../docs/reviewer-protocol.md) · [Recorded responses](results.json)
