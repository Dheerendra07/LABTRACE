import { api, button, copy, field, form, glyph, h, input, notice, segments, sheet, state, toast } from "./core.js";

const logo = () => h("img", { class: "mark", src: "/console/icon.svg", alt: "" });

/** The recovery code is the only way back into an account, so it gets its own step. */
export function showRecoveryCode(code, done) {
  sheet("Save your recovery code", (close) => [
    h("p", { style: { marginBottom: "16px" } }, "If you forget your password, this code is the only way back in. LABTRACE does not send reset emails, and we can’t show it again."),
    h("div", { class: "code" }, code),
    h("div", { class: "actions" }, button("Copy code", () => copy(code, "Recovery code copied"), "soft"), button("I’ve saved it", close))
  ], { onClose: done });
}

const promise = (name, title, text) => h("div", { class: "promise" }, glyph(name), h("div", {}, h("b", {}, title), h("p", {}, text)));

export async function welcome(root, { invite, onSignedIn }) {
  let invitation = null;
  let inviteProblem = "";
  if (invite) {
    try { invitation = (await api.post("/auth/invitations/preview", { token: invite })).invitation; } catch (error) { inviteProblem = error.message; }
  }
  const signupOpen = state.status?.signupOpen !== false;
  const panel = h("div");
  const newPassword = () => input({ type: "password", autocomplete: "new-password", maxlength: 128, name: "new-password" });

  const signUp = () => {
    const name = input({ autocomplete: "name", maxlength: 100, name: "name" });
    const email = input({ type: "email", autocomplete: "email", inputmode: "email", maxlength: 254, name: "email" });
    const password = newPassword();
    return form([
      field("Your name", name), invitation ? null : field("Email", email), field("Password", password, "At least 12 characters. A few unrelated words work well.")
    ], invitation ? "Create account and join" : "Create account", async () => {
      const result = invitation
        ? await api.post("/auth/invitations/accept", { token: invite, displayName: name.value, password: password.value })
        : await api.post("/auth/signup", { email: email.value, displayName: name.value, password: password.value });
      showRecoveryCode(result.recoveryCode, () => onSignedIn(Boolean(invitation)));
    });
  };

  const signIn = () => {
    const email = input({ type: "email", autocomplete: "username", inputmode: "email", maxlength: 254, name: "email" });
    if (invitation) email.value = invitation.email;
    const password = input({ type: "password", autocomplete: "current-password", maxlength: 128, name: "password" });
    return [form([field("Email", email), field("Password", password)], "Sign in", async () => {
      await api.post("/auth/login", { email: email.value, password: password.value });
      onSignedIn(false);
    }), h("button", { class: "link", type: "button", style: { marginTop: "14px", width: "100%", textAlign: "center" }, onclick: () => panel.replaceChildren(...recover()) }, "Forgot your password?")];
  };

  const recover = () => {
    const email = input({ type: "email", autocomplete: "username", maxlength: 254, name: "email" });
    const code = input({ autocapitalize: "characters", placeholder: "XXXX-XXXX-XXXX-XXXX-XXXX", maxlength: 40 });
    const password = newPassword();
    return [h("p", { style: { marginBottom: "18px" } }, "Enter the recovery code you saved when you created your account."),
      form([field("Email", email), field("Recovery code", code), field("New password", password)], "Reset password", async () => {
        const result = await api.post("/auth/recover", { email: email.value, recoveryCode: code.value, newPassword: password.value });
        showRecoveryCode(result.recoveryCode, () => onSignedIn(false));
      })];
  };

  const show = (which) => panel.replaceChildren(...[which === "up" ? signUp() : signIn()].flat());
  const first = invitation?.accountExists || !signupOpen && !invitation ? "in" : "up";
  const tabs = signupOpen || invitation ? segments("Account", [["up", "Create account"], ["in", "Sign in"]], first, show) : null;
  show(first);

  const offline = state.status ? null : notice("bad", "alert", "The research database isn’t connected", "Accounts are unavailable until the server’s DATABASE_URL is set.");
  root.replaceChildren(h("main", { class: "welcome" },
    h("section", { class: "hero" },
      h("div", { class: "brand", style: { padding: 0 } }, logo(), "LABTRACE"),
      h("h1", {}, "Remember what your research taught you."),
      h("p", { class: "lead" }, "Keep papers, experiments and findings in one private place, and know when something you relied on no longer holds.")),
    h("section", { class: "auth" },
      offline,
      inviteProblem && notice("warn", "alert", "This invitation can’t be used", inviteProblem),
      invitation && notice("good", "people", `Join ${invitation.workspaceName}`, `${invitation.invitedBy} invited ${invitation.email}.`, invitation.accountExists ? " You already have an account, so sign in to accept." : ""),
      tabs, panel),
    h("section", { class: "why" },
      promise("repeat", "Don’t run the same dead end twice", "Describe an experiment and see at once if you, or your team, already tried it."),
      promise("alert", "Know when the ground shifts", "If a paper you cite is retracted or revised, every finding that rests on it is flagged."),
      promise("shield", "See what each answer rests on", "Answers quote your own sources and come with a receipt you can check later."))));
  if (inviteProblem) toast(inviteProblem, true);
}
