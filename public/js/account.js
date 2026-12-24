import { api, button, busy, canWrite, card, confirmSheet, copy, field, forgetDrafts, form, glyph, go, group, h, icon, input, notice, plural, refresh, row, segments, sheet, state, toast, when } from "./core.js";
import { applyField, current, noun } from "./fields.js";
import { activityRow, fieldSheet, openExample, reopen } from "./home.js";
import { restoreSheet } from "./backup.js";
import { showRecoveryCode, tourSheet } from "./welcome.js";

const ROLES = { owner: "Owner", admin: "Admin", researcher: "Researcher", viewer: "Viewer" };
const ROLE_HELP = { admin: "Adds research and invites people", researcher: "Adds and edits research", viewer: "Can read everything, change nothing" };

export async function activity() {
  const [{ activity: first }, check] = await Promise.all([api.get("/research/activity"), api.get("/research/activity/verify")]);
  const list = card(first.map((item) => activityRow(item, true)));
  let last = first.at(-1)?.seq;
  const more = button("Show earlier", (target) => busy(target, async () => {
    const { activity: next } = await api.get(`/research/activity?before=${last}`);
    list.append(...next.map((item) => activityRow(item, true)));
    last = next.at(-1)?.seq ?? 1;
    if (last <= 1) more.remove();
  }), "plain wide");
  return {
    title: "Activity", back: "#/home",
    node: [
      check.intact ? notice("good", "shield", "The record is intact", `All ${plural(check.entries, "entry", "entries")} link up. Nothing was edited, removed or reordered.`)
        : notice("bad", "alert", `The record was altered at entry ${check.brokenAt}`, "Everything after that point can’t be relied on. Someone changed the database directly."),
      list, last > 1 && h("div", { style: { marginTop: "14px" } }, more),
      h("div", { style: { height: "26px" } }),
      group("Latest fingerprint", h("div", { class: "card pad" }, h("p", { class: "hash" }, check.head), h("p", { class: "group-note", style: { paddingInline: 0 } }, "Each entry includes the fingerprint of the one before. Keep a copy of this somewhere else and you can prove later that the history up to today is unchanged."), h("button", { class: "link", type: "button", onclick: () => copy(check.head) }, "Copy")))
    ]
  };
}

export async function people() {
  const manage = ["owner", "admin"].includes(state.user.role);
  const owner = state.user.role === "owner";
  const [{ members }, { invitations }] = await Promise.all([api.get("/auth/members"), manage ? api.get("/auth/invitations") : { invitations: [] }]);

  const invite = () => sheet("Invite someone", (close) => {
    const email = input({ type: "email", inputmode: "email", maxlength: 254 });
    const roles = (owner ? ["researcher", "viewer", "admin"] : ["researcher", "viewer"]);
    const help = h("p", { class: "group-note" }, ROLE_HELP.researcher);
    const role = segments("Role", roles.map((value) => [value, ROLES[value]]), "researcher", (value) => { help.textContent = ROLE_HELP[value]; });
    const holder = h("div");
    holder.append(form([field("Their email", email), h("div", { class: "field" }, h("span", { class: "label" }, "Role"), role, help)], "Create invitation link", async () => {
      const { invitation } = await api.post("/auth/invitations", { email: email.value, role: role.value });
      const link = `${location.origin}${location.pathname}#invite=${invitation.token}`;
      const share = () => navigator.share ? navigator.share({ title: "Join me on LABTRACE", url: link }).catch(() => {}) : copy(link, "Link copied");
      holder.replaceChildren(h("p", { style: { marginBottom: "14px" } }, `Send this link to ${invitation.email} yourself. It works once, only for that email, for 72 hours.`), h("div", { class: "code", style: { fontSize: "14px", fontWeight: 400 } }, link),
        h("div", { class: "actions" }, button(navigator.share ? "Share link" : "Copy link", share), button("Done", () => { close(); refresh(); }, "plain")));
    }));
    return holder;
  });

  const handOver = (member) => sheet(`Make ${member.displayName} the owner`, (close) => {
    const password = input({ type: "password", autocomplete: "current-password", maxlength: 128 });
    return [h("p", { class: "sheet-lead" }, `They take over ${state.user.workspaceName}, including who can join and whether it’s deleted. You stay as an admin and can leave whenever you like.`),
      form([field("Your password", password)], "Hand over", async () => { await api.post(`/auth/members/${member.id}/make-owner`, { currentPassword: password.value }); close(); await reopen(async () => {}, `${member.displayName} is now the owner`); })];
  });

  const manageMember = (member) => sheet(member.displayName, (close) => {
    const role = segments("Role", ["admin", "researcher", "viewer"].map((value) => [value, ROLES[value]]), member.role);
    return [h("div", { class: "field" }, role), button("Save role", (target) => busy(target, async () => { await api.patch(`/auth/members/${member.id}/role`, { role: role.value }); close(); toast("Role changed"); refresh(); }), "wide"),
      h("div", { style: { height: "10px" } }), button("Make them the owner", () => { close(); setTimeout(() => handOver(member), 280); }, "plain wide"),
      h("div", { style: { height: "10px" } }), button("Remove from workspace", () => { close(); setTimeout(() => confirmSheet(`Remove ${member.displayName}?`, "They lose access right away. What they added stays.", "Remove", async () => { await api.del(`/auth/members/${member.id}`); refresh(); }), 280); }, "danger wide")];
  });

  return {
    title: "People", back: "#/settings", action: manage && { label: "Invite someone", icon: "plus", run: invite },
    node: [
      h("p", { class: "subtitle" }, `Everyone here can see all of ${state.user.workspaceName}.`),
      group("Members", card(members.map((member) => row({ lead: glyph("people"), title: member.displayName + (member.id === state.user.id ? " (you)" : ""), sub: member.email, value: ROLES[member.role], onclick: owner && member.role !== "owner" ? () => manageMember(member) : undefined })))),
      invitations.length > 0 && group("Waiting to join", card(invitations.map((item) => row({ lead: glyph("link", "idle"), title: item.email, sub: `${ROLES[item.role]}, expires ${when(item.expiresAt)}`, value: "Withdraw", onclick: () => confirmSheet("Withdraw this invitation?", `The link sent to ${item.email} stops working.`, "Withdraw", async () => { await api.post(`/auth/invitations/${item.id}/revoke`); refresh(); }) })))),
      manage && button("Invite someone", invite, "soft wide", "plus")
    ]
  };
}

