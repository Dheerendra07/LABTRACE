import { api, badge, button, canWrite, card, confirmSheet, empty, field, filters, form, go, group, h, icon, notice, plural, refresh, row, sheet, STATUS, statusGlyph, statusName, textarea, toast, when } from "./core.js";
import { addEvidenceSheet, newFindingSheet, statusPicker, trace } from "./evidence.js";

const balanceText = ({ supports, contradicts }) => supports || contradicts ? [supports && `${plural(supports, "source")} for`, contradicts && `${contradicts} against`].filter(Boolean).join(", ") : "Context only";

export async function findings() {
  const { findings: all } = await api.get("/research/findings");
  const list = h("div");
  const draw = (kind) => {
    const shown = all.filter((item) => kind === "all" || (kind === "review" ? item.needsReview : item.status === kind));
    list.replaceChildren(shown.length ? card(shown.map((item) => row({ href: `#/findings/${item.id}`, lead: item.needsReview ? statusGlyphReview() : statusGlyph(item.status), title: item.statement, sub: item.needsReview ? "Evidence changed, needs a review" : `${statusName(item.status)} · ${balanceText(item.balance)}` })))
      : h("p", { class: "subtitle" }, kind === "review" ? "Nothing needs a review." : "None yet."));
  };
  draw("all");
  const review = all.filter((item) => item.needsReview).length;
  return {
    title: "Findings", action: canWrite() && { label: "New finding", icon: "plus", run: () => newFindingSheet() },
    node: all.length ? [filters([["all", "All"], ["review", review ? `Needs review (${review})` : "Needs review"], ["supported", "Supported"], ["contradicted", "Contradicted"], ["inconclusive", "Inconclusive"]], "all", draw), list]
      : empty("finding", "Turn evidence into findings", "A finding is one sentence you’d defend, tied to the exact passages and experiments behind it. If those change, you’ll know.", canWrite() && button("New finding", () => newFindingSheet()))
  };
}
const statusGlyphReview = () => h("span", { class: "glyph warn" }, icon("alert"));

function reviewSheet(item) {
  sheet("Review finding", (close) => {
    const statement = textarea({ value: item.statement, maxlength: 5000 });
    const status = statusPicker(item.status);
    const reason = textarea({ rows: 2, maxlength: 1000, placeholder: "Checked version 3: the effect is smaller but still there." });
    return form([field("Finding", statement), field("Your judgement", status), field("Why (optional)", reason, "Kept in the history, so others can follow your reasoning.")], "Save review", async () => {
      await api.post(`/research/findings/${item.id}/review`, { statement: statement.value, status: status.value, ...(reason.value.trim() ? { reason: reason.value } : {}) });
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
      item.needsReview && notice("warn", "alert", "The evidence changed since this was last checked", "Read the marked evidence below, then confirm or update your judgement.", canWrite() && h("div", { style: { marginTop: "10px" } }, button("Review now", () => reviewSheet(item), "soft compact"))),
      disagrees && !item.needsReview && notice("idle", "split", `The linked evidence points to “${statusName(item.suggestedStatus).toLowerCase()}”`, `You marked this ${statusName(item.status).toLowerCase()}. That’s your call. A short reason in the history helps others.`),
      total > 0 && h("div", { class: "card pad", style: { marginBottom: "26px" } },
        h("div", { class: "bar", role: "img", "aria-label": balanceText(item.balance) }, supports > 0 && h("i", { class: "fill-good", style: { flexGrow: supports } }), contradicts > 0 && h("i", { class: "fill-bad", style: { flexGrow: contradicts } })),
        h("div", { class: "legend" }, [["supports", supports], ["contradicts", contradicts]].map(([key, count]) => h("span", {}, h("span", { class: STATUS[key][0] }, icon(STATUS[key][1])), STATUS[key][2], h("b", {}, count)))),
        h("p", { class: "group-note", style: { paddingInline: 0 } }, "Counts separate papers and experiments. Ten passages from one paper count once.")),
      h("section", { class: "group" }, h("div", { class: "group-head" }, h("h2", {}, "Evidence"), canWrite() && h("button", { class: "link", type: "button", onclick: () => addEvidenceSheet(id) }, "Add")),
        item.evidence.length ? trace(item.evidence, { onRemove: canWrite() && ((evidence) => confirmSheet("Unlink this evidence?", `“${evidence.title}” stays in your workspace.`, "Unlink", async () => { await api.del(`/research/findings/${id}/evidence/${evidence.sourceId}`); refresh(); })) })
          : notice("warn", "alert", "Nothing backs this up any more", "Its evidence was deleted. Link something new or remove the finding.")),
      group("History", card(item.history.map((entry) => row({ lead: statusGlyph(entry.to), title: !entry.from ? `Created as ${statusName(entry.to).toLowerCase()}` : entry.from === entry.to ? `Confirmed as ${statusName(entry.to).toLowerCase()}` : `${statusName(entry.from)} to ${statusName(entry.to).toLowerCase()}`, sub: [`${entry.by || "Someone"}, ${when(entry.at)}`, entry.reason].filter(Boolean).join(": ") })))),
      canWrite() && card(row({ title: "Delete finding", tone: "danger", onclick: () => confirmSheet("Delete this finding?", "Its sources and experiments stay. If it turned out wrong, marking it contradicted keeps the lesson.", "Delete finding", async () => { await api.del(`/research/findings/${id}`); toast("Finding deleted"); go("#/findings"); }) }))
    ]
  };
}
