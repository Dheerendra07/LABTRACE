import { api, busy, button, card, canWrite, FLAGS, go, group, h, icon, notice, plural, row, sheet, STATUS, state, statusGlyph, glyph, tile, toast, when } from "./core.js";
import { newFindingSheet } from "./evidence.js";
import { aNoun, FIELDS, Noun, noun } from "./fields.js";
import { newExperimentSheet } from "./experiments.js";
import { addSourceSheet } from "./library.js";
import { composer } from "./ask.js";

const ACTIONS = {
  "workspace.created": ["home", () => "Workspace created"], "workspace.renamed": ["home", (m) => `Workspace renamed to ${m.name}`], "workspace.exported": ["download", () => "Workspace exported"],
  "source.added": ["file", (m) => `Added “${m.title}”`], "source.version_added": ["file", (m) => `Added version ${m.version} of “${m.title}”`],
  "source.imported": ["library", (m) => m.added ? `Imported ${plural(m.added, "reference")}` : "Imported references"], "source.identified": ["link", (m) => m.title ? `Matched “${m.title}” to its DOI` : "Matched a paper to its DOI"],
  "source.flagged": ["stop", (m) => `${m.flag === "retracted" ? "Retraction" : m.flag === "concern" ? "Expression of concern" : "Correction"} found: ${m.title ?? "a paper"}`], "source.flag_acknowledged": ["check", (m) => `Kept a flagged paper: ${m.title ?? ""}`],
  "source.renamed": ["file", (m) => `Renamed a source to “${m.title}”`], "source.deleted": ["trash", (m) => `Deleted “${m.title}”`],
  "experiment.created": ["flask", (m) => m.title ? `Recorded “${m.title}”` : `Recorded ${aNoun()}`],
  "experiment.updated": ["flask", (m) => m.to ? `“${m.title}” is now: ${STATUS[m.to]?.[2].toLowerCase()}` : `Edited “${m.title}”`], "experiment.deleted": ["trash", (m) => `Deleted “${m.title}”`],
  "finding.created": ["finding", (m) => `New finding: ${m.statement ?? ""}`], "finding.reviewed": ["finding", (m) => `Reviewed as ${STATUS[m.to]?.[2].toLowerCase()}: ${m.statement}`],
  "finding.evidence_added": ["link", (m) => `Added evidence to: ${m.statement}`], "finding.evidence_removed": ["link", (m) => `Unlinked evidence from: ${m.statement}`], "finding.deleted": ["trash", (m) => `Deleted finding: ${m.statement}`],
  "answer.saved": ["ask", (m) => `Asked: ${m.question}`], "answer.deleted": ["trash", () => "Deleted an answer"],
  "entity.created": ["map", (m) => `Added ${m.name ?? "a topic"} to the map`], "entity.deleted": ["trash", (m) => `Removed ${m.name} from the map`], "relation.created": ["map", () => "Connected two topics"],
  "conflict.dismissed": ["split", () => "Marked a disagreement as resolved"],
  "member.invited": ["people", (m) => `Invited ${m.email}`], "member.joined": ["people", () => "Joined the workspace"], "member.removed": ["people", () => "Removed a member"], "member.left": ["people", () => "Left the workspace"],
  "member.role_changed": ["people", (m) => `Changed a role from ${m.from} to ${m.to}`], "member.invitation_revoked": ["people", () => "Withdrew an invitation"]
};
const LINKS = { document: "library", experiment: "experiments", finding: "findings", answer: "ask" };

export function activityRow(item, showSeq = false) {
  const [name, describe] = ACTIONS[item.action] || ["activity", () => item.action.replace(/[._]/g, " ")];
  const gone = item.action.endsWith(".deleted");
  return row({
    lead: glyph(name, "idle"), title: describe(item.metadata || {}), sub: `${item.by || (item.action === "source.flagged" ? "LABTRACE" : "Someone")}, ${when(item.at)}${showSeq ? ` · entry ${item.seq}` : ""}`,
    href: !gone && LINKS[item.resourceType] ? `#/${LINKS[item.resourceType]}/${item.resourceId}` : undefined, chevron: false
  });
}

