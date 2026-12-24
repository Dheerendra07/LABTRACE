import { answer, ask } from "./js/ask.js";
import { activity, people, settings } from "./js/account.js";
import { api, button, empty, go, h, icon, row, glyph, sheet, state, toast, whenSignedOut } from "./js/core.js";
import { experiment, experiments } from "./js/experiments.js";
import { finding, findings } from "./js/findings.js";
import { applyField, Noun, noun } from "./js/fields.js";
import { conflict, home } from "./js/home.js";
import { kindIcon, linkFor, whereText } from "./js/evidence.js";
import { library, source } from "./js/library.js";
import { map } from "./js/map.js";
import { welcome } from "./js/welcome.js";

const root = document.getElementById("app");
const ROUTES = [
  [/^\/home$/, home, "home"], [/^\/ask$/, ask, "ask"], [/^\/ask\/(?<id>[\w-]+)$/, answer, "ask"],
  [/^\/library$/, library, "library"], [/^\/library\/(?<id>[\w-]+)$/, source, "library"],
  [/^\/experiments$/, experiments, "experiments"], [/^\/experiments\/(?<id>[\w-]+)$/, experiment, "experiments"],
  [/^\/findings$/, findings, "findings"], [/^\/findings\/(?<id>[\w-]+)$/, finding, "findings"],
  [/^\/conflicts\/(?<left>[\w-]+)\/(?<right>[\w-]+)$/, conflict, "home"],
  [/^\/map$/, map, "map"], [/^\/activity$/, activity, "activity"], [/^\/people$/, people, "people"], [/^\/settings$/, settings, "settings"]
];
const ASK = ["ask", "ask", "Ask"];
const tabs = () => [["home", "home", "Home"], ["library", "library", "Library"], ["experiments", "flask", Noun(2)], ["findings", "finding", "Findings"]];
const MORE = [["map", "map", "Map"], ["activity", "activity", "Activity"], ["people", "people", "People"], ["settings", "settings", "Settings"]];

let shell = null;
let turn = 0;
let previousDepth = 0;
const scrollPositions = new Map();
let currentHash = "";

function searchSheet() {
  sheet("Search", (close) => {
    const results = h("div");
    let timer; let query = 0;
    const box = h("input", { type: "search", placeholder: `Papers, ${noun(2)}, findings`, "aria-label": "Search", oninput: () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const mine = ++query;
        const text = box.value.trim();
        if (!text) { results.replaceChildren(); return; }
        try {
          const found = (await api.get(`/research/search?q=${encodeURIComponent(text)}`)).results;
          if (mine !== query) return;
          results.replaceChildren(found.length ? h("div", { class: "card" }, found.map((item) => { const link = row({ href: linkFor(item), lead: glyph(kindIcon(item.sourceType)), title: item.title, sub: item.documentId ? `${whereText(item)}: ${item.snippet.slice(0, 100)}…` : whereText(item) }); link.addEventListener("click", close); return link; })) : h("p", { class: "subtitle" }, "Nothing matches yet."));
        } catch (error) { toast(error.message, true); }
      }, 180);
    } });
    setTimeout(() => box.focus(), 60);
    return h("div", { style: { minHeight: "min(420px, 50vh)" } }, h("div", { class: "searchbox" }, icon("search"), box), results);
  });
}

function buildShell() {
  const link = (className) => ([id, name, label]) => h("a", { class: className, href: `#/${id}`, "data-tab": id }, icon(name), label);
  const topbar = h("header", { class: "topbar" });
  const page = h("div");
  const workspace = h("small");
  shell = { topbar, page, workspace };
  root.replaceChildren(h("div", { class: "shell" },
    h("nav", { class: "sidebar", "aria-label": "Sections" }, h("a", { class: "brand", href: "#/home", style: { color: "inherit" } }, h("img", { class: "mark", src: "/console/icon.svg", alt: "" }), h("span", {}, "LABTRACE", workspace)),
      [tabs()[0], ASK, ...tabs().slice(1)].map(link("side-link")), h("button", { class: "side-link", type: "button", onclick: searchSheet }, icon("search"), "Search"), h("div", { class: "side-gap" }), MORE.map(link("side-link"))),
    h("main", { class: "main" }, topbar, page)),
  h("nav", { class: "dock", "aria-label": "Sections" }, h("div", { class: "tabbar" }, tabs().map(link("tab"))), h("a", { class: "ask-button", href: "#/ask", "data-tab": "ask", "aria-label": "Ask" }, icon("ask"))));
  nameWorkspace();
}
const nameWorkspace = () => { if (shell) shell.workspace.textContent = state.user.workspaceName; };

