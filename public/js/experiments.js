import { api, badge, basedOn, button, canWrite, card, confirmSheet, draft, empty, field, filters, form, go, group, h, icon, input, newId, notice, plural, refresh, row, segments, sheet, STATUS, statusGlyph, textarea, toast, when } from "./core.js";
import { changeList, newFindingSheet } from "./evidence.js";
import { scene } from "./scenes.js";
import { current, Noun, noun, outcomeOptions } from "./fields.js";

const VERDICTS = {
  failed_before: ["bad", "alert", () => `${current().outcomes.failed} last time`], unclear_before: ["warn", "question", () => "Tried before, without a clear answer"], worked_before: ["good", "check", () => `${current().outcomes.succeeded} last time`],
  mixed_before: ["warn", "split", () => "Earlier attempts disagree"], planned_already: ["idle", "circle", () => "Something similar is already planned"]
};

/** Live warning while someone describes something they are about to try. */
function preflight(getDraft, excludeId) {
  const node = h("div", { "aria-live": "polite" });
  let timer; let turn = 0;
  node.check = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++turn;
      try {
        const result = await api.post("/research/experiments/preflight", { ...getDraft(), ...(excludeId ? { excludeId } : {}) });
        if (mine !== turn) return;
        const verdict = VERDICTS[result.verdict];
        node.replaceChildren(...[
          verdict && notice(verdict[0], verdict[1], verdict[2](), result.attempts.map((item) => h("div", { style: { marginTop: "9px" } },
            h("a", { href: `#/experiments/${item.id}`, target: "_blank" }, item.title), h("div", { class: "row-sub" }, `${STATUS[item.outcomeStatus][2]}, ${when(item.createdAt)}`), item.learnings && h("blockquote", {}, `“${item.learnings}”`)))),
          result.reading.length > 0 && notice("idle", "library", "From your library", result.reading.map((item) => h("div", { style: { marginTop: "7px" } }, h("a", { href: `#/library/${item.documentId}`, target: "_blank" }, item.title), item.page ? `, page ${item.page}` : "")))
        ].filter(Boolean));
      } catch { /* A failed check must never block writing. */ }
    }, 450);
  };
  return node;
}

/** Name and value rows, with one-tap suggestions that fit the field. */
function pairs(label, initial = {}, suggestions = [], [nameHint, valueHint] = ["Name", "Value"]) {
  const rows = h("div");
  const chips = h("div", { class: "chips suggest" });
  const names = () => [...rows.children].map((pair) => pair.querySelector("input").value.trim().toLowerCase());
  const drawChips = () => chips.replaceChildren(...suggestions.filter((name) => !names().includes(name.toLowerCase())).slice(0, 6).map((name) => h("button", { class: "chip", type: "button", onclick: () => { add(name); drawChips(); rows.lastChild.querySelectorAll("input")[1].focus(); } }, icon("plus"), name)));
  const add = (name = "", value = "") => rows.append(h("div", { class: "pair" },
    input({ placeholder: nameHint, "aria-label": "Name", maxlength: 120, value: name }), input({ placeholder: valueHint, "aria-label": "Value", maxlength: 200, value }),
    h("button", { class: "bar-button", type: "button", "aria-label": "Remove", onclick: (event) => { event.currentTarget.parentElement.remove(); drawChips(); } }, icon("close"))));
  for (const [name, value] of Object.entries(initial)) add(name, typeof value === "object" ? JSON.stringify(value) : String(value));
  drawChips();
  const node = h("div", { class: "field" }, h("span", { class: "label" }, label), rows, chips, h("button", { class: "link", type: "button", onclick: () => { add(); rows.lastChild.querySelector("input").focus(); } }, "Add your own"));
  node.read = () => Object.fromEntries([...rows.children].map((pair) => [...pair.querySelectorAll("input")].map((box) => box.value.trim())).filter(([name, value]) => name && value)
    .map(([name, value]) => [name, /^-?\d+(\.\d+)?$/.test(value) && String(Number(value)) === value ? Number(value) : value]));
  return node;
}

