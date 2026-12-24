import { api, button, canWrite, card, confirmSheet, empty, field, form, glyph, group, h, icon, input, plural, refresh, row, s, sheet, STATUS, toast } from "./core.js";
import { Noun, noun } from "./fields.js";

const KINDS = { source: ["file", "Sources", "library"], experiment: ["flask", "Experiments", "experiments"], finding: ["finding", "Findings", "findings"], topic: ["map", "Topics"] };
const TOPIC_TYPES = { question: "Question", hypothesis: "Hypothesis", method: "Method", dataset: "Dataset", model: "Model", metric: "Metric", researcher: "Person", code_version: "Code version" };
/** A name on two short lines, so neighbours don't run into each other. */
function twoLines(text) {
  const lines = [""];
  for (const word of text.split(/\s+/)) {
    const joined = `${lines.at(-1)} ${word}`.trim();
    if (joined.length <= 17 || !lines.at(-1)) lines[lines.length - 1] = joined; else lines.push(word);
  }
  const shown = lines.slice(0, 2).map((line) => line.length > 19 ? `${line.slice(0, 18)}…` : line);
  if (lines.length > 2 && !shown[1].endsWith("…")) shown[1] += "…";
  return shown.map((line, index) => s("tspan", { x: 0, dy: index ? 13 : 0 }, line));
}
const detailName = (node) => node.type === "topic" ? TOPIC_TYPES[node.detail] : node.type === "source" ? "Source" : STATUS[node.detail]?.[2];

/** A small force layout: connected things pull together, everything else keeps its distance. */
function layout(nodes, edges) {
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const links = edges.map((edge) => [index.get(edge.from), index.get(edge.to)]);
  nodes.forEach((node, i) => { const angle = i * 2.4; const radius = 26 * Math.sqrt(i + 1); node.x = Math.cos(angle) * radius; node.y = Math.sin(angle) * radius; });
  const rounds = nodes.length > 150 ? 110 : 260;
  for (let round = 0; round < rounds; round += 1) {
    const heat = 14 * (1 - round / rounds) + .4;
    const force = nodes.map((node) => [-node.x * .022, -node.y * .028]);
    for (let a = 0; a < nodes.length; a += 1) for (let b = a + 1; b < nodes.length; b += 1) {
      const dx = nodes[a].x - nodes[b].x || .1; const dy = nodes[a].y - nodes[b].y || .1;
      // Names are wider than they are tall, so sideways neighbours need more room.
      const push = 11000 / Math.max(dx * dx * .55 + dy * dy, 60); const distance = Math.hypot(dx, dy);
      force[a][0] += dx / distance * push; force[a][1] += dy / distance * push; force[b][0] -= dx / distance * push; force[b][1] -= dy / distance * push;
    }
    for (const [a, b] of links) {
      const dx = nodes[b].x - nodes[a].x; const dy = nodes[b].y - nodes[a].y; const distance = Math.hypot(dx, dy) || 1; const pull = (distance - 150) * .06;
      force[a][0] += dx / distance * pull; force[a][1] += dy / distance * pull; force[b][0] -= dx / distance * pull; force[b][1] -= dy / distance * pull;
    }
    nodes.forEach((node, i) => { const size = Math.hypot(...force[i]) || 1; const step = Math.min(size, heat); node.x += force[i][0] / size * step; node.y += force[i][1] / size * step; });
  }
}

function drawing(nodes, edges, onPick) {
  layout(nodes, edges);
  const xs = nodes.map((node) => node.x); const ys = nodes.map((node) => node.y);
  const pad = 70;
  const view = { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(380, Math.max(...xs) - Math.min(...xs) + pad * 2), h: Math.max(300, Math.max(...ys) - Math.min(...ys) + pad * 2) };
  // Keep small maps centred when the minimum size kicks in.
  view.x = (Math.min(...xs) + Math.max(...xs) - view.w) / 2; view.y = (Math.min(...ys) + Math.max(...ys) - view.h) / 2;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const lines = edges.map((edge) => { const a = byId.get(edge.from); const b = byId.get(edge.to); return { edge, node: s("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: edge.label }, s("title", {}, `${a.name} ${edge.label} ${b.name}`)) }; });
  const dots = nodes.map((node) => {
    const symbol = icon(KINDS[node.type][0]);
    for (const [key, value] of [["x", -9], ["y", -9], ["width", 18], ["height", 18]]) symbol.setAttribute(key, value);
    const element = s("g", { class: "node", transform: `translate(${node.x} ${node.y})`, role: "button", tabindex: 0, "aria-label": `${node.name}, ${detailName(node)}` },
      s("circle", { r: 16, class: `kind-${node.type}` }), symbol, s("text", { y: 31, "text-anchor": "middle" }, twoLines(node.name)), s("title", {}, node.name));
    element.addEventListener("click", () => onPick(node));
    element.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(node); } });
    const near = new Set([node.id, ...edges.filter((edge) => edge.from === node.id || edge.to === node.id).flatMap((edge) => [edge.from, edge.to])]);
    const highlight = (on) => { dots.forEach((dot, i) => dot.classList.toggle("dim", on && !near.has(nodes[i].id))); lines.forEach((line) => line.node.classList.toggle("dim", on && line.edge.from !== node.id && line.edge.to !== node.id)); };
    element.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && highlight(true)); element.addEventListener("pointerleave", () => highlight(false));
    element.addEventListener("focus", () => highlight(true)); element.addEventListener("blur", () => highlight(false));
    return element;
  });
  const svg = s("svg", { class: "map", role: "group", "aria-label": "Research map" }, lines.map((line) => line.node), dots);
  const show = () => svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
  show();
  const zoom = (factor, cx = view.x + view.w / 2, cy = view.y + view.h / 2) => {
    const next = Math.min(4000, Math.max(140, view.w * factor)) / view.w;
    view.x = cx - (cx - view.x) * next; view.y = cy - (cy - view.y) * next; view.w *= next; view.h *= next; show();
  };
  const at = (event) => { const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse()); return [point.x, point.y]; };
  svg.addEventListener("wheel", (event) => { event.preventDefault(); zoom(event.deltaY > 0 ? 1.12 : .89, ...at(event)); }, { passive: false });
  const fingers = new Map(); let spread = 0;
  svg.addEventListener("pointerdown", (event) => fingers.set(event.pointerId, [event.clientX, event.clientY]));
  window.addEventListener("pointermove", (event) => {
    const before = fingers.get(event.pointerId);
    if (!before || !svg.isConnected) return;
    const scale = 1 / svg.getScreenCTM().a;
    if (fingers.size === 1) { view.x -= (event.clientX - before[0]) * scale; view.y -= (event.clientY - before[1]) * scale; show(); }
    fingers.set(event.pointerId, [event.clientX, event.clientY]);
    if (fingers.size === 2) { const [a, b] = [...fingers.values()]; const now = Math.hypot(a[0] - b[0], a[1] - b[1]); if (spread) zoom(spread / now, ...at({ clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 })); spread = now; }
  });
  for (const name of ["pointerup", "pointercancel"]) window.addEventListener(name, (event) => { fingers.delete(event.pointerId); spread = 0; });
  return svg;
}