export async function settings() {
  const [{ sessions }] = await Promise.all([api.get("/auth/sessions")]);
  const owner = state.user.role === "owner";
  const secret = () => input({ type: "password", autocomplete: "current-password", maxlength: 128 });

  const rename = (title, label, value, save) => sheet(title, (close) => { const box = input({ maxlength: 100, value }); return form([field(label, box)], "Save", async () => { await save(box.value); close(); await reload(); }); });
  const reload = async () => { Object.assign(state, await api.get("/auth/me")); applyField(); window.dispatchEvent(new CustomEvent("labtrace:account")); };
  const open = async (id) => { await reopen(() => api.post(`/auth/workspaces/${id}/open`)); toast(`Switched to ${state.user.workspaceName}`); };
  const isExample = state.user.workspaceIsExample;
  const alone = state.workspaces.find((item) => item.id === state.user.workspaceId)?.members === 1;
  const deleteWorkspace = () => isExample
    ? confirmSheet("Delete the example?", "Your own workspaces aren’t touched.", "Delete example", () => reopen(() => api.post("/auth/workspace/delete", {}), "Example deleted"))
    : sheet(`Delete ${state.user.workspaceName}`, (close) => { const current = secret(); return [notice("bad", "alert", "This can’t be undone", `Every source, ${noun()}, finding and answer in this workspace is erased. Your other workspaces stay. Export everything first if you might want it back.`), form([field("Current password", current)], "Delete workspace", async () => { await api.post("/auth/workspace/delete", { currentPassword: current.value }); close(); await reopen(async () => {}, "Workspace deleted"); })]; });

  return {
    title: "Settings", back: "#/home",
    node: [
      group("You", card(row({ title: "Name", value: state.user.displayName, chevron: true, onclick: () => rename("Your name", "Name", state.user.displayName, (displayName) => api.patch("/auth/me", { displayName })) }), row({ title: "Email", value: state.user.email }))),
      group("Workspaces", card(state.workspaces.map((item) => row({ lead: glyph(item.isExample ? "eye" : "home"), title: item.name, sub: item.isExample ? "Invented, to look around in" : `${ROLES[item.role]}, ${plural(item.members, "member")}`, value: item.id === state.user.workspaceId ? "Open now" : "Switch", onclick: item.id === state.user.workspaceId ? undefined : () => open(item.id).catch((error) => toast(error.message, true)) })),
        row({ title: "New workspace", tone: "action", onclick: () => sheet("New workspace", (close) => { const name = input({ maxlength: 160, placeholder: "Catalysis project" }); return form([field("Name", name)], "Create", async () => { await api.post("/auth/workspaces", { name: name.value }); close(); await reload(); go("#/home"); }); }) }),
        row({ title: "Restore from an export", tone: "action", onclick: restoreSheet }))),
      group("This workspace", card(
        owner && row({ title: "Rename", tone: "action", onclick: () => rename("Rename workspace", "Name", state.user.workspaceName, (name) => api.patch("/auth/workspace", { name })) }),
        row({ lead: glyph(current().icon), title: "Kind of research", sub: current().name, chevron: owner, onclick: owner ? () => fieldSheet() : undefined }),
        row({ href: "#/check", lead: glyph("shield"), title: "Check references", sub: "For retractions, and your own papers" }), row({ href: "#/people", lead: glyph("people"), title: "People", sub: "Members and invitations" }), row({ href: "#/activity", lead: glyph("activity"), title: "Activity", sub: "A tamper-evident history" }), row({ href: "#/map", lead: glyph("map"), title: "Map", sub: "How everything connects" }),
        canWrite() && h("a", { class: "row has-glyph", href: "/api/v1/research/export", download: "" }, glyph("download"), h("div", { class: "row-body" }, h("div", { class: "row-title" }, "Export everything"), h("div", { class: "row-sub" }, "A full backup with original files, which you can restore"))),
        ...[["bib", "BibTeX, for LaTeX"], ["ris", "RIS, for Zotero, Mendeley or EndNote"]].map(([format, sub]) => h("a", { class: "row has-glyph", href: `/api/v1/research/bibliography?format=${format}`, download: "" }, glyph("quote"), h("div", { class: "row-body" }, h("div", { class: "row-title" }, "Export references"), h("div", { class: "row-sub" }, sub)))),
        owner && (alone || isExample) && row({ title: isExample ? "Delete example" : "Delete workspace", tone: "danger", onclick: deleteWorkspace }),
        !owner && row({ title: "Leave workspace", tone: "danger", onclick: () => confirmSheet(`Leave ${state.user.workspaceName}?`, "You’ll need a new invitation to come back. What you added stays.", "Leave", async () => { await api.del(`/auth/members/${state.user.id}`); await reload(); go("#/home"); }) })),
        h("p", { class: "group-note" }, "To check papers for retractions, LABTRACE looks their DOIs up at Crossref and DataCite. A reference without a DOI is searched for by what’s printed, and your ORCID iD is used only if you enter it. Nothing else leaves your workspace for that.")),
      group("Help", card(row({ lead: glyph("bulb"), title: "How LABTRACE works", sub: "Four short cards", chevron: true, onclick: tourSheet }),
        !isExample && row({ lead: glyph("eye"), title: "Look around an example", sub: "An invented project, separate from yours", chevron: true, onclick: (event) => busy(event.currentTarget, openExample) }))),
      group("Appearance", segments("Theme", [["auto", "Automatic"], ["light", "Light"], ["dark", "Dark"]], window.labtraceTheme.get(), (value) => window.labtraceTheme.set(value))),
      group("Security", card(
        row({ lead: glyph("key"), title: "Change password", chevron: true, onclick: () => sheet("Change password", (close) => { const current = secret(); const next = input({ type: "password", autocomplete: "new-password", maxlength: 128 }); return form([field("Current password", current), field("New password", next, "At least 12 characters. Your other devices will be signed out.")], "Change password", async () => { await api.post("/auth/password", { currentPassword: current.value, newPassword: next.value }); close(); toast("Password changed"); refresh(); }); }) }),
        row({ lead: glyph("shield"), title: "New recovery code", sub: "Replaces the one you have", chevron: true, onclick: () => sheet("New recovery code", (close) => { const current = secret(); return form([field("Current password", current)], "Create new code", async () => { const { recoveryCode } = await api.post("/auth/recovery-code", { currentPassword: current.value }); close(); setTimeout(() => showRecoveryCode(recoveryCode), 280); }); }) }))),
      group("Signed-in devices", card(sessions.map((item) => row({ lead: glyph("device"), title: item.device, sub: item.current ? "This device" : `Last active ${when(item.lastSeenAt)}`, value: item.current ? "" : "Sign out", onclick: item.current ? undefined : () => confirmSheet(`Sign out ${item.device}?`, "Anyone using it will need your password again.", "Sign out", async () => { await api.del(`/auth/sessions/${item.id}`); refresh(); }) })))),
      h("div", { class: "group" }, card(
        row({ title: "Sign out", tone: "action", onclick: async () => { forgetDrafts(); try { await api.post("/auth/logout"); } catch { /* already signed out */ } location.assign("/console/"); } }),
        row({ title: "Delete account", tone: "danger", onclick: () => sheet("Delete account", () => { const current = secret(); return [notice("bad", "alert", "This can’t be undone", "Your account and every workspace only you use are erased, including files, records and findings. Export everything first if you might want it back."), form([field("Current password", current)], "Delete everything", async () => { await api.post("/auth/account/delete", { currentPassword: current.value }); forgetDrafts(); location.assign("/console/"); })]; }) }))),
      h("p", { class: "group-note", style: { textAlign: "center" } }, icon("shield"), h("br"), "LABTRACE shows where claims come from. It doesn’t certify that they’re true.")
    ]
  };
}