async function render({ keepScroll = false } = {}) {
  if (!state.user) return;
  if (!shell) buildShell();
  const mine = ++turn;
  const [path, search = ""] = location.hash.slice(1).split("?");
  const match = ROUTES.map(([pattern, view, tab]) => ({ found: pattern.exec(path), view, tab })).find((item) => item.found);
  if (!match) { go("#/home"); return; }

  if (!keepScroll && currentHash) scrollPositions.set(currentHash, scrollY);
  const depth = path.split("/").length;
  const slow = setTimeout(() => { if (mine === turn) shell.page.replaceChildren(h("div", { class: "spinner", role: "status", "aria-label": "Loading" })); }, 350);
  let screen;
  try { screen = await match.view(match.found.groups || {}, new URLSearchParams(search)); }
  catch (error) {
    if (!state.user) return;
    screen = error.status === 404
      ? { title: "Not found", back: `#/${match.tab}`, node: empty("question", "This isn’t here any more", "It may have been deleted, or it belongs to another workspace.", button("Go home", () => go("#/home"), "soft")) }
      : { title: "Can’t load this", back: "#/home", node: empty("alert", "That didn’t load", error.message, button("Try again", () => render())) };
  }
  clearTimeout(slow);
  if (mine !== turn) return;

  for (const item of root.querySelectorAll("[data-tab]")) { if (item.dataset.tab === match.tab) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current"); }
  document.title = `${screen.title} · LABTRACE`;
  const { action } = screen;
  shell.topbar.replaceChildren(
    h("div", { class: "topbar-side" }, screen.back ? h("a", { class: "bar-button", href: screen.back, "aria-label": "Back" }, icon("back")) : h("a", { class: "bar-button bar-settings", href: "#/settings", "aria-label": "Settings" }, icon("settings"))),
    h("div", { class: "topbar-title", "aria-hidden": "true" }, screen.title),
    h("div", { class: "topbar-side" }, h("button", { class: "bar-button bar-search", type: "button", "aria-label": "Search", onclick: searchSheet }, icon("search")), action && h("button", { class: "bar-button", type: "button", "aria-label": action.label, onclick: () => action.run() }, action.text || icon(action.icon))));
  const page = h("div", { class: keepScroll ? "" : depth > previousDepth && previousDepth ? "page push" : "page" },
    !screen.hideTitle && h("h1", { class: `large-title${screen.small ? " small" : ""}`, style: { marginBottom: screen.small ? "2px" : "14px" } }, screen.title), screen.node);
  shell.page.replaceChildren(page);
  if (!keepScroll) {
    scrollTo(0, depth < previousDepth ? scrollPositions.get(location.hash) || 0 : 0);
    previousDepth = depth;
  }
  currentHash = location.hash;
  onScroll();
}

const onScroll = () => shell?.topbar.classList.toggle("scrolled", scrollY > 34);

function signedOut() {
  if (!state.user) return;
  location.assign("/console/");
}

async function enter(joined) {
  Object.assign(state, await api.get("/auth/me"));
  applyField();
  shell = null; currentHash = ""; previousDepth = 0;
  if (!location.hash.startsWith("#/")) history.replaceState(null, "", "#/home");
  await render();
  if (joined) toast(`Welcome to ${state.user.workspaceName}`);
}

async function start() {
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  try { state.status = await api.get("/auth/status"); } catch { state.status = null; }
  const signedIn = state.status && await api.get("/auth/me").catch(() => null);
  if (signedIn) {
    Object.assign(state, signedIn);
    if (!invite) return enter();
    history.replaceState(null, "", "#/home");
    try { await api.post("/auth/invitations/join", { token: invite }); return await enter(true); }
    catch (error) { await enter(); toast(error.message, true); return; }
  }
  await welcome(root, { invite, onSignedIn: async (alreadyJoined) => {
    history.replaceState(null, "", "#/home");
    if (invite && !alreadyJoined) {
      try { Object.assign(state, await api.get("/auth/me")); await api.post("/auth/invitations/join", { token: invite }); return enter(true); }
      catch (error) { await enter(); toast(error.message, true); return; }
    }
    await enter(alreadyJoined);
  } });
}

whenSignedOut(signedOut);
addEventListener("hashchange", () => {
  // The phone's back button leaves the screen a sheet belongs to, so the sheet goes too.
  if (state.user) for (const open of document.querySelectorAll("dialog[open]:not(.closing)")) open.dispatchEvent(new Event("cancel", { cancelable: true }));
  void render();
});
addEventListener("scroll", onScroll, { passive: true });
addEventListener("labtrace:refresh", () => render({ keepScroll: true }));
addEventListener("labtrace:account", () => { applyField(); buildShell(); void render({ keepScroll: true }); });
addEventListener("keydown", (event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && state.user && !document.querySelector("dialog[open]")) { event.preventDefault(); searchSheet(); } });
start().catch((error) => root.replaceChildren(h("div", { class: "welcome" }, empty("alert", "LABTRACE couldn’t start", error.message, button("Try again", () => location.reload())))));