export async function map() {
  const { nodes, edges } = await api.get("/research/graph");
  const topics = nodes.filter((node) => node.type === "topic");
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const addTopic = () => sheet("Add a topic", (close) => {
    const name = input({ maxlength: 240, placeholder: "Label smoothing" });
    const type = h("select", { class: "input" }, Object.entries(TOPIC_TYPES).map(([value, label]) => h("option", { value }, label)));
    return form([field("Name", name), field("Kind", type)], "Add to map", async () => { await api.post("/research/entities", { entityType: type.value, name: name.value }); close(); toast("Added to your map"); refresh(); });
  });
  const connect = (from) => sheet("Connect topics", (close) => {
    const choose = (selected) => h("select", { class: "input" }, topics.map((topic) => h("option", { value: topic.id, selected: topic.id === selected }, topic.name)));
    const source = choose(from?.id); const target = choose(topics.find((topic) => topic.id !== from?.id)?.id);
    const label = input({ maxlength: 80, placeholder: "is measured by" });
    return form([field("From", source), field("How they relate", label), field("To", target)], "Connect", async () => { await api.post("/research/relationships", { sourceEntityId: source.value, targetEntityId: target.value, relationType: label.value }); close(); toast("Connected"); refresh(); });
  });
  const pick = (node) => sheet(node.name, (close) => {
    const near = edges.filter((edge) => edge.from === node.id || edge.to === node.id);
    const kind = KINDS[node.type];
    return [
      h("p", { class: "row-sub", style: { marginBottom: "16px" } }, detailName(node)),
      near.length > 0 && h("div", { style: { marginBottom: "18px" } }, card(near.map((edge) => { const other = byId.get(edge.from === node.id ? edge.to : edge.from); return row({ lead: glyph(KINDS[other.type][0]), title: other.name, sub: edge.label, onclick: () => { close(); setTimeout(() => pick(other), 280); } }); }))),
      kind[2] && h("a", { class: "button wide", href: `#/${kind[2]}/${node.id}`, onclick: close }, "Open"),
      node.type === "topic" && canWrite() && h("div", { class: "actions", style: { margin: 0 } }, topics.length > 1 && button("Connect", () => { close(); setTimeout(() => connect(node), 280); }, "soft"),
        button("Remove", () => { close(); setTimeout(() => confirmSheet(`Remove “${node.name}”?`, "Its connections are removed too.", "Remove topic", async () => { await api.del(`/research/entities/${node.id}`); refresh(); }), 280); }, "danger"))
    ];
  });

  const present = Object.keys(KINDS).filter((kind) => nodes.some((node) => node.type === kind));
  return {
    title: "Map", back: "#/home", action: canWrite() && { label: "Add a topic", icon: "plus", run: addTopic },
    node: nodes.length ? [
      h("p", { class: "subtitle" }, "Evidence and repeats connect on their own. Add topics to tie ideas together."),
      h("div", { class: "card", style: { marginBottom: "14px" } }, drawing(nodes, edges, pick)),
      h("div", { class: "legend", style: { margin: "0 4px 26px" } }, present.map((kind) => h("span", {}, s("svg", { width: 14, height: 14, viewBox: "0 0 14 14", "aria-hidden": "true" }, s("circle", { cx: 7, cy: 7, r: 6, class: `kind-${kind}` })), kind === "experiment" ? Noun(2) : KINDS[kind][1])), edges.some((edge) => edge.label === "contradicts") && h("span", {}, "Dashed red: contradicts")),
      topics.length > 1 && canWrite() && h("div", { class: "actions" }, button("Connect topics", () => connect(), "soft", "link")),
      edges.length > 0 && group("Connections", card(edges.slice(0, 60).map((edge) => { const a = byId.get(edge.from); const b = byId.get(edge.to); return row({ title: a.name, sub: `${edge.label === "context" ? "gives context to" : edge.label} ${b.name}`, onclick: () => pick(a) }); })), edges.length > 60 && h("p", { class: "group-note" }, `Showing 60 of ${plural(edges.length, "connection")}.`))
    ] : empty("map", "Nothing to map yet", `As you add sources, ${noun(2)} and findings, they appear here with the links between them.`, canWrite() && button("Add a topic", addTopic))
  };
}
