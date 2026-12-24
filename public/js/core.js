// Shared building blocks. Text is always inserted as text nodes, never as HTML.
export const state = { user: null, workspaces: [], status: null };
export const canWrite = () => state.user && state.user.role !== "viewer";

const SVG = "http://www.w3.org/2000/svg";
const PATHS = {
  home: "M3.5 10.8 12 3.8l8.5 7v8.4a1.3 1.3 0 0 1-1.3 1.3h-4.4v-6H9.2v6H4.8a1.3 1.3 0 0 1-1.3-1.3z",
  ask: "M12 3.8c5 0 8.900 3.200 8.900 7.400s-3.900 7.400-8.900 7.400c-1 0-2-.1-2.900-.4l-4.500 2.200.9-3.900c-1.500-1.300-2.400-3.200-2.400-5.300 0-4.200 3.900-7.400 8.900-7.400zM8.200 9.800h7.600M8.200 13h4.600",
  library: "M5 4v16M9.500 4v16M13.500 4.800l4.800 15",
  flask: "M9.500 3.500h5M10.500 3.500v6L5 18.400a1.500 1.500 0 0 0 1.300 2.100h11.400a1.500 1.500 0 0 0 1.300-2.100L13.500 9.500v-6M7.800 14.500h8.400",
  // One claim, and the threads it hangs on.
  finding: "M12 3.300a3.200 3.200 0 1 0 0 6.400 3.200 3.200 0 0 0 0-6.400zM12 9.700v11M9.700 8.800C8.900 13.600 6.900 16.300 4.200 20.700M14.300 8.800c.8 4.800 2.800 7.500 5.500 11.900",
  eye: "M2.800 12C5 7.900 8.300 5.800 12 5.800s7 2.100 9.200 6.200c-2.200 4.100-5.500 6.200-9.200 6.200S5 16.100 2.800 12zM12 14.800a2.800 2.800 0 1 0 0-5.600 2.800 2.800 0 0 0 0 5.600z",
  map: "M6.500 8.700a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400zM17.800 12.500a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400zM9 20.700a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400zM9.200 6.700l6 2.100M7 8.600l1.500 6.700M11 16.100l5-4.300",
  activity: "M12 7.200v5l3.300 2M20.500 12a8.500 8.500 0 1 1-2.700-6.200M20.700 3.500v3.700H17",
  people: "M9 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.800 19.500c.3-3.400 2.800-5.300 6.200-5.300s5.900 1.900 6.200 5.300M15.800 4.900a3.300 3.300 0 0 1 0 6.200M17.700 14.500c2.100.6 3.300 2.300 3.500 5",
  settings: "M4 7.500h9M17.500 7.500H20M4 16.500h2.500M11 16.500h9M15.200 9.700a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400zM8.700 18.700a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400z",
  search: "M10.800 17.600a6.800 6.800 0 1 0 0-13.600 6.800 6.800 0 0 0 0 13.600zM15.800 15.800l4.700 4.700",
  plus: "M12 5v14M5 12h14", close: "M6 6l12 12M18 6L6 18", back: "M14.500 5l-7 7 7 7", chevron: "M9 5l7 7-7 7", up: "M12 19V5.500M6 11l6-6 6 6",
  check: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.300l2.700 2.700L16 9.500", cross: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 9l6 6M15 9l-6 6",
  question: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.600 9.500a2.500 2.500 0 1 1 3.600 2.300c-.8.4-1.200.9-1.200 1.700M12 16.500h.01",
  minus: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.500 12h7", circle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  alert: "M12 4L2.800 19.500h18.400zM12 10v4M12 16.800h.01", repeat: "M17 3l3.500 3.500L17 10M3.500 11.500V10A3.500 3.500 0 0 1 7 6.500h13.500M7 21l-3.500-3.500L7 14M20.500 12.500V14a3.500 3.500 0 0 1-3.500 3.500H3.500",
  file: "M13.500 3H7a1.500 1.500 0 0 0-1.500 1.500v15A1.500 1.500 0 0 0 7 21h10a1.500 1.500 0 0 0 1.500-1.500V8zM13.500 3v5h5M9 13h6M9 16.500h4",
  note: "M4.500 19.500l1-4L16 5a2 2 0 0 1 3 3L8.500 18.500zM14 7l3 3", upload: "M12 15.500V4M7.500 8.500L12 4l4.500 4.500M4.500 15.500v3A1.500 1.500 0 0 0 6 20h12a1.500 1.500 0 0 0 1.500-1.500v-3",
  shield: "M12 3l7.500 2.800V11c0 4.800-3.100 8.200-7.500 10-4.400-1.800-7.500-5.200-7.500-10V5.800zM8.800 12l2.200 2.200 4.200-4.400", link: "M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1",
  trash: "M4.500 6.500h15M9.500 6.500V4.200h5v2.300M6.500 6.500l.8 13h9.400l.8-13M10.200 10.500v5.500M13.800 10.500v5.500", device: "M8 3h8a1.500 1.500 0 0 1 1.500 1.500v15A1.500 1.500 0 0 1 16 21H8a1.500 1.500 0 0 1-1.500-1.500v-15A1.500 1.500 0 0 1 8 3zM10.800 18h2.400",
  key: "M8 15.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11.800 11.500H21M17.500 11.500v3.500", bulb: "M9 17.500h6M10 20.500h4M12 3.500a6 6 0 0 0-3.600 10.800c.5.4.8 1 .8 1.700v1.500h5.600V16c0-.7.3-1.300.8-1.700A6 6 0 0 0 12 3.500z",
  chip: "M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM10 10h4v4h-4zM9.500 6V3M14.500 6V3M9.500 21v-3M14.500 21v-3M6 9.500H3M6 14.500H3M21 9.500h-3M21 14.500h-3",
  heart: "M12 20s-8-4.700-8-10.500A4.500 4.500 0 0 1 12 6.700a4.500 4.500 0 0 1 8 2.800C20 15.300 12 20 12 20zM6.500 12.200h3l1.500-2.700 2 5 1.300-2.300h3.200",
  wrench: "M14.800 6.200a4.300 4.300 0 0 1 5.300-1l-2.900 2.900.9 2 2 .9 2.100-2.100a4.300 4.300 0 0 1-5.900 5L9 21a2.300 2.300 0 0 1-3.300-3.300l7.200-7.200a4.300 4.300 0 0 1 1.900-4.300z",
  share: "M12 15V3.500M8 7.200l4-3.700 4 3.700M7.500 11H6a1.500 1.500 0 0 0-1.500 1.500V19A1.500 1.500 0 0 0 6 20.500h12a1.500 1.500 0 0 0 1.500-1.500v-6.500A1.500 1.500 0 0 0 18 11h-1.500",
  quote: "M9.500 7C6.800 8 5 10.200 5 13.200V17h5v-5H7.300c.1-1.600 1-2.700 2.700-3.500zM18.500 7c-2.700 1-4.500 3.200-4.500 6.200V17h5v-5h-2.700c.1-1.600 1-2.700 2.700-3.500z",
  stop: "M8.300 3h7.400L21 8.300v7.400L15.700 21H8.300L3 15.700V8.300zM12 8v5M12 16.200h.01",
  split: "M12 20.500v-7M12 13.500L5.500 7M12 13.500L18.500 7M5.500 11.500V7H10M14 7h4.500v4.500", download: "M12 4v11.500M7.500 11l4.500 4.500 4.500-4.500M4.500 19.500h15", exit: "M14 4.500H6A1.500 1.500 0 0 0 4.500 6v12A1.500 1.500 0 0 0 6 19.500h8M10 12h10.500M17 8.500l3.500 3.500-3.500 3.500"
};

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === "") continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function apply(node, props) {
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.setAttribute("class", value);
    else if (key === "style") Object.assign(node.style, value);
    else if (key === "value") node.value = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  return node;
}