const REASONS = {
  retracted: ["stop", "bad", "A paper behind this was retracted"], concern: ["alert", "warn", "A journal has raised concerns about a paper behind this"],
  lost: ["trash", "warn", "Some of its evidence was deleted"], changed: ["alert", "warn", "Its evidence changed since you last checked"]
};

function attentionRows({ drifted, mismatched, unsupported, conflicts, papers }) {
  const finding = (item, [name, tone, sub]) => row({ href: `#/findings/${item.id}`, lead: glyph(name, tone), title: item.statement, sub });
  const order = Object.keys(REASONS);
  return [
    ...[...drifted].sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason)).map((item) => finding(item, REASONS[item.reason])),
    ...papers.map((item) => row({ href: `#/library/${item.id}`, lead: glyph(FLAGS[item.flag][1], FLAGS[item.flag][0]), title: item.title, sub: item.flag === "retracted" ? "Retracted paper in your library" : "Expression of concern about this paper" })),
    ...mismatched.map((item) => finding(item, ["split", "bad", "Marked supported, but some evidence contradicts it"])),
    ...unsupported.map((item) => finding(item, ["question", "warn", "Marked supported, but nothing solid supports it"])),
    ...conflicts.map((item) => row({ href: `#/conflicts/${item.left.id}/${item.right.id}`, lead: glyph("split", "warn"), title: `“${item.left.title}” disagrees with “${item.right.title}”`, sub: `Both are about ${item.shared.slice(0, 3).join(", ")}` }))
  ];
}

/** One answer to "can I still stand behind my work?" */
function health(counts, watch, waiting) {
  if (!counts.findings && !watch.papers) return null;
  const watched = watch.papers ? `${plural(watch.papers, "paper")} watched for retractions${watch.checkedAt ? `, checked ${when(watch.checkedAt)}` : ""}.` : "Add DOIs to your papers and LABTRACE watches them for retractions.";
  return h("section", { class: `health ${waiting ? "warn" : "good"}` }, h("span", { class: "health-mark" }, icon(waiting ? "alert" : "shield")),
    h("div", {}, h("h2", {}, waiting ? `${plural(waiting, "thing")} ${waiting === 1 ? "needs" : "need"} a look` : counts.findings ? "Your findings hold up" : "No problems found"), h("p", {}, watched)));
}

export function fieldSheet() {
  sheet("What kind of research?", (close) => [
    h("p", { class: "sheet-lead" }, "This sets the words and suggestions you see. Your records stay the same, and you can change it at any time."),
    card(Object.entries(FIELDS).map(([key, item]) => row({ lead: tile(item.icon, key), title: item.name, sub: item.sub, value: state.user.workspaceField === key && h("span", { class: "good" }, icon("check")), onclick: (event) => busy(event.currentTarget, async () => {
      await api.patch("/auth/workspace", { field: key });
      Object.assign(state, await api.get("/auth/me"));
      close(); window.dispatchEvent(new CustomEvent("labtrace:account"));
    }) })))
  ]);
}

function addSheet() {
  sheet("Add", (close) => {
    const next = (open) => () => { close(); setTimeout(open, 280); };
    return card(
      row({ lead: tile("library", "source"), title: "Papers", sub: "DOI, PDFs or your Zotero library", onclick: next(() => addSourceSheet()) }),
      row({ lead: tile("note", "note"), title: "Note", sub: "Something you read, saw or thought", onclick: next(() => addSourceSheet(null, "note")) }),
      row({ lead: tile("flask", "experiment"), title: Noun(), sub: "A plan, a result or a dead end", onclick: next(() => newExperimentSheet()) }),
      row({ lead: tile("finding", "finding"), title: "Finding", sub: "One sentence, with its evidence", onclick: next(() => newFindingSheet()) }));
  });
}