export function newExperimentSheet({ existing, repeatOf } = {}) {
  const origin = existing || repeatOf || {};
  const { labels, hints, setup, metrics: usualMetrics } = current();
  const id = newId();
  const save = existing && basedOn(existing, `#/experiments/${existing.id}`, "Press Save again to replace it with yours. Theirs stays in the history.");
  sheet(existing ? `Edit ${noun()}` : repeatOf ? `Repeat ${noun()}` : `New ${noun()}`, (close) => {
    const title = input({ maxlength: 240, placeholder: hints.title, value: origin.title || "" });
    const hypothesis = textarea({ maxlength: 5000, rows: 2, placeholder: hints.hypothesis, value: origin.hypothesis || "" });
    const method = textarea({ maxlength: 10000, rows: 2, placeholder: hints.method, value: origin.methodSummary || "" });
    const outcome = h("select", { class: "input" }, outcomeOptions().map(([value, label]) => h("option", { value, selected: value === (existing?.outcomeStatus || "not_run") }, label)));
    const learnings = textarea({ maxlength: 10000, rows: 2, placeholder: "What would you tell someone about to try this?", value: existing?.learnings || "" });
    const tags = input({ maxlength: 300, placeholder: hints.tags, value: (origin.tags || []).join(", ") });
    const conditions = pairs(labels.setup, origin.environment, setup);
    const measured = pairs(labels.metrics, existing?.metrics, usualMetrics, hints.metric);
    const check = preflight(() => ({ title: title.value, hypothesis: hypothesis.value }), existing?.id);
    if (!existing && !repeatOf) for (const box of [title, hypothesis]) box.addEventListener("input", check.check);
    const kept = existing || repeatOf ? null : draft("experiment", { title, hypothesis, method, outcome, learnings, tags });
    const results = h("div", {}, field("What did you learn?", learnings, "The part people search for later."), measured);
    const sync = () => { results.hidden = outcome.value === "not_run"; };
    outcome.addEventListener("change", sync); sync();
    return form([
      kept?.node,
      repeatOf && notice("idle", "repeat", `Repeating “${repeatOf.title}”`, "Change only what you’re changing this time. The attempts stay linked."),
      field("Title", title), field(labels.hypothesis, hypothesis), check, field(labels.method, method), conditions, field("Outcome", outcome), results, field("Tags", tags, "Separate with commas.")
    ], existing ? "Save changes" : `Save ${noun()}`, async () => {
      const planned = outcome.value === "not_run";
      const body = {
        title: title.value, hypothesis: hypothesis.value, methodSummary: method.value, outcomeStatus: outcome.value, environment: conditions.read(),
        ...(planned && !existing ? {} : { learnings: learnings.value, metrics: measured.read() }),
        tags: [...new Set(tags.value.split(",").map((tag) => tag.trim()).filter(Boolean))].slice(0, 12), ...(repeatOf ? { parentExperimentId: repeatOf.id } : {})
      };
      if (existing) { await save((revision) => api.patch(`/research/experiments/${existing.id}`, { ...body, revision })); close(); toast("Changes saved"); refresh(); return; }
      const { experiment: created } = await api.post("/research/experiments", { ...body, id });
      kept?.done(); close(); toast(`${Noun()} saved`); go(`#/experiments/${created.id}`);
    });
  });
}

/** From Home, straight to the question, without a stop at the record. */
export const resultFor = async (id) => { const item = await api.get(`/research/experiments/${id}`); if (item.outcomeStatus === "not_run") resultSheet(item); else newExperimentSheet({ existing: item }); };