/** h("p", { class: "x" }, "text", node, …) */
export const h = (tag, props, ...children) => append(apply(document.createElement(tag), props), children);
export const s = (tag, props, ...children) => append(apply(document.createElementNS(SVG, tag), props), children);
export const icon = (name) => s("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d: PATHS[name] || PATHS.circle }));

// API ------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(status, body) { super(body?.message || "Something went wrong. Please try again."); this.status = status; this.code = body?.code; this.details = body?.details; }
}

const cookie = (name) => document.cookie.split("; ").find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) || "";
let onSignedOut = () => {};
export const whenSignedOut = (handler) => { onSignedOut = handler; };

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A new record's id. Sending the same one twice makes one record, so a lost reply is safe to repeat. */
export const newId = () => crypto.randomUUID?.();

/** Retries what is safe to repeat: reading, and new records that carry their own id. */
export async function request(method, path, body) {
  const repeatable = method === "GET" || Boolean(body?.id);
  for (const wait of repeatable ? [700, 2200, 0] : [0]) {
    try { return await send(method, path, body); }
    catch (error) { if (!wait || !error.lost || navigator.onLine === false) throw error; await pause(wait); }
  }
}

async function send(method, path, body) {
  const form = body instanceof FormData;
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method, credentials: "same-origin",
      headers: { ...(method === "GET" ? {} : { "X-Labtrace-CSRF": decodeURIComponent(cookie("labtrace_csrf")) }), ...(body && !form ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {})
    });
  } catch { throw Object.assign(new ApiError(0, { message: navigator.onLine === false ? "You’re offline. Your text is safe here; try again once you’re connected." : "LABTRACE couldn’t be reached. Check your connection and try again." }), { lost: true }); }
  if (response.ok) return response;
  const payload = await response.json().catch(() => null);
  if (response.status === 401 && state.user && ["SESSION_EXPIRED", "AUTHENTICATION_REQUIRED"].includes(payload?.error?.code)) onSignedOut();
  // Without a body of ours, the answer came from the hosting in front of a sleeping server.
  const asleep = response.status >= 502 && !payload?.error;
  throw Object.assign(new ApiError(response.status, payload?.error || (asleep ? { message: "The server is starting up. Try again in a few seconds." } : null)), { lost: asleep });
}
const json = (method) => async (path, body) => (await request(method, path, body)).json();
/** Reads a stream of server-sent events. Stops early once `wanted` says nobody needs it any more. */
export async function readEvents(response, handle, wanted = () => true) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    if (!wanted()) { void reader.cancel().catch(() => undefined); return; }
    buffer += value;
    for (let end; (end = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(end + 2)) {
      const block = buffer.slice(0, end); const event = block.match(/^event: (.*)$/m)?.[1];
      if (event) handle(event, JSON.parse(block.match(/^data: (.*)$/m)?.[1] || "{}"));
    }
  }
}

