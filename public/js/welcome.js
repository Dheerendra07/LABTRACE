import { api, button, card, copy, field, form, glyph, h, icon, input, notice, row, sheet, state, toast, tile } from "./core.js";
import { applyField, aNoun, FIELDS } from "./fields.js";
import { scene } from "./scenes.js";

const brand = () => h("div", { class: "brand" }, h("img", { class: "mark", src: "/console/icon.svg", alt: "" }), "LABTRACE");

/** The recovery code is the only way back into an account, so it gets its own step. */
export function showRecoveryCode(code, done) {
  sheet("Save your recovery code", (close) => [
    h("p", { style: { marginBottom: "16px" } }, "If you forget your password, this code is the only way back in. LABTRACE does not send reset emails, and we can’t show it again."),
    h("div", { class: "code" }, code),
    h("div", { class: "actions" }, button("Copy code", () => copy(code, "Recovery code copied"), "soft"), button("I’ve saved it", close))
  ], { onClose: done });
}

const SLIDES = [
  ["gather", "Remember what your research taught you", "Papers, notes, experiments and dead ends, kept together in one private place."],
  ["deadEnd", "No dead end walked twice", "Describe what you want to try. If you or your team already tried it, you’ll see how it ended."],
  ["fray", "Know when a paper falls", "Your papers are checked every week. If one is retracted, everything you built on it is marked."],
  ["answer", "Answers that show their source", "Ask in your own words. Every answer quotes your own pages, or tells you it doesn’t know."]
];

/** Four cards to swipe through. The first is the page's headline on the welcome screen. */
export function tour({ lead = "h2", onCard = () => {} } = {}) {
  const slides = SLIDES.map(([name, title, text], index) => h("section", { class: "slide", "aria-roledescription": "slide", "aria-label": `${index + 1} of ${SLIDES.length}` }, scene(name), h(index ? "h2" : lead, {}, title), h("p", {}, text)));
  const track = h("div", { class: "track", tabindex: 0, role: "group", "aria-roledescription": "carousel", "aria-label": "What LABTRACE does" }, slides);
  // Where a tap is heading, so quick taps count even while the cards are still moving.
  let goal = null;
  const show = (index) => { goal = index; mark(index); track.scrollTo({ left: slides[index].offsetLeft - slides[0].offsetLeft, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); };
  const dots = slides.map((slide, index) => h("button", { type: "button", "aria-label": `Card ${index + 1}: ${SLIDES[index][1]}`, onclick: () => show(index) }));
  let at = 0;
  const mark = (index) => { at = index; dots.forEach((item, i) => i === index ? item.setAttribute("aria-current", "true") : item.removeAttribute("aria-current")); onCard(index === slides.length - 1); };
  mark(0);
  track.addEventListener("scroll", () => { const next = Math.round(track.scrollLeft / (track.clientWidth || 1)); if (next === goal) goal = null; if (goal === null && next !== at && slides[next]) mark(next); }, { passive: true });
  track.addEventListener("pointerdown", () => { goal = null; });
  track.addEventListener("keydown", (event) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (step && slides[at + step]) { event.preventDefault(); show(at + step); } });
  const seen = new IntersectionObserver((entries) => { for (const entry of entries) if (entry.isIntersecting) entry.target.classList.add("seen"); }, { root: track, threshold: .5 });
  slides.forEach((slide) => seen.observe(slide));
  const node = h("div", { class: "tour" }, track, h("div", { class: "dots" }, dots));
  node.next = () => { if (slides[at + 1]) { show(at + 1); return true; } return false; };
  return node;
}

export function tourSheet() {
  sheet("How LABTRACE works", (close) => {
    const next = button("Next", () => { if (!cards.next()) close(); }, "wide");
    const cards = tour({ onCard: (last) => { next.textContent = last ? "Done" : "Next"; } });
    return [cards, next];
  });
}

