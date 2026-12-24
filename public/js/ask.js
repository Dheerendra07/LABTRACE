import { api, ApiError, button, canWrite, card, confirmSheet, copy, empty, go, group, h, icon, notice, plural, reflow, request, row, glyph, toast, when } from "./core.js";
import { linkFor, newFindingSheet, whereText, kindIcon } from "./evidence.js";
import { aNoun, noun } from "./fields.js";

let pending = "";

/** The question box. Submitting always lands on the Ask screen, where the answer is built. */
export function composer({ autofocus } = {}) {
  const text = h("textarea", { rows: 1, maxlength: 2000, placeholder: "Ask your research anything", "aria-label": "Your question", enterkeyhint: "send" });
  const send = h("button", { class: "send", type: "submit", "aria-label": "Ask", disabled: true }, icon("up"));
  const node = h("form", { class: "composer", onsubmit: (event) => {
    event.preventDefault();
    if (text.value.trim().length < 5) return;
    pending = text.value.trim();
    go("#/ask/new");
  } }, text, send);
  text.addEventListener("input", () => { send.disabled = text.value.trim().length < 5; });
  text.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); node.requestSubmit(); } });
  if (autofocus) setTimeout(() => text.focus({ preventScroll: true }), 50);
  return node;
}

export async function ask() {
  const { answers } = await api.get("/research/answers");
  return {
    title: "Ask",
    node: [
      composer(),
      answers.length ? group("Earlier questions", card(answers.map((item) => row({ href: `#/ask/${item.id}`, lead: glyph("ask"), title: item.question, sub: `${item.askedBy || "Someone"}, ${when(item.createdAt)} · ${plural(item.sources, "source")}` }))))
        : empty("ask", "Ask in your own words", `Answers come only from your sources, ${noun(2)} and findings. If the answer isn’t there, LABTRACE says so.`)
    ]
  };
}

const pill = (label) => h("span", { class: "label-pill" }, label);
/** Turns [E1, E2] into pills that point at the sources below. */
function withPills(text) {
  return text.split(/(\[E\d+(?:\s*[,;]\s*E\d+)*\])/g).map((part) => /^\[E/.test(part) ? part.slice(1, -1).split(/\s*[,;]\s*/).map((label) => [" ", pill(label)]) : part);
}

const LEVELS = {
  weak: (item) => item.unsupportedNumbers.length ? `${item.unsupportedNumbers.join(", ")} does not appear in the cited source` : "The cited source uses very different words",
  uncited: () => "No source is cited for this sentence", partial: () => "Only partly matches the cited source", strong: () => "", neutral: () => ""
};

function answerBody(answer) {
  if (answer.mode === "extractive") {
    return h("div", { class: "answer" }, answer.answer.split("\n\n").map((paragraph) => h("p", { class: "prose" }, withPills(reflow(paragraph)))));
  }
  if (!answer.grounding?.sentences?.length) return h("div", { class: "answer" }, answer.answer.split(/\n+/).map((paragraph) => h("p", {}, withPills(paragraph))));
  const paragraphs = Map.groupBy ? [...Map.groupBy(answer.grounding.sentences, (item) => item.paragraph).values()] : [answer.grounding.sentences];
  return h("div", { class: "answer" }, paragraphs.map((sentences) => h("p", {}, sentences.map((item) => [h("span", { class: `claim ${item.level}`, title: LEVELS[item.level](item) || null }, withPills(item.text)), " "]))));
}

function groundingNotice({ mode, grounding, model }) {
  if (mode === "extractive") return h("p", { class: "group-note", style: { marginBottom: "18px" } }, "Quoted word for word from your workspace. No AI wrote this.");
  const doubtful = (grounding?.sentences || []).filter((item) => ["weak", "uncited"].includes(item.level));
  if (!doubtful.length) return notice("good", "shield", "Every sentence matches its source", `Written by ${model} and compared with the passages below. This checks wording, not truth.`);
  return notice("warn", "alert", `Check ${plural(doubtful.length, "sentence")} before relying on this`, h("ul", { style: { paddingLeft: "18px", marginTop: "6px" } }, doubtful.map((item) => h("li", {}, `“${item.text.slice(0, 120)}${item.text.length > 120 ? "…" : ""}” ${LEVELS[item.level](item)}.`))));
}

const SOURCE_STATE = { unsettled: ["warn", "Its evidence has since been retracted or deleted"], retracted: ["bad", "Retracted since this answer"], concern: ["warn", "Now under an expression of concern"], changed: ["warn", "Edited since this answer"], newer_version: ["warn", "A newer version exists"], deleted: ["bad", "Deleted since this answer"], intact: ["good", "Unchanged"] };

function sources(evidence, verification) {
  const states = new Map((verification?.sources || []).map((item) => [item.label, item.state]));
  return group("Sources", h("div", { class: "trace" }, evidence.map((item) => {
    const now = states.get(item.label);
    return h("div", { class: `trace-item${now && now !== "intact" ? " broken" : ""}` },
      h("span", { class: "trace-dot", style: { color: "var(--tint)" } }, icon(kindIcon(item.sourceType))),
      h("div", { class: "evidence" },
        h("div", { class: "evidence-head" }, now === "deleted" ? h("span", {}, item.title) : h("a", { href: linkFor(item) }, item.title), pill(item.label)),
        h("div", { class: "evidence-where" }, whereText(item)),
        h("div", { class: "quote clamp" }, reflow(item.snippet)),
        now && now !== "intact" && h("div", { class: `evidence-where ${SOURCE_STATE[now][0]}`, style: { marginTop: "8px", fontWeight: 600 } }, SOURCE_STATE[now][1])));
  })));
}

function answerScreen(answer) {
  const usable = answer.evidence.filter((item) => ["uploaded_pdf", "text_source", "experiment_record"].includes(item.sourceType));
  const statement = answer.mode === "ai" ? answer.answer.replace(/\s*\[E[^\]]*\]/g, "").trim() : "";
  return [
    h("div", { class: "card pad", style: { marginBottom: "12px" } }, answerBody(answer)),
    answer.notice && notice("warn", "alert", answer.notice),
    answer.evidence.some((item) => item.flag === "retracted") && notice("bad", "stop", "This answer uses a retracted paper", "It’s marked in the sources below. Don’t rely on it alone."),
    answer.evidence.some((item) => item.flag === "unsettled") && notice("warn", "alert", "One of these findings needs a review", "Evidence behind it was retracted or deleted, so don’t treat it as settled."),
    groundingNotice(answer),
    h("div", { class: "actions" },
      canWrite() && usable.length > 0 && button("Save as finding", () => newFindingSheet({
        statement, sourceKind: answer.mode === "ai" ? "system_synthesis" : "researcher_note",
        evidence: usable.map((item) => ({ sourceId: item.sourceId, title: item.title, quote: item.snippet, role: "supports" }))
      }), "", "finding"),
      button("Copy", () => copy(`${answer.question}\n\n${answer.answer}\n\n${answer.evidence.map((item) => `[${item.label}] ${item.title}, ${whereText(item)}`).join("\n")}`), "soft")),
    sources(answer.evidence, answer.verification)
  ];
}

