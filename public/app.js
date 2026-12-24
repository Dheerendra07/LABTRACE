import { answer, ask } from "./js/ask.js";
import { activity, people, settings } from "./js/account.js";
import { api, button, empty, go, h, icon, pause, row, glyph, sheet, state, toast, whenSignedOut } from "./js/core.js";
import { check, openCheck } from "./js/check.js";
import { experiment, experiments } from "./js/experiments.js";
import { finding, findings } from "./js/findings.js";
import { applyField, Noun, noun } from "./js/fields.js";
import { conflict, home, START } from "./js/home.js";
import { kindIcon, linkFor, whereText } from "./js/evidence.js";
import { library, source } from "./js/library.js";
import { map } from "./js/map.js";
import { papers } from "./js/papers.js";
import { setup, welcome } from "./js/welcome.js";

const root = document.getElementById("app");
const ROUTES = [
  [/^\/home$/, home, "home"], [/^\/ask$/, ask, "ask"], [/^\/ask\/(?<id>[\w-]+)$/, answer, "ask"],
  [/^\/library$/, library, "library"], [/^\/library\/(?<id>[\w-]+)$/, source, "library"],
  [/^\/experiments$/, experiments, "experiments"], [/^\/experiments\/(?<id>[\w-]+)$/, experiment, "experiments"],
  [/^\/findings$/, findings, "findings"], [/^\/findings\/(?<id>[\w-]+)$/, finding, "findings"],
  [/^\/conflicts\/(?<left>[\w-]+)\/(?<right>[\w-]+)$/, conflict, "home"],
  [/^\/check$/, check, "check"], [/^\/check\/papers$/, papers, "check"],
  [/^\/map$/, map, "map"], [/^\/activity$/, activity, "activity"], [/^\/people$/, people, "people"], [/^\/settings$/, settings, "settings"]
];
const ASK = ["ask", "ask", "Ask"];
const tabs = () => [["home", "home", "Home"], ["library", "library", "Library"], ["experiments", "flask", Noun(2)], ["findings", "finding", "Findings"]];
const MORE = [["check", "shield", "Check"], ["map", "map", "Map"], ["activity", "activity", "Activity"], ["people", "people", "People"], ["settings", "settings", "Settings"]];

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
  const slow = setTimeout(() => { if (mine === turn) shell.page.replaceChildren(h("div", { class: "card skeleton", role: "status", "aria-label": "Loading", style: { marginTop: "60px" } }, [1, 2, 3, 4].map(() => h("div", {}, h("i"), h("i"))))); }, 350);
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
  const page = h("div", { class: keepScroll ? "" : !previousDepth || depth === previousDepth ? "page" : depth > previousDepth ? "page push" : "page pop" },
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

const EXPIRED = "labtrace-expired";
/** The session ran out. The address stays, so signing in again returns to the same page. */
function signedOut() {
  if (!state.user) return;
  state.user = null;
  try { sessionStorage.setItem(EXPIRED, "1"); } catch { /* blocked storage */ }
  location.reload();
}

async function enter({ joined, fresh } = {}) {
  Object.assign(state, await api.get("/auth/me"));
  applyField();
  shell = null; currentHash = ""; previousDepth = 0;
  const begin = fresh ? await setup(root) : null;
  if (!location.hash.startsWith("#/")) history.replaceState(null, "", "#/home");
  await render();
  if (joined) toast(`Welcome to ${state.user.workspaceName}`);
  if (begin) await Promise.resolve(START[begin]()).catch((error) => toast(error.message, true));
}

/** Waits for the server. Free hosting puts it to sleep, and waking takes up to a minute. */
async function reach() {
  const say = (title, text) => root.replaceChildren(h("div", { class: "setup", role: "status", style: { textAlign: "center" } }, h("img", { class: "mark", src: "/console/icon.svg", alt: "", style: { margin: "0 auto 20px", width: "56px", height: "56px" } }), h("h1", {}, title), h("p", { class: "lead" }, text), h("div", { class: "spinner", style: { margin: "0 auto" } })));
  const waking = setTimeout(() => say("Waking LABTRACE up", "The server rests when nobody is using it. This can take up to a minute."), 2500);
  try {
    for (;;) {
      try { return await api.get("/auth/status"); }
      catch (error) {
        if (!error.lost) return null;
        if (navigator.onLine === false) { clearTimeout(waking); say("You’re offline", "LABTRACE opens by itself once you’re connected."); }
        await Promise.race([pause(4000), new Promise((resolve) => addEventListener("online", resolve, { once: true }))]);
      }
    }
  } finally { clearTimeout(waking); }
}

async function start() {
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  state.status = await reach();
  try { state.expired = sessionStorage.getItem(EXPIRED) === "1"; sessionStorage.removeItem(EXPIRED); } catch { /* blocked storage */ }
  // Only a real "not signed in" shows the welcome page; a hiccup must not look like being logged out.
  const signedIn = state.status && await api.get("/auth/me").catch((error) => { if (error.status === 401) return null; throw error; });
  if (signedIn) {
    Object.assign(state, signedIn);
    if (!invite) return enter();
    history.replaceState(null, "", "#/home");
    try { await api.post("/auth/invitations/join", { token: invite }); return await enter({ joined: true }); }
    catch (error) { await enter(); toast(error.message, true); return; }
  }
  const signIn = () => welcome(root, { invite, onSignedIn: async ({ joined, fresh }) => {
    state.expired = false;
    // A link to a finding, opened while signed out, still leads to that finding.
    if (!location.hash.startsWith("#/")) history.replaceState(null, "", "#/home"); else history.replaceState(null, "");
    if (invite && !joined) {
      try { Object.assign(state, await api.get("/auth/me")); await api.post("/auth/invitations/join", { token: invite }); return enter({ joined: true }); }
      catch (error) { await enter(); toast(error.message, true); return; }
    }
    await enter({ joined, fresh });
  } });
  // Checking references needs no account, so its address opens without one.
  const arrive = () => {
    if (state.user) return undefined;
    if (invite || !location.hash.startsWith("#/check") || location.hash.startsWith("#/check/") || state.expired || history.state?.signing) return signIn();
    const join = () => { history.pushState({ signing: true }, ""); scrollTo(0, 0); void signIn(); };
    return openCheck(root, { onJoin: join, onSignIn: join });
  };
  addEventListener("popstate", () => {
    const wanted = /^#\/check(?!\/)/.test(location.hash) && !history.state?.signing;
    if (!state.user && wanted !== Boolean(document.querySelector(".open-check"))) void arrive();
  });
  await arrive();
}

/** Keeps sheets above the on-screen keyboard, which iPhones draw over the page. */
function followKeyboard() {
  const view = window.visualViewport;
  const fit = () => {
    const covered = view.scale > 1.05 ? 0 : Math.max(0, innerHeight - view.height - view.offsetTop);
    document.documentElement.style.setProperty("--keyboard", `${covered > 80 ? Math.round(covered) : 0}px`);
  };
  view?.addEventListener("resize", fit); view?.addEventListener("scroll", fit);
  if (!matchMedia("(pointer: coarse)").matches) return;
  const typing = (event) => document.documentElement.classList.toggle("typing", event.type === "focusin" && event.target.matches("textarea, input:not([type=file])"));
  addEventListener("focusin", typing); addEventListener("focusout", typing);
}

function noticeConnection() {
  let pill = null;
  const update = () => {
    if (navigator.onLine !== false) { pill?.remove(); pill = null; return; }
    if (!state.user || pill) return;
    pill = h("div", { class: "offline", role: "status" }, "You’re offline. What you write is kept on this device.");
    document.body.append(pill);
  };
  addEventListener("online", update); addEventListener("offline", update);
}

/** Coming back after a while shows what colleagues did meanwhile, unless that would disturb something. */
function catchUp() {
  let left = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { left = Date.now(); return; }
    const busyHere = document.querySelector("dialog[open]") || [...root.querySelectorAll("input, textarea")].some((box) => box.value);
    if (state.user && shell && left && Date.now() - left > 5 * 60_000 && !busyHere) void render({ keepScroll: true });
  });
}

/** Lets the app itself open from this device. Skipped on localhost, where files change all the time. */
function keepShell() {
  if (!("serviceWorker" in navigator) || location.hostname === "localhost") return;
  const updating = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (updating) toast("LABTRACE was updated", false, { label: "Reload", run: () => location.reload() }); });
  navigator.serviceWorker.register("/console/sw.js", { scope: "/console/", updateViaCache: "none" }).catch(() => { /* the app works without it */ });
}

whenSignedOut(signedOut);
followKeyboard(); noticeConnection(); catchUp(); keepShell();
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