/** The moment that matters most and gets skipped most: three questions, nothing else. */
function resultSheet(item) {
  const { labels, hints, metrics } = current();
  sheet("How did it go?", (close) => {
    const outcome = segments("Outcome", outcomeOptions().slice(1), "succeeded");
    const learnings = textarea({ maxlength: 10000, rows: 3, placeholder: "What would you tell someone about to try this?", value: item.learnings || "" });
    const measured = pairs(labels.metrics, item.metrics, metrics, hints.metric);
    const kept = draft(`result:${item.id}`, { learnings });
    const save = basedOn(item, `#/experiments/${item.id}`, "Press Save again to replace it with yours.");
    return form([
      kept.node,
      item.hypothesis && notice("idle", "bulb", `You expected`, h("div", { class: "prose" }, item.hypothesis)),
      h("div", { class: "field" }, outcome), field("What did you learn?", learnings, "One honest sentence is enough."), measured
    ], "Save result", async () => {
      await save((revision) => api.patch(`/research/experiments/${item.id}`, { outcomeStatus: outcome.value, learnings: learnings.value, metrics: measured.read(), revision }));
      kept.done(); close(); toast("Result saved"); refresh();
    });
  });
}

export async function experiments(_params, search) {
  const { experiments: all } = await api.get("/research/experiments");
  const { outcomes } = current();
  const list = h("div");
  // Planned, or finished badly without a word about why.
  const isOpen = (item) => item.outcomeStatus === "not_run" || (item.outcomeStatus !== "succeeded" && !item.learnings);
  const PAGE = 100; let limit = PAGE;
  let outcome = search.get("show") === "open" ? "open" : "all"; let query = "";
  const draw = () => {
    const shown = all.filter((item) => (outcome === "all" || (outcome === "open" ? isOpen(item) : item.outcomeStatus === outcome)) && `${item.title} ${item.tags.join(" ")} ${item.learnings ?? ""}`.toLowerCase().includes(query));
    list.replaceChildren(shown.length ? card(shown.slice(0, limit).map((item) => row({
      href: `#/experiments/${item.id}`, lead: statusGlyph(item.outcomeStatus), title: item.title,
      sub: [STATUS[item.outcomeStatus][2], when(item.createdAt), item.repeats && `repeated ${plural(item.repeats, "time")}`, item.learnings].filter(Boolean).join(" · ").slice(0, 170)
    }))) : h("p", { class: "subtitle" }, query ? "Nothing matches." : "None yet."));
    if (shown.length > limit) list.append(h("div", { style: { marginTop: "14px" } }, button(`Show ${Math.min(PAGE, shown.length - limit)} more`, () => { limit += PAGE; draw(); }, "plain wide")));
  };
  draw();
  return {
    title: Noun(2), action: canWrite() && { label: `New ${noun()}`, icon: "plus", run: () => newExperimentSheet() },
    node: all.length ? [
      all.length > 7 && h("div", { class: "searchbox" }, icon("search"), h("input", { type: "search", placeholder: "Title, tag or lesson", "aria-label": "Filter by title, tag or lesson", oninput: (event) => { query = event.target.value.trim().toLowerCase(); limit = PAGE; draw(); } })),
      filters([["all", "All"], ...(all.some(isOpen) ? [["open", "Left open"]] : []), ...["failed", "succeeded", "inconclusive", "not_run"].map((key) => [key, outcomes[key]])], outcome, (value) => { outcome = value; limit = PAGE; draw(); }), list
    ] : empty(h("div", { class: "still" }, scene("deadEnd")), "Record what you try", "Write down plans, results and dead ends. Before you start something new, LABTRACE checks whether it’s been tried.", canWrite() && button(`New ${noun()}`, () => newExperimentSheet()))
  };
}

const historyRow = (revision, next) => h("div", { class: "row" }, h("div", { class: "row-body" },
  h("div", { class: "row-sub", style: { marginTop: 0 } }, `${revision.by || "Someone"}, ${when(revision.at)}`),
  changeList(revision.changed.map((name) => ({ field: name, from: revision.before[name], to: next[name] })))));

