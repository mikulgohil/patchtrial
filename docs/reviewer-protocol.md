# Blind review protocol · reviewers-v1

The frozen manifest ID is `f9c5f2359da151f64dd7b8b7774e11ec6a2269eeaf7aa70b47482b9dc03d2217`. The same twelve tasks are paired with independent control programs. Each pair passes every public example. The original fails at least one probe. Controls pass all examples, probes and audit cases. The bounded test domain matters, particularly for loops. These controls are test artifacts.

Normalize both sides with the same formatter. Sort by neutral case ID derived from a seeded digest (15437). Rotate the first reviewer once per candidate. Use a fresh local chat, one fixed Qwen2.5-Coder 1.5B digest, JSON schema, context 4096, seed 27, temperature 0 and at most 320 generated tokens. Only the profile instruction changes between arms. No tools, previous turns, retrieval, other predictions, repair or label feedback. Compare the whole instruction bundles, including differences in length. Code structure and length can also correlate with class.

Reserve 72 requests in order. Up to six extra reservations are permitted for transport or interrupted delivery only. Seal every response before scoring. Count each scheduled candidate once. Uncertainty, malformed output and missing infrastructure receive no exact-decision credit. Treat each rejection of a faulty program as a catch, separately from proof. Verify witnesses by exact match against known inputs, check the expectation, then independently execute the candidate. Inputs outside this finite set remain unverified. Compare paired correctness with the general reviewer on the same ID (equal correctness is a tie).

The 24 decisions per profile concern only twelve related task types. This is neither a population estimate nor a claim about upstream profiles on other models.
