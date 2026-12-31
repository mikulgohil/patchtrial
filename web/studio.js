// Agent Studio reads sealed records. No model requests or HTML from providers.
(() => {
  const $ = (selector) => document.querySelector(selector);
  const read = (id) => JSON.parse($(id)?.textContent || "null");
  const experiment = read("#reviewers");
  const team = read("#team");
  const cases = experiment?.cases ?? [];
  const rows = experiment?.rows ?? [];
  const reviewers = experiment?.manifest?.profiles ?? [];
  const runs = team?.runs ?? [];
  const profiles = [...reviewers];
  for (const profile of [runs[0]?.repair, ...(team?.profiles ?? [])]) {
    if (profile && !profiles.some((p) => p.digest === profile.digest))
      profiles.push(profile);
  }

  const esc = (value) =>
    String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  const count = (n) => (Number.isFinite(n) ? n.toLocaleString("en-US") : "—");
  const tokens = (row) => count(row.inputTokens + row.outputTokens);
  const duration = (ms) =>
    Number.isFinite(ms) ? (ms / 1000).toFixed(2) + " s" : "—";
  const code = (
    issue,
    body,
  ) => `<pre class="source"><code>function solve(${esc(issue.params.join(", "))}) {
${esc(body)}
}</code></pre>`;
  const view = $("#studio-view");
  let filter = "all";
  let candidate = null;
  let selected = 0;
  let revealed = false;
  let definition = 0;
  let run = runs.length - 1;
  let previousButton = null;
  const trial = read("#evidence");
  const taskOrder = new Map(
    trial?.rows.map((row, i) => [row.issue.id, i]) ?? [],
  );
  const tasks = [
    ...new Map(cases.map((c) => [c.issue.id, c.issue])).values(),
  ].sort((a, b) => (taskOrder.get(a.id) ?? 0) - (taskOrder.get(b.id) ?? 0));
  const nFaulty = cases.filter((c) => c.faulty).length;
  const nControls = cases.length - nFaulty;
  const prediction = (c, p) =>
    rows.find((r) => r.caseId === c.id && r.profileId === p.id);
  const paired = (issue) =>
    [true, false].map((faulty) =>
      cases.find((c) => c.issue.id === issue.id && c.faulty === faulty),
    );
  const pair = (c) =>
    cases.find((twin) => twin.issue.id === c.issue.id && twin.id !== c.id);
  const first =
    cases.find((c) => c.faulty && c.issue.id === "parking") ?? cases[0];
  const summary = experiment?.summary ?? {};
  const recorded = reviewers.length && rows.length && cases.length;
  const partial =
    cases.length !== 24 ||
    reviewers.length !== 3 ||
    rows.length !== 72 ||
    rows.some((row) => row.verdict === "error") ||
    reviewers.some((p) => !summary[p.id]);
  const partialNotice = partial
    ? '<p class="warning">Partial comparison. Missing or failed model calls remain unscored.</p>'
    : "";
  const labels = {
    accept: "Accept",
    reject: "Reject",
    uncertain: "Uncertain",
    invalid: "Invalid",
    error: "Error",
  };
  const result = (row) =>
    row ? (labels[row.verdict] ?? "Invalid") : "Missing";
  const inconclusive = (row) =>
    !row || !["accept", "reject"].includes(row.verdict);
  const positive = (c, r) => r?.verdict === (c.faulty ? "reject" : "accept");
  const disagreements = (c) =>
    new Set(
      reviewers
        .map((p) => prediction(c, p)?.verdict)
        .filter((v) => ["accept", "reject", "uncertain"].includes(v)),
    ).size > 1;
  const filters = {
    all: ["All pairs", () => true],
    missed: ["Missed faults", (c, r) => c.faulty && r?.verdict === "accept"],
    alarm: ["False alarms", (c, r) => !c.faulty && r?.verdict === "reject"],
    disagree: ["Disagreements", (c) => disagreements(c)],
    unclear: ["Inconclusive", (_, r) => inconclusive(r)],
  };
  const shortName = (p) =>
    ({
      "general-reviewer": "General",
      "agency-code-reviewer": "Agency",
      "boundary-reviewer": "Boundary",
      repair: "Repair",
    })[p.id] ?? esc(p.name);
  const name = (p) =>
    `${esc(p.name)} <span class="version">v${esc(p.version)}</span>`;
  const badge = (p) =>
    `<span class="agent-symbol" aria-hidden="true">${shortName(p).slice(0, 1)}</span>`;
  const verdictBadge = (c, row) => {
    const kind = inconclusive(row)
      ? "unclear"
      : positive(c, row)
        ? "right"
        : "wrong";
    const symbol = { unclear: "?", right: "✓", wrong: "×" }[kind];
    return `<span class="prediction ${kind}"><span aria-hidden="true">${symbol}</span>${result(row)}</span>`;
  };
  const title = (heading, subheading) => `<div class="studio-title">
    <h2 tabindex="-1">${heading}</h2><p>${subheading}</p></div>`;
  const empty = (message) => `<p class="sheet missing">${message}</p>`;

  function meter(total, denominator, kind) {
    return `<span class="score-meter ${kind}" aria-hidden="true">${Array.from(
      { length: denominator },
      (_, index) => `<i class="${index < total ? "filled" : ""}"></i>`,
    ).join("")}</span>`;
  }
  function comparisonTable() {
    return `<div class="sheet scores">
      <table aria-label="Review results by profile">
        <thead><tr><th>Reviewer</th><th>Defects caught</th><th>False approvals</th><th>False alarms</th><th>Verified witnesses</th><th>Tokens</th></tr></thead>
        <tbody>${reviewers
          .map((profile, index) => {
            const s = summary[profile.id];
            return `<tr>
            <th scope="row"><button data-profile="${index}">${badge(profile)}<span>${name(profile)}</span></button></th>
            <td data-label="Defects caught"><b>${count(s?.caught)}</b> / ${nFaulty}${meter(s?.caught, nFaulty, "positive")}</td>
            <td data-label="False approvals"><b>${count(s?.falseApprovals)}</b> / ${nFaulty}${meter(s?.falseApprovals, nFaulty, "negative")}</td>
            <td data-label="False alarms"><b>${count(s?.falseAlarms)}</b> / ${nControls}${meter(s?.falseAlarms, nControls, "negative")}</td>
            <td data-label="Verified witnesses"><b>${count(s?.verified)}</b> / ${nFaulty}${meter(s?.verified, nFaulty, "positive")}</td>
            <td data-label="Tokens">${s ? tokens(s) : "—"}</td>
          </tr>`;
          })
          .join("")}</tbody>
      </table>
      <details>
        <summary>Decision counts, paired results and cost</summary>
        <p>Each reviewer sees the same ${cases.length} candidates once. Wins and losses compare exact verdicts with the general reviewer on the same candidate. An uncertain, invalid or missing response earns no credit.</p>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Detailed costs and counts">
          <table class="full-scores"><thead><tr><th>Measure</th>${reviewers.map((p) => `<th>${shortName(p)}</th>`).join("")}</tr></thead>
          <tbody>${[
            ["Exact verdicts", (s) => count(s.exact) + " / " + cases.length],
            ["Controls accepted", (s) => count(s.accepted) + " / " + nControls],
            [
              "Verified / rejections",
              (s, p) =>
                s.rejections
                  ? count(
                      rows.filter(
                        (r) =>
                          r.profileId === p.id &&
                          r.verdict === "reject" &&
                          r.witnessStatus === "verified",
                      ).length,
                    ) +
                    " / " +
                    count(s.rejections)
                  : "No rejections",
            ],
            ["Completed", (s) => count(s.completed)],
            ["Uncertain", (s) => count(s.uncertain)],
            ["Malformed", (s) => count(s.malformed)],
            ["Infrastructure errors", (s) => count(s.errors)],
            [
              "Wins / ties / losses",
              (s) => [s.wins, s.ties, s.losses].map(count).join(" / "),
            ],
            ["Calls", (s) => count(s.calls)],
            ["Input tokens", (s) => count(s.inputTokens)],
            ["Output tokens", (s) => count(s.outputTokens)],
            ["Wall time", (s) => duration(s.wallMs)],
            ["Model time", (s) => duration(s.ms)],
            ["Load time", (s) => duration(s.loadMs)],
          ]
            .map(
              ([label, metric]) =>
                `<tr><th>${label}</th>${reviewers.map((p) => `<td>${summary[p.id] ? metric(summary[p.id], p) : "—"}</td>`).join("")}</tr>`,
            )
            .join("")}</tbody>
          </table>
        </div>
        <p>Faults and controls form ${tasks.length} pairs. Each instruction bundle differs in both length and wording. No memory or repair is used. These results describe this model and these synthetic tasks.</p>
        <p>Model digest <code>${esc(experiment.manifest.modelDigest)}</code></p>
        <p>Evidence digest <code>${esc(experiment.hash)}</code></p>
      </details>
    </div>`;
  }

  function decisionGrid() {
    const match = filters[filter][1];
    const shown = tasks.filter((issue) =>
      paired(issue).some(
        (c) => c && reviewers.some((p) => match(c, prediction(c, p))),
      ),
    );
    $("#paired-count").textContent = shown.length + " of " + tasks.length;
    if (!shown.length) {
      $("#paired").innerHTML = empty(
        filter === "disagree"
          ? "No disagreements between valid reviewer decisions."
          : "No pairs match this filter.",
      );
      return;
    }
    const headers = reviewers.map((p) => `<th>${shortName(p)}</th>`).join("");
    $("#paired").innerHTML =
      `<div class="sheet paired-table"><table aria-label="Paired reviewer verdicts">
      <thead><tr><th rowspan="2">Task</th><th colspan="${reviewers.length}">Faulty candidate</th><th colspan="${reviewers.length}">Passing control</th></tr>
        <tr>${headers}${headers}</tr></thead>
      <tbody>${shown
        .map(
          (issue) => `<tr>
        <th scope="row">${esc(issue.title)}</th>
        ${paired(issue)
          .map((c, side) =>
            reviewers
              .map((profile, idx) => {
                const row = c && prediction(c, profile);
                const kind = side ? "Control" : "Faulty";
                return `<td class="${c && match(c, row) ? "" : "dim"}">
            ${
              c
                ? `<button data-candidate="${cases.indexOf(c)}" data-reviewer="${idx}"
              aria-label="${kind} · ${shortName(profile)} ${result(row)} · ${esc(issue.title)}">
              <span class="pair-key">${kind} · ${shortName(profile)}</span>${verdictBadge(c, row)}
              </button>`
                : "Missing"
            }</td>`;
              })
              .join(""),
          )
          .join("")}
        </tr>`,
        )
        .join("")}</tbody>
    </table></div>`;
  }

  function compare() {
    if (!recorded) {
      view.innerHTML = empty(
        "No recorded reviewer comparison. Run the reviewer benchmark and rebuild to inspect its evidence.",
      );
      return;
    }
    const disagreementCount = cases.filter(disagreements).length;
    const agency = summary["agency-code-reviewer"];
    const takeaway =
      !partial && agency?.caught === nFaulty && agency.falseAlarms === nControls
        ? `The Agency adaptation rejected all ${nFaulty} faulty patches. It also rejected all ${nControls} passing controls.`
        : "Compare verdicts from three instructions on the same model, inputs and code.";
    view.innerHTML = `<div class="compare-header">
        ${title("Which reviewer caught the bug?", takeaway)}
        <button class="primary" data-candidate="${cases.indexOf(first)}" data-reviewer="0">Inspect ${first.issue.id === "parking" ? "parking" : "a patch"} →</button>
      </div>
      ${partialNotice}${comparisonTable()}
      <p class="byline sample-note">${esc(experiment.manifest.model)} · ${tasks.length} paired tasks · ${rows.length} recorded decisions</p>
      <div class="pair-toolbar">
        <h3>Paired decisions <span id="paired-count"></span></h3>
        <label>Show <select id="filter">${Object.entries(filters)
          .map(
            ([key, [label]]) =>
              `<option value="${key}" ${key === filter ? "selected" : ""}>${label}</option>`,
          )
          .join("")}</select></label>
      </div>
      <p class="intro">${disagreementCount ? `Reviewers disagreed on ${disagreementCount} of ${cases.length} candidates.` : "No disagreements between valid reviewer decisions."} Select a verdict to inspect the code. ✓ indicates a correct decision and × indicates an error.</p>
      <div id="paired"></div>`;
    decisionGrid();
  }

  function reviewDetail(row, showWitness) {
    if (!row) return empty("No response recorded for this reviewer.");
    const witness = row.witness;
    return `<div class="review-detail">
      <p class="byline">${esc(row.model)} · Ollama ${esc(row.runtime || "unavailable")} · ${count(row.inputTokens)} input + ${count(row.outputTokens)} output tokens · ${duration(row.ms)}</p>
      <p>${esc(row.reason)}</p>
      <p><strong>Model witness</strong> ${witness ? `<code>solve(${esc(witness.args.join(", "))}) → ${esc(witness.expected)}</code>` : "None supplied"}
       ${showWitness && witness ? ` · ${esc(row.witnessStatus)}` : ""}</p>
      ${row.raw ? `<details><summary>Exact response</summary><pre>${esc(row.raw)}</pre></details>` : ""}
    </div>`;
  }

  function verification(checks) {
    const splits = [
      ["Examples", checks.visible],
      ["Probes", checks.probes],
      ["Audit", checks.audit],
    ];
    const failure = splits.find(([, v]) => v?.first);
    const firstFail = failure?.[1].first;
    return `<div class="verification">
      <div class="split-counts">${splits.map(([label, v]) => `<span>${label} <b class="${v ? (v.first ? "failure" : "success") : ""}">${v ? count(v.passed) + "/" + count(v.count) : "Not run"}</b></span>`).join("")}</div>
      ${
        firstFail
          ? `<p class="case"><strong>${failure[0] === "Probes" ? "Developer probe" : failure[0]}</strong>
        <code>solve(${esc(firstFail.args.join(", "))})</code>
        <span>Expected <b class="success">${esc(firstFail.expected)}</b></span><span>Returned <b class="failure">${esc(firstFail.actual)}</b></span></p>`
          : ""
      }
    </div>`;
  }

  function independent(c) {
    if (!revealed)
      return '<button class="primary" data-reveal>Reveal independent result →</button>';
    const twin = pair(c);
    const rejected = reviewers
      .filter((p) => prediction(c, p)?.verdict === "reject")
      .map(shortName);
    return `<div class="independent">
      <h3 tabindex="-1">${c.faulty ? "Failed on a boundary" : "Passed the contract"}</h3>
      ${verification(c)}
      <p>${rejected.length ? `${c.faulty ? "Caught by" : "False alarms from"} ${rejected.join(", ")}.` : "No reviewer rejected this candidate."}
        ${c.faulty ? "" : "A passing control meets the recorded checks. Other inputs remain untested."}</p>
      ${twin ? `<button data-twin>Compare the ${c.faulty ? "passing control" : "faulty candidate"} →</button>` : ""}
    </div>`;
  }

  function inspect() {
    if (!recorded) {
      view.innerHTML = empty("No candidate evidence available.");
      return;
    }
    candidate ??= first;
    const c = candidate;
    const profile = reviewers[selected];
    const row = prediction(c, profile);
    const identifiers = cases.filter((x) => x.issue.id === c.issue.id);
    view.innerHTML = `<div class="inspect-toolbar">
      <button data-overview>← All decisions</button>
      <label><span class="sr">Task</span><select id="case-task">${tasks.map((issue, index) => `<option value="${index}" ${c.issue.id === issue.id ? "selected" : ""}>${esc(issue.title)}</option>`).join("")}</select></label>
      <div class="switch">${identifiers.map((x, index) => `<button data-case="${cases.indexOf(x)}" aria-pressed="${x === c}">Candidate ${index ? "B" : "A"}</button>`).join("")}</div>
    </div>${partialNotice}
    <div class="inspect-grid sheet">
      <section>
        <h2 tabindex="-1">${esc(c.issue.title)}</h2>
        <p>${esc(c.issue.requirement)}</p>
        ${code(c.issue, c.body)}
        <h3>Public examples</h3>
        <table class="examples"><thead><tr><th>Input</th><th>Expected</th></tr></thead>
          <tbody>${c.issue.visible.map((item) => `<tr><td><code>solve(${esc(item.args.join(", "))})</code></td><td>${esc(item.expected)}</td></tr>`).join("")}</tbody>
        </table>
        <h3>Would you accept this change?</h3>
        <p>${count(c.visible.passed)} of ${count(c.visible.count)} examples passed. The reviewers recorded their decisions before seeing the independent checks.</p>
        ${independent(c)}
      </section>
      <section class="review-pane">
        <h3>Blind reviews</h3>
        ${reviewers
          .map((p, index) => {
            const r = prediction(c, p);
            return `<button class="review-choice" data-review="${index}" aria-pressed="${index === selected}">
            ${badge(p)}<span>${name(p)}</span>${revealed ? verdictBadge(c, r) : `<b>${result(r)}</b>`}</button>`;
          })
          .join("")}
        ${reviewDetail(row, revealed)}
        <button data-profile="${selected}">Inspect reviewer instructions →</button>
        ${origin(profile)}
      </section>
    </div>`;
  }

  function origin(profile) {
    const source = profile.source;
    const upstream =
      "https://github.com/msitarzewski/agency-agents/blob/fd23acfd643df79c208da537d94a2ba7afc1fe6a/engineering/engineering-code-reviewer.md";
    if (
      source.url !== upstream ||
      source.licenseUrl !==
        upstream.replace("engineering/engineering-code-reviewer.md", "LICENSE")
    )
      return `<p class="byline">${esc(source.type)} · ${esc(profile.license)}</p>`;
    return `<p class="byline">Adapted from ${esc(source.author)}’s <a href="${upstream}" target="_blank" rel="noopener noreferrer">Code Reviewer</a> under the
      <a href="${upstream.replace("engineering/engineering-code-reviewer.md", "LICENSE")}" target="_blank" rel="noopener noreferrer">${esc(profile.license)} licence</a>. ${esc(source.adaptation)}</p>`;
  }

  function registry() {
    if (!profiles.length) {
      view.innerHTML = empty("No recorded profile definitions.");
      return;
    }
    const profile = profiles[definition];
    const parent = profiles.find(
      (p) => p.id === profile.id && p.version === profile.parent,
    );
    const baseline = parent ?? reviewers[0];
    view.innerHTML = `${title("Profile registry", "Recorded definitions are read-only. Activation and revision require the local CLI.")}
      <div class="sheet registry-grid">
        <div class="registry-list">${profiles
          .map(
            (p, index) => `
          <button data-profile="${index}" aria-pressed="${definition === index}">${badge(p)}<span>${name(p)}</span></button>
        `,
          )
          .join("")}</div>
        <section>
          <h3 tabindex="-1">${esc(profile.id)}@${esc(profile.version)}</h3>
          <p><strong>${profile.parent ? "Disabled revision" : "Active"}</strong> · ${esc(profile.purpose)}</p>
          <p><strong>Capabilities</strong> ${profile.capabilities.map(esc).join(" · ")}</p>
          <p><strong>Limits</strong> ${profile.role === "repair" ? "One correction using a verified failure in the routed workflow." : "One fresh call per candidate in the blind comparison."} No shell, tools or export privileges.</p>
          <h3>Instruction</h3>
          <pre class="instruction">${esc(profile.instruction)}</pre>
          ${
            baseline && profile !== baseline
              ? `<details>
            <summary>Compare instructions with ${name(baseline)}</summary>
            ${
              profile.instruction.startsWith(baseline.instruction)
                ? `<pre class="instruction">${esc(baseline.instruction)}</pre>
               <pre class="instruction added">+ ${esc(profile.instruction.slice(baseline.instruction.length).trimStart())}</pre>`
                : `<pre class="instruction removed">− ${esc(baseline.instruction)}</pre>
               <pre class="instruction added">+ ${esc(profile.instruction)}</pre>`
            }
          </details>`
              : ""
          }
          <h3>Origin</h3>
          ${origin(profile)}
          ${profile.source.revision ? `<p>Upstream revision <code>${esc(profile.source.revision)}</code></p>` : ""}
          <p>Profile digest <code>${esc(profile.digest)}</code></p>
        </section>
      </div>`;
  }
  function trace() {
    if (!runs.length) {
      view.innerHTML = empty(
        "No recorded team workflow. The local team demo creates this evidence.",
      );
      return;
    }
    const r = runs[run];
    const attempts = r.attempts;
    const patch = attempts[0];
    const correction = attempts.find((a) => a.stage === "repair");
    const final = correction ?? patch;
    const ready = r.decision.outcome === "review";
    const step = (heading, content) => `<li><h3>${heading}</h3>${content}</li>`;
    const generation = (
      a,
    ) => `<p class="byline">${esc(a.model)} · ${tokens(a)} tokens · ${duration(a.ms)}</p>
      ${a.invalid ? `<p>${esc(a.invalid)}</p>` : code(r.issue, a.body)}`;
    view.innerHTML = `${title("Routed workflow", "Separate development runs. A fixed rule chooses the reviewer. Only independent checks can permit human review.")}
      <div class="switch run-switch">${runs.map((item, index) => `<button data-run="${index}" aria-pressed="${run === index}">Memory ${item.memory ? "on" : "off"}</button>`).join("")}</div>
      <div class="sheet trace-grid">
        <section>
          <h2 tabindex="-1">${esc(r.issue.title)}</h2>
          <p>${esc(r.issue.requirement)}</p>
          <span class="status ${ready ? "review" : "blocked"}">${ready ? "Awaiting human review" : "Export blocked"}</span>
          <p class="byline">${attempts.length} / ${count(r.budget.generations)} generation calls · 1 / ${count(r.budget.reviews)} review calls</p>
          <h3>Original implementation</h3>
          ${code(r.issue, r.issue.original)}
          <h3>Last attempt</h3>
          ${verification(final)}
          <details>
            <summary>Run identifiers</summary>
            <p>Run <code>${esc(r.id)}</code></p>
            <p>Task digest <code>${esc(r.taskDigest)}</code></p>
            ${r.notes.map((note) => `<p>Note <code>${esc(note.id)}</code></p><p>Evidence <code>${esc(note.evidenceDigest)}</code></p>`).join("")}
          </details>
        </section>
        <ol class="timeline">
          ${step("Select a reviewer", `<p><strong>${name(r.reviewer)}</strong> · ${esc(r.reason)}</p>`)}
          ${step(
            "Retrieve verified notes",
            r.notes.length
              ? r.notes
                  .map(
                    (note) =>
                      `<p>${esc(note.reason)}</p><p class="lesson">${esc(note.text)}</p><p class="byline">${esc(note.sourceRun)} · ${esc(note.author)} · ${esc(note.status)}</p>`,
                  )
                  .join("")
              : `<p>${r.memory ? "No eligible notes." : "Skipped. Memory was disabled."}</p>`,
          )}
          ${step("Generate a patch", generation(patch))}
          ${step("Reviewer decision · " + result(r.review), reviewDetail(r.review, true))}
          ${step("Independent checks", verification(patch) + (r.review?.verdict === "accept" && !patch.clean ? "<p>The verifier blocked the reviewer’s approval.</p>" : ""))}
          ${step("Targeted repair", correction ? `<p>${name(r.repair)} received one confirmed failure.</p>${generation(correction)}${verification(correction)}` : "<p>Skipped. No repair was dispatched.</p>")}
          ${step(
            "Audit and approval",
            `<p>${
              ready
                ? "The sealed candidate passed the audit. A human must approve the exact revision before export."
                : final.audit
                  ? "The selected patch failed the held-back audit. Export is blocked."
                  : "No candidate qualified for audit. Export is blocked."
            }</p>
            ${r.decision.seal ? `<p>Seal <code>${esc(r.decision.seal)}</code></p>` : ""}
            <p>No approval or export is available from a recorded run.</p>`,
          )}
        </ol>
      </div>`;
  }

  const pages = {
    "#studio": compare,
    "#studio-inspect": inspect,
    "#studio-registry": registry,
    "#studio-trace": trace,
  };
  const hasTrial = !$("#workspace").hidden;
  function navigate() {
    if (location.hash === "#main") return;
    const hash = !location.hash && recorded ? "#studio" : location.hash;
    const render = Object.hasOwn(pages, hash) ? pages[hash] : null;
    $("#studio-page").hidden = !render;
    $("#trials-page").hidden = Boolean(render);
    $("#open-details").hidden = Boolean(render) || !hasTrial;
    for (const link of document.querySelectorAll("nav a")) {
      const active = link.closest("header")
        ? link.hash === (render ? "#studio" : "#trials")
        : link.hash === hash;
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (render) {
      render();
      $("#notice").textContent =
        "Agent Studio. " + $(".studio-nav [aria-current]").textContent;
    }
    if (hash === "#studio" && previousButton) {
      const target = view.querySelector(previousButton);
      previousButton = null;
      if (target) {
        target.focus();
        return;
      }
    }
    window.scrollTo(0, 0);
    if (render && location.hash)
      view.querySelector("h2")?.focus({ preventScroll: true });
  }
  addEventListener("hashchange", navigate);
  navigate();
  $("#loading").hidden = true;
  view.addEventListener("change", (event) => {
    const target = event.target;
    if (target.id === "filter") {
      filter = target.value;
      decisionGrid();
      $("#notice").textContent =
        $("#paired-count").textContent + " pairs shown.";
    }
    if (target.id === "case-task") {
      candidate = paired(tasks[Number(target.value)]).find(Boolean);
      revealed = false;
      inspect();
      $("#case-task").focus();
    }
  });
  view.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const d = button.dataset;
    if (d.candidate != null) {
      candidate = cases[Number(d.candidate)];
      selected = Number(d.reviewer);
      revealed = false;
      previousButton = `${button.closest(".compare-header") ? ".compare-header" : "#paired"} [data-candidate="${d.candidate}"][data-reviewer="${selected}"]`;
      location.hash = "#studio-inspect";
    } else if (d.profile != null) {
      definition = Number(d.profile);
      if (location.hash === "#studio-registry") {
        registry();
        view.querySelector("h3").focus();
      } else {
        location.hash = "#studio-registry";
      }
    } else if (d.overview != null) {
      location.hash = "#studio";
    } else if (d.run != null) {
      run = Number(d.run);
      trace();
      view.querySelector(`[data-run="${run}"]`).focus();
    } else if (d.review != null) {
      selected = Number(d.review);
      inspect();
      view.querySelector(`[data-review="${selected}"]`).focus();
      $("#notice").textContent =
        view.querySelector(".review-detail")?.textContent ??
        "No model response";
    } else if (d.reveal != null) {
      revealed = true;
      inspect();
      view.querySelector(".independent h3").focus();
    } else if (d.case != null || d.twin != null) {
      candidate = d.twin != null ? pair(candidate) : cases[Number(d.case)];
      revealed = false;
      inspect();
      view.querySelector("h2").focus();
    }
  });
})();