export const api = { get: json("GET"), post: json("POST"), patch: json("PATCH"), del: json("DELETE") };

// Feedback -------------------------------------------------------------------

let toastTimer;
export function toast(message, bad = false, action = null) {
  document.querySelector(".toast")?.remove();
  const node = h("div", { class: `toast${bad ? " bad" : ""}`, role: bad ? "alert" : "status" }, message, action && h("button", { class: "link", type: "button", onclick: action.run }, action.label));
  // An open sheet sits in the browser's top layer; the toast has to live inside it to be visible.
  const sheets = document.querySelectorAll("dialog[open]:not(.closing)");
  if ("showPopover" in node) { node.setAttribute("popover", "manual"); document.body.append(node); node.showPopover(); }
  else (sheets[sheets.length - 1] || document.body).append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add("show")));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.classList.remove("show"); setTimeout(() => node.remove(), 450); }, action ? 12_000 : bad ? 5200 : 2800);
}

/**
 * Saves on top of the state someone actually saw. If a colleague saved in the
 * meantime, the form stays open and says so; pressing Save again is a choice.
 */
export function basedOn(record, href, afterwards) {
  let { revision } = record;
  return async (save) => {
    try { return await save(revision); }
    catch (error) {
      if (error.code !== "EDIT_CONFLICT") throw error;
      revision = error.details.revision;
      error.extra = [h("a", { class: "link", href, target: "_blank", rel: "noopener" }, "See their version"), afterwards];
      throw error;
    }
  };
}