export async function experiment({ id }) {
  const item = await api.get(`/research/experiments/${id}`);
  const { labels } = current();
  const decided = item.lineage.filter((run) => run.outcomeStatus !== "not_run");
  const agree = decided.filter((run) => run.outcomeStatus === decided[0]?.outcomeStatus).length;
  const block = (title, text) => text && group(title, h("div", { class: "card pad prose" }, text));
  const values = (record) => Object.entries(record).map(([name, value]) => row({ title: name, value: typeof value === "object" ? JSON.stringify(value) : String(value) }));
  const now = { title: item.title, hypothesis: item.hypothesis, method_summary: item.methodSummary, learnings: item.learnings, outcome_status: item.outcomeStatus, metrics: item.metrics, environment: item.environment };
  // A prediction rewritten once the result was known should be visible to whoever reads it.
  const rewritten = item.revisions.find((revision) => revision.changed.includes("hypothesis") && revision.before.outcome_status !== "not_run" && revision.before.hypothesis);
  return {
    title: item.title, back: "#/experiments", small: true, action: canWrite() && { label: "Edit", text: "Edit", run: () => newExperimentSheet({ existing: item }) },
    node: [
      h("div", { class: "chips", style: { margin: "4px 4px 18px" } }, badge(item.outcomeStatus), item.isSynthetic && h("span", { class: "chip" }, "Synthetic"), item.tags.map((tag) => h("span", { class: "chip" }, tag))),
      item.learnings ? notice("idle", "bulb", "What was learned", h("div", { class: "prose", style: { marginTop: "4px" } }, item.learnings))
        : ["failed", "inconclusive"].includes(item.outcomeStatus) && canWrite() && notice("warn", "bulb", "No lesson written down yet", "A sentence now saves someone a week later.", h("div", { style: { marginTop: "10px" } }, button("Write it down", () => newExperimentSheet({ existing: item }), "soft compact"))),
      canWrite() && h("div", { class: "actions" },
        item.outcomeStatus === "not_run" ? button("Record result", () => resultSheet(item), "", "check") : button("Repeat", () => newExperimentSheet({ repeatOf: item }), "", "repeat"),
        item.outcomeStatus !== "not_run" && button("Use as evidence", () => newFindingSheet({ sourceKind: "experiment", evidence: [{ sourceId: item.id, title: item.title, quote: item.learnings || item.hypothesis || "" }] }), "soft")),
      block(labels.hypothesis, item.hypothesis), rewritten && h("p", { class: "group-note after-card" }, "This was reworded after the result was recorded. The original is in the history below."),
      block(labels.method, item.methodSummary),
      Object.keys(item.metrics).length > 0 && group(labels.metrics, card(values(item.metrics))),
      Object.keys(item.environment).length > 0 && group(labels.setup, card(values(item.environment))),
      item.lineage.length > 1 && group("Every attempt", card(item.lineage.map((run) => row({ href: run.id === id ? undefined : `#/experiments/${run.id}`, lead: statusGlyph(run.outcomeStatus), title: run.title, sub: `${STATUS[run.outcomeStatus][2]}, ${when(run.createdAt)}`, value: run.id === id ? "This one" : "" }))),
        decided.length > 1 && h("p", { class: "group-note" }, agree === decided.length ? `All ${decided.length} attempts agree.` : `${agree} of ${decided.length} attempts match the first result.`)),
      item.findings.length > 0 && group("Findings that use it", card(item.findings.map((finding) => row({ href: `#/findings/${finding.id}`, lead: statusGlyph(finding.role), title: finding.statement, sub: `${STATUS[finding.role][2]} this finding` })))),
      item.revisions.length > 0 && group("History", card(item.revisions.map((revision, index) => historyRow(revision, item.revisions[index - 1]?.before ?? now)))),
      h("p", { class: "group-note", style: { marginBottom: "14px" } }, `Recorded by ${item.createdBy || "someone"}, ${when(item.createdAt)}`),
      canWrite() && card(row({ title: `Delete ${noun()}`, tone: "danger", onclick: () => confirmSheet(`Delete this ${noun()}?`, item.findings.length ? `${plural(item.findings.length, "finding")} will lose it as evidence and be marked for review.` : "Dead ends are worth keeping. If it simply didn’t work out, mark it that way instead.", `Delete ${noun()}`, async () => { await api.del(`/research/experiments/${id}`); toast(`${Noun()} deleted`); go("#/experiments"); }) }))
    ]
  };
}
