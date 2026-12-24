import { api, busy, button, canWrite, card, copy, field, FLAGS, glyph, group, h, icon, notice, plural, readEvents, request, row, sheet, state, textarea, toast } from "./core.js";

/**
 * Checks a reference list for retractions. Works with or without an account.
 * The last check stays in memory, so leaving the page or signing up doesn't lose it.
 */
let last = null;
/** Redraws whichever page is showing it. */
let redraw = () => {};

const DAY = { day: "numeric", month: "long", year: "numeric" };
const onDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, DAY);
export const external = (href, label) => h("a", { class: "link", href, target: "_blank", rel: "noopener" }, label);
const doiLink = (doi) => `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`;

const REASONS = {
  unavailable: "The registry didn’t answer",
  unsearched: "No DOI. Not searched yet",
  unknown: "This DOI isn’t registered. Look for a typing mistake",
  unmatched: "No DOI, and no registered paper matches it for certain"
};
const FOUND = [["retracted", "Retracted"], ["concern", "Expression of concern"], ["corrected", "Corrected since it was published"]];
const count = (check, ...verdicts) => check.items.filter((item) => verdicts.includes(item.verdict)).length;
const checked = (check) => count(check, "retracted", "concern", "corrected", "clear", "compared");

/** "22 looked up, 16 compared by title, 2 couldn’t be checked" */
const extent = (check) => {
  const byTitle = count(check, "compared"); const missed = check.items.length - checked(check);
  return [`${checked(check) - byTitle} looked up`, byTitle && `${byTitle} compared by title`, missed && `${missed} couldn’t be checked`].filter(Boolean).join(", ");
};

/** The notice that explains why a paper is flagged: the earliest of its kind. */
export const mainNotice = (paper, kind) => paper.notices.filter((item) => item.severity === kind).sort((a, b) => (a.publishedOn ?? "9") < (b.publishedOn ?? "9") ? -1 : 1)[0];
const people = (paper) => [paper.authors.length > 2 ? `${paper.authors[0]} and others` : paper.authors.join(" and "), paper.year].filter(Boolean).join(", ");
const where = (item) => item.label ? `Reference ${item.label}` : "";

export function noticeRows(notices) {
  return card(notices.map((item) => row({ lead: glyph(FLAGS[item.severity][1], FLAGS[item.severity][0]), title: item.label, sub: item.publishedOn ? onDay(item.publishedOn) : "Date not on record", value: item.doi && external(doiLink(item.doi), "Read notice") })));
}

function detail(item) {
  const resting = last.resting?.get(item.doi);
  sheet(FLAGS[item.verdict]?.[2] ?? "Reference", (close) => [
    h("p", { class: "prose", style: { fontWeight: 600, margin: "0 2px 4px" } }, item.title || item.text || item.doi),
    h("p", { class: "group-note", style: { padding: "0 2px 16px" } }, [people(item), item.venue].filter(Boolean).join(". ")),
    item.notices.length > 0 && noticeRows(item.notices),
    item.matchedBy === "title" && h("div", { style: { marginTop: item.notices.length ? "12px" : "" } }, notice("idle", "search", "Found without a DOI", "Your reference has no working DOI, so it was matched by what’s printed. Open the paper and make sure it’s the one you mean.")),
    resting?.findings.length > 0 && group(`${plural(resting.findings.length, "finding")} of yours ${resting.findings.length === 1 ? "rests" : "rest"} on it`, card(resting.findings.map((finding) => { const link = row({ href: `#/findings/${finding.id}`, lead: glyph("finding"), title: finding.statement }); link.addEventListener("click", close); return link; }))),
    item.verdict === "retracted" && h("p", { class: "group-note", style: { padding: "14px 2px" } }, item.admitted ? "Your list already says that it was retracted. " : "", "Read the notice to see what no longer holds. If you still need to cite the paper, say in your text and in the reference that it was retracted. A retraction is about the paper; it doesn’t by itself mean anyone did wrong."),
    item.verdict === "concern" && h("p", { class: "group-note", style: { padding: "14px 2px" } }, "The journal has doubts it hasn’t settled yet. Read the notice before you lean on this paper."),
    item.text && group("As you wrote it", h("div", { class: "card pad" }, h("p", { class: "prose", style: { fontSize: "15px" } }, item.label ? `[${item.label}] ` : "", item.text))),
    item.doi && item.matchedBy && h("p", { style: { padding: "14px 2px 0" } }, external(doiLink(item.doi), "Open the paper"))
  ]);
}

