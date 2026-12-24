import { api, badge, field, form, go, h, icon, input, notice, reflow, refresh, segments, sheet, STATUS, textarea, toast } from "./core.js";

const KIND_NAMES = { uploaded_pdf: "Paper", text_source: "Note", experiment_record: "Experiment", research_finding: "Finding", research_entity: "Topic", research_relationship: "Link" };
export const kindName = (type) => KIND_NAMES[type] || "Record";
export const kindIcon = (type) => ({ uploaded_pdf: "file", text_source: "note", experiment_record: "flask", research_finding: "finding" }[type] || "map");

export function linkFor(item) {
  if (item.documentId) return `#/library/${item.documentId}?passage=${item.id ?? item.sourceId}${item.version ? `&version=${item.version}` : ""}`;
  const id = item.id ?? item.sourceId;
  return { experiment_record: `#/experiments/${id}`, research_finding: `#/findings/${id}` }[item.sourceType] || "#/map";
}
export const whereText = (item) => [
  kindName(item.sourceType), item.page && `page ${item.page}`, item.version > 1 && `version ${item.version}`,
  item.outcome && STATUS[item.outcome]?.[2].toLowerCase(), item.status && STATUS[item.status]?.[2].toLowerCase()
].filter(Boolean).join(", ");

const DRIFT = {
  carried_over: ["good", "check", (item) => `Still in version ${item.latestVersion}`],
  reworded: ["warn", "alert", (item) => `Partly changed in version ${item.latestVersion}`],
  removed: ["bad", "alert", (item) => `No longer in version ${item.latestVersion}`],
  changed: ["warn", "alert", () => "This experiment was edited after you linked it"]
};

/** The thread from a claim to each thing it rests on. It frays where evidence moved. */
export function trace(items, { onRemove } = {}) {
  return h("div", { class: "trace" }, items.map((item) => {
    const [tone, name] = STATUS[item.role] || ["idle", "minus"];
    const drift = DRIFT[item.drift];
    const link = item.kind === "experiment" ? `#/experiments/${item.sourceId}` : `#/library/${item.documentId}?passage=${item.sourceId}&version=${item.version}`;
    const quote = h("div", { class: "quote clamp" }, item.quote ? reflow(item.quote) : "No details recorded.");
    return h("div", { class: `trace-item${item.needsReview ? " broken" : ""}` },
      h("span", { class: `trace-dot ${tone}` }, icon(name)),
      h("div", { class: "evidence" },
        h("div", { class: "evidence-head" }, h("a", { href: link }, item.title), badge(item.role)),
        h("div", { class: "evidence-where" }, item.kind === "experiment" ? `Experiment, ${STATUS[item.outcome]?.[2].toLowerCase()}` : ["Source", item.page && `page ${item.page}`, `version ${item.version}`].filter(Boolean).join(", ")),
        quote,
        drift && h("div", { style: { marginTop: "12px" } }, notice(drift[0], drift[1], drift[2](item), item.missing?.length ? h("blockquote", {}, `Missing: “${item.missing[0]}”`) : null)),
        onRemove && h("button", { class: "link", type: "button", onclick: () => onRemove(item) }, "Unlink")));
  }));
}

/** Search the workspace and pick evidence, with how each piece bears on the claim. */
export function evidencePicker(initial = []) {
  const chosen = new Map(initial.map((item) => [item.sourceId, { role: "supports", ...item }]));
  const list = h("div");
  const results = h("div");
  const node = h("div", { class: "field" }, h("span", { class: "label" }, "Evidence"), list);
  const draw = () => {
    list.replaceChildren(...[...chosen.values()].map((item) => h("div", { class: "evidence", style: { marginBottom: "10px" } },
      h("div", { class: "evidence-head" }, h("span", {}, item.title), h("button", { class: "close", type: "button", "aria-label": `Remove ${item.title}`, onclick: () => { chosen.delete(item.sourceId); draw(); } }, icon("close"))),
      item.quote && h("div", { class: "quote clamp" }, reflow(item.quote)),
      h("div", { style: { marginTop: "12px" } }, segments("How it bears on the finding", [["supports", "Supports"], ["contradicts", "Contradicts"], ["context", "Context"]], item.role, (role) => { item.role = role; })))));
  };
  let timer; let turn = 0;
  const search = input({ type: "search", placeholder: "Find a passage or experiment", "aria-label": "Find evidence", oninput: () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++turn;
      const query = search.value.trim();
      if (query.length < 2) { results.replaceChildren(); return; }
      try {
        const found = (await api.get(`/research/search?q=${encodeURIComponent(query)}`)).results
          .filter((item) => ["uploaded_pdf", "text_source", "experiment_record"].includes(item.sourceType) && !chosen.has(item.id)).slice(0, 6);
        if (mine !== turn) return;
        results.replaceChildren(found.length ? h("div", { class: "card", style: { marginTop: "8px" } }, found.map((item) => h("button", { class: "row", type: "button", onclick: () => {
          chosen.set(item.id, { sourceId: item.id, title: item.title, quote: item.snippet, role: "supports" }); search.value = ""; results.replaceChildren(); draw();
        } }, h("div", { class: "row-body" }, h("div", { class: "row-title" }, item.title), h("div", { class: "row-sub" }, `${whereText(item)}: ${item.snippet.slice(0, 110)}…`)), icon("plus"))))
          : h("p", { class: "group-note" }, "Nothing matches that yet."));
      } catch (error) { toast(error.message, true); }
    }, 220);
  } });
  node.append(search, results);
  node.links = () => [...chosen.values()].map(({ sourceId, role }) => ({ sourceId, role }));
  draw();
  return node;
}

const STATUS_OPTIONS = [["supported", "Supported"], ["contradicted", "Contradicted"], ["inconclusive", "Inconclusive"], ["unknown", "Undecided"]];
export const statusPicker = (initial) => h("select", { class: "input" }, STATUS_OPTIONS.map(([value, label]) => h("option", { value, selected: value === initial }, label)));

export function newFindingSheet({ statement = "", evidence = [], sourceKind = "researcher_note" } = {}) {
  sheet("New finding", (close) => {
    const text = textarea({ placeholder: "Dropout above 0.6 stops small models from learning.", maxlength: 5000 });
    text.value = statement;
    const status = statusPicker("supported");
    const picker = evidencePicker(evidence);
    return form([
      field("What did you find?", text, "One clear sentence you could defend."),
      picker,
      field("Your judgement", status, "You decide. LABTRACE only shows when the evidence disagrees.")
    ], "Save finding", async () => {
      const { finding } = await api.post("/research/findings", { statement: text.value, status: status.value, sourceKind, evidence: picker.links() });
      close();
      toast("Finding saved");
      go(`#/findings/${finding.id}`);
    });
  });
}

export function addEvidenceSheet(findingId) {
  sheet("Add evidence", (close) => {
    const picker = evidencePicker();
    return form([picker], "Add to finding", async () => {
      const evidence = picker.links();
      if (!evidence.length) throw new Error("Search and choose at least one passage or experiment.");
      await api.post(`/research/findings/${findingId}/evidence`, { evidence });
      close(); toast("Evidence added"); refresh();
    });
  });
}
