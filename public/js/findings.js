import { api, badge, basedOn, busy, button, canWrite, card, confirmSheet, copy, empty, glyph, field, filters, form, go, group, h, icon, notice, plural, refresh, request, row, sheet, STATUS, statusGlyph, statusName, textarea, toast, when } from "./core.js";
import { addEvidenceSheet, newFindingSheet, statusPicker, trace } from "./evidence.js";
import { noun } from "./fields.js";
import { scene } from "./scenes.js";

const balanceText = ({ supports, contradicts }) => supports || contradicts ? [supports && `${plural(supports, "source")} for`, contradicts && `${contradicts} against`].filter(Boolean).join(", ") : "Context only";

export async function findings() {
  const { findings: all } = await api.get("/research/findings");
  const list = h("div");
  const PAGE = 100;
  let kind = "all"; let query = ""; let limit = PAGE;
  const draw = () => {
    const shown = all.filter((item) => (kind === "all" || (kind === "review" ? item.needsReview : item.status === kind)) && item.statement.toLowerCase().includes(query));
    list.replaceChildren(shown.length ? card(shown.slice(0, limit).map((item) => row({ href: `#/findings/${item.id}`, lead: item.needsReview ? statusGlyphReview() : statusGlyph(item.status), title: item.statement, sub: item.needsReview ? reviewReason(item) : `${statusName(item.status)} · ${balanceText(item.balance)}` })))
      : h("p", { class: "subtitle" }, query ? "Nothing matches." : kind === "review" ? "Nothing needs a review." : "None yet."));
    if (shown.length > limit) list.append(h("div", { style: { marginTop: "14px" } }, button(`Show ${Math.min(PAGE, shown.length - limit)} more`, () => { limit += PAGE; draw(); }, "plain wide")));
  };
  draw();
  const review = all.filter((item) => item.needsReview).length;
  return {
    title: "Findings", action: canWrite() && { label: "New finding", icon: "plus", run: () => newFindingSheet() },
    node: all.length ? [
      all.length > 7 && h("div", { class: "searchbox" }, icon("search"), h("input", { type: "search", placeholder: "Find a finding", "aria-label": "Filter findings", oninput: (event) => { query = event.target.value.trim().toLowerCase(); limit = PAGE; draw(); } })),
      filters([["all", "All"], ["review", review ? `Needs review (${review})` : "Needs review"], ["supported", "Supported"], ["contradicted", "Contradicted"], ["inconclusive", "Inconclusive"]], "all", (value) => { kind = value; limit = PAGE; draw(); }), list]
      : empty(h("div", { class: "still" }, scene("fray")), "Turn evidence into findings", `A finding is one sentence you’d defend, tied to the exact passages and ${noun(2)} behind it. If those change, you’ll know.`, canWrite() && button("New finding", () => newFindingSheet()))
  };
}
export function reviewReason({ evidence, evidenceLost }) {
  const flagged = (flag) => evidence.some((item) => item.needsReview && item.flag === flag);
  return flagged("retracted") ? "A paper behind this was retracted" : flagged("concern") ? "A paper behind this is in question" : evidenceLost ? "Some of its evidence was deleted" : "Evidence changed, needs a review";
}
const statusGlyphReview = () => h("span", { class: "glyph warn" }, icon("alert"));

