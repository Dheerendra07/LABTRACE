import { api, badge, button, canWrite, card, confirmSheet, empty, field, filters, form, go, group, h, icon, input, notice, plural, refresh, row, sheet, STATUS, statusGlyph, textarea, toast, when } from "./core.js";
import { newFindingSheet } from "./evidence.js";

const OUTCOMES = [["not_run", "Planned"], ["succeeded", "Worked"], ["failed", "Didn’t work"], ["inconclusive", "Inconclusive"]];

const VERDICTS = {
  failed_before: ["bad", "alert", "This didn’t work before"], unclear_before: ["warn", "question", "Tried before, without a clear answer"], worked_before: ["good", "check", "This already worked"],
  mixed_before: ["warn", "split", "Earlier attempts disagree"], planned_already: ["idle", "circle", "Something similar is already planned"]
};

/** Live warning while someone describes an experiment they are about to run. */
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
          verdict && notice(verdict[0], verdict[1], verdict[2], result.attempts.map((item) => h("div", { style: { marginTop: "9px" } },
            h("a", { href: `#/experiments/${item.id}`, target: "_blank" }, item.title), h("div", { class: "row-sub" }, `${STATUS[item.outcomeStatus][2]}, ${when(item.createdAt)}`), item.learnings && h("blockquote", {}, `“${item.learnings}”`)))),
          result.reading.length > 0 && notice("idle", "library", "From your library", result.reading.map((item) => h("div", { style: { marginTop: "7px" } }, h("a", { href: `#/library/${item.documentId}`, target: "_blank" }, item.title), item.page ? `, page ${item.page}` : "")))
        ].filter(Boolean));
      } catch { /* A failed check must never block writing. */ }
    }, 450);
  };
  return node;
}

function measurements(initial = {}) {
  const rows = h("div");
  const add = (name = "", value = "") => rows.append(h("div", { class: "pair" },
    input({ placeholder: "Accuracy", "aria-label": "Measurement name", maxlength: 120, value: name }), input({ placeholder: "0.91", "aria-label": "Measurement value", maxlength: 200, value }),
    h("button", { class: "bar-button", type: "button", "aria-label": "Remove measurement", onclick: (event) => event.currentTarget.parentElement.remove() }, icon("close"))));
  for (const [name, value] of Object.entries(initial)) add(name, typeof value === "object" ? JSON.stringify(value) : String(value));
  const node = h("div", { class: "field" }, h("span", { class: "label" }, "Measurements"), rows, h("button", { class: "link", type: "button", onclick: () => { add(); rows.lastChild.querySelector("input").focus(); } }, "Add a measurement"));
  node.read = () => Object.fromEntries([...rows.children].map((pair) => [...pair.querySelectorAll("input")].map((box) => box.value.trim())).filter(([name, value]) => name && value)
    .map(([name, value]) => [name, /^-?\d+(\.\d+)?$/.test(value) && String(Number(value)) === value ? Number(value) : value]));
  return node;
}

export function newExperimentSheet({ existing, repeatOf } = {}) {
  const base = existing || repeatOf || {};
  sheet(existing ? "Edit experiment" : repeatOf ? "Repeat experiment" : "New experiment", (close) => {
    const title = input({ maxlength: 240, placeholder: "Label smoothing on the small vision model", value: base.title || "" });
    const hypothesis = textarea({ maxlength: 5000, rows: 2, placeholder: "What do you expect, and why?", value: base.hypothesis || "" });
    const method = textarea({ maxlength: 10000, rows: 2, placeholder: "Data, setup and steps", value: base.methodSummary || "" });
    const outcome = h("select", { class: "input" }, OUTCOMES.map(([value, label]) => h("option", { value, selected: value === (existing?.outcomeStatus || "not_run") }, label)));
    const learnings = textarea({ maxlength: 10000, rows: 2, placeholder: "What would you tell someone about to try this?", value: existing?.learnings || "" });
    const tags = input({ maxlength: 300, placeholder: "vision, calibration", value: (base.tags || []).join(", ") });
    const metrics = measurements(existing?.metrics);
    const check = preflight(() => ({ title: title.value, hypothesis: hypothesis.value }), existing?.id);
    const warn = !existing && !repeatOf;
    if (warn) for (const box of [title, hypothesis]) box.addEventListener("input", check.check);
    const results = h("div", {}, field("What did you learn?", learnings, "The part people search for later."), metrics);
    const sync = () => { results.hidden = outcome.value === "not_run"; };
    outcome.addEventListener("change", sync); sync();
    return form([
      repeatOf && notice("idle", "repeat", `Repeating “${repeatOf.title}”`, "Change only what you’re changing in the lab. The runs stay linked."),
      field("Title", title), field("Hypothesis", hypothesis), check, field("Method", method), field("Outcome", outcome), results, field("Tags", tags, "Separate with commas.")
    ], existing ? "Save changes" : "Save experiment", async () => {
      const planned = outcome.value === "not_run";
      const body = {
        title: title.value, hypothesis: hypothesis.value, methodSummary: method.value, outcomeStatus: outcome.value,
        ...(planned && !existing ? {} : { learnings: learnings.value, metrics: metrics.read() }),
        tags: [...new Set(tags.value.split(",").map((tag) => tag.trim()).filter(Boolean))].slice(0, 12), ...(repeatOf ? { parentExperimentId: repeatOf.id } : {})
      };
      if (existing) { await api.patch(`/research/experiments/${existing.id}`, body); close(); toast("Changes saved"); refresh(); return; }
      const { experiment } = await api.post("/research/experiments", body);
      close(); toast("Experiment saved"); go(`#/experiments/${experiment.id}`);
    });
  });
}