/** Runs work from a button: shows progress, blocks double taps, reports failure. */
export async function busy(button, work, onError) {
  if (button.disabled) return;
  const content = [...button.childNodes];
  const width = button.offsetWidth;
  button.disabled = true;
  button.style.minWidth = `${width}px`;
  button.replaceChildren(h("span", { class: "spinner small", role: "status", "aria-label": "Working" }));
  try { return await work(); }
  catch (error) { if (onError) onError(error); else toast(error.message, true); }
  finally { button.replaceChildren(...content); button.disabled = false; button.style.minWidth = ""; }
}

// Sheets ---------------------------------------------------------------------

/** Opens an iOS-style sheet. `build(close)` returns its content. */
export function sheet(title, build, { onClose } = {}) {
  const dialog = h("dialog", { class: "sheet", "aria-label": title });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    dialog.classList.add("closing");
    setTimeout(() => { dialog.close(); dialog.remove(); onClose?.(); }, 260);
  };
  const grabber = h("div", { class: "grabber", "aria-hidden": "true" });
  let start = null;
  grabber.addEventListener("pointerdown", (event) => { start = event.clientY; grabber.setPointerCapture(event.pointerId); dialog.style.transition = "none"; });
  grabber.addEventListener("pointermove", (event) => { if (start !== null) dialog.style.transform = `translateY(${Math.max(0, event.clientY - start)}px)`; });
  const release = (event) => {
    if (start === null) return;
    const moved = event.clientY - start;
    start = null;
    dialog.style.transition = "transform .3s var(--spring)";
    dialog.style.transform = "";
    if (moved > 110) { dialog.style.transition = ""; close(); }
  };
  grabber.addEventListener("pointerup", release);
  grabber.addEventListener("pointercancel", release);
  dialog.append(grabber,
    h("div", { class: "sheet-head" }, h("h2", {}, title), h("button", { class: "close", type: "button", "aria-label": "Close", onclick: close }, icon("close"))),
    h("div", { class: "sheet-body" }, build(close)));
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  // Only a press that both starts and ends on the backdrop dismisses, so selecting text cannot lose a draft.
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (event) => { pressedOutside = event.target === dialog; });
  dialog.addEventListener("click", (event) => { if (event.target === dialog && pressedOutside && !dialog.querySelector("form")) close(); });
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

export function confirmSheet(title, message, action, work) {
  sheet(title, (close) => [
    h("p", { style: { marginBottom: "20px" } }, message),
    h("button", { class: "button danger wide", type: "button", onclick: (event) => busy(event.currentTarget, async () => { await work(); close(); }) }, action),
    h("button", { class: "button plain wide", type: "button", style: { marginTop: "10px" }, onclick: close }, "Cancel")
  ]);
}

// Components -----------------------------------------------------------------

export const STATUS = {
  supported: ["good", "check", "Supported"], contradicted: ["bad", "cross", "Contradicted"], inconclusive: ["warn", "question", "Inconclusive"], unknown: ["idle", "minus", "Undecided"],
  succeeded: ["good", "check", "Worked"], failed: ["bad", "cross", "Didn’t work"], not_run: ["idle", "circle", "Planned"],
  supports: ["good", "check", "Supports"], contradicts: ["bad", "cross", "Contradicts"], context: ["idle", "minus", "Context"]
};
export const statusName = (value) => STATUS[value]?.[2] || value;
export const badge = (value) => { const [tone, name, label] = STATUS[value] || ["idle", "minus", value]; return h("span", { class: `badge ${tone}` }, icon(name), label); };
/** An icon in the colour of its kind: paper, experiment, finding or note. */
export const tile = (name, kind) => h("span", { class: `glyph tile tile-${kind}` }, icon(name));
/** What the paper registry reported about a source. */
export const FLAGS = { retracted: ["bad", "stop", "Retracted"], concern: ["warn", "alert", "Expression of concern"], corrected: ["idle", "note", "Corrected"] };
export const flagBadge = (flag, label) => { const [tone, name, text] = FLAGS[flag]; return h("span", { class: `badge ${tone}` }, icon(name), label || text); };
export const glyph = (name, tone = "") => h("span", { class: `glyph ${tone}` }, icon(name));
export const statusGlyph = (value) => { const [tone, name] = STATUS[value] || ["idle", "minus"]; return glyph(name, tone); };