const save = (text, name, type) => { const url = URL.createObjectURL(new Blob([text], { type })); h("a", { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); };

/** Takes a finding out of the app: to a supervisor, a co-author or a manuscript. */
function shareSheet(item) {
  const report = async () => (await request("GET", `/research/findings/${item.id}/report`)).text();
  const papers = item.evidence.some((evidence) => evidence.kind === "passage");
  sheet("Share finding", () => {
    const choice = (name, title, sub, work) => row({ lead: glyph(name), title, sub, onclick: (event) => busy(event.currentTarget, work) });
    return [
      h("p", { class: "sheet-lead" }, "Everything for and against it, its references and how your judgement changed. Problems such as retractions are included."),
      card(choice("quote", "Copy as text", "Paste into an email or a draft", async () => copy(await report(), "Copied with its references")),
        choice("download", "Save as a document", "Markdown file, for Google Docs, Notion or Obsidian", async () => save(await report(), "finding.md", "text/markdown")),
        navigator.share && choice("share", "Send to someone", "They don’t need an account", async () => { const text = await report(); await navigator.share({ title: item.statement, text }).catch(() => {}); })),
      papers && h("div", { style: { marginTop: "18px" } }, card(
        h("a", { class: "row has-glyph", href: `/api/v1/research/bibliography?format=bib&finding=${item.id}`, download: "" }, glyph("library"), h("div", { class: "row-body" }, h("div", { class: "row-title" }, "References for LaTeX"), h("div", { class: "row-sub" }, "BibTeX file"))),
        h("a", { class: "row has-glyph", href: `/api/v1/research/bibliography?format=ris&finding=${item.id}`, download: "" }, glyph("library"), h("div", { class: "row-body" }, h("div", { class: "row-title" }, "References for Zotero, Mendeley or EndNote"), h("div", { class: "row-sub" }, "RIS file")))))
    ];
  });
}

function reviewSheet(item) {
  sheet("Review finding", (close) => {
    const statement = textarea({ value: item.statement, maxlength: 5000 });
    const status = statusPicker(item.status);
    const save = basedOn(item, `#/findings/${item.id}`, "Press Save again to add yours after it. Both stay in the history.");
    const reason = textarea({ rows: 2, maxlength: 1000, placeholder: "Checked version 3: the effect is smaller but still there." });
    return form([field("Finding", statement), field("Your judgement", status), field("Why (optional)", reason, "Kept in the history, so others can follow your reasoning.")], "Save review", async () => {
      await save((revision) => api.post(`/research/findings/${item.id}/review`, { statement: statement.value, status: status.value, revision, readAt: item.readAt, ...(reason.value.trim() ? { reason: reason.value } : {}) }));
      close(); toast("Review saved"); refresh();
    });
  });
}

export async function finding({ id }) {
  const item = await api.get(`/research/findings/${id}`);
  const { supports, contradicts } = item.balance;
  const total = supports + contradicts;
  const disagrees = item.suggestedStatus !== "unknown" && item.suggestedStatus !== item.status;
  return {
    title: "Finding", back: "#/findings", hideTitle: true, action: canWrite() && { label: "Review", text: "Review", run: () => reviewSheet(item) },
    node: [
      h("div", { style: { margin: "6px 4px 0" } }, badge(item.status)),
      h("h1", { class: "statement" }, item.statement),
      item.needsReview && notice(reviewReason(item).includes("retracted") ? "bad" : "warn", "alert", reviewReason(item).replace(/, needs a review$/, " since this was last checked"), item.evidenceLost && !item.evidence.some((evidence) => evidence.needsReview) ? "See whether what’s left still holds it up, then confirm or update your judgement." : "Read the marked evidence below, then confirm or update your judgement.", canWrite() && h("div", { style: { marginTop: "10px" } }, button("Review now", () => reviewSheet(item), "soft compact"))),
      disagrees && !item.needsReview && notice("idle", "split", `The linked evidence points to “${statusName(item.suggestedStatus).toLowerCase()}”`, `You marked this ${statusName(item.status).toLowerCase()}. That’s your call. A short reason in the history helps others.`),
      h("div", { class: "actions" }, button("Share", () => shareSheet(item), "soft", "share")),
      total > 0 && h("div", { class: "card pad", style: { marginBottom: "26px" } },
        h("div", { class: "bar", role: "img", "aria-label": balanceText(item.balance) }, supports > 0 && h("i", { class: "fill-good", style: { flexGrow: supports } }), contradicts > 0 && h("i", { class: "fill-bad", style: { flexGrow: contradicts } })),
        h("div", { class: "legend" }, [["supports", supports], ["contradicts", contradicts]].map(([key, count]) => h("span", {}, h("span", { class: STATUS[key][0] }, icon(STATUS[key][1])), STATUS[key][2], h("b", {}, count)))),
        h("p", { class: "group-note", style: { paddingInline: 0 } }, `Counts separate papers and ${noun(2)}. Ten passages from one paper count once, and retracted papers not at all.`)),
      h("section", { class: "group" }, h("div", { class: "group-head" }, h("h2", {}, "Evidence"), canWrite() && h("button", { class: "link", type: "button", onclick: () => addEvidenceSheet(id) }, "Add")),
        !item.evidence.length ? notice("warn", "alert", "Nothing backs this up any more", "Its evidence was deleted or unlinked. Link something new or remove the finding.") : trace([...item.evidence].sort((a, b) => Number(b.needsReview) - Number(a.needsReview)), { onRemove: canWrite() && ((evidence) => confirmSheet("Unlink this evidence?", `“${evidence.title}” stays in your workspace.`, "Unlink", async () => { await api.del(`/research/findings/${id}/evidence/${evidence.sourceId}`); refresh(); })) })),
      group("History", card(item.history.map((entry) => row({ lead: statusGlyph(entry.to), title: !entry.from ? `Created as ${statusName(entry.to).toLowerCase()}` : entry.from === entry.to ? `Confirmed as ${statusName(entry.to).toLowerCase()}` : `${statusName(entry.from)} to ${statusName(entry.to).toLowerCase()}`, sub: [`${entry.by || "Someone"}, ${when(entry.at)}`, entry.reason].filter(Boolean).join(": ") })))),
      canWrite() && card(row({ title: "Delete finding", tone: "danger", onclick: () => confirmSheet("Delete this finding?", `Its sources and ${noun(2)} stay. If it turned out wrong, marking it contradicted keeps the lesson.`, "Delete finding", async () => { await api.del(`/research/findings/${id}`); toast("Finding deleted"); go("#/findings"); }) }))
    ]
  };
}
