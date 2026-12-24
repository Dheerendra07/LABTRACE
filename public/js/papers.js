import { download, external, mainNotice, noticeRows } from "./check.js";
import { api, busy, button, card, confirmSheet, copy, empty, field, FLAGS, form, glyph, group, h, input, notice, plural, refresh, row, sheet, textarea, toast, when } from "./core.js";
import { scene } from "./scenes.js";

/** A person's own publications. Private to them, whichever workspace they are in. */

const day = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const STATES = { unknown: "This DOI isn’t registered", unmatched: "No DOI on record, so it can’t be watched", pending: "Waiting to be checked", clear: "" };

function orcidForm(current, done) {
  const box = input({ value: current ?? "", placeholder: "0000-0000-0000-0000", inputmode: "text", maxlength: 60, autocapitalize: "characters", spellcheck: false });
  return form([field("Your ORCID iD", box, "Reads the works your ORCID record shows publicly. Nothing is written to it.")], current ? "Update my papers" : "Bring in my papers", async () => {
    if (!box.value.trim()) throw new Error("Enter your ORCID iD first.");
    const { added, found, name } = await api.post("/publications/orcid", { orcid: box.value.trim() });
    done?.();
    toast(found ? `${added ? `${plural(added, "paper")} added` : "Nothing new"}${name ? ` from ${name}’s record` : ""}.` : "That record shows no works publicly. Make them visible at orcid.org, or paste your DOIs.", !found);
    refresh();
  });
}

function pasteSheet() {
  sheet("Add papers of yours", (close) => {
    let content = "";
    const title = h("strong", {}, "Choose a .bib or .ris file");
    const picker = h("input", { type: "file", accept: ".bib,.ris,.txt,text/plain", hidden: true, onchange: async () => { const [file] = picker.files; if (file && file.size < 1.8 * 1048576) { content = await file.text(); title.textContent = file.name; } else if (file) toast("That file is too large.", true); } });
    const pasted = textarea({ rows: 4, placeholder: "One per line" });
    return form([picker, h("div", { class: "field" }, h("button", { class: "drop", type: "button", onclick: () => picker.click() }, glyph("library"), title, h("small", {}, "Google Scholar and Zotero can export one"))), field("Or paste DOIs", pasted)], "Add papers", async () => {
      const references = content || pasted.value.trim();
      if (!references) throw new Error("Choose a file or paste some DOIs first.");
      const { added } = await api.post("/publications", { references });
      close(); toast(added ? `${plural(added, "paper")} added.` : "They’re all here already."); refresh();
    });
  });
}

function paperSheet(paper) {
  sheet(FLAGS[paper.state]?.[2] ?? "Your paper", (close) => {
    const reason = textarea({ rows: 5, maxlength: 2000, value: paper.reason ?? "", placeholder: "What the notice says, and your own account of it" });
    return [
      h("p", { class: "prose", style: { fontWeight: 600, margin: "0 2px 4px" } }, paper.title),
      h("p", { class: "group-note", style: { padding: "0 2px 16px" } }, [paper.authors.slice(0, 6).join(", "), paper.venue, paper.year].filter(Boolean).join(". ")),
      paper.notices.length > 0 && noticeRows(paper.notices),
      STATES[paper.state] && notice("idle", "question", STATES[paper.state], paper.state === "unmatched" ? "Add it with its DOI if it has one. Otherwise, keep an eye on it yourself." : paper.state === "unknown" ? "Check the DOI for a typing mistake." : "This usually takes less than a minute."),
      paper.doi && h("p", { style: { padding: "12px 2px 0" } }, external(`https://doi.org/${encodeURI(paper.doi)}`, "Open the paper")),
      paper.state === "retracted" && h("div", { style: { marginTop: "20px" } }, form([field("Reason, for your declaration", reason, "Only you see this until you use it.")], "Save", async () => { await api.patch(`/publications/${paper.id}`, { reason: reason.value.trim() || null }); close(); toast("Saved"); refresh(); })),
      h("div", { style: { marginTop: "18px" } }, button("Not mine, remove it", (target) => busy(target, async () => { await api.del(`/publications/${paper.id}`); close(); toast("Removed"); refresh(); }), "plain wide"))
    ];
  });
}