export function row({ href, onclick, lead, title, sub, value, tone = "", chevron = Boolean(href) }) {
  return h(href ? "a" : onclick ? "button" : "div", { class: `row${lead ? " has-glyph" : ""} ${tone}`, href, onclick, type: onclick && !href ? "button" : null },
    lead, h("div", { class: "row-body" }, h("div", { class: "row-title" }, title), sub && h("div", { class: "row-sub" }, sub)),
    value && h("div", { class: "row-value" }, value), chevron && chevronIcon());
}
const chevronIcon = () => { const node = icon("chevron"); node.setAttribute("class", "icon chevron"); return node; };
export const card = (...children) => h("div", { class: "card" }, children);
export const group = (title, ...children) => h("section", { class: "group" }, title && h("div", { class: "group-head" }, h("h2", {}, title)), children);
export const notice = (tone, name, title, ...rest) => h("div", { class: `notice ${tone}` }, h("span", { class: tone }, icon(name)), h("div", {}, title && h("strong", {}, title), rest));
export const empty = (name, title, message, ...actions) => h("div", { class: "empty" }, typeof name === "string" ? glyph(name) : name, h("h2", {}, title), h("p", {}, message), actions);
export const button = (label, onclick, kind = "", name) => h("button", { class: `button ${kind}`, type: "button", onclick: (event) => onclick(event.currentTarget) }, name && icon(name), label);

export function field(label, control, hint) {
  return h("label", { class: "field" }, h("span", {}, label), control, hint && h("small", {}, hint));
}
export const input = (props = {}) => h("input", { class: "input", autocomplete: "off", ...props });
export const textarea = (props = {}) => h("textarea", { class: "input", rows: 3, ...props });

/** A segmented control; returns the node with a live `.value`. */
export function segments(label, options, initial, onchange) {
  const thumb = h("span", { class: "thumb", "aria-hidden": "true" });
  const node = h("div", { class: "segments", role: "radiogroup", "aria-label": label });
  node.style.setProperty("--count", options.length);
  const set = (value, focus) => {
    node.value = value;
    node.style.setProperty("--at", Math.max(0, options.findIndex(([option]) => option === value)));
    for (const child of node.querySelectorAll(".segment")) {
      const on = child.dataset.value === value;
      child.setAttribute("aria-checked", String(on));
      child.tabIndex = on ? 0 : -1;
      if (on && focus) child.focus();
    }
  };
  node.append(thumb);
  for (const [value, text] of options) node.append(h("button", { class: "segment", type: "button", role: "radio", "data-value": value, onclick: () => { set(value); onchange?.(value); } }, text));
  node.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const at = options.findIndex(([value]) => value === node.value);
    const next = options[(at + step + options.length) % options.length][0];
    set(next, true); onchange?.(next);
  });
  set(initial);
  return node;
}

/** Filter pills above a list. */
export function filters(options, initial, onchange) {
  const node = h("div", { class: "scroller", role: "group", "aria-label": "Filter" });
  for (const [value, text] of options) node.append(h("button", {
    class: "filter", type: "button", "aria-pressed": String(value === initial),
    onclick: (event) => { for (const child of node.children) child.setAttribute("aria-pressed", String(child === event.currentTarget)); onchange(value); }
  }, text));
  return node;
}

/**
 * Keeps what someone is typing on this device, so a closed sheet, a dropped
 * connection or a phone that reloads the page never costs them their notes.
 */
