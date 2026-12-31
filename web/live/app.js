import { repositoryPage } from "./repo.js";
const $ = (selector) => document.querySelector(selector);
const view = $("#view");
const dialog = $("dialog");
const token = $('meta[name="patchtrial-session"]').content;
const h = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const paths = {
  run: "M5 3.5 16 10 5 16.5z",
  check: "M3 10 8 15 17 5",
  code: "M6 5 1 10 6 15 M14 5 19 10 14 15 M11 3 9 17",
  chevron: "M5 8 10 13 15 8",
  reset: "M2 4v5h5 M3 8a7 7 0 1 1 1 7",
  arrow: "M3 10h14m-6-6 6 6-6 6",
  lock: "M4 9h12v9H4z M6 9V6a4 4 0 0 1 8 0v3 M10 13v1",
  edit: "m3 13 10-10 4 4-10 10H3z m8-8 4 4",
  fork: "M5 3v12a2 2 0 1 0 2-2H5c7 0 10-2 10-6 M15 3a2 2 0 1 0 .01 0Z",
  box: "M3 6 10 2l7 4v8l-7 4-7-4z M3 6l7 4 7-4M10 10v8",
  list: "M7 5h11M7 10h11M7 15h11M2 5h1M2 10h1M2 15h1",
  plus: "M10 3v14M3 10h14",
  shield: "M10 2 3 5v5q0 5 7 8 7-3 7-8V5z M7 10l2 2 4-4",
};
const icon = (key) =>
  `<svg aria-hidden="true" class="icon" viewBox="0 0 20 20"><path d="${paths[key]}"/></svg>`;
const labels = {
  visible: "Examples",
  probes: "Boundary probes",
  audit: "Final audit",
  patch: "Minimal patch",
  rewrite: "Fresh rewrite",
  repair: "Guided repair",
};
const groups = ["visible", "probes", "audit"];
const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
const time = (t) =>
  new Date(t).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const when = (t) =>
  new Date(t).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  }) +
  " · " +
  time(t);
const waiting = (s) => s === "queued" || s === "running";
const modeName = (r) => (r.comparison ? "Blind review" : "Repair");
const status = (s) =>
  `<span class="pill ${waiting(s) ? "info" : s === "awaiting review" ? "ready" : s === "blocked" || s === "failed" ? "bad" : ""}">${h(capitalize(s))}</span>`;
const button = (id, label, cls = "") =>
  `<button id="${id}" class="${cls}">${label}</button>`;
const pre = (s) => `<pre>${h(s)}</pre>`;
const invocation = (args) => "solve(" + args.join(", ") + ")";
const signature = (issue) =>
  "export function solve(" + issue.params.join(", ") + ") {";
const details = (title, content) =>
  `<details><summary>${title}${icon("chevron")}</summary><div class="inside">${content}</div></details>`;
const on = (id, fn) => {
  const el = $("#" + id);
  if (el) el.onclick = fn;
};
async function api(action, params = {}) {
  const res = await fetch("/api", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PatchTrial-Session": token,
    },
    body: JSON.stringify({ action, ...params }),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(Error(data.error), { status: res.status });
  return data;
}
function report(error) {
  const target = dialog.open ? $("#dialog-alert") : $("#alert");
  target.hidden = !error;
  target.textContent = error?.message || "";
  if (error) target.scrollIntoView({ block: "nearest" });
}
async function action(e, fn) {
  const b = e.currentTarget;
  b.disabled = true;
  report();
  try {
    await fn();
  } catch (err) {
    report(err);
  } finally {
    b.disabled = false;
  }
}
function openDialog(title, content) {
  $("#dialog-alert").hidden = true;
  $("#dialog-title").textContent = title;
  $("#dialog-body").innerHTML = content;
  if (!dialog.open) dialog.showModal();
}
on("close", () => dialog.close());
let examples,
  profiles,
  draft,
  tests,
  models,
  mode = "repair",
  testVersion = 0,
  page = 0,
  timer;