async function declarationSheet() {
  const draft = await api.get(`/publications/declaration?today=${new Date().toLocaleDateString("en-CA")}`);
  sheet("Declaration", () => {
    const text = textarea({ rows: 14, value: draft.text, "aria-label": "Declaration", class: "input draft-text" });
    const gaps = [
      draft.pending > 0 && `${plural(draft.pending, "paper")} ${draft.pending === 1 ? "is" : "are"} still being checked. Come back in a minute.`,
      draft.unchecked.length > 0 && `${plural(draft.unchecked.length, "paper")} couldn’t be looked up. Check ${draft.unchecked.length === 1 ? "it" : "them"} yourself before you sign.`,
      draft.undated > 0 && `${plural(draft.undated, "retraction")} ${draft.undated === 1 ? "has" : "have"} no date on record. Fill it in, or take it out if it’s older than five years.`,
      draft.older > 0 && `${plural(draft.older, "older retraction")} ${draft.older === 1 ? "was" : "were"} left out because the period is five years.`,
      draft.concerns > 0 && `${plural(draft.concerns, "expression")} of concern ${draft.concerns === 1 ? "isn’t" : "aren’t"} listed. The form may ask about ${draft.concerns === 1 ? "it" : "them"} too.`
    ].filter(Boolean);
    return [
      h("p", { class: "sheet-lead" }, "A draft for forms that ask about retracted papers. ANRF’s ", external("https://anrfonline.in/ANRF/arg_anrf", "Advanced Research Grant"), " asks about the past five years, for example. Go by the wording of the call you’re applying to."),
      gaps.length > 0 && notice("warn", "alert", "Before you use it", gaps.length === 1 ? gaps[0] : h("ul", { class: "plain-list" }, gaps.map((gap) => h("li", {}, gap)))),
      text,
      h("div", { class: "actions" }, button("Download", () => download("declaration-of-retractions.txt", text.value), "soft"), button("Copy", () => copy(text.value, "Declaration copied"))),
      h("p", { class: "group-note", style: { textAlign: "center" } }, "You sign it, so read every line. LABTRACE sends it to nobody.")
    ];
  });
}

export async function papers() {
  const { publications, orcid, syncedAt, checking } = await api.get("/publications");
  const flagged = publications.filter((paper) => FLAGS[paper.state]);
  if (publications.some((paper) => paper.isNew)) void api.post("/publications/seen").catch(() => undefined);
  const order = ["retracted", "concern", "corrected"];
  flagged.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const rest = publications.filter((paper) => !FLAGS[paper.state]);
  const line = (paper) => {
    const main = FLAGS[paper.state] && mainNotice(paper, paper.state);
    return row({
      lead: FLAGS[paper.state] ? glyph(FLAGS[paper.state][1], FLAGS[paper.state][0]) : glyph(paper.state === "clear" ? "file" : "question"), title: paper.title, chevron: true, onclick: () => paperSheet(paper),
      sub: [main && `${main.label}${main.publishedOn ? `, ${day(main.publishedOn)}` : ""}`, paper.venue, paper.year, STATES[paper.state]].filter(Boolean).join(" · ")
    });
  };
  const watched = publications.filter((paper) => ["clear", ...order].includes(paper.state)).length;
  const node = h("div", {}, publications.length ? [
    h("p", { class: "subtitle" }, checking ? "Checking your papers. This page updates by itself." : `${watched} of ${plural(publications.length, "paper")} watched every week. Only you can see this list.`),
    flagged.length > 0 && group("Has a notice", card(flagged.map(line))),
    rest.length > 0 && group(flagged.length ? "Nothing on record" : null, card(rest.map(line))),
    h("div", { class: "group" }, button("Draft a declaration", (target) => busy(target, declarationSheet), "wide")),
    group("Keep it up to date", card(
      row({ title: orcid ? "Update from ORCID" : "Bring in from ORCID", sub: orcid ? `${orcid}, read ${when(syncedAt)}. Checked weekly for new works` : "Reads your public record", chevron: true, onclick: () => sheet("ORCID", (close) => orcidForm(orcid, close)) }),
      row({ title: "Add papers", sub: "From a file, or by DOI", chevron: true, onclick: pasteSheet }),
      row({ title: "Remove everything", tone: "danger", onclick: () => confirmSheet("Remove your papers?", "Your ORCID iD, this list and any reasons you wrote are deleted. Your library isn’t touched.", "Remove everything", async () => { await api.del("/publications"); toast("Removed"); refresh(); }) })))
  ] : [
    empty(h("div", { class: "still" }, scene("fray")), "Know first if one of your papers gets a notice", "Bring in your publications once. LABTRACE looks at them every week and drafts the declaration that funders ask for."),
    h("div", { class: "check-form" }, orcidForm(null), h("p", { class: "group-note", style: { textAlign: "center" } }, "No ORCID iD? ", h("button", { class: "link", type: "button", onclick: pasteSheet }, "Paste your DOIs instead"), h("br"), "Add only your own papers. Nobody else can see them, not even in a shared workspace."))
  ]);
  if (checking) { const timer = setInterval(() => { if (!node.isConnected) clearInterval(timer); else if (!document.querySelector("dialog[open]")) { clearInterval(timer); refresh(); } }, 3_000); }
  return { title: "My papers", back: "#/check", node };
}