/** The unremarkable ones, out of the way but never hidden. */
function listSheet(title, about, items) {
  sheet(title, () => [h("p", { class: "sheet-lead" }, about), listing(items, 100, (item) => row({ title: item.title || item.text || item.doi, sub: [where(item), people(item), item.matchedBy === "title" && "matched without a DOI"].filter(Boolean).join(" · "), value: item.matchedBy && item.doi && external(doiLink(item.doi), "Open") }), (left) => `Show ${left} more`)]);
}

function report(check) {
  const lines = [`Reference check, ${new Date(check.at).toLocaleDateString(undefined, DAY)}`, check.name ? `File: ${check.name}` : "", `${plural(check.total, "reference")} read. ${extent(check)}.`, "Sources: Crossref, DataCite and the Retraction Watch list.", ""].filter((line, index) => line || index === 4);
  const add = (title, verdicts, describe) => {
    const items = check.items.filter((item) => verdicts.includes(item.verdict)).sort((a, b) => a.n - b.n);
    if (!items.length) return;
    lines.push(`${title} (${items.length})`);
    for (const item of items) lines.push(`- ${item.label ? `[${item.label}] ` : ""}${(item.title || item.text || item.doi).replace(/\.$/, "")}${item.title && people(item) ? `. ${people(item)}` : ""}${item.doi && (item.title || item.text) ? `. https://doi.org/${item.doi}` : ""}`, ...describe(item).map((line) => `    ${line}`));
    lines.push("");
  };
  const notices = (item) => [...item.notices.map((entry) => `${entry.label}${entry.publishedOn ? `, ${onDay(entry.publishedOn)}` : ""}${entry.doi ? `: https://doi.org/${entry.doi}` : ""}`), ...(item.matchedBy === "title" ? ["Matched without a DOI. Make sure it is the same paper."] : [])];
  for (const [kind, title] of FOUND) add(title, [kind], notices);
  add("Could not be checked", Object.keys(REASONS), (item) => [REASONS[item.verdict]]);
  add("Compared by title with the Retraction Watch list, not on it", ["compared"], () => []);
  add("Looked up, nothing on record", ["clear"], () => []);
  lines.push("“Nothing on record” means that no notice had been registered on this day. It does not certify a paper.");
  return lines.join("\n");
}

export function download(name, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = h("a", { href: url, download: name });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const ris = (items) => items.map((item) => ["TY  - JOUR", `TI  - ${item.title}`, ...item.authors.map((name) => `AU  - ${name}`), item.year && `PY  - ${item.year}`, item.venue && `JO  - ${item.venue}`, `DO  - ${item.doi}`, "ER  - "].filter(Boolean).join("\n")).join("\n\n");

/** Runs a check and keeps `last` up to date, whether or not the page is still open. */
async function run(input) {
  const check = last = { input, name: input.file?.name ?? "", items: [], total: 0, done: 0, state: "reading", at: Date.now() };
  const current = () => last === check;
  const draw = () => { if (current()) redraw(); };
  draw();
  try {
    let body = { references: input.text };
    if (input.file) { body = new FormData(); body.append("file", input.file); }
    const response = await request("POST", state.user ? "/check/member" : "/check", body);
    await readEvents(response, (event, data) => {
      if (event === "meta") Object.assign(check, data, { state: "running" });
      if (event === "items") { check.items.push(...data); check.done = check.items.length; }
      if (event === "progress") check.done = data.done;
      if (event === "complete") { check.state = "done"; check.at = Date.parse(data.checkedAt); }
      if (event === "error") check.problem = data.message;
      draw();
    }, current);
    if (!current()) return;
    if (check.state !== "done") { check.state = "stopped"; check.problem ||= "The connection was lost before the check was finished. What you see so far is correct, but the rest wasn’t looked at."; }
    await findResting(check);
  } catch (error) {
    if (!current()) return;
    if (check.items.length) { check.state = "stopped"; check.problem = "The connection was lost before the check was finished. What you see so far is correct, but the rest wasn’t looked at."; }
    else { check.state = "failed"; check.problem = error.message; }
  }
  draw();
}

/** For someone signed in: which of their own findings the flagged papers touch. */
async function findResting(check) {
  const dois = check.items.filter((item) => item.verdict === "retracted" || item.verdict === "concern").map((item) => item.doi);
  if (!state.user || !dois.length) return;
  try { check.resting = new Map((await api.post("/research/documents/resting-on", { dois })).papers.map((paper) => [paper.doi, paper])); } catch { /* the check itself is what matters */ }
}

function form() {
  let file = null;
  const title = h("strong", {}, "Choose your thesis, paper or library");
  const note = h("small", {}, "PDF, Word, BibTeX, RIS or plain text");
  const picker = h("input", { type: "file", accept: ".pdf,.docx,.bib,.ris,.bbl,.tex,.txt,.nbib,.csv,application/pdf,text/plain", hidden: true, onchange: () => choose(picker.files[0]) });
  const pasted = textarea({ rows: 4, placeholder: "One per line, with or without DOIs", oninput: () => { ready(); } });
  const start = button("Check references", () => {
    if (file) run({ file }); else run({ text: pasted.value });
  }, "wide");
  const ready = () => { start.disabled = !file && pasted.value.trim().length < 5; };
  const choose = (chosen) => {
    if (!chosen) return;
    if (chosen.size > 25 * 1048576) { toast("That file is over 25 MB. Export only the pages with the references.", true); return; }
    file = chosen; title.textContent = chosen.name; note.textContent = "Tap to choose a different file"; ready();
  };
  const drop = h("button", { class: "drop", type: "button", onclick: () => picker.click() }, glyph("upload"), title, note);
  for (const name of ["dragover", "dragleave", "drop"]) drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.toggle("over", name === "dragover"); if (name === "drop") choose(event.dataTransfer.files[0]); });
  ready();
  return h("div", { class: "check-form" }, picker, drop, field("Or paste your references", pasted), start,
    h("p", { class: "group-note", style: { textAlign: "center" } }, "Your file and list aren’t kept. Only the papers you cite are looked up, at Crossref and DataCite, and compared with the Retraction Watch list."));
}

/** A list that starts short, so 200 harmless references never bury 2 retracted ones. */
function listing(items, open, toRow, more) {
  const holder = h("div");
  const fill = (limit) => holder.replaceChildren(items.length && limit ? card(items.slice(0, limit).map(toRow)) : "", items.length > limit ? h("div", { style: { marginTop: limit ? "10px" : 0 } }, button(more(items.length - limit), () => fill(items.length), "plain wide")) : "");
  fill(open);
  return holder;
}

function results(check, { member, onJoin }) {
  const finished = check.state === "done" || check.state === "stopped";
  const byNumber = (a, b) => a.n - b.n;
  const some = (...verdicts) => check.items.filter((item) => verdicts.includes(item.verdict)).sort(byNumber);
  const looked = checked(check); const missed = check.items.length - looked;
  const fine = count(check, "clear", "compared"); const retracted = count(check, "retracted"); const again = count(check, "unavailable", "unsearched");
  const flaggedRow = (item) => {
    const main = mainNotice(item, item.verdict); const touched = check.resting?.get(item.doi)?.findings.length;
    return row({
      lead: glyph(FLAGS[item.verdict][1], FLAGS[item.verdict][0]), title: item.title || item.doi, chevron: true, onclick: () => detail(item),
      sub: [where(item), people(item), main?.publishedOn && `${item.verdict === "retracted" ? "retracted" : "noted"} ${onDay(main.publishedOn)}`, touched && `${plural(touched, "finding")} of yours ${touched === 1 ? "rests" : "rest"} on it`].filter(Boolean).join(" · ")
    });
  };
  const nothing = looked ? `No retraction on record for the ${looked === 1 ? "one reference" : `${looked} references`} we could check` : "None of these could be checked";
  const headline = !finished ? `Checking ${plural(check.total, "reference")}` : retracted ? `${retracted} of your references ${retracted === 1 ? "has" : "have"} been retracted` : nothing;
  return [
    h("div", { class: "check-head", role: "status" },
      h("h2", {}, headline),
      h("p", {}, finished ? `${extent(check)}. ${new Date(check.at).toLocaleDateString(undefined, DAY)}.` : `${check.done} of ${check.total} done. You can leave this page open and carry on.`),
      !finished && h("div", { class: "meter", role: "progressbar", "aria-label": "Progress", "aria-valuemin": 0, "aria-valuemax": check.total, "aria-valuenow": check.done }, h("i", { style: { width: `${Math.max(2, check.done / Math.max(1, check.total) * 100)}%` } }))),
    check.problem && notice("warn", "alert", "The check isn’t complete", check.problem),
    check.recognised === false && notice("warn", "question", "No reference list was found in this file", "Only papers printed with a DOI were checked. Paste the list itself to check all of it."),
    check.found > check.total && notice("warn", "question", `Only the first ${check.total} were checked`, `Your list has ${check.found}. Check the rest separately.`),
    ...FOUND.map(([kind, title]) => { const items = some(kind); return items.length > 0 && group(`${title} (${items.length})`, listing(items, kind === "corrected" ? 5 : items.length, flaggedRow, (left) => `Show ${left} more`)); }),
    finished && missed > 0 && group(`Couldn’t be checked (${missed})`,
      listing(some(...Object.keys(REASONS)), 5, (item) => row({ lead: glyph("question"), title: item.title || item.text || item.doi, sub: [where(item), REASONS[item.verdict]].filter(Boolean).join(" · "), chevron: true, onclick: () => detail(item) }), (left) => `Show ${left} more`),
      h("p", { class: "group-note" }, "Books, theses, reports and older papers are often missing from the registries. Look these up yourself."),
      again > 0 && h("div", { style: { marginTop: "10px" } }, button("Continue with the rest", () => run(check.input), "soft wide"))),
    finished && fine > 0 && group("No retraction found", card(
      count(check, "clear") > 0 && row({ lead: glyph("check", "good"), title: "Looked up", sub: "Nothing on record on this day", value: count(check, "clear").toLocaleString(), chevron: true, onclick: () => listSheet("Looked up", "No notice was on record on this day. That can change, and it doesn’t certify a paper.", some("clear")) }),
      count(check, "compared") > 0 && row({ lead: glyph("search"), title: "Compared by title", sub: "No DOI, and not on the list of retractions", value: count(check, "compared").toLocaleString(), chevron: true, onclick: () => listSheet("Compared by title", `These have no DOI, so their titles were compared with ${check.list ? `all ${check.list.records.toLocaleString()} records on` : ""} the Retraction Watch list. A misspelled title would be missed.`, some("compared")) })),
      check.own && h("p", { class: "group-note" }, `${check.own} looks like the manuscript’s own DOI, so it was left out.`)),
    finished && h("div", { class: "actions", style: { marginTop: "26px" } },
      button("Download report", () => download(`reference-check-${new Date(check.at).toISOString().slice(0, 10)}.txt`, report(check)), "soft"),
      button("Copy report", () => copy(report(check), "Report copied"), "soft")),
    finished && member && canWrite() && looked > 0 && keepWatching(check),
    finished && !member && onJoin && h("div", { class: "card pad check-join" }, h("h3", {}, "Hear about it when this changes"), h("p", {}, "With a free account, LABTRACE looks at your papers again every week and shows you which of your findings rest on them."), button("Create an account", onJoin, "wide")),
    finished && h("div", { style: { marginTop: "10px" } }, button("Check another list", () => { last = null; redraw(); scrollTo(0, 0); }, "plain wide"))
  ];
}

function keepWatching(check) {
  const papers = check.items.filter((item) => item.matchedBy && item.title);
  const holder = h("div", { style: { marginTop: "10px" } });
  const save = button(`Watch ${papers.length === 1 ? "this paper" : `these ${papers.length} papers`} every week`, (target) => busy(target, async () => {
    let added = 0;
    for (let at = 0; at < papers.length; at += 400) added += (await api.post("/research/documents/import", { references: ris(papers.slice(at, at + 400)) })).added;
    toast(added ? `${plural(added, "paper")} added to your library.` : "They’re all in your library already.");
    holder.replaceChildren(h("p", { class: "group-note", style: { textAlign: "center" } }, icon("check"), " In your library. You’ll see it on Home if anything changes."));
  }), "wide");
  holder.append(papers.length ? save : "");
  return holder;
}

/** The whole tool, for whichever page it sits on. */
export function checker({ member = false, onJoin = null, intro = null } = {}) {
  const node = h("div");
  let wasRunning = false; let waiting = false;
  const paint = () => {
    waiting = false;
    const check = last;
    if (!check || check.state === "failed") { node.replaceChildren(...[intro, check && notice("bad", "alert", "That didn’t work", check.problem), form()].flat().filter(Boolean)); return; }
    if (check.state === "reading") { node.replaceChildren(h("div", { class: "check-head", role: "status" }, h("h2", {}, check.name ? "Reading your file" : "Reading your list"), h("p", {}, check.name || "Finding the references"), h("div", { class: "spinner", style: { marginTop: "18px" } }))); return; }
    const running = check.state === "running";
    node.replaceChildren(...results(check, { member, onJoin }).flat().filter(Boolean));
    if (wasRunning && !running && node.isConnected) scrollTo({ top: 0, behavior: "smooth" });
    wasRunning = running;
  };
  // Answers can arrive faster than a screen needs to change.
  redraw = () => { if (waiting) return; waiting = true; setTimeout(paint, last?.state === "running" ? 120 : 0); };
  paint();
  return node;
}

export async function check() {
  return {
    title: "Check references",
    node: [
      checker({ member: true, intro: h("p", { class: "subtitle" }, "Find out whether anything you cite has been retracted, before a reviewer does.") }),
      group("Your own publications", card(row({ href: "#/check/papers", lead: glyph("quote"), title: "My papers", sub: "Watch them for notices, and draft the declaration funders ask for" })))
    ]
  };
}

/** The same tool for someone without an account. */
export function openCheck(root, { onJoin, onSignIn }) {
  document.title = "Check references for retractions · LABTRACE";
  root.replaceChildren(h("main", { class: "open-check page" },
    h("header", {}, h("a", { class: "brand", href: "#/" }, h("img", { class: "mark", src: "/console/icon.svg", alt: "" }), "LABTRACE"), h("button", { class: "link", type: "button", onclick: onSignIn }, "Sign in")),
    checker({ onJoin, intro: [h("h1", { class: "large-title" }, "Has anything you cite been retracted?"), h("p", { class: "subtitle" }, "Check a whole thesis or paper in one go. Free, and without an account.")] })));
  scrollTo(0, 0);
}
