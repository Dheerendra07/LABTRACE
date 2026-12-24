import { api, button, canWrite, card, confirmSheet, empty, field, filters, form, glyph, go, group, h, icon, input, megabytes, notice, plural, reflow, refresh, row, segments, sheet, statusGlyph, textarea, toast, when } from "./core.js";
import { newFindingSheet } from "./evidence.js";

const TYPES = { paper: "Paper", lab_note: "Lab note", dataset: "Dataset notes", experiment_log: "Log", other: "Other" };

/** Upload a PDF or write a note. With `target`, it becomes the next version of that source. */
export function addSourceSheet(target) {
  const versionOf = target?.id ? target : null;
  sheet(versionOf ? "Add a new version" : "Add a source", (close) => {
    const holder = h("div");
    const done = (source) => {
      close();
      const missing = source.pageCount && source.readablePages < source.pageCount ? ` ${plural(source.pageCount - source.readablePages, "page")} had no readable text.` : "";
      toast(`${versionOf ? `Version ${source.version} added.` : "Added to your library."}${missing}`);
      go(`#/library/${source.documentId}`);
    };

    const pdf = () => {
      let file = null;
      const title = h("strong", {}, "Choose a PDF");
      const detail = h("small", {}, "Up to 15 MB and 200 pages, with selectable text");
      const picker = h("input", { type: "file", accept: "application/pdf,.pdf", hidden: true, onchange: () => choose(picker.files[0]) });
      const drop = h("button", { class: "drop", type: "button", onclick: () => picker.click() }, glyph("upload"), title, detail);
      const choose = (next) => {
        if (!next) return;
        if (!/\.pdf$/i.test(next.name)) { toast("That isn’t a PDF.", true); return; }
        if (next.size > 15 * 1048576) { toast("PDFs can be up to 15 MB.", true); return; }
        file = next; title.textContent = next.name; detail.textContent = megabytes(next.size);
      };
      for (const name of ["dragover", "dragleave", "drop"]) drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.toggle("over", name === "dragover"); if (name === "drop") choose(event.dataTransfer.files[0]); });
      return form([picker, h("div", { class: "field" }, drop)], versionOf ? "Add version" : "Add to library", async () => {
        if (!file) throw new Error("Choose a PDF first.");
        const body = new FormData();
        if (versionOf) body.append("documentId", versionOf.id);
        body.append("file", file);
        done((await api.post("/research/documents/pdf", body)).source);
      });
    };

    const note = () => {
      const title = input({ maxlength: 240, placeholder: "Annealing protocol, July" });
      if (versionOf) title.value = versionOf.title;
      const content = textarea({ rows: 8, placeholder: "Write or paste text" });
      const type = h("select", { class: "input" }, Object.entries(TYPES).filter(([key]) => key !== "other").map(([key, label]) => h("option", { value: key, selected: key === "lab_note" }, label)));
      return form([versionOf ? null : field("Title", title), versionOf ? null : field("Kind", type), field("Text", content)], versionOf ? "Add version" : "Add to library", async () => {
        done((await api.post("/research/documents/text", { title: title.value, content: content.value, documentType: type.value, ...(versionOf ? { documentId: versionOf.id } : {}) })).source);
      });
    };

    const show = (kind) => holder.replaceChildren(kind === "pdf" ? pdf() : note());
    show("pdf");
    return [versionOf && h("p", { style: { marginBottom: "18px" } }, `The current version of “${versionOf.title}” stays readable. Findings that rely on changed passages will be flagged.`),
      h("div", { style: { marginBottom: "20px" } }, segments("Source type", [["pdf", "PDF"], ["note", "Note or text"]], "pdf", show)), holder];
  });
}

export async function library() {
  const { documents, storage } = await api.get("/research/documents");
  const list = h("div");
  let kind = "all"; let query = "";
  const draw = () => {
    const shown = documents.filter((item) => (kind === "all" || (kind === "paper") === (item.documentType === "paper")) && item.title.toLowerCase().includes(query));
    list.replaceChildren(shown.length ? card(shown.map((item) => row({
      href: `#/library/${item.id}`, lead: glyph(item.mimeType === "application/pdf" ? "file" : "note"), title: item.title,
      sub: [TYPES[item.documentType], item.pageCount && plural(item.pageCount, "page"), item.version > 1 && `version ${item.version}`, item.usedInFindings && `used in ${plural(item.usedInFindings, "finding")}`, when(item.updatedAt)].filter(Boolean).join(" · ")
    }))) : h("p", { class: "subtitle" }, "Nothing matches."));
  };
  draw();
  const used = storage.usedBytes / storage.limitBytes;
  return {
    title: "Library", action: canWrite() && { label: "Add a source", icon: "plus", run: addSourceSheet },
    node: documents.length ? [
      h("div", { class: "searchbox" }, icon("search"), h("input", { type: "search", placeholder: "Filter by title", "aria-label": "Filter sources by title", oninput: (event) => { query = event.target.value.trim().toLowerCase(); draw(); } })),
      filters([["all", "All"], ["paper", "Papers"], ["note", "Notes"]], "all", (value) => { kind = value; draw(); }),
      list,
      h("div", { class: "group-note", style: { marginTop: "14px" } }, `${megabytes(storage.usedBytes)} of ${megabytes(storage.limitBytes)} used`, h("div", { class: "meter" }, h("i", { style: { width: `${Math.max(1, used * 100)}%` } })))
    ] : empty("library", "Start your library", "Add papers as PDFs, or paste lab notes. Each keeps its original file and every version.", canWrite() && button("Add a source", addSourceSheet))
  };
}

