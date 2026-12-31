(() => {
  const $ = (selector) => document.querySelector(selector);
  const data = JSON.parse($("#evidence")?.textContent || "null");
  if (!data?.rows?.length) return;
  const { rows, summary, actual, manifest } = data;
  const walkthrough = JSON.parse($("#walkthrough")?.textContent || "null");
  const policies = {
    small: ["0.5B only", "Try a minimal patch with the original code."],
    large: [
      "1.5B only",
      "Write a new solution without seeing the original code.",
    ],
    escalate: [
      "Escalate",
      "If the 0.5B patch fails examples or probes, try a 1.5B rewrite.",
    ],
    repair: [
      "Escalate + repair",
      "Try a 0.5B patch, then a 1.5B rewrite. If both fail, allow one repair.",
    ],
  };
  const stages = { patch: "Patch", rewrite: "Rewrite", repair: "Repair" };
  const outcomes = {
    review: "Awaiting review",
    blocked: "Blocked",
    "audit-failed": "Failed audit",
    incomplete: "Incomplete",
  };
  const symbols = {
    review: '<circle cx="10" cy="10" r="8"/><path d="m6.5 10 2.5 2.5 4.5-5"/>',
    blocked: '<circle cx="10" cy="10" r="8"/><path d="M7 7l6 6M7 13l6-6"/>',
    "audit-failed": '<path d="M6 2h8l4 4v8l-4 4H6l-4-4V6zM10 6v4M10 13.5v.2"/>',
    incomplete: '<circle cx="10" cy="10" r="8"/><path d="M7 10h6"/>',
    down: '<path d="m5 8 5 5 5-5"/>',
    arrow: '<path d="M3 10h14m-6-6 6 6-6 6"/>',
    fail: '<path d="M5 5l10 10M5 15 15 5"/>',
    pass: '<path d="m4 10 4 4 8-8"/>',
    lock: '<rect x="4" y="8" width="12" height="10" rx="2"/><path d="M6.5 8V6a3.5 3.5 0 0 1 7 0v2"/>',
    compare: '<path d="M3 17V9m7 8V3m7 14v-6"/>',
    file: '<path d="M4 2h8l4 4v12H4zM12 2v4h4M7 10h6m-6 4h4"/>',
    code: '<path d="M6 5l-5 5 5 5m8-10 5 5-5 5M12 2 8 18"/>',
  };
  const icon = (name) =>
    `<svg viewBox="0 0 20 20" aria-hidden="true" class="icon ${name}">${symbols[name]}</svg>`;
  // Treat all evidence, including JavaScript bodies, as untrusted text.
  const escape = (value) =>
    String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  const number = (n) => n.toLocaleString("en-US");
  const pad = (n) => String(n).padStart(2, "0");
  const duration = (ms) =>
    ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
  const partial = Object.values(summary).some((stats) => stats.incomplete);
  let policy = "repair";
  let task = 0;
  let stage;
  const decision = () => rows[task].decisions[policy];
  const selectedAttempt = () =>
    rows[task].attempts.find((a) => a.stage === stage);
  const modelSize = (attempt) =>
    escape(attempt.model.split(":").at(-1).toUpperCase());

  function renderPolicies() {
    $("#policies").innerHTML = Object.entries(policies)
      .map(([key, [label]]) => {
        const stats = summary[key];
        const marks = rows.map((row) => {
          const { calls, outcome } = row.decisions[key];
          if (outcome !== "blocked") return outcome;
          const route =
            key === "large"
              ? row.attempts.slice(1, 2)
              : row.attempts.slice(0, calls);
          return route.some((a) => a.visible.passed === a.visible.count)
            ? "near"
            : "blocked";
        });
        const ribbon = marks.map((mark) => `<i class="${mark}"></i>`).join("");
        const near = marks.filter((mark) => mark === "near").length;
        return `<label>
        <input type="radio" name="policy" value="${key}" ${key === policy ? "checked" : ""}>
        <span class="policy-name">${label}</span>
        <span class="ribbon" aria-hidden="true">${ribbon}</span>
        <span class="near-count"><b>${near}</b> passed examples only</span>
        <span class="policy-score">
          <span><b>${stats.solved}</b> / ${stats.tasks} ${partial ? "so far" : "solved"}</span>
          <span><b>${stats.calls}</b> <span class="sr">projected </span>calls</span>
        </span>
      </label>`;
      })
      .join("");
    $("#policies").addEventListener("change", (event) => {
      policy = event.target.value;
      loadTask(task);
    });
  }

  function renderTasks() {
    const counts = summary[policy];
    $("#policy-note").innerHTML = `<span>${policies[policy][1]}</span>
      <div class="report-links">
        ${walkthrough ? `<button data-action="review" aria-haspopup="dialog">${icon("lock")} Human review demo</button>` : ""}
        <button data-action="metrics" aria-haspopup="dialog">${icon("compare")} Compare projections</button>
      </div>`;
    $("#toggle-tasks").innerHTML =
      `Task ${pad(task + 1)} of ${pad(rows.length)} ${icon("down")}`;
    $("#task-list").innerHTML = `<table aria-labelledby="tasks-title">
        <thead class="sr"><tr><th>Task</th><th>Outcome</th></tr></thead>
        <tbody>${rows
          .map((row, index) => {
            const outcome = row.decisions[policy].outcome;
            return `<tr>
            <td><button data-task="${index}" aria-current="${index === task}" aria-describedby="status-${index}">
              <span class="index">${pad(index + 1)}</span>${escape(row.issue.title)}
            </button></td>
            <td id="status-${index}">${icon(outcome)}<span class="sr">${outcomes[outcome]}</span></td>
          </tr>`;
          })
          .join("")}</tbody>
      </table>
      <div class="legend">${[
        ["review", counts.solved],
        ["blocked", counts.unqualified],
        ["audit-failed", counts.auditFailures],
        ["incomplete", counts.incomplete],
      ]
        .filter(([, n]) => n)
        .map(
          ([key, n]) =>
            `<span>${icon(key)}${n} ${outcomes[key].toLowerCase()}</span>`,
        )
        .join("")}</div>`;
  }

  function result(checks) {
    if (!checks) return '<span class="muted" aria-label="Not run">—</span>';
    const pass = checks.passed === checks.count;
    return `<span class="result ${pass ? "success" : "failure"}">${icon(pass ? "pass" : "fail")}${checks.passed}/${checks.count}</span>`;
  }

  function failureCase(failure) {
    return `<code>solve(${escape(failure.args.join(", "))})</code>
      ${icon("arrow")} <span>Returned <b class="failure">${escape(failure.actual)}</b></span>
      <span>Expected <b class="success">${escape(failure.expected)}</b></span>`;
  }

  function verdict() {
    const { selected, outcome } = decision();
    const qualifier = selected ? stages[selected] : "";
    switch (outcome) {
      case "review":
        return `${qualifier} passed selection and the held-back audit. Export requires human approval of the exact revision in the local CLI.`;
      case "audit-failed":
        return `${qualifier} failed the held-back audit. Export is blocked. No further attempts can use these answers.`;
      case "incomplete":
        return "The run is incomplete. There is no patch to export.";
      default:
        return "No candidate in this policy passed every example and boundary probe. Audit and export are blocked.";
    }
  }

  function inPolicy(attempt) {
    const { calls } = decision();
    if (policy === "large") return attempt.stage === "rewrite";
    if (policy === "small") return attempt.stage === "patch";
    return (
      attempt.stage === "patch" ||
      (attempt.stage === "rewrite" ? calls >= 2 : calls >= 3)
    );
  }

  function renderTask() {
    const { issue, original, attempts } = rows[task];
    const { outcome } = decision();
    const failure = original.visible.first || original.probes.first;
    $("#task").innerHTML = `
      <div class="task-heading">
        <h2 id="task-title" tabindex="-1">${escape(issue.title)}</h2>
        <strong class="status ${outcome}">${icon(outcome)} ${outcomes[outcome]}</strong>
      </div>
      <p class="requirement">${escape(issue.requirement)}</p>
      ${
        failure
          ? `<div class="counter">
          <div class="counter-title">
            <strong>Original bug</strong>
            <span>${original.visible.passed}/${original.visible.count} examples passed</span>
            <span>${original.probes.passed}/${original.probes.count} probes passed</span>
          </div>
          <div class="case"><span>First failed ${original.visible.first ? "example" : "probe"}</span>${failureCase(failure)}</div>
        </div>`
          : ""
      }
      <div class="section-head">
        <h3 id="attempts-title">Model attempts</h3>
        <button data-action="checks" aria-haspopup="dialog">${icon("file")} Test inputs</button>
      </div>
      <table class="attempts" aria-labelledby="attempts-title">
        <thead><tr><th>Candidate</th><th>Examples</th><th>Probes</th><th>Audit</th><th>Time</th></tr></thead>
        <tbody>${attempts
          .map((attempt) => {
            const active = inPolicy(attempt);
            return `<tr class="${active ? "" : "skipped"}">
            <th scope="row"><button data-attempt="${attempt.stage}" aria-pressed="${attempt.stage === stage}" aria-controls="diff">
              <span class="selector"></span><span class="action-name">${stages[attempt.stage]}</span>
              <span class="model-size">${modelSize(attempt)}</span>
              ${!active ? '<span class="skip-tag">Skipped</span>' : ""}
            </button></th>
            <td>${result(attempt.visible)}</td><td>${result(attempt.probes)}</td>
            <td>${result(attempt.audit)}</td><td>${duration(attempt.ms)}</td>
          </tr>`;
          })
          .join("")}</tbody>
      </table>
      <div id="diff"></div>
      <div class="verdict">${icon("lock")}<p>${verdict()}</p></div>
      <details><summary>Decision record and model details</summary><div id="trace"></div></details>`;
    renderDiff();
  }

  function renderDiff() {
    const attempt = selectedAttempt();
    if (!attempt) return;
    const { issue } = rows[task];
    const { body, invalid, repairOf, visible, probes, audit } = attempt;
    const same = issue.original === body;
    const failure = visible.first || probes.first || audit?.first;
    const why = invalid
      ? `Invalid candidate. ${escape(invalid)}`
      : failure
        ? `First failed ${visible.first ? "example" : probes.first ? "probe" : "audit check"}`
        : audit
          ? "Passed all checks"
          : "Audit unavailable";
    const bodyLines = (text, kind) =>
      text
        .split("\n")
        .map(
          (line) =>
            `<span class="line ${kind}"><span aria-hidden="true">${kind === "before" ? "−" : kind === "after" ? "+" : ""}</span>${escape(line)}</span>`,
        )
        .join("");
    const change = invalid
      ? '<span class="invalid">No valid replacement body</span>'
      : same
        ? bodyLines(body, "context")
        : bodyLines(issue.original, "before") + bodyLines(body, "after");
    $("#diff").innerHTML = `<div class="code-head">
        <span>${icon("code")} ${escape(attempt.model)}</span>
        <span>${same ? "Unchanged" : invalid ? "Invalid" : "Original → " + stages[stage].toLowerCase()}</span>
      </div>
      <pre><code><span class="fn">export function solve(${escape(issue.params.join(", "))}) {</span>${change}<span class="fn">}</span></code></pre>
      <div class="case"><span>${why}</span>${failure && !invalid ? failureCase(failure) : ""}</div>
      ${!inPolicy(attempt) ? "<p>This attempt was collected for comparison. The selected policy skips it.</p>" : ""}
      ${repairOf ? `<p>${body && body === rows[task].attempts.find((a) => a.stage === repairOf)?.body ? "Repair repeated the rejected " + stages[repairOf].toLowerCase() + " byte for byte after seeing a failure." : "Repair used the rejected " + stages[repairOf].toLowerCase() + " and one failing check."}</p>` : ""}`;
    const { seal, calls } = decision();
    $("#trace").innerHTML =
      `<p>${policies[policy][0]} · ${calls} projected call${calls === 1 ? "" : "s"}</p>
      ${seal ? `<p>Selection seal <code>${escape(seal)}</code></p>` : ""}
      <p>${stages[stage]} · ${escape(attempt.model)} · ${escape(attempt.quantization)} · Ollama ${escape(attempt.runtime)} · ${attempt.ms} ms (load ${attempt.loadMs} ms)</p>
      <p>${number(attempt.inputTokens)} input tokens · ${number(attempt.outputTokens)} output tokens</p>
      <p>Model digest <code>${escape(attempt.modelDigest)}</code></p>
      <p>Model checks run in isolated QuickJS contexts. Only candidates that pass all examples and probes can reach the audit. Each baseline has its own selection. A dash means no audit ran.</p>`;
  }

  function loadTask(index) {
    task = index;
    stage =
      decision().selected ?? rows[task].attempts.filter(inPolicy).at(-1)?.stage;
    renderTasks();
    renderTask();
    $("#notice").textContent =
      `${policies[policy][0]}. ${rows[task].issue.title}. ${verdict()}`;
  }

  function metrics() {
    const all = rows.flatMap((row) => row.attempts);
    const missed = all.filter((a) => !a.clean && !a.visible.first).length;
    const repairs = rows.filter((row) =>
      row.attempts.some((a) => a.stage === "repair"),
    );
    const repeats = repairs.filter((row) => {
      const repair = row.attempts.find((a) => a.stage === "repair");
      return (
        repair.body &&
        repair.body ===
          row.attempts.find((a) => a.stage === repair.repairOf)?.body
      );
    }).length;
    const columns = [
      ["Solved / tasks", (s) => `${s.solved} / ${s.tasks}`],
      ["Qualified", (s) => s.qualified],
      [
        "Failed audit / selected",
        (s) =>
          s.qualified ? `${s.auditFailures} / ${s.qualified}` : "No selections",
      ],
      ["No selection", (s) => s.unqualified],
      ["Incomplete", (s) => s.incomplete],
      ["Projected calls", (s) => s.calls],
      ["Input tokens", (s) => number(s.inputTokens)],
      ["Output tokens", (s) => number(s.outputTokens)],
    ];
    return `<p>${partial ? "Partial run. " : ""}The benchmark recorded both models for every task. The table replays those attempts under four routing policies. Calls and tokens are projections.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Policy comparison">
        <table class="metrics">
          <thead><tr><th>Policy</th>${Object.values(policies)
            .map(([name]) => `<th>${name}</th>`)
            .join("")}</tr></thead>
          <tbody>${columns
            .map(
              ([label, format]) => `<tr><th scope="row">${label}</th>
            ${Object.keys(policies)
              .map(
                (key) =>
                  `<td class="${key === policy ? "chosen" : ""}">${format(summary[key])}</td>`,
              )
              .join("")}
          </tr>`,
            )
            .join("")}</tbody>
        </table>
      </div>
      <h3>Actual collection</h3>
      <p>${actual.calls} calls · ${number(actual.inputTokens)} input tokens · ${number(actual.outputTokens)} output tokens</p>
      <p>${missed} of ${all.length} proposals passed all visible examples but failed a probe. ${repairs.length ? `${repeats} of ${repairs.length} repairs repeated the rejected body byte for byte.` : ""}</p>
      <h3>How to read this run</h3>
      <p>Each mark in a policy strip represents one task, in order. Green means the selected code passed a held-back audit. Blue marks a task where at least one routed attempt passed all examples but none cleared the probes. Stripes mean no attempted solution passed all examples. Red indicates a failed audit.</p>
      <p>Qwen2.5-Coder 0.5B sees the faulty function. The 1.5B rewrite sees only the requirement, signature and examples. If both fail, repair targets the solution with more passing checks. Ties favor 0.5B.</p>
      <p>Each task counts once. Passing the audit permits review. A human must still approve the exact revision locally. This offline report never runs a model or exports a patch.</p>
      <h3>Reproduce the checks</h3>
      <p>Run <code>npm run replay</code> in the installed project to verify the recorded evidence.</p>
      <p>Bundle digest <code>${escape(data.hash)}</code></p>
      <pre>${escape(JSON.stringify(manifest, null, 2))}</pre>`;
  }

  function checks() {
    const { issue } = rows[task];
    return `<p>${escape(issue.title)} · <code>solve(${escape(issue.params.join(", "))})</code></p>
      <p>The initial models saw only examples. The repair could see one failure. Audit answers stayed hidden until selection.</p>
      ${[
        ["Examples", issue.visible],
        ["Boundary probes", issue.probes],
        ["Held-back audit", issue.audit],
      ]
        .map(
          ([name, items]) =>
            `<h3>${name} · ${items.length}</h3><table class="checks">
          <thead><tr><th>Input</th><th>Expected output</th></tr></thead>
          <tbody>${items
            .map(
              ({
                args,
                expected,
              }) => `<tr><td><code>solve(${escape(args.join(", "))})</code></td>
            <td><code>${escape(expected)}</code></td></tr>`,
            )
            .join("")}</tbody>
        </table>`,
        )
        .join("")}`;
  }

  function reviewExample() {
    const { issue, attempts, decision, patch, review } = walkthrough;
    return `<p>A separate recorded example, excluded from both benchmarks. A human decision is still required. This page cannot approve or export code.</p>
      <h3>${escape(issue.title)}</h3>
      <p>${escape(issue.requirement)}</p>
      ${attempts
        .map(
          (a) => `<h3>${stages[a.stage]} · ${escape(a.model)}</h3>
        <pre>${escape(a.body)}</pre>
        <div class="split-counts">Examples ${result(a.visible)} Probes ${result(a.probes)} Audit ${result(a.audit)}</div>
        ${a.visible.first ? `<p>First failure · ${escape(a.visible.first.actual)}</p>` : ""}
        <p class="byline">${duration(a.ms)} · ${number(a.inputTokens)} input and ${number(a.outputTokens)} output tokens</p>`,
        )
        .join("")}
      <h3>${outcomes[decision.outcome]}</h3>
      <p>The review digest binds the original, candidate, contract and checks. The local CLI rechecks them before writing a patch.</p>
      <pre>${escape(patch)}</pre>
      <p>Review digest <code>${escape(review)}</code></p>`;
  }

  function showDialog(action = "metrics") {
    const [heading, render] = {
      checks: ["Test inputs", checks],
      metrics: ["Run details", metrics],
      review: ["Human review demo", reviewExample],
    }[action];
    $("#dialog-heading").textContent = heading;
    $("#dialog-body").innerHTML = render();
    $("dialog").showModal();
    $("dialog").scrollTop = 0;
    $("#dialog-heading").focus({ preventScroll: true });
  }

  $("#open-details").onclick = () => showDialog();
  $("#toggle-tasks").onclick = (event) => {
    const button = event.currentTarget;
    button.setAttribute(
      "aria-expanded",
      String(button.getAttribute("aria-expanded") !== "true"),
    );
  };
  $("#workspace").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { task: index, attempt, action } = button.dataset;
    if (index != null) {
      loadTask(Number(index));
      $("#toggle-tasks").setAttribute("aria-expanded", "false");
      $("#task-title").focus({ preventScroll: true });
      $("#task-title").scrollIntoView({ block: "nearest" });
    } else if (attempt) {
      stage = attempt;
      document
        .querySelectorAll("[data-attempt]")
        .forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      renderDiff();
      $("#notice").textContent =
        `Showing ${stages[attempt]} diff. ${$("#diff .case").textContent}`;
    } else if (action) {
      showDialog(action);
    }
  });

  renderPolicies();
  loadTask(task);
  $("#empty").hidden = true;
  $("#workspace").hidden = false;
  $("#partial").hidden = !partial;
  $("#open-details").hidden = false;
})();