export async function experiments() {
  const { experiments: all } = await api.get("/research/experiments");
  const list = h("div");
  const draw = (outcome) => {
    const shown = all.filter((item) => outcome === "all" || item.outcomeStatus === outcome);
    list.replaceChildren(shown.length ? card(shown.map((item) => row({
      href: `#/experiments/${item.id}`, lead: statusGlyph(item.outcomeStatus), title: item.title,
      sub: [STATUS[item.outcomeStatus][2], when(item.createdAt), item.repeats && `repeated ${plural(item.repeats, "time")}`, item.learnings].filter(Boolean).join(" · ").slice(0, 170)
    }))) : h("p", { class: "subtitle" }, "None yet."));
  };
  draw("all");
  return {
    title: "Experiments", action: canWrite() && { label: "New experiment", icon: "plus", run: () => newExperimentSheet() },
    node: all.length ? [filters([["all", "All"], ["failed", "Didn’t work"], ["succeeded", "Worked"], ["inconclusive", "Inconclusive"], ["not_run", "Planned"]], "all", draw), list]
      : empty("flask", "Record what you try", "Write down plans, results and dead ends. Before you start something new, LABTRACE checks whether it’s been tried.", canWrite() && button("New experiment", () => newExperimentSheet()))
  };
}

export async function experiment({ id }) {
  const item = await api.get(`/research/experiments/${id}`);
  const decided = item.lineage.filter((run) => run.outcomeStatus !== "not_run");
  const agree = decided.filter((run) => run.outcomeStatus === decided[0]?.outcomeStatus).length;
  const block = (title, text) => text && group(title, h("div", { class: "card pad prose" }, text));
  const values = (record) => Object.entries(record).map(([name, value]) => row({ title: name, value: typeof value === "object" ? JSON.stringify(value) : String(value) }));
  return {
    title: item.title, back: "#/experiments", small: true, action: canWrite() && { label: "Edit", text: "Edit", run: () => newExperimentSheet({ existing: item }) },
    node: [
      h("div", { class: "chips", style: { margin: "4px 4px 18px" } }, badge(item.outcomeStatus), item.isSynthetic && h("span", { class: "chip" }, "Synthetic"), item.tags.map((tag) => h("span", { class: "chip" }, tag))),
      item.learnings ? notice("idle", "bulb", "What was learned", h("div", { class: "prose", style: { marginTop: "4px" } }, item.learnings))
        : ["failed", "inconclusive"].includes(item.outcomeStatus) && canWrite() && notice("warn", "bulb", "No lesson written down yet", "A sentence now saves someone a week later.", h("div", { style: { marginTop: "10px" } }, button("Write it down", () => newExperimentSheet({ existing: item }), "soft compact"))),
      canWrite() && h("div", { class: "actions" },
        item.outcomeStatus === "not_run" ? button("Record result", () => newExperimentSheet({ existing: item })) : button("Repeat", () => newExperimentSheet({ repeatOf: item }), "", "repeat"),
        item.outcomeStatus !== "not_run" && button("Use as evidence", () => newFindingSheet({ sourceKind: "experiment", evidence: [{ sourceId: item.id, title: item.title, quote: item.learnings || item.hypothesis || "" }] }), "soft")),
      block("Hypothesis", item.hypothesis), block("Method", item.methodSummary),
      Object.keys(item.metrics).length > 0 && group("Measurements", card(values(item.metrics))),
      Object.keys(item.environment).length > 0 && group("Setup", card(values(item.environment))),
      item.lineage.length > 1 && group("Every attempt", card(item.lineage.map((run) => row({ href: run.id === id ? undefined : `#/experiments/${run.id}`, lead: statusGlyph(run.outcomeStatus), title: run.title, sub: `${STATUS[run.outcomeStatus][2]}, ${when(run.createdAt)}`, value: run.id === id ? "This one" : "" }))),
        decided.length > 1 && h("p", { class: "group-note" }, agree === decided.length ? `All ${decided.length} attempts agree.` : `${agree} of ${decided.length} attempts match the first result.`)),
      item.findings.length > 0 && group("Findings that use it", card(item.findings.map((finding) => row({ href: `#/findings/${finding.id}`, lead: statusGlyph(finding.role), title: finding.statement, sub: `${STATUS[finding.role][2]} this finding` })))),
      h("p", { class: "group-note", style: { marginBottom: "14px" } }, `Recorded by ${item.createdBy || "someone"}, ${when(item.createdAt)}`),
      canWrite() && card(row({ title: "Delete experiment", tone: "danger", onclick: () => confirmSheet("Delete this experiment?", item.findings.length ? `${plural(item.findings.length, "finding")} will lose it as evidence.` : "Dead ends are worth keeping. If it simply didn’t work, mark it that way instead.", "Delete experiment", async () => { await api.del(`/research/experiments/${id}`); toast("Experiment deleted"); go("#/experiments"); }) }))
    ]
  };
}
