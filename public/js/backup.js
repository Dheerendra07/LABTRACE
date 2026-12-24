import { api, busy, button, h, notice, pause, plural, sheet, toast } from "./core.js";
import { noun } from "./fields.js";
import { reopen } from "./home.js";

/** The text goes first, in one step. Originals follow one at a time, so a weak connection only has to repeat one. */
async function restore(file, say) {
  say("Reading the file…");
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { throw new Error("That isn’t a LABTRACE export. Choose the .json file from “Export everything”."); }
  const { files = [], ...records } = backup ?? {};
  say("Putting your records back…");
  const form = new FormData();
  form.append("file", new Blob([JSON.stringify(records)], { type: "application/json" }), "export.json");
  const made = await api.post("/auth/workspaces/restore", form);
  let missing = 0;
  for (const [index, item] of files.entries()) {
    say(`Putting original files back, ${index + 1} of ${files.length}…`);
    const target = made.originals[item.version];
    const sent = target && await sendOriginal(target, item.base64);
    if (!sent) missing += 1;
  }
  return { ...made, missing };
}

async function sendOriginal(version, base64) {
  const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  for (const wait of [1000, 4000, 0]) {
    const form = new FormData();
    form.append("file", new Blob([bytes]), "original");
    try { await api.post(`/research/originals/${version}`, form); return true; }
    catch (error) { if (!wait || !(error.lost || error.status === 503)) return false; await pause(wait); }
  }
  return false;
}

export function restoreSheet() {
  sheet("Restore from an export", (close) => {
    const status = h("p", { class: "group-note", role: "status" });
    const problem = h("p", { class: "error", role: "alert" });
    const pick = h("input", { type: "file", accept: ".json,application/json", hidden: true, onchange: () => {
      const [file] = pick.files; pick.value = "";
      if (file) void busy(choose, async () => {
        problem.textContent = "";
        const made = await restore(file, (text) => { status.textContent = text; });
        close();
        await reopen(async () => {});
        if (made.missing) toast(`Restored, but ${plural(made.missing, "original file")} couldn’t be. The text is all there.`, true);
        else toast(`${made.name} is ready`);
      }, (error) => { status.textContent = ""; problem.textContent = error.message; });
    } });
    const choose = button("Choose the export file", () => pick.click(), "wide", "upload");
    return [
      h("p", { class: "sheet-lead" }, `Opens an export as a new workspace: sources with their original files, ${noun(2)}, findings, answers and the map. Nothing you have now is changed.`),
      notice("idle", "people", "What doesn’t come back", "Members, and who else recorded what. Invite people again when you’re ready. The activity log starts fresh and notes where this came from."),
      pick, status, problem, choose
    ];
  });
}
