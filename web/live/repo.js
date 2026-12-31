let draft;
const exampleTask =
  "Standard delivery should be free from 5000 cents inclusive. Excess credit must never reduce the subtotal below zero.";
export async function repositoryPage(ui, hash) {
  const {
    $,
    view,
    api,
    h,
    icon,
    when,
    button,
    details,
    pre,
    on,
    action,
    dialog,
    openDialog,
    report,
    status,
    valid,
  } = ui;
  const root = "#repositories";
  function patch(text) {
    return (
      '<pre class="diff changes">' +
      text
        .split("\n")
        .map((line) => {
          const cls =
            line.startsWith("diff --git") || line.startsWith("@@")
              ? "meta"
              : line.startsWith("+")
                ? "plus"
                : line.startsWith("-")
                  ? "minus"
                  : "";
          return `<span class="${cls}">${h(line)}</span>`;
        })
        .join("") +
      "</pre>"
    );
  }
  function tests(value) {
    return `${value.count - value.failed - value.skipped} passed · ${value.failed} failed${value.skipped ? " · " + value.skipped + " skipped" : ""}`;
  }
  function confirm(r, decision) {
    const approve = decision === "export";
    openDialog(
      approve ? "Export repository patch?" : "Reject this patch?",
      `
  <p>${approve ? "PatchTrial will check the current files and rerun the original and patched tests. Only the patch file will be written." : "The proposal will stay in history. You cannot reopen a rejected review."}</p>
  ${patch(r.patch)}
  <strong>Review digest</strong>${pre(r.review)}
  <div class="buttons">${button("cancel", "Cancel")}${button("confirm", approve ? "Verify and export" : "Confirm rejection", "primary")}</div>`,
    );
    on("cancel", () => dialog.close());
    $("#cancel").focus();
    on("confirm", (e) =>
      action(e, async () => {
        const b = e.currentTarget;
        b.textContent = approve ? "Checking both versions…" : "Rejecting…";
        try {
          const next = await api("repoDecide", {
            id: r.id,
            decision,
            confirmed: true,
            digest: r.review,
          });
          if (valid()) {
            dialog.close();
            result(next);
          }
        } finally {
          b.textContent = approve ? "Verify and export" : "Confirm rejection";
        }
      }),
    );
  }
  function attempt(a, i) {
    return details(
      `<span>${i + 1}. ${h(a.method)}</span><span class="small ${a.retained ? "good" : "muted"}">${a.retained ? "Kept" : a.error ? "Discarded" : a.report ? "Tested" : "Pending"}</span>`,
      (a.context.length ? pre(a.context.join("\n")) : "") +
        (a.usage
          ? `<p class="usage">${h(a.usage.model)} · ${a.usage.inputTokens} in / ${a.usage.outputTokens} out · ${a.usage.ms} ms</p>`
          : "") +
        (a.error ? pre(a.error) : "") +
        (a.patch ? patch(a.patch) : "") +
        (a.report
          ? `<strong>${tests(a.report)}</strong>${pre(a.report.output)}`
          : ""),
    );
  }
  function result(r) {
    if (!valid()) return;
    const running = r.status === "running",
      review = r.status === "awaiting review",
      exported = r.status === "exported";
    const kept = r.attempts.filter((a) => a.retained);
    const last = kept.at(-1)?.report;
    const old = [...view.querySelectorAll("details")].map((d) => d.open);
    view.innerHTML = `<div class="heading"><div><a class="back" href="#repositories">← Repository repairs</a><h1>${h(r.name)}</h1></div>
  ${running ? button("stop", "Stop trial") : button("retry", icon("reset") + "Reopen setup")}</div>
  <div class="layout repo">
   <section class="panel pad">
    <div class="row"><h2>${icon("fork")}Python repair</h2>${status(r.status)}</div>
    <p>${h(r.input.task)}</p>
    <p class="note" role="status">${running ? '<i class="spinner"></i>' : icon("shield")}<span>${h(r.message)}</span></p>
    ${r.baseline ? `<div class="test-summary"><div>Original<strong>${tests(r.baseline)}</strong></div>${last ? `<div>Best candidate<strong class="${last.passed ? "good" : ""}">${tests(last)}</strong></div>` : ""}</div>` : ""}
    ${r.patch ? `<h3>${r.paths.length} changed ${r.paths.length === 1 ? "file" : "files"}</h3>${patch(r.patch)}` : ""}
    ${r.baseline ? details("Original test output", pre(r.baseline.output)) : ""}
    ${last ? details("Candidate test output", pre(last.output)) : ""}
    ${r.input.extra ? details("Temporary regression test", pre(r.input.extra)) : ""}
    ${r.attempts.length ? `<h3 class="steps-title">Repair attempts</h3>${r.attempts.map(attempt).join("")}` : ""}
   </section>
   <aside class="panel pad">
    <h2>${icon("box")}Snapshot</h2>
    <p class="usage">${h(r.input.path)}</p>
    <div class="row model">Git HEAD <code>${h(r.head.slice(0, 10))}</code></div>
    <div class="row model">Test runner <strong>${h(r.input.runner)}</strong></div>
    <div class="row model">Model requests <strong>${r.attempts.filter((a) => a.method.startsWith("Model")).length}</strong></div>
    <div class="row model">Rule-based attempts <strong>${r.attempts.filter((a) => a.method.startsWith("Rule")).length}</strong></div>
    ${kept.length ? `<p class="small"><strong>Edits kept</strong> · ${[...new Set(kept.map((a) => h(a.method)))].join(", ")}</p>` : ""}
    <small>${when(r.created)}</small>
    ${review ? `<div class="gate">${button("export", "Review export", "primary full")}${button("reject", "Reject patch", "full")}</div>` : ""}
    ${exported ? `<p>Saved in the PatchTrial project</p>${pre(".patchtrial/live/exports/" + r.id + ".patch")}<p>Review it in your Git root with <code>git apply --check</code> before applying.</p>` : ""}
    ${!running && !review ? button("manual", "Verify a manual edit", "full") : ""}
    <p class="note">${icon("lock")}Your checkout stays unchanged. A verified patch needs your approval before export.</p>
   </aside>
  </div>`;
    view.querySelectorAll("details").forEach((d, i) => (d.open = !!old[i]));
    on("stop", (e) => action(e, () => api("repoStop", { id: r.id })));
    on("export", () => confirm(r, "export"));
    on("reject", () => confirm(r, "reject"));
    async function reopen(manual) {
      const info = await api("repoScan", { path: r.input.path });
      if (!valid()) return;
      draft = {
        ...r.input,
        info,
        mode: manual ? "manual" : r.input.mode,
        scope: r.input.scope.filter((f) => info.sources.includes(f)),
        edits: structuredClone(r.edits.length ? r.edits : r.input.edits || []),
      };
      location.hash = root;
    }
    on("manual", (e) => action(e, () => reopen(true)));
    on("retry", (e) => action(e, () => reopen(false)));
  }
  async function poll(id, previous = "") {
    if (!valid()) return;
    const r = await api("repoDetail", { id });
    if (!valid()) return;
    const tick = JSON.stringify([r.message, r.status, r.attempts.length]);
    if (previous !== tick) result(r);
    if (r.status === "running")
      setTimeout(
        () =>
          poll(id, tick).catch((err) => {
            if (valid()) report(err);
          }),
        750,
      );
  }
  if (hash.startsWith("project/")) {
    view.innerHTML = '<p role="status">Loading repository trial…</p>';
    return poll(hash.slice(8));
  }
  const history = await api("repoHistory");
  if (!valid()) return;
  function home() {
    const info = draft?.info;
    view.innerHTML = `<div class="heading"><h1>Repository repairs</h1>${info ? button("disconnect", "Change project") : button("example", icon("code") + "Try Python example")}</div>
 <div class="layout repo">
 <section class="panel pad">
  <div class="row"><h2>${icon("fork")}${info ? h(info.name) : "Open a Python project"}</h2>${info ? `<code class="small">${h(info.head.slice(0, 10))}</code>` : ""}</div>
  ${
    info
      ? `<p class="usage">${h(info.path)}</p>
   <div class="stats"><span>${info.sources.length} source file${info.sources.length === 1 ? "" : "s"}</span><span>${info.tests} test file${info.tests === 1 ? "" : "s"}</span><span>Python ${h(info.python)}</span></div>
   <p class="small">${info.files} tracked text files · ${info.changed} modified since staging · ${info.omitted} omitted. Untracked files stay out.</p>
   <label class="field" for="issue">What should change?</label>
   <textarea rows="3" maxlength="900" id="issue" placeholder="Describe the failing behavior and expected result."></textarea>
   <div class="formpair">
    <label>Test runner<select id="runner"><option value="unittest">unittest</option><option value="pytest" ${info.pytest ? "" : "disabled"}>pytest${info.pytest ? "" : " (missing)"}</option></select></label>
    <label>Workflow<select id="method"><option value="repair">Local model repair</option><option value="check">Run tests only</option><option value="search">Rule-based repair</option><option value="manual">Verify manual edits</option></select></label>
   </div>
   ${!info.pytest ? '<p class="small">For pytest, select a project with pytest installed in its .venv.</p>' : ""}
   <label class="tick" id="fallback"><input type="checkbox" id="search">Try small rule-based edits if the model falls short</label>
   <div id="manual-edits"></div>
   <div id="scope-area">${details(
     'Source selection <span class="muted small" id="selected"></span>',
     `<p class="small">Leave empty for automatic selection, or restrict changes to up to six files.</p>
    <input id="filter" class="input" type="search" aria-label="Filter Python files" placeholder="Filter Python files"><div id="sources"></div>`,
   )}</div>
   ${details("Add a regression test", `<p class="small">Run extra Python tests alongside the suite in the disposable copy. Excluded from the patch.</p><textarea id="extra" class="mono" aria-label="Temporary Python test" rows="6" maxlength="16000" spellcheck="false"></textarea>`)}
   <label class="tick"><input id="trust" type="checkbox">I trust this checkout and its dependencies to run locally in the macOS sandbox.</label>
   ${button("launch", icon("run") + "Start trial", "primary full")}`
      : `<p>Use a Git checkout on this Mac. PatchTrial inspects tracked text files, runs your Python tests on a copy and prepares a diff for review.</p>
   <label for="folder" class="field">Project directory</label>
   <div class="pathrow"><input class="input" id="folder" spellcheck="false" autocomplete="off" placeholder="/absolute/path/to/project">${button("scan", "Scan project " + icon("arrow"), "primary")}</div>
   <p class="small">Choose a trusted folder. Untracked files, hidden directories and common secret files are excluded. Keep sensitive code and credentials out of trials.</p>
   <div class="note">${icon("shield")}<span>Uses Python 3.10+ and your existing .venv when present. No packages are installed. Models run locally through Ollama.</span></div>`
  }
 </section>
 <aside class="panel pad"><h2>${icon("list")}Repository history</h2>
 ${history.length ? history.map((r) => `<a class="project-row" href="#project/${h(r.id)}"><div class="row"><strong>${h(r.name)}</strong>${status(r.status)}</div><p>${h(r.task.slice(0, 110))}</p><small>${when(r.created)}</small></a>`).join("") : "<p>Your repository trials will appear here. Try the example to repair two Python modules with seven tests.</p>"}
 </aside></div>`;
    if (!info) {
      async function scan(path) {
        const info = await api("repoScan", path ? { path } : {});
        if (!valid()) return;
        draft = {
          info,
          task: path ? "" : exampleTask,
          runner: info.pytest ? "pytest" : "unittest",
          mode: "repair",
          scope: [],
          search: true,
          extra: "",
          edits: [],
        };
        home();
      }
      on("scan", (e) =>
        action(e, () => {
          const path = $("#folder").value.trim();
          if (!path)
            throw Error("Enter the absolute path to your Git project.");
          return scan(path);
        }),
      );
      $("#folder").onkeydown = (e) => {
        if (e.key === "Enter") $("#scan").click();
      };
      on("example", (e) => action(e, () => scan()));
      return;
    }
    on("disconnect", () => {
      draft = undefined;
      report();
      home();
    });
    const fields = {
      issue: "task",
      runner: "runner",
      method: "mode",
      extra: "extra",
    };
    for (const [id, key] of Object.entries(fields)) {
      const field = $("#" + id);
      field.value = draft[key];
      field.oninput = () => {
        draft[key] = field.value;
        if (id === "method") method();
      };
    }
    $("#search").checked = draft.search;
    $("#search").onchange = (e) => (draft.search = e.target.checked);
    function scope() {
      const filter = $("#filter").value.toLowerCase();
      const list = info.sources.filter((f) => f.toLowerCase().includes(filter));
      $("#selected").textContent = draft.scope.length
        ? draft.scope.length + " selected"
        : "Automatic";
      $("#sources").innerHTML =
        list
          .slice(0, 120)
          .map(
            (file) =>
              `<label class="tick"><input type="checkbox" value="${h(file)}" ${draft.scope.includes(file) ? "checked" : ""}>${h(file)}</label>`,
          )
          .join("") +
        (list.length > 120 ? "<small>Filter to find more files.</small>" : "");
      for (const field of document.querySelectorAll("#sources input"))
        field.onchange = () => {
          if (field.checked && draft.scope.length >= 6) {
            field.checked = false;
            report(Error("Choose up to six source files."));
            return;
          }
          draft.scope = field.checked
            ? [...draft.scope, field.value]
            : draft.scope.filter((f) => f !== field.value);
          $("#selected").textContent = draft.scope.length
            ? draft.scope.length + " selected"
            : "Automatic";
        };
    }
    $("#filter").oninput = scope;
    scope();
    function manual() {
      $("#manual-edits").innerHTML =
        draft.edits
          .map(
            (edit, i) => `<div class="replacement">
   <div class="row"><strong>Replacement ${i + 1}</strong>${button("remove" + i, "Remove", "plain")}</div>
   <label>Python file<select id="file${i}">${info.sources.map((f) => `<option ${f === edit.file ? "selected" : ""}>${h(f)}</option>`).join("")}</select></label>
   ${button("read" + i, "View source", "plain")}
   <label class="field">Exact text to find<textarea class="mono" id="old${i}" rows="3" spellcheck="false"></textarea></label>
   <label class="field">Replacement<textarea class="mono" id="new${i}" rows="3" spellcheck="false"></textarea></label>
   </div>`,
          )
          .join("") + button("add", "Add replacement", "plain");
      draft.edits.forEach((edit, i) => {
        for (const [prefix, key] of [
          ["file", "file"],
          ["old", "before"],
          ["new", "after"],
        ]) {
          const field = $("#" + prefix + i);
          field.value = edit[key];
          field.oninput = () => (edit[key] = field.value);
        }
        on("read" + i, (e) =>
          action(e, async () => {
            const source = await api("repoFile", {
              path: info.path,
              key: info.key,
              file: edit.file,
            });
            if (valid()) openDialog(edit.file, pre(source.text));
          }),
        );
        on("remove" + i, () => {
          draft.edits.splice(i, 1);
          manual();
        });
      });
      on("add", () => {
        draft.edits.push({ file: info.sources[0], before: "", after: "" });
        manual();
      });
      $("#add").disabled = draft.edits.length >= 12;
    }
    function method() {
      const custom = draft.mode === "manual";
      $("#fallback").hidden = draft.mode !== "repair";
      $("#scope-area").hidden = custom || draft.mode === "check";
      $("#manual-edits").hidden = !custom;
      if (custom) {
        if (!draft.edits.length)
          draft.edits.push({ file: info.sources[0], before: "", after: "" });
        manual();
      }
      $("#launch").innerHTML =
        icon("run") +
        {
          manual: "Verify changes",
          check: "Run tests",
          search: "Start rule-based repair",
          repair: "Start repair",
        }[draft.mode];
    }
    method();
    $("#launch").disabled = true;
    $("#trust").onchange = (e) => ($("#launch").disabled = !e.target.checked);
    on("launch", (e) =>
      action(e, async () => {
        const { task, runner, mode, scope, extra, search, edits } = draft;
        if (!$("#trust").checked || (!task.trim() && mode === "repair"))
          throw Error(
            "Describe the issue and confirm that you trust this project.",
          );
        if (
          mode === "manual" &&
          (!edits.length ||
            edits.some(
              (e) => !e.file || !e.before.trim() || e.before === e.after,
            ))
        )
          throw Error(
            "Choose a Python file, the exact original text and a different replacement.",
          );
        const trial = await api("repoStart", {
          path: info.path,
          key: info.key,
          task:
            task.trim() ||
            {
              manual: "Verify manual changes",
              check: "Run project tests",
              search: "Repair the failing tests",
            }[mode],
          runner,
          mode,
          scope: mode === "manual" ? [] : scope,
          extra,
          search,
          confirmed: true,
          ...(mode === "manual" ? { edits } : {}),
        });
        if (valid()) location.hash = "project/" + trial.id;
      }),
    );
  }
  home();
}