const DRAFTS = "labtrace-draft:";
export function draft(name, controls) {
  const key = `${DRAFTS}${state.user?.id}:${state.user?.workspaceId}:${name}`;
  const boxes = Object.entries(controls);
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* unreadable or blocked storage */ }
  const clear = () => { try { localStorage.removeItem(key); } catch { /* blocked storage */ } };
  const initial = new Map(boxes.map(([id, box]) => [id, box.value]));
  let timer; let finished = false;
  const save = () => {
    if (finished) return;
    const values = Object.fromEntries(boxes.map(([id, box]) => [id, box.value]).filter(([id, value]) => value !== initial.get(id)));
    if (!Object.keys(values).length) { clear(); return; }
    try { localStorage.setItem(key, JSON.stringify(values)); } catch { /* full or blocked storage */ }
  };
  for (const [, box] of boxes) for (const name of ["input", "change"]) box.addEventListener(name, () => { clearTimeout(timer); timer = setTimeout(save, 250); });
  // Only the form on screen: one closed earlier would bring back what has since been saved.
  addEventListener("pagehide", () => { if (boxes[0][1].isConnected) save(); }, { once: true });
  const node = h("p", { class: "draft-note", hidden: true }, "Picked up where you left off. ", h("button", { class: "link", type: "button", onclick: () => { for (const [id, box] of boxes) { box.value = initial.get(id); box.dispatchEvent(new Event("change")); } clearTimeout(timer); clear(); node.hidden = true; } }, "Start over"));
  if (saved && typeof saved === "object") {
    for (const [id, box] of boxes) if (typeof saved[id] === "string") { box.value = saved[id]; node.hidden = false; }
    if (!node.hidden) setTimeout(() => boxes.forEach(([, box]) => { box.dispatchEvent(new Event("input", { bubbles: true })); box.dispatchEvent(new Event("change")); }), 0);
  }
  return { node, done: () => { finished = true; clearTimeout(timer); clear(); } };
}
export function forgetDrafts() {
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(DRAFTS)) localStorage.removeItem(key); } catch { /* blocked storage */ }
}

/** A form whose submit button reports errors in place. */
export function form(fields, submitLabel, onsubmit) {
  const error = h("p", { class: "error", role: "alert" });
  const submit = h("button", { class: "button wide", type: "submit" }, submitLabel);
  // Something that is already here is worth opening, not just refusing.
  const more = (problem) => problem.extra ?? (problem.code === "DUPLICATE_SOURCE" && problem.details?.documentId ? h("a", { class: "link", href: `#/library/${problem.details.documentId}` }, "Open it") : null);
  return h("form", { novalidate: true, onsubmit: (event) => { event.preventDefault(); error.textContent = ""; void busy(submit, onsubmit, (problem) => { error.replaceChildren(problem.message, ...[more(problem)].flat().filter(Boolean).flatMap((item) => [" ", item])); error.scrollIntoView({ block: "nearest" }); }); } }, fields, error, submit);
}

// Formatting -----------------------------------------------------------------

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function when(value) {
  const seconds = (new Date(value) - Date.now()) / 1000;
  if (seconds > -45 && seconds < 45) return "just now";
  for (const [unit, size] of [["minute", 60], ["hour", 3600], ["day", 86400]]) {
    const amount = Math.round(seconds / size);
    if (Math.abs(amount) < (unit === "minute" ? 60 : unit === "hour" ? 24 : 7)) return relative.format(amount, unit);
  }
  const date = new Date(value);
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
/** "Rao et al., 2024" */
export function byline({ authors = [], year }) {
  const surname = (name) => name.trim().split(/\s+/).at(-1);
  const who = !authors.length ? "" : authors.length === 1 ? surname(authors[0]) : authors.length === 2 ? `${surname(authors[0])} and ${surname(authors[1])}` : `${surname(authors[0])} et al.`;
  return [who, year].filter(Boolean).join(", ");
}
export const megabytes = (bytes) => bytes < 100_000 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
export const plural = (count, word, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
/** PDFs break lines at the page edge. Rejoin them for reading; stored text is untouched. */
export const reflow = (text) => text.replace(/([\p{Ll},;])-\n(?=\p{Ll})/gu, "$1").replace(/([^.!?:\n])\n(?=[\p{Ll}\d(])/gu, "$1 ");
export const go = (hash) => { if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange")); else location.hash = hash; };
/** Re-renders the current screen after something changed. */
export const refresh = () => window.dispatchEvent(new CustomEvent("labtrace:refresh"));
export async function copy(text, message = "Copied") {
  try { await navigator.clipboard.writeText(text); toast(message); } catch { toast("Copying is blocked here. Select the text instead.", true); }
}