function availability() {
  const names = models?.models;
  return mode === "repair"
    ? names?.every((m) => m.available)
    : names?.[1]?.available;
}
async function refreshModels() {
  models = await api("models");
  const n = models.models.filter((m) => m.available).length;
  $("#models").innerHTML =
    `<i class="dot ${n ? "online" : ""}"></i>${!models.online ? "Ollama offline" : n === 1 ? "1 model ready" : n + " models ready"} ${icon("chevron")}`;
  if ($("#pipeline")) pipeline();
}
function modelInfo() {
  if (!models) return;
  openDialog(
    "Local models",
    `<p>PatchTrial uses Ollama on this machine. You can run function checks even while the models are offline.</p>
 ${models.models.map((m) => `<div class="row model"><code>${h(m.name)}</code><strong>${m.available ? "Ready" : "Unavailable"}</strong></div>`).join("")}
 <p>${models.online ? "Function repairs use both sizes. Repository repairs and blind reviews use the larger model." : "Start your local Ollama service, then check again."}</p>
 <div class="buttons">${button("refresh", icon("reset") + " Check again")}</div>`,
  );
  on("refresh", (e) =>
    action(e, async () => {
      await refreshModels();
      if (dialog.open && $("#refresh") === e.target.closest("button"))
        modelInfo();
    }),
  );
}
on("models", modelInfo);
function pipeline() {
  const repair = mode === "repair";
  const steps = repair
    ? [
        [labels.patch, "Qwen2.5 Coder · 0.5B", "Change the existing function."],
        [
          labels.rewrite,
          "Qwen2.5 Coder · 1.5B",
          "If the patch fails, start from scratch.",
        ],
        [
          labels.repair,
          "Qwen2.5 Coder · 1.5B",
          "If both fail, retry the stronger candidate with one failing case.",
        ],
      ]
    : profiles.map((p, i) => [
        p.name + " · v" + p.version,
        "Qwen2.5 Coder · 1.5B",
        [
          "Check the implementation against the requirement.",
          "Assess correctness and code quality.",
          "Look for errors at the edges of the input range.",
        ][i],
      ]);
  const available = availability();
  $("#pipeline").innerHTML = `
 <div class="row"><h2>${icon("fork")}Workflow</h2><span class="muted small">${repair ? "Up to 3" : "3"} calls</span></div>
 <div class="segment" role="group" aria-label="Workflow">${["repair", "review"].map((m) => `<button id="${m}" aria-pressed="${mode === m}">${m === "repair" ? "Repair" : "Blind review"}</button>`).join("")}</div>
 <ol class="steps">${steps.map(([title, model, desc], i) => `<li><span>${i + 1}</span><div><strong>${h(title)}</strong><div class="modelname">${model}</div><p>${desc}</p></div></li>`).join("")}</ol>
 <div class="note">${icon("shield")}<span>${repair ? "Only a candidate that passes all three test groups can reach you for approval." : "Reviewers see the same code and examples. We lock all three responses before checking their claims."}</span></div>
 <button class="primary full" id="start" ${available ? "" : "disabled"}>${icon("run")}${repair ? "Start repair" : "Run blind review"}</button>
 ${available ? "" : models ? button("resolve", "Check model availability", "plain full") : '<p role="status">Looking for local models…</p>'}`;
  for (const m of ["repair", "review"])
    on(m, () => {
      mode = m;
      pipeline();
      $("#" + m).focus();
    });
  on("resolve", modelInfo);
  on("start", (e) =>
    action(e, async () => {
      const p = page;
      const r = await api("start", { mode, issue: draft });
      if (p === page) location.hash = "run/" + r.id;
    }),
  );
}
function failure(v) {
  const f = v?.first;
  return f
    ? `<div class="failure"><strong>${h(invocation(f.args))}</strong><span>Expected <b>${h(f.expected)}</b></span><span>Received <b>${h(f.actual)}</b></span></div>`
    : "";
}
function count(v) {
  return v
    ? `<span class="score ${v.first ? "bad" : "good"}">${v.passed}/${v.count} passed</span>`
    : "";
}
function checkRows(issue, results) {
  return groups
    .map((key) => {
      const items = issue[key],
        v = results?.[key];
      const state = v
        ? count(v)
        : `<span class="muted small">${items.length} cases${key === "audit" ? " · held back" : ""}</span>`;
      const rows = items
        .map(
          (c) =>
            `<div class="case"><code>${h(invocation(c.args))}</code> <span>expects <code>${h(c.expected)}</code></span></div>`,
        )
        .join("");
      return details(`<span>${labels[key]}</span>${state}`, rows) + failure(v);
    })
    .join("");
}
function renderChecks() {
  $("#cases").innerHTML = checkRows(draft, tests);
}
let previousCheck = Promise.resolve();
async function checkDraft() {
  const version = ++testVersion,
    p = page;
  const b = $("#check");
  b.disabled = true;
  b.textContent = "Checking…";
  try {
    // Coalesce quick switches. A prior page may still be finishing its last check.
    const task = previousCheck.then(async () => {
      for (let i = 0; version === testVersion && page === p; i++) {
        try {
          return await api("check", { issue: draft });
        } catch (err) {
          if (err.status !== 409 || i >= 8) throw err;
          await new Promise((resolve) => setTimeout(resolve, 100 + i * 90));
        }
      }
    });
    previousCheck = task.catch(() => {});
    const result = await task;
    if (version === testVersion && page === p) {
      tests = result;
      renderChecks();
    }
  } catch (err) {
    if (version === testVersion && page === p) report(err);
  } finally {
    b.disabled = false;
    b.innerHTML = icon("run") + "Run checks";
  }
}
function edit() {
  openDialog(
    "Edit contract",
    `<p>Paste a contract or change this one. Use 1–8 integer inputs and an integer result. Each test group needs distinct inputs.</p>
 <textarea class="json" id="json" spellcheck="false" aria-label="Contract JSON"></textarea>
 <div class="buttons">${button("cancel", "Cancel")}${button("save", "Use contract", "primary")}</div>`,
  );
  $("#json").value = JSON.stringify(draft, null, 2);
  on("cancel", () => dialog.close());
  on("save", (e) =>
    action(e, async () => {
      let issue;
      try {
        issue = JSON.parse($("#json").value);
      } catch {
        throw Error("Invalid JSON. Check the quotes, brackets and commas.");
      }
      const field = $("#json");
      const validated = await api("validate", { issue });
      if (!dialog.open || $("#json") !== field) return;
      dialog.close();
      useDraft(validated);
    }),
  );
}
function useDraft(issue, builtin = false) {
  draft = structuredClone(issue);
  tests = undefined;
  testVersion++;
  editor();
  if (builtin) checkDraft();
}
function editor() {
  const index = examples.findIndex(
    (s) => JSON.stringify(s) === JSON.stringify(draft),
  );
  view.innerHTML = `<div class="heading"><h1>New trial</h1><div class="buttons">
 <label for="example">Load example</label><select id="example">${index < 0 ? '<option value="" selected disabled>Custom function</option>' : ""}${examples.map((s, i) => `<option value="${i}" ${i === index ? "selected" : ""}>${h(s.title)}</option>`).join("")}</select>
 </div></div>
 <div class="layout"><section class="panel pad">
 <div class="row"><h2>${icon("code")}${h(draft.title)}</h2>${button("edit", icon("edit") + "Edit contract", "plain")}</div>
 <label class="field" for="spec">Requirement</label>
 <textarea rows="2" id="spec" maxlength="2400"></textarea>
 <div class="editor">
 <div class="tab"><span><b>JS</b>solve.js</span><span>Function body</span></div>
 <div class="code">
 <div><span class="num">1</span><span><em>export function</em> <b>solve</b>(${h(draft.params.join(", "))}) {</span></div>
 <div><span class="num" id="lines">2</span><textarea id="body" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Function body" maxlength="2400" rows="1"></textarea></div>
 <div><span class="num" id="end">3</span>}</div>
 </div></div>
 <div class="row checkhead"><h2>${icon("list")}Test cases</h2>${button("check", icon("run") + "Run checks")}</div>
 <div id="cases" aria-live="polite"></div>
 </section><aside class="panel pad" id="pipeline"></aside></div>`;
  $("#example").onchange = (e) => {
    report();
    useDraft(examples[e.target.value], true);
    $("#example").focus({ preventScroll: true });
  };
  const spec = $("#spec"),
    body = $("#body");
  spec.value = draft.requirement;
  body.value = draft.original;
  function resize() {
    for (const el of [spec, body]) {
      el.rows = 1;
      const style = getComputedStyle(el);
      el.rows = Math.ceil(
        (el.scrollHeight -
          parseFloat(style.paddingTop) -
          parseFloat(style.paddingBottom)) /
          parseFloat(style.lineHeight),
      );
    }
    const n = body.value.split("\n").length;
    $("#lines").textContent = Array.from({ length: n }, (_, i) => i + 2).join(
      "\n",
    );
    $("#end").textContent = n + 2;
  }
  function update() {
    draft.requirement = spec.value;
    draft.original = body.value;
    if ($("#example").value !== "") {
      const custom = new Option("Custom function", "", true, true);
      custom.disabled = true;
      $("#example").add(custom, 0);
      $("#example").value = "";
    }
    tests = undefined;
    testVersion++;
    report();
    renderChecks();
    resize();
  }
  resize();
  spec.oninput = body.oninput = update;
  on("edit", edit);
  on("check", () => {
    report();
    checkDraft();
  });
  renderChecks();
  pipeline();
}
function historyPage(rows) {
  view.innerHTML = `<div class="heading"><div><h1>Run history</h1><a href="#repositories">See repository trials →</a></div><a class="button primary" href="#new">${icon("plus")}New trial</a></div>
 <section class="panel pad"><div class="row"><h2>Function runs</h2><span class="muted small">${rows.length === 100 ? "Latest 100" : rows.length + " saved"}</span></div>
 ${rows.length ? rows.map((r) => `<a class="entry" href="#run/${h(r.id)}"><div><strong>${h(r.title)}</strong><small>${when(r.created)}</small></div><span>${modeName(r)}${r.status === "reviewed" ? `<small class="${r.passed ? "good" : "bad"}">${r.passed ? "Checks passed" : "Checks failed"}</small>` : ""}</span><span>${r.calls} / 3 calls</span>${status(r.status)}${icon("arrow")}</a>`).join("") : `<div class="empty">${icon("box")}<h3>No trials yet</h3><p>Start a repair or blind review to save your first run.</p><a href="#new">Open workspace</a></div>`}</section>`;
}
function diff(s, body) {
  if (s.original === body)
    return (
      "<p>Unchanged from the original.</p>" +
      pre(signature(s) + "\n" + body + "\n}")
    );
  const marked = (text, sign) =>
    h(text)
      .split("\n")
      .map((line) => sign + " " + line)
      .join("\n");
  return `<pre class="diff"><span>  ${h(signature(s))}</span><span class="minus">${marked(s.original, "−")}</span><span class="plus">${marked(body, "+")}</span><span>  }</span></pre>`;
}
const usage = (a) =>
  `<div class="usage">${h(a.model)} · ${a.inputTokens} in / ${a.outputTokens} out · ${a.ms} ms</div>`;