export async function home() {
  const { counts, attention, activity, watch } = await api.get("/research/overview");
  const first = state.user.displayName.split(/\s+/)[0];
  const hour = new Date().getHours();
  const greeting = `Good ${hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}, ${first}`;
  const attentionList = attentionRows(attention);
  const started = counts.sources && counts.experiments && counts.findings;
  const step = (done, title, sub, lead, onclick) => row({ lead: done ? glyph("check", "good") : lead, title, sub: done ? "Done" : sub, onclick: done ? undefined : onclick, chevron: !done });

  const outcomes = [["succeeded", counts.succeeded], ["failed", counts.failed], ["inconclusive", counts.inconclusive], ["not_run", counts.planned]].filter(([, count]) => count);
  const stat = (href, value, label, lead) => h("a", { class: "stat", href }, lead, h("b", {}, value.toLocaleString()), h("span", {}, label));

  return {
    title: greeting, action: canWrite() && { label: "Add", icon: "plus", run: addSheet },
    node: [
      composer(),
      health(counts, watch, attentionList.length),
      attentionList.length > 0 && card(attentionList), attentionList.length > 0 && h("div", { class: "gap" }),
      !started && canWrite() && group("Get started", card(
        state.user.role === "owner" && step(Boolean(state.user.workspaceField), "What kind of research?", "So LABTRACE speaks your language", tile("map", "general"), fieldSheet),
        step(counts.sources > 0, "Add a paper", "Paste a DOI, drop in PDFs or bring your references", tile("library", "source"), () => addSourceSheet()),
        step(counts.experiments > 0, `Record ${aNoun()}`, "Especially one that led nowhere", tile("flask", "experiment"), () => newExperimentSheet()),
        step(counts.findings > 0, "Write down a finding", "Tie it to its evidence and LABTRACE keeps watch", tile("finding", "finding"), () => newFindingSheet()))),
      counts.sources + counts.experiments + counts.findings > 0 && h("div", { class: "stats" }, stat("#/library", counts.sources, counts.sources === 1 ? "source" : "sources", tile("library", "source")), stat("#/experiments", counts.experiments, noun(counts.experiments), tile("flask", "experiment")), stat("#/findings", counts.findings, counts.findings === 1 ? "finding" : "findings", tile("finding", "finding"))),
      outcomes.length > 0 && group(`How your ${noun(2)} turned out`, h("div", { class: "card pad" },
        h("div", { class: "bar", role: "img", "aria-label": outcomes.map(([key, count]) => `${STATUS[key][2]}: ${count}`).join(", ") }, outcomes.map(([key, count]) => h("i", { class: `fill-${STATUS[key][0]}`, style: { flexGrow: count }, title: `${STATUS[key][2]}: ${count}` }))),
        h("div", { class: "legend" }, outcomes.map(([key, count]) => { const [tone, name, label] = STATUS[key]; return h("span", {}, h("span", { class: tone }, icon(name)), label, h("b", {}, count)); })),
        counts.withoutLesson > 0 && h("p", { class: "group-note", style: { paddingInline: 0 } }, `${plural(counts.withoutLesson, noun(), noun(2))} without a clear success ${counts.withoutLesson === 1 ? "has" : "have"} no lesson written down yet.`))),
      activity.length > 0 && h("section", { class: "group" }, h("div", { class: "group-head" }, h("h2", {}, "Recent"), h("a", { class: "link", href: "#/activity" }, "See all")), card(activity.map((item) => activityRow(item))))
    ]
  };
}

export async function conflict({ left, right }) {
  const { conflicts } = await api.get("/research/conflicts");
  const item = conflicts.find((pair) => pair.left.id === left && pair.right.id === right);
  if (!item) return { title: "Resolved", back: "#/home", node: notice("good", "check", "These records no longer disagree", "One of them changed, or this was marked as resolved.") };
  const path = item.kind === "finding" ? "findings" : "experiments";
  return {
    title: "Two different answers", back: "#/home",
    node: [
      h("p", { class: "subtitle" }, `${item.kind === "finding" ? "These findings" : `These ${noun(2)}`} look like they’re about the same thing (${item.shared.join(", ")}) but reached opposite conclusions.`),
      card([item.left, item.right].map((side) => row({ href: `#/${path}/${side.id}`, lead: statusGlyph(side.status), title: side.title, sub: STATUS[side.status][2] }))),
      h("p", { class: "group-note", style: { marginBottom: "18px" } }, "Often the difference is in the setup. Compare the two, then update the one that’s wrong."),
      canWrite() && button("Not a real disagreement", (target) => busy(target, async () => { await api.post("/research/conflicts/dismiss", { left, right }); toast("Hidden from now on"); go("#/home"); }), "plain")
    ]
  };
}