export async function welcome(root, { invite, onSignedIn }) {
  let invitation = null;
  let inviteProblem = "";
  if (invite) {
    try { invitation = (await api.post("/auth/invitations/preview", { token: invite })).invitation; } catch (error) { inviteProblem = error.message; }
  }
  const signupOpen = state.status?.signupOpen !== false;
  const canJoin = signupOpen || invitation;
  const panel = h("div");
  const newPassword = () => input({ type: "password", autocomplete: "new-password", maxlength: 128, name: "new-password" });
  const swap = (text, action, which) => h("p", { class: "switch" }, text, " ", h("button", { class: "link", type: "button", onclick: () => show(which) }, action));

  const signUp = () => {
    const name = input({ autocomplete: "name", maxlength: 100, name: "name" });
    const email = input({ type: "email", autocomplete: "email", inputmode: "email", maxlength: 254, name: "email" });
    const password = newPassword();
    return [h("h2", {}, invitation ? "Join the workspace" : "Create your account"), form([
      field("Your name", name), invitation ? null : field("Email", email), field("Password", password, "At least 12 characters. A few unrelated words work well.")
    ], invitation ? "Create account and join" : "Create account", async () => {
      const result = invitation
        ? await api.post("/auth/invitations/accept", { token: invite, displayName: name.value, password: password.value })
        : await api.post("/auth/signup", { email: email.value, displayName: name.value, password: password.value });
      showRecoveryCode(result.recoveryCode, () => onSignedIn({ joined: Boolean(invitation), fresh: !invitation && !invite }));
    }), swap("Already have an account?", "Sign in", "in")];
  };

  const signIn = () => {
    const email = input({ type: "email", autocomplete: "username", inputmode: "email", maxlength: 254, name: "email" });
    if (invitation) email.value = invitation.email;
    const password = input({ type: "password", autocomplete: "current-password", maxlength: 128, name: "password" });
    return [h("h2", {}, "Welcome back"), form([field("Email", email), field("Password", password)], "Sign in", async () => {
      await api.post("/auth/login", { email: email.value, password: password.value });
      onSignedIn({});
    }), h("p", { class: "switch" }, h("button", { class: "link", type: "button", onclick: () => show("recover") }, "Forgot your password?")), canJoin && !invitation?.accountExists && swap("New here?", "Create an account", "up")];
  };

  const recover = () => {
    const email = input({ type: "email", autocomplete: "username", maxlength: 254, name: "email" });
    const code = input({ autocapitalize: "characters", placeholder: "XXXX-XXXX-XXXX-XXXX-XXXX", maxlength: 40 });
    const password = newPassword();
    return [h("h2", {}, "Reset your password"), h("p", { style: { margin: "0 2px 18px" } }, "Enter the recovery code you saved when you created your account."),
      form([field("Email", email), field("Recovery code", code), field("New password", password)], "Reset password", async () => {
        const result = await api.post("/auth/recover", { email: email.value, recoveryCode: code.value, newPassword: password.value });
        showRecoveryCode(result.recoveryCode, () => onSignedIn({}));
      }), swap("Remembered it?", "Sign in", "in")];
  };

  const forms = { up: signUp, in: signIn, recover };
  const show = (which) => panel.replaceChildren(...forms[which]().filter(Boolean));
  show(canJoin && !invitation?.accountExists && !state.expired ? "up" : "in");

  // On a phone the cards come first and the form is one step further, so the back button returns to the cards.
  const open = (which) => { show(which); history.pushState({ signing: true }, ""); page.classList.add("signing"); scrollTo(0, 0); };
  addEventListener("popstate", () => { if (page.isConnected) page.classList.toggle("signing", Boolean(history.state?.signing)); });
  const page = h("main", { class: `welcome${invite || !state.status || state.expired || history.state?.signing ? " signing" : ""}` },
    brand(), tour({ lead: "h1" }),
    h("div", { class: "start" }, canJoin && button("Get started", () => open("up"), "wide"), button(canJoin ? "I already have an account" : "Sign in", () => open("in"), canJoin ? "bare wide" : "wide"),
      !invite && h("a", { class: "check-link", href: "#/check" }, icon("shield"), "Check your references for retractions, no account needed")),
    h("section", { class: "auth" },
      !invite && h("button", { class: "bar-button auth-back", type: "button", "aria-label": "Back", onclick: () => history.state?.signing ? history.back() : page.classList.remove("signing") }, icon("back")),
      state.expired && notice("idle", "key", "Your session ended", "Sign in again to carry on. Anything you were writing is still on this device."),
      !state.status && notice("bad", "alert", "The research database isn’t connected", "Accounts are unavailable until it is. Try again in a moment."),
      inviteProblem && notice("warn", "alert", "This invitation can’t be used", inviteProblem),
      invitation && notice("good", "people", `Join ${invitation.workspaceName}`, `${invitation.invitedBy} invited ${invitation.email}.`, invitation.accountExists ? " You already have an account, so sign in to accept." : ""),
      panel));
  root.replaceChildren(page);
}

/** Two questions after signing up. Resolves with how the person wants to begin. */
export function setup(root) {
  return new Promise((resolve) => {
    const step = (number, title, lead, ...rest) => { root.replaceChildren(h("main", { class: "setup page push" }, h("p", { class: "steps" }, `Step ${number} of 2`), h("h1", { tabindex: -1 }, title), h("p", { class: "lead" }, lead), rest)); scrollTo(0, 0); root.querySelector("h1").focus({ preventScroll: true }); };
    const begin = () => {
      const choice = (lead, title, sub, value) => row({ lead, title, sub, chevron: true, onclick: () => resolve(value) });
      step(2, "Where would you like to start?", "You can do all of these later, in any order.",
        card(choice(tile("library", "source"), "Add a paper", "Paste its DOI or an arXiv link", "paper"),
          choice(tile("upload", "source"), "Bring my references", "From Zotero, Mendeley or EndNote", "import"),
          choice(tile("flask", "experiment"), `Write down ${aNoun()}`, "A plan, a result or a dead end", "experiment"),
          choice(glyph("eye"), "Look around an example first", "A small invented project, separate from yours", "example")),
        button("Skip for now", () => resolve(null), "bare wide"));
    };
    step(1, "What do you work on?", "This only changes the words and suggestions you see.",
      card(Object.entries(FIELDS).map(([key, item]) => row({ lead: glyph(item.icon), title: item.name, sub: item.sub, chevron: true, onclick: async (event) => {
        event.currentTarget.parentElement.style.pointerEvents = "none";
        try { await api.patch("/auth/workspace", { field: key }); Object.assign(state, await api.get("/auth/me")); applyField(); } catch (error) { toast(error.message, true); }
        begin();
      } }))),
      button("Skip for now", begin, "bare wide"));
  });
}
