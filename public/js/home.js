import { api, card, canWrite, group, h, icon, notice, plural, row, STATUS, state, statusGlyph, glyph, when } from "./core.js";
import { newExperimentSheet } from "./experiments.js";
import { addSourceSheet } from "./library.js";
import { composer } from "./ask.js";

const ACTIONS = {
  "workspace.created": ["home", () => "Workspace created"], "workspace.renamed": ["home", (m) => `Workspace renamed to ${m.name}`], "workspace.exported": ["download", () => "Workspace exported"],
  "source.added": ["file", (m) => `Added “${m.title}”`], "source.version_added": ["file", (m) => `Added version ${m.version} of “${m.title}”`],
  "source.renamed": ["file", (m) => `Renamed a source to “${m.title}”`], "source.deleted": ["trash", (m) => `Deleted “${m.title}”`],
  "experiment.created": ["flask", (m) => m.title ? `Recorded “${m.title}”` : "Recorded an experiment"],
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
    lead: glyph(name, "idle"), title: describe(item.metadata || {}), sub: `${item.by || "Someone"}, ${when(item.at)}${showSeq ? ` · entry ${item.seq}` : ""}`,
    href: !gone && LINKS[item.resourceType] ? `#/${LINKS[item.resourceType]}/${item.resourceId}` : undefined, chevron: false
  });
}

function attentionRows({ drifted, mismatched, conflicts }) {
  return [
    ...drifted.map((item) => row({ href: `#/findings/${item.id}`, lead: glyph("alert", "warn"), title: item.statement, sub: "Its evidence changed since you last checked" })),
    ...mismatched.map((item) => row({ href: `#/findings/${item.id}`, lead: glyph("split", "bad"), title: item.statement, sub: "Marked supported, but some evidence contradicts it" })),
    ...conflicts.map((item) => row({ href: `#/conflicts/${item.left.id}/${item.right.id}`, lead: glyph("split", "warn"), title: `“${item.left.title}” disagrees with “${item.right.title}”`, sub: `Both are about ${item.shared.slice(0, 3).join(", ")}` }))
  ];
}

export async function home() {
  const { counts, attention, activity } = await api.get("/research/overview");
  const first = state.user.displayName.split(/\s+/)[0];
  const hour = new Date().getHours();
  const greeting = `Good ${hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}, ${first}`;
  const attentionList = attentionRows(attention);
  const started = counts.sources && counts.experiments && counts.answers;
  const step = (done, title, sub, onclick) => row({ lead: done ? glyph("check", "good") : glyph("circle", "idle"), title, sub: done ? "Done" : sub, onclick: done ? undefined : onclick, chevron: !done });

  const outcomes = [["succeeded", counts.succeeded], ["failed", counts.failed], ["inconclusive", counts.inconclusive], ["not_run", counts.planned]].filter(([, count]) => count);
  const stat = (href, value, label) => h("a", { class: "stat", href }, h("b", {}, value.toLocaleString()), h("span", {}, label));

  return {
    title: greeting,
    node: [
      composer(),
      !started && canWrite() && group("Get started", card(
        step(counts.sources > 0, "Add a paper or note", "Everything else builds on your sources", addSourceSheet),
        step(counts.experiments > 0, "Record an experiment", "Especially one that didn’t work", () => newExperimentSheet()),
        step(counts.answers > 0, "Ask a question", "Get an answer quoted from your own work", () => document.querySelector(".composer textarea")?.focus()))),
      attentionList.length > 0 && group("Needs a look", card(attentionList)),
      attentionList.length === 0 && counts.findings > 0 && notice("good", "shield", "Your findings are up to date", "None of their evidence has changed since you last checked."),
      h("div", { class: "stats" }, stat("#/library", counts.sources, counts.sources === 1 ? "source" : "sources"), stat("#/experiments", counts.experiments, counts.experiments === 1 ? "experiment" : "experiments"), stat("#/findings", counts.findings, counts.findings === 1 ? "finding" : "findings")),
      outcomes.length > 0 && group("How experiments turned out", h("div", { class: "card pad" },
        h("div", { class: "bar", role: "img", "aria-label": outcomes.map(([key, count]) => `${STATUS[key][2]}: ${count}`).join(", ") }, outcomes.map(([key, count]) => h("i", { class: `fill-${STATUS[key][0]}`, style: { flexGrow: count }, title: `${STATUS[key][2]}: ${count}` }))),
        h("div", { class: "legend" }, outcomes.map(([key, count]) => { const [tone, name, label] = STATUS[key]; return h("span", {}, h("span", { class: tone }, icon(name)), label, h("b", {}, count)); })),
        counts.withoutLesson > 0 && h("p", { class: "group-note", style: { paddingInline: 0 } }, `${plural(counts.withoutLesson, "experiment")} that didn’t work ${counts.withoutLesson === 1 ? "has" : "have"} no lesson written down yet.`))),
      activity.length > 0 && h("section", { class: "group" }, h("div", { class: "group-head" }, h("h2", {}, "Recent"), h("a", { class: "link", href: "#/activity" }, "See all")), card(activity.map((item) => activityRow(item))))
    ]
  };
}

export async function conflict({ left, right }) {
  const { conflicts } = await api.get("/research/conflicts");
  const item = conflicts.find((pair) => pair.left.id === left && pair.right.id === right);
  const { busy, button, go, toast } = await import("./core.js");
  if (!item) return { title: "Resolved", back: "#/home", node: notice("good", "check", "These records no longer disagree", "One of them changed, or this was marked as resolved.") };
  const path = item.kind === "finding" ? "findings" : "experiments";
  return {
    title: "Two different answers", back: "#/home",
    node: [
      h("p", { class: "subtitle" }, `These ${item.kind}s look like they’re about the same thing (${item.shared.join(", ")}) but reached opposite conclusions.`),
      card([item.left, item.right].map((side) => row({ href: `#/${path}/${side.id}`, lead: statusGlyph(side.status), title: side.title, sub: STATUS[side.status][2] }))),
      h("p", { class: "group-note", style: { marginBottom: "18px" } }, "Often the difference is in the setup. Compare the two, then update the one that’s wrong."),
      canWrite() && button("Not a real disagreement", (target) => busy(target, async () => { await api.post("/research/conflicts/dismiss", { left, right }); toast("Hidden from now on"); go("#/home"); }), "plain")
    ]
  };
}