export async function answer({ id }) {
  if (id === "new") return askNow();
  const saved = await api.get(`/research/answers/${id}`);
  const { receiptIntact, sources: checked } = saved.verification;
  const moved = checked.filter((item) => item.state !== "intact").length;
  return {
    title: saved.question, back: "#/ask", small: true,
    node: [
      h("p", { class: "subtitle" }, `${saved.askedBy || "Someone"} asked, ${when(saved.createdAt)}`),
      moved > 0 && notice("warn", "alert", `${plural(moved, "source")} changed since this answer`, "Ask again to get an up-to-date one.", h("div", { style: { marginTop: "10px" } }, button("Ask again", () => { pending = saved.question; go("#/ask/new"); }, "soft compact"))),
      answerScreen(saved),
      group("Receipt", h("div", { class: "card pad" },
        h("div", { style: { display: "flex", gap: "10px", alignItems: "center", marginBottom: "8px", fontWeight: 600 } }, h("span", { class: receiptIntact ? "good" : "bad" }, icon(receiptIntact ? "shield" : "alert")), receiptIntact ? "This answer hasn’t been altered" : "This answer was altered after it was saved"),
        h("p", { class: "hash" }, saved.receipt),
        h("p", { class: "group-note", style: { paddingInline: 0 } }, "A fingerprint of the question, the answer and the exact text of each source. It’s also written into your activity log."))),
      canWrite() && card(row({ title: "Delete answer", tone: "danger", onclick: () => confirmSheet("Delete this answer?", "Findings you saved from it stay.", "Delete answer", async () => { await api.del(`/research/answers/${id}`); go("#/ask"); }) }))
    ]
  };
}

async function askNow() {
  const question = pending;
  pending = "";
  if (!question) { go("#/ask"); return { title: "Ask", node: null }; }
  const body = h("div", {}, h("div", { class: "spinner", role: "status", "aria-label": "Searching your research" }));
  void run(question, body);
  return { title: question, back: "#/ask", small: true, node: [h("p", { class: "subtitle" }, "Looking through your workspace"), body] };
}

async function run(question, body) {
  const here = () => body.isConnected || !body.parentNode;
  const finish = (result) => {
    if (!body.isConnected) return;
    if (result.status === "no_evidence") {
      body.parentElement.querySelector(".subtitle")?.remove();
      body.replaceChildren(empty("question", "Your workspace doesn’t cover this yet", `LABTRACE won’t guess. Add a paper or ${aNoun()} about it, or try different words.`, button("Try different words", () => go("#/ask"), "soft")));
    } else {
      history.replaceState(null, "", `#/ask/${result.id}`);
      body.parentElement.querySelector(".subtitle").textContent = `Found in ${plural(result.evidence.length, "source")} in ${result.retrievalMs} ms`;
      body.replaceChildren(...answerScreen(result).filter(Boolean));
    }
  };
  try {
    const response = await request("POST", "/research/ask", { question });
    if (!response.headers.get("content-type")?.includes("event-stream")) { finish(await response.json()); return; }
    const live = h("div", { class: "answer", "aria-live": "polite" });
    let text = "";
    body.replaceChildren(h("div", { class: "card pad" }, live));
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = ""; let complete = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done || !here()) break;
      buffer += value;
      for (let end; (end = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(end + 2)) {
        const block = buffer.slice(0, end);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] || "{}");
        if (event === "delta") { text += data.text; live.replaceChildren(h("p", {}, withPills(text))); }
        if (event === "complete") { complete = true; finish(data); }
        if (event === "error") throw new ApiError(502, data);
      }
    }
    if (!complete && body.isConnected) throw new ApiError(502, { message: "The answer stopped before it could be checked. Please ask again." });
  } catch (error) {
    if (!body.isConnected) return;
    toast(error.message, true);
    body.replaceChildren(notice("bad", "alert", "That didn’t work", error.message), button("Ask again", () => { pending = question; go("#/ask/new"); }, "soft"));
  }
}