function candidate(r, a) {
  return `<article class="candidate"><div class="row"><h3>${labels[a.stage]}</h3>
 ${r.decision?.selected === a.stage ? '<span class="pill info">Selected</span>' : ""}</div>
 ${usage(a)}
 ${a.invalid ? `<p>${h(a.invalid)}</p>${pre(a.rejectedText)}` : diff(r.issue, a.body)}
 ${checkRows(r.issue, a)}
 ${!waiting(r.status) && !a.invalid && a.body.length <= 2400 ? `<button data-compare="${a.stage}" class="plain">${icon("shield")}Open candidate in blind review</button>` : ""}</article>`;
}
function results(r) {
  if (!r.attempts.length)
    return `<p>${waiting(r.status) ? "Waiting for the first candidate…" : "No candidate returned."}</p>`;
  const attempts = r.attempts.toReversed();
  return attempts
    .map((a, i) =>
      i === 0
        ? candidate(r, a)
        : details("Earlier attempt · " + labels[a.stage], candidate(r, a)),
    )
    .join("");
}
function reviewerName(row) {
  return h(
    profiles.find((p) => p.digest === row.profileDigest)?.name ?? row.profileId,
  );
}
function agreement(row, c) {
  if (!["reject", "accept"].includes(row.verdict)) return "No decision";
  return (row.verdict === "reject") === (!c.checks.clean || !!c.audit.first)
    ? "Matches checks"
    : "Disagrees with checks";
}
function pairPage(runs) {
  const [first, second] = runs.sort((a, b) => a.created - b.created);
  if (
    !first.comparison?.group ||
    first.comparison.group !== second.comparison?.group ||
    first.issue.original === second.issue.original
  )
    throw Error(
      "Choose different functions reviewed against the same contract, model and profiles.",
    );
  const cells = (fn) =>
    runs.map((r) => `<td>${fn(r.comparison, r)}</td>`).join("");
  const score = (c) => {
    const groups = [c.checks.visible, c.checks.probes, c.audit];
    const passed = groups.reduce((n, g) => n + g.passed, 0);
    const total = groups.reduce((n, g) => n + g.count, 0);
    return `<strong class="${passed === total ? "good" : "bad"}">${passed} / ${total} passed</strong>`;
  };
  const decisions = first.comparison.rows
    .map(
      (a, i) =>
        `<tr><th scope="row">${reviewerName(a)}</th>${cells((c) => {
          const row = c.rows[i],
            label = agreement(row, c);
          return `<strong>${h(capitalize(row.verdict))}</strong><small class="${label.startsWith("Disagrees") ? "bad" : ""}">${label}</small>`;
        })}</tr>`,
    )
    .join("");
  view.innerHTML = `<div class="heading"><div><a class="back" href="#history">← Run history</a><h1>Review comparison</h1></div><a class="button" href="#new">${icon("plus")}New trial</a></div>
 <section class="panel pad pair"><h2>${icon("code")}${h(first.issue.title)}</h2><p>${h(first.issue.requirement)}</p>
 ${diff(first.issue, second.issue.original)}
 <table><caption>Same checks, reviewer versions and local model</caption><thead><tr><th scope="col">Evidence</th><th scope="col">Earlier</th><th scope="col">Later</th></tr></thead>
 <tbody><tr><th scope="row">Test cases</th>${cells(score)}</tr>${decisions}
 <tr><th scope="row">Full results</th>${cells((c, r) => `<a href="#run/${h(r.id)}">Open run</a><small>${when(r.created)}</small>`)}</tr>
 </tbody></table></section>`;
}
function predictions(r) {
  const c = r.comparison;
  if (!c.rows)
    return `<p role="status">${c.received} of 3 responses recorded. Predictions stay hidden until all reviews are locked and checked.</p>`;
  return (
    `<p>${h(r.reason)}</p>${pre(r.issue.original)}${checkRows(r.issue, { ...c.checks, audit: c.audit })}` +
    c.rows
      .map((a) => {
        const agrees = agreement(a, c);

        return `<article class="prediction"><div class="row"><h3>${reviewerName(a)}</h3><span class="pill">${h(capitalize(a.verdict))}</span></div>
   <p>${h(a.reason)}</p><strong class="${agrees.startsWith("Disagrees") ? "bad" : ""}">${agrees}</strong>
   ${a.witness ? `<p>Proposed <code>${h(invocation(a.witness.args))} → ${h(a.witness.expected)}</code> · ${h(a.witnessStatus)}</p>` : ""}
   ${a.warning ? `<p>${h(a.warning)}</p>` : ""}
   ${usage(a)}</article>`;
      })
      .join("") +
    details("Locked review digest", pre(c.seal))
  );
}
function reviewDialog(r, kind) {
  const exporting = kind === "export";
  const chosen = r.attempts.find((a) => a.stage === r.decision.selected);
  openDialog(
    exporting ? "Export this patch?" : "Reject this patch?",
    `
 ${diff(r.issue, chosen.body)}
 <p>${exporting ? "PatchTrial will repeat the checks and save a patch to the local exports folder. Your source files stay unchanged." : "This closes the review without exporting a patch. The result stays in your history."}</p>
 ${exporting ? pre(".patchtrial/live/exports/" + r.id + ".patch") : ""}
 <strong>Review digest</strong>${pre(r.review)}
 <div class="buttons">${button("cancel", "Cancel")}${button("confirm", exporting ? "Confirm local export" : "Confirm rejection", "primary")}</div>`,
  );
  on("cancel", () => dialog.close());
  $("#cancel").focus();
  on("confirm", (e) =>
    action(e, async () => {
      const current = page;
      const result = await api("decide", {
        decision: kind,
        confirmed: true,
        id: r.id,
        digest: r.review,
      });
      if (current === page) {
        dialog.close();
        runPage(result);
      }
    }),
  );
}
function gate(r) {
  if (r.status === "exported")
    return pre(".patchtrial/live/exports/" + r.id + ".patch");
  if (r.status !== "awaiting review") return "";
  const same =
    r.attempts.find((a) => a.stage === r.decision.selected)?.body ===
    r.issue.original;
  return `<div class="gate">${same ? "<p>No changes to export. The model returned the original function.</p>" : button("export", icon("check") + "Review export", "primary full")}${button("reject", "Reject patch", "full")}</div>`;
}
function runPage(r) {
  const busy = waiting(r.status),
    c = r.comparison;
  const events = r.events.toReversed();
  const last = events[0];
  const progress = c?.rows
    ? `${c.rows.filter((a) => agreement(a, c) === "Matches checks").length} of 3 decisions match the checks.`
    : r.status === "awaiting review"
      ? "All three test groups passed. Inspect the candidate before exporting."
      : r.canResume
        ? "This run was interrupted. You can resume it with the remaining call budget."
        : busy
          ? capitalize(last.kind) + " " + (labels[last.detail] ?? last.detail)
          : r.reason;
  const focusActivity = document.activeElement === $(".activity");
  const scroll = $(".activity")?.scrollTop || 0;
  const saved = new Set(
    [...view.querySelectorAll("details[open]")].map(
      (el) => el.querySelector("summary").textContent,
    ),
  );
  view.innerHTML = `<div class="heading"><div><a class="back" href="#history">← Run history</a><h1>${h(r.issue.title)}</h1></div>${button("clone", icon("edit") + "Edit and rerun")}</div>
 <div class="layout results">
 <section class="panel pad"><div class="row"><h2>${icon(c ? "shield" : "code")}${c ? "Blind review" : "Repair candidates"}</h2>${status(r.status)}</div>
 ${c ? predictions(r) : results(r)}
 ${details("Original function", `<p>${h(r.issue.requirement)}</p>${pre(signature(r.issue) + "\n" + r.issue.original + "\n}")}`)}
 </section>
 <aside class="panel pad">
 <div class="row"><h2>${icon("fork")}Run details</h2><span class="muted small">${r.reserved} / 3 calls</span></div>
 <p role="status" class="note">${busy && !r.canResume ? '<i class="spinner"></i>' : icon("shield")}<span>${h(progress)}</span></p>
 ${c?.other ? `<a class="button compare" href="#compare/${h(c.other)}/${h(r.id)}">Compare versions ${icon("arrow")}</a>` : ""}
 ${r.canResume ? button("resume", "Resume trial", "primary full") : ""}${gate(r)}
 <h3>Activity</h3>
 <ol class="activity" tabindex="0" aria-label="Run activity, newest first">${events.map((ev) => `<li><time>${time(ev.at)}</time><div>${h(capitalize(ev.kind))}${ev.detail ? `<small>${h(ev.detail)}</small>` : ""}</div></li>`).join("")}</ol>
 <small>${when(r.created)}</small><code class="runid">${h(r.id)}</code>
 </aside></div>`;
  $(".activity").scrollTop = scroll;
  if (focusActivity) $(".activity").focus({ preventScroll: true });
  for (const el of view.querySelectorAll("details"))
    if (saved.has(el.querySelector("summary").textContent)) el.open = true;
  for (const btn of view.querySelectorAll("[data-compare]"))
    btn.onclick = () => {
      const a = r.attempts.find((a) => a.stage === btn.dataset.compare);
      mode = "review";
      draft = { ...structuredClone(r.issue), original: a.body };
      tests = { visible: a.visible, probes: a.probes };
      location.hash = "new";
    };
  on("clone", () => {
    mode = c ? "review" : "repair";
    draft = structuredClone(r.issue);
    tests = undefined;
    location.hash = "new";
  });
  on("export", () => reviewDialog(r, "export"));
  on("reject", () => reviewDialog(r, "reject"));
  on("resume", (e) =>
    action(e, async () => {
      const p = page;
      const next = await api("resume", { id: r.id });
      if (page === p) {
        runPage(next);
        poll(p, r.id);
      }
    }),
  );
}
function poll(p, id, previous) {
  timer = setTimeout(async () => {
    try {
      const r = await api("detail", { id });
      if (p !== page) return;
      if (
        !previous ||
        previous.events.length !== r.events.length ||
        previous.canResume !== r.canResume
      )
        runPage(r);
      if (waiting(r.status) && !r.canResume) poll(p, id, r);
    } catch (err) {
      if (p === page) report(err);
    }
  }, 550);
}
async function navigate() {
  const p = ++page;
  clearTimeout(timer);
  dialog.close();
  report();
  const hash = location.hash.slice(1);
  const repo = hash === "repositories" || hash.startsWith("project/");
  $("#repositories").setAttribute("aria-current", repo ? "page" : "false");
  const history = hash === "history",
    pair = hash.startsWith("compare/"),
    run = hash.startsWith("run/") || pair;
  $("#workspace").setAttribute(
    "aria-current",
    !repo && !history && !run ? "page" : "false",
  );
  $("#history").setAttribute("aria-current", history || run ? "page" : "false");
  document.title =
    (repo
      ? "Repository repairs"
      : history
        ? "History"
        : run
          ? "Trial result"
          : "Workspace") + " · PatchTrial";
  $("#content").focus({ preventScroll: true });
  window.scrollTo(0, 0);
  try {
    if (repo) {
      await repositoryPage(
        {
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
          valid: () => p === page,
        },
        hash,
      );
    } else if (history || run) {
      view.innerHTML = '<p role="status">Loading local runs…</p>';
      if (history) {
        const rows = await api("history");
        if (p === page) historyPage(rows);
      } else if (pair) {
        const ids = hash.split("/").slice(1);
        if (ids.length !== 2) throw Error("Invalid comparison link");
        const pair = await Promise.all(ids.map((id) => api("detail", { id })));
        if (p === page) pairPage(pair);
      } else {
        const r = await api("detail", { id: hash.slice(4) });
        if (p !== page) return;
        runPage(r);
        if (waiting(r.status) && !r.canResume) poll(p, r.id, r);
      }
    } else if (!draft) useDraft(examples[0], true);
    else editor();
  } catch (err) {
    if (p === page) {
      view.innerHTML = repo
        ? '<a href="#repositories">Repository repairs</a>'
        : '<p><a href="#history">Return to run history</a></p>';
      report(err);
    }
  }
}
try {
  ({ examples, profiles } = await api("init"));
  window.addEventListener("hashchange", navigate);
  await navigate();
  await refreshModels();
  if (!models.online) setTimeout(() => refreshModels().catch(report), 2000);
} catch (err) {
  report(err);
}
