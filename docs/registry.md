# Reviewer registry

The registry gives each instruction a stable name, version and SHA-256 digest. Profile capabilities describe what the scheduler can ask a reviewer to do. The model receives text and returns structured data. Tool access, model settings, budgets, test visibility and authority to export stay in the runtime.

## Inspect an existing version

Run these commands from the repository root.

```sh
npm run trial -- agents list
npm run trial -- agents compare boundary-reviewer 1 2
npm run trial -- agents import profiles/agency/engineering-code-reviewer.md --preview
```

[Version 1](../profiles/builtins.json) includes the general, Agency and boundary reviewers plus an adapter to the existing repair role. [Boundary version 2](../profiles/revisions.json) is a disabled proposal. It asks the reviewer to trace a proposed counterexample through both the specification and the submitted code. There are no measured results for version 2.

The fixed comparison always resolves the three original reviewers. An operator can activate a different revision for local use without changing the comparison or its historical results. The digest covers every field of the definition except the digest itself, including the source, capabilities and parent version. The registry hashes JSON with recursively ordered object keys and preserves array order. Activation is separate from identity. An archived lookup requires a matching ID, version and digest. Editing a definition in place invalidates verification.

## Import and review a local file

Use the [unit reviewer example](../profiles/example-reviewer.md) for a first import. Preview displays the extracted instruction, source digest and field changes without creating a database. Check the proposed profile and its digest before saving. Saving creates a disabled revision. Activation requires the same digest in a separate operator action.

```sh
npm run trial -- agents import profiles/example-reviewer.md --preview
```

For the unmodified example, the **profile** digest is the value below. Its **file** digest appears under `source.sha256`.

```sh
unit=0b1b656c9b12560b2b0c724228fda9f5ce149c87b5450c103ecc3a6db0610065
npm run trial -- agents import profiles/example-reviewer.md --save "$unit"
npm run trial -- agents list
npm run trial -- agents activate local-unit-reviewer 1 "$unit"
```

To try the activated reviewer with local models, use either command below. The first runs a separate comparison, replacing the boundary arm and keeping the other two. A new comparison schedules 72 reviewer decisions. The second requests a routed courier demonstration with the chosen reviewer. Neither command changes the published evidence.

```sh
npm run trial -- reviewers benchmark --reviewer local-unit-reviewer
npm run trial -- team demo --reviewer local-unit-reviewer
```

A second import with the same ID cannot overwrite the first. To propose a revision, copy the example into the ignored directory as `.patchtrial/unit.md`, keep the name and change the instruction. Inspect the new digest and use it as `revision` below.

```sh
npm run trial -- agents revise local-unit-reviewer .patchtrial/unit.md --preview
# Set revision to the full digest shown in the preview before continuing.
npm run trial -- agents revise local-unit-reviewer .patchtrial/unit.md --save "$revision"
npm run trial -- agents compare local-unit-reviewer 1 2
npm run trial -- agents activate local-unit-reviewer 2 "$revision"
# Restore the previously reviewed version.
npm run trial -- agents activate local-unit-reviewer 1 "$unit"
```

Local imports and active version choices stay in `.patchtrial/profiles.db`. The SQLite transaction checks version identity before committing. The registry allows one active revision per ID. Local files cannot replace a public definition. Keep private material out of shared evidence and use synthetic, approved examples.

### Accepted Markdown subset

- Use a regular UTF-8 `.md` file no larger than 32 KiB under the working directory. Use a relative path with no traversal or symlinks. The ignored `.patchtrial/` directory is suitable for private definitions.
- Start with a single block between lines of three hyphens. Use one plain `key: value` per line. Required keys are `name` and `description`. Optional `emoji`, `color` and `vibe` fields are ignored. The name has 2–40 ASCII letters, digits, spaces or hyphens and starts with a letter. Its lowercase slug gets a `local-` prefix.
- Supply exactly one second-level heading named `Instructions`, `Your Core Mission` or `🎯 Your Core Mission`. Only its plain text, up to 1,800 UTF-16 units, becomes the reviewer instruction. Descriptions, other sections and examples outside that section stay out of the request.
- Duplicate or unknown metadata, tool configuration, code fences, angle brackets and common command directives in instructions are rejected. No YAML objects, scripts, links or templates are executed. The text checks are limited. The effective restriction is the fixed reviewer role with only the `review` capability and no model tools.
- The pinned Agency file has an explicit adapter identified by its exact bytes. Other files use the restricted subset. Compatibility with arbitrary Agency profiles is outside the supported format.

## Agency Agents attribution and adaptation

Michael Sitarzewski created the [Agency Agents Code Reviewer](https://github.com/msitarzewski/agency-agents/blob/fd23acfd643df79c208da537d94a2ba7afc1fe6a/engineering/engineering-code-reviewer.md). PatchTrial includes [the original file](../profiles/agency/engineering-code-reviewer.md) and [the complete MIT notice](../profiles/agency/LICENSE) from the [same upstream revision](https://github.com/msitarzewski/agency-agents/blob/fd23acfd643df79c208da537d94a2ba7afc1fe6a/LICENSE). The upstream licence applies to the imported material and its adaptation. It does not determine the licence for the rest of PatchTrial. No affiliation is implied.

| File | Git blob ID | SHA-256 of the file bytes |
| --- | --- | --- |
| Code Reviewer | `fb93291f4b94a8d5687aa1cc0d05741c3352dd22` | `7509fcc3ea1dda46511b2801996305bf3d4a125576f9655ff0b63df25602f446` |
| MIT licence | `3710b176c88358b2848672612f4dd7c1ade9372c` | `faa994b3cef95e46ab9b37f69f8d194ab1749ed769c0fd1fe7f0932f6c96ceb1` |

The [adapter](../src/agentos/importer.ts) verifies the Git blobs offline and reconstructs the reviewed profile. The registry compares its digest to the pinned profile, which includes both SHA-256 file digests. There is no runtime download.

The tested variant is `agency-code-reviewer@1`. It keeps the five mission questions in order, stripping Markdown bold markers. It shortens the introduction, removes personality, experience and memory claims, and reduces the checklist to broken contracts, critical error handling, security, data loss and secondary suggestions. It omits concurrency examples, style nits, praise, severity icons, prescriptive sample fixes and the SQL example. It asks for one specific concern and uncertainty when intent is unclear. All reviewers use the same JSON reply schema in place of the upstream summary and comment format. The experiment compares complete instruction bundles on a single model. Its conclusions apply only to these adaptations, inputs and settings.