export async function source({ id }, params) {
  const version = params.get("version");
  const doc = await api.get(`/research/documents/${id}${version ? `?version=${encodeURIComponent(version)}` : ""}`);
  const shown = doc.versions.find((item) => item.version === doc.shownVersion);
  const latest = doc.versions[0].version;
  const isPdf = shown.mimeType === "application/pdf";
  const focus = params.get("passage");

  const passageSheet = (passage) => sheet(isPdf ? `Page ${passage.page}` : "Passage", (close) => [
    h("div", { class: "evidence prose", style: { marginBottom: "18px" } }, isPdf ? reflow(passage.text) : passage.text),
    canWrite() && button("Use as evidence", () => { close(); setTimeout(() => newFindingSheet({ sourceKind: "paper", evidence: [{ sourceId: passage.id, title: doc.title, quote: passage.text }] }), 280); }, "wide")
  ]);

  setTimeout(() => document.querySelector(".passage.focus")?.scrollIntoView({ block: "center", behavior: "smooth" }), 420);
  return {
    title: doc.title, back: "#/library", small: true,
    node: [
      h("p", { class: "subtitle" }, [TYPES[doc.documentType], doc.addedBy && `added by ${doc.addedBy}`, when(doc.createdAt)].filter(Boolean).join(", ")),
      doc.shownVersion < latest && notice("warn", "alert", `You’re reading version ${doc.shownVersion}`, h("a", { href: `#/library/${id}` }, `Go to the current version (${latest})`)),
      h("div", { class: "actions" },
        h("a", { class: "button", href: `/api/v1/research/originals/${shown.id}`, target: "_blank", rel: "noopener" }, icon("file"), "Open original"),
        canWrite() && button("New version", () => addSourceSheet(doc), "soft")),
      doc.findings.length > 0 && group("Findings that use it", card(doc.findings.map((item) => row({ href: `#/findings/${item.id}`, lead: statusGlyph(item.status), title: item.statement })))),
      doc.versions.length > 1 && group("Versions", card(doc.versions.map((item) => row({ href: `#/library/${id}?version=${item.version}`, title: `Version ${item.version}`, sub: `${item.fileName}, ${when(item.addedAt)}`, value: item.version === doc.shownVersion ? "Reading" : "" })))),
      group("Text", card(doc.passages.map((passage, index) => h("button", { class: `passage${passage.id === focus ? " focus" : ""}`, type: "button", onclick: () => passageSheet(passage) },
        isPdf && passage.page !== doc.passages[index - 1]?.page && h("span", { class: "passage-page" }, `Page ${passage.page}`), isPdf ? reflow(passage.text) : passage.text))),
        h("p", { class: "group-note" }, "Tap a passage to use it as evidence.")),
      group("Details", card(
        row({ title: "File", value: shown.fileName }), row({ title: "Size", value: megabytes(shown.byteSize) }),
        h("div", { class: "row" }, h("div", { class: "row-body" }, h("div", { class: "row-title" }, "Fingerprint (SHA-256)"), h("div", { class: "hash" }, shown.sha256))),
        canWrite() && row({ title: "Rename", tone: "action", onclick: () => sheet("Rename source", (close) => {
          const title = input({ maxlength: 240, value: doc.title });
          return form([field("Title", title)], "Save", async () => { await api.patch(`/research/documents/${id}`, { title: title.value }); close(); refresh(); });
        }) }),
        canWrite() && row({ title: "Delete source", tone: "danger", onclick: () => confirmSheet(`Delete “${doc.title}”?`,
          doc.findings.length ? `${plural(doc.findings.length, "finding")} will lose evidence from it. The original file and every version are removed for good.` : "The original file and every version are removed for good.",
          "Delete source", async () => { await api.del(`/research/documents/${id}`); toast("Source deleted"); go("#/library"); }) })))
    ]
  };
}
