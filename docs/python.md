# Repair a local Python project

Start PatchTrial from its own checkout with `npm ci` and `npm start`. Open [Repositories](http://127.0.0.1:4184/#repositories) on this Mac. **Try Python example** loads the [dispatch project](../examples/dispatch). Three of seven tests intentionally fail. A successful repair changes two modules.

## Use your own checkout

1. Choose a trusted local Git project with a commit and Python 3.10 or newer. Paste the absolute path of its root or an independently testable subdirectory. Select **Scan project**. Check the Git revision and counts.
2. Use **Run tests only** to confirm the runner sees the expected failures and number of tests. The runner puts the copied project and its `src/` directory first on the import path. It uses the packages from the project's existing `.venv/bin/python` when available. For a different virtual environment, launch PatchTrial with `PATCHTRIAL_PYTHON=/absolute/path/to/venv/bin/python npm start`. An explicit override applies to every project served by that process.
3. Describe the expected behavior with a concrete failing example. If the existing tests are green, expand **Add a regression test**. Write a discoverable test using the selected framework. It runs in the copy alongside your suite and stays out of the final patch.
4. Choose **Local model repair**, **Rule-based repair** or **Verify manual edits**. You can restrict automatic repair to six specific source files under **Source selection**. Confirm trust and start the trial.
5. Review **Original test output**, **Candidate test output**, the complete diff and each attempt. A passing suite can miss bugs. Check assumptions, edge cases and code quality before selecting **Review export**. Approval rechecks the project and repeats the tests on both versions. A changed snapshot requires a new scan.

### Python setup

PatchTrial does not install packages or run setup scripts. Use an existing symlink-based virtual environment with a versioned interpreter and a local site-packages directory. Without an override or project environment, the launcher checks Homebrew and `/usr/local/bin/python3`. The supported execution environment is macOS with `/usr/bin/sandbox-exec`. Unsupported environments fail closed. The recorded explorer and JavaScript workspace remain separate.

- **pytest** requires pytest in the selected environment. The runner honors project discovery settings, disables third-party plugin autoload and disk caching, and clears configured `addopts`. Projects relying on automatic plugins, editable-install path files or custom test commands may need a dedicated test environment.
- **unittest** discovers tests in the first existing directory among `tests/`, `test/` and `testing/`, otherwise the project root. Use the usual `test*.py` names and importable packages for nested suites.
- Each execution uses a fresh copy in a temporary folder, isolated Python startup and a restricted environment. The launcher allows temporary scratch files, but denies writes to the copied sources, network requests and ordinary subprocess launches. Tests that need these facilities may fail. This is for trusted code and dependencies on a single-user Mac. The sandbox is an additional precaution, with no guarantee against hostile code. Never run unfamiliar repositories or code handling credentials here.

## How repair works

The snapshot uses Git's tracked file list and the **current on-disk contents**, including staged and unstaged work. It omits untracked files, symlinks, submodules, hidden paths, common credential paths, binary files and several generated directories. Secret detection is incomplete. Inspect the project before running. Existing edits form part of the baseline. The resulting patch contains only the proposed changes relative to that baseline.

The first run must reproduce a failure. Startup, import, collection and setup errors can prevent repair. A trial with no runnable cases, a missing temporary test or a changed list of test IDs or skipped tests cannot pass. The acceptance check compares failures after running the same suite. Every kept edit must reduce the failure count. Final approval requires zero failures.

| Mode | Behavior |
| --- | --- |
| Local model | Ranks sources by the issue, failing tests and traceback references. Sends bounded excerpts and failure details to the local Qwen2.5-Coder 1.5B model through Ollama. Up to three requests. A repeated edit against the same candidate stops retries. |
| Rule-based | Tries up to eight small changes such as boundary comparisons, boolean inversion or a nonnegative difference. Can run alone without Ollama or after the model. Attempts are labeled separately. |
| Manual | Select the Python file, copy an exact unique fragment from **View source** and enter its replacement. Add more replacements to test them together in one candidate. |

Repairs can change up to six existing Python modules with up to twelve exact replacements. Common test and configuration files are excluded from edit targets. No file creation, renaming, deletion or dependency installation. Large inputs are limited to 30,000 tracked paths, 12,000 included files, 48 MiB of text, 1 MiB per Python file and a 128 KiB diff. Tests have 60 seconds per execution and 1 MiB of output. A trial has five minutes. **Stop trial** cancels work. Reopen the setup to start a new trial if the server stops.

## Use an approved patch

The browser writes an approved patch under `.patchtrial/live/exports/` inside the PatchTrial checkout. It does not modify the target, stage edits, commit or push. From the target's Git root, check the patch against the same working files and review the change before applying it.

```sh
patch=/absolute/path/to/patchtrial/.patchtrial/live/exports/RUN_ID.patch
git apply --check "$patch"
git apply --stat "$patch"
# After reviewing the patch
git apply "$patch"
git diff
```

Repository history is separate from function trials and published experiments. Local SQLite storage retains the project path, task, selected file names, manual edits, extra test, bounded test output, proposed diffs, model usage and decisions. Treat this directory as private. Temporary copies are removed on completion. History lists the latest 100 trials. A result from a different revision or stale session cannot approve a changed snapshot.
