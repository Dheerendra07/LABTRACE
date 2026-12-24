import { api, busy, button, byline, canWrite, card, confirmSheet, copy, draft, empty, field, filters, flagBadge, FLAGS, form, glyph, go, group, h, icon, input, megabytes, notice, plural, reflow, refresh, row, segments, sheet, statusGlyph, textarea, toast, when } from "./core.js";
import { newFindingSheet } from "./evidence.js";
import { current } from "./fields.js";
import { scene } from "./scenes.js";

const TYPES = { paper: "Paper", lab_note: "Note", dataset: "Dataset notes", experiment_log: "Log", other: "Other" };
const MAX_FILES = 30;

const flagWarning = (flag) => flag === "retracted" ? " This paper has been retracted." : flag === "concern" ? " The journal has raised concerns about it." : "";

/** Every way in: a link, PDFs, a reference library, or your own words. With `target`, it becomes that source's next version. */
export function addSourceSheet(target, start = "link") {
  const versionOf = target?.id ? target : null;
  sheet(versionOf ? versionOf.versions?.[0]?.isReference ? "Add the full paper" : "Add a new version" : "Add to your library", (close) => {
    const holder = h("div");
    const done = (source) => {
      close();
      const missing = source.pageCount && source.readablePages < source.pageCount ? ` ${plural(source.pageCount - source.readablePages, "page")} had no readable text.` : "";
      const message = source.completedReference ? "Matched to the reference you imported." : versionOf ? `Version ${source.version} added.` : "Added to your library.";
      toast(`${message}${missing}${flagWarning(source.flag)}`, ["retracted", "concern"].includes(source.flag));
      go(`#/library/${source.documentId}`);
    };

    const link = () => {
      const doi = input({ placeholder: "10.1038/s41586-020-2649-2", inputmode: "url", maxlength: 300, autocapitalize: "off", spellcheck: "false" });
      return form([field("DOI or arXiv link", doi, "Brings in the title, authors and abstract, then checks every week that the paper hasn’t been retracted.")], "Add paper", async () => {
        if (!doi.value.trim()) throw new Error("Paste a DOI or arXiv link first.");
        done((await api.post("/research/documents/doi", { doi: doi.value })).source);
      });
    };

    const pdf = () => {
      let files = [];
      const title = h("strong", {}, versionOf ? "Choose a PDF" : "Choose PDFs");
      const detail = h("small", {}, "Up to 15 MB and 200 pages each, with selectable text");
      const progress = h("div");
      const picker = h("input", { type: "file", accept: "application/pdf,.pdf", multiple: !versionOf, hidden: true, onchange: () => choose([...picker.files]) });
      const drop = h("button", { class: "drop", type: "button", onclick: () => picker.click() }, glyph("upload"), title, detail);
      const choose = (next) => {
        const usable = next.filter((file) => /\.pdf$/i.test(file.name) && file.size <= 15 * 1048576).slice(0, versionOf ? 1 : MAX_FILES);
        if (!next.length) return;
        if (usable.length < next.length) toast(usable.length ? `${plural(next.length - usable.length, "file")} skipped: PDFs only, up to 15 MB, ${MAX_FILES} at a time.` : "Choose a PDF of up to 15 MB.", true);
        if (!usable.length) return;
        files = usable;
        title.textContent = files.length === 1 ? files[0].name : plural(files.length, "PDF");
        detail.textContent = megabytes(files.reduce((sum, file) => sum + file.size, 0));
      };
      for (const name of ["dragover", "dragleave", "drop"]) drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.toggle("over", name === "dragover"); if (name === "drop") choose([...event.dataTransfer.files]); });
      const send = async (file) => {
        const body = new FormData();
        if (versionOf) body.append("documentId", versionOf.id);
        body.append("file", file);
        return (await api.post("/research/documents/pdf", body)).source;
      };
      return form([picker, h("div", { class: "field" }, drop), progress], versionOf ? "Add version" : "Add to library", async () => {
        if (!files.length) throw new Error("Choose a PDF first.");
        if (files.length === 1) { done(await send(files[0])); return; }
        // One at a time: a dropped connection loses one paper, not the batch.
        const problems = []; let added = 0; let flagged = 0;
        for (const [index, file] of files.entries()) {
          progress.replaceChildren(h("p", { class: "group-note", role: "status" }, `Reading ${index + 1} of ${files.length}: ${file.name}`), h("div", { class: "meter", style: { marginBottom: "16px" } }, h("i", { style: { width: `${(index / files.length) * 100}%` } })));
          try { const source = await send(file); added += 1; if (source.flag === "retracted") flagged += 1; } catch (error) { problems.push([file.name, error.message]); }
        }
        refresh();
        if (!problems.length) { close(); toast(`${plural(added, "paper")} added.${flagged ? ` ${plural(flagged, "is", "are")} retracted.` : ""}`, flagged > 0); go("#/library"); return; }
        files = []; title.textContent = "Choose PDFs"; detail.textContent = "Try the ones that failed again, or close this";
        progress.replaceChildren(notice("warn", "alert", `${added} added, ${problems.length} not`, h("ul", { class: "plain-list" }, problems.map(([name, message]) => h("li", {}, h("b", {}, name), ` ${message}`)))));
      });
    };

    const library = () => {
      let content = "";
      const title = h("strong", {}, "Choose a .bib or .ris file");
      const detail = h("small", {}, "Zotero, Mendeley, EndNote and Google Scholar can all export one");
      const picker = h("input", { type: "file", accept: ".bib,.ris,.txt,text/plain", hidden: true, onchange: () => read(picker.files[0]) });
      const pasted = textarea({ rows: 3, placeholder: "One per line" });
      const read = async (file) => {
        if (!file) return;
        if (file.size > 1.8 * 1048576) { toast("That file is too large. Export fewer references at a time.", true); return; }
        content = await file.text(); title.textContent = file.name; detail.textContent = megabytes(file.size);
      };
      const drop = h("button", { class: "drop", type: "button", onclick: () => picker.click() }, glyph("library"), title, detail);
      for (const name of ["dragover", "dragleave", "drop"]) drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.toggle("over", name === "dragover"); if (name === "drop") void read(event.dataTransfer.files[0]); });
      return form([picker, h("div", { class: "field" }, drop), field("Or paste DOIs", pasted, "Up to 500 references at a time. Add PDFs later and they match up by themselves.")], "Import references", async () => {
        const references = content || pasted.value.trim();
        if (!references) throw new Error("Choose a file or paste some DOIs first.");
        const { added, skipped, unreadable } = await api.post("/research/documents/import", { references });
        close();
        toast([`${plural(added, "reference")} added`, skipped && `${skipped} already here`, unreadable && `${unreadable} not recognised`].filter(Boolean).join(", ") + ".");
        go("#/library");
      });
    };

    const note = () => {
      const title = input({ maxlength: 240, placeholder: current().hints.note });
      if (versionOf) title.value = versionOf.title;
      const content = textarea({ rows: 8, placeholder: "Write or paste text" });
      const type = h("select", { class: "input" }, Object.entries(TYPES).filter(([key]) => key !== "other").map(([key, label]) => h("option", { value: key, selected: key === "lab_note" }, label)));
      const kept = versionOf ? null : draft("note", { title, content, type });
      return form([kept?.node, versionOf ? null : field("Title", title), versionOf ? null : field("Kind", type), field("Text", content)], versionOf ? "Add version" : "Save note", async () => {
        const { source } = await api.post("/research/documents/text", { title: title.value, content: content.value, documentType: type.value, ...(versionOf ? { documentId: versionOf.id } : {}) });
        kept?.done(); done(source);
      });
    };

    const views = { link, pdf, library, note };
    const show = (kind) => holder.replaceChildren(views[kind]());
    const first = versionOf ? "pdf" : start;
    show(first);
    return [versionOf && h("p", { class: "sheet-lead" }, versionOf.versions?.[0]?.isReference ? "You have the citation and abstract. Add the PDF to search and quote the whole paper." : `The current version of “${versionOf.title}” stays readable. Findings that rely on changed passages will be flagged.`),
      h("div", { style: { marginBottom: "20px" } }, segments("Source type", versionOf ? [["pdf", "PDF"], ["note", "Text"]] : [["link", "Link"], ["pdf", "PDFs"], ["library", "Import"], ["note", "Note"]], first, show)), holder];
  });
}

export async function library() {
  const { documents, storage } = await api.get("/research/documents");
  const list = h("div");
  let kind = "all"; let query = "";
  const PAGE = 100; let limit = PAGE;
  const flagged = documents.filter((item) => item.flag === "retracted" || item.flag === "concern").length;
  const matches = (item) => kind === "all" || (kind === "flagged" ? ["retracted", "concern"].includes(item.flag) : (kind === "paper") === (item.documentType === "paper"));
  const draw = () => {
    const shown = documents.filter((item) => matches(item) && `${item.title} ${item.authors.join(" ")} ${item.year ?? ""}`.toLowerCase().includes(query));
    list.replaceChildren(shown.length ? card(shown.slice(0, limit).map((item) => row({
      href: `#/library/${item.id}`, lead: ["retracted", "concern"].includes(item.flag) ? glyph(FLAGS[item.flag][1], FLAGS[item.flag][0]) : glyph(item.documentType === "paper" ? "file" : "note"), title: item.title,
      sub: [["retracted", "concern"].includes(item.flag) && FLAGS[item.flag][2], byline(item) || TYPES[item.documentType], item.isReference ? "no PDF yet" : item.pageCount && plural(item.pageCount, "page"), item.version > 1 && !item.doi && `version ${item.version}`, item.usedInFindings && `used in ${plural(item.usedInFindings, "finding")}`, !item.authors.length && when(item.updatedAt)].filter(Boolean).join(" · ")
    }))) : h("p", { class: "subtitle" }, "Nothing matches."));
    if (shown.length > limit) list.append(h("div", { style: { marginTop: "14px" } }, button(`Show ${Math.min(PAGE, shown.length - limit)} more`, () => { limit += PAGE; draw(); }, "plain wide")));
  };
  draw();
  const used = storage.usedBytes / storage.limitBytes;
  return {
    title: "Library", action: canWrite() && { label: "Add to your library", icon: "plus", run: () => addSourceSheet() },
    node: documents.length ? [
      h("div", { class: "searchbox" }, icon("search"), h("input", { type: "search", placeholder: "Title, author or year", "aria-label": "Filter sources", oninput: (event) => { query = event.target.value.trim().toLowerCase(); limit = PAGE; draw(); } })),
      filters([["all", "All"], ["paper", "Papers"], ["note", "Notes"], ...(flagged ? [["flagged", `Flagged (${flagged})`]] : [])], "all", (value) => { kind = value; limit = PAGE; draw(); }),
      list,
      h("div", { class: "group-note", style: { marginTop: "14px" } }, `${megabytes(storage.usedBytes)} of ${megabytes(storage.limitBytes)} used`, h("div", { class: "meter" }, h("i", { style: { width: `${Math.max(1, used * 100)}%` } })))
    ] : empty(h("div", { class: "still" }, scene("gather")), "Start your library", "Paste a DOI, bring your references over from Zotero, or drop in PDFs. Papers are checked for retractions every week.", canWrite() && h("div", { class: "actions centred" }, button("Add a paper", () => addSourceSheet()), button("Import references", () => addSourceSheet(null, "library"), "soft")))
  };
}

/** What the journal or registry has said about this paper, worst first in tone. */
function standing(doc) {
  if (!doc.flag) return null;
  const [tone, name] = FLAGS[doc.flag];
  const latest = doc.notices.find((item) => item.severity === doc.flag) ?? doc.notices[0];
  const serious = doc.flag === "retracted" || doc.flag === "concern";
  const title = doc.flag === "retracted" ? "This paper has been retracted" : doc.flag === "concern" ? "The journal has raised concerns about this paper" : /^Version/.test(latest?.label) ? "A newer version has been posted" : "This paper has been corrected";
  const date = latest?.publishedOn && new Date(`${latest.publishedOn}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  return notice(tone, name, title, [date && `${latest.label}, ${date}. `, latest?.doi && h("a", { href: `https://doi.org/${latest.doi}`, target: "_blank", rel: "noopener" }, "Read the notice"), serious && doc.findings.length > 0 && h("div", {}, `${plural(doc.findings.length, "finding")} of yours ${doc.findings.length === 1 ? "relies" : "rely"} on it.`)],
    serious && canWrite() && !doc.flagAcknowledgedAt && h("div", { style: { marginTop: "10px" } }, button("Keep it, I’ve seen this", (target) => busy(target, async () => { await api.post(`/research/documents/${doc.id}/acknowledge`); toast("It stays marked here, but not on Home"); refresh(); }), "soft compact")));
}

export async function source({ id }, params) {
  const version = params.get("version");
  const doc = await api.get(`/research/documents/${id}${version ? `?version=${encodeURIComponent(version)}` : ""}`);
  const shown = doc.versions.find((item) => item.version === doc.shownVersion);
  const latest = doc.versions[0].version;
  const isPdf = shown.mimeType === "application/pdf";
  const focus = params.get("passage");
  const isPaper = doc.documentType === "paper";

  const passageSheet = (passage) => sheet(isPdf ? `Page ${passage.page}` : "Passage", (close) => [
    h("div", { class: "evidence prose", style: { marginBottom: "18px" } }, isPdf ? reflow(passage.text) : passage.text),
    ["retracted", "concern"].includes(doc.flag) && h("div", { style: { marginBottom: "14px" } }, flagBadge(doc.flag)),
    canWrite() && button("Use as evidence", () => { close(); setTimeout(() => newFindingSheet({ sourceKind: "paper", evidence: [{ sourceId: passage.id, title: doc.title, quote: passage.text }] }), 280); }, "wide")
  ]);
  const doiSheet = () => sheet(doc.doi ? "Change DOI" : "Add its DOI", (close) => {
    const doi = input({ value: doc.doi ?? "", placeholder: "10.1038/s41586-020-2649-2", maxlength: 300, autocapitalize: "off", spellcheck: "false" });
    let asked = null;
    return form([field("DOI or arXiv link", doi, "Fills in the authors and year, and checks the paper for retractions from now on.")], "Save", async () => {
      let result;
      try { result = await api.patch(`/research/documents/${id}`, { doi: doi.value, confirmed: asked === doi.value }); }
      catch (error) {
        if (error.code !== "DOI_MISMATCH") throw error;
        asked = doi.value;
        throw new Error(`${error.message} Check it, or press Save again to use it anyway.`);
      }
      const { flag, registeredTitle } = result;
      close(); toast(`Matched to “${registeredTitle}”.${flagWarning(flag)}`, ["retracted", "concern"].includes(flag)); refresh();
    });
  });

  setTimeout(() => document.querySelector(".passage.focus")?.scrollIntoView({ block: "center", behavior: "smooth" }), 420);
  return {
    title: doc.title, back: "#/library", small: true,
    node: [
      h("p", { class: "subtitle" }, doc.authors.length ? [doc.authors.length > 6 ? `${doc.authors.slice(0, 6).join(", ")} and ${doc.authors.length - 6} more` : doc.authors.join(", "), [doc.venue, doc.year].filter(Boolean).join(", ")].filter(Boolean).join(". ") : [TYPES[doc.documentType], doc.addedBy && `added by ${doc.addedBy}`, when(doc.createdAt)].filter(Boolean).join(", ")),
      standing(doc),
      doc.shownVersion < latest && notice("warn", "alert", `You’re reading version ${doc.shownVersion}`, h("a", { href: `#/library/${id}` }, `Go to the current version (${latest})`)),
      h("div", { class: "actions" },
        shown.isReference ? canWrite() && button("Add the PDF", () => addSourceSheet(doc), "", "upload") : h("a", { class: "button", href: `/api/v1/research/originals/${shown.id}`, target: "_blank", rel: "noopener" }, icon("file"), "Open original"),
        doc.doi && h("a", { class: "button soft", href: `https://doi.org/${doc.doi}`, target: "_blank", rel: "noopener" }, icon("link"), "Publisher"),
        canWrite() && !shown.isReference && button("New version", () => addSourceSheet(doc), "soft"),
        doc.authors.length > 0 && button("Cite", () => copy(`${doc.authors.length > 8 ? `${doc.authors.slice(0, 8).join(", ")} et al` : doc.authors.join(", ")}. (${doc.year ?? "n.d."}). ${doc.title}.${doc.venue ? ` ${doc.venue}.` : ""}${doc.doi ? ` https://doi.org/${doc.doi}` : ""}${doc.flag === "retracted" ? " [Retracted]" : ""}`, "Citation copied"), "soft", "quote")),
      doc.findings.length > 0 && group("Findings that use it", card(doc.findings.map((item) => row({ href: `#/findings/${item.id}`, lead: statusGlyph(item.status), title: item.statement })))),
      doc.versions.length > 1 && group("Versions", card(doc.versions.map((item) => row({ href: `#/library/${id}?version=${item.version}`, title: item.isReference ? "Citation and abstract" : `Version ${item.version}`, sub: item.isReference ? when(item.addedAt) : `${item.fileName}, ${when(item.addedAt)}`, value: item.version === doc.shownVersion ? "Reading" : "" })))),
      group(shown.isReference ? "Citation and abstract" : "Text", card(doc.passages.map((passage, index) => h("button", { class: `passage${passage.id === focus ? " focus" : ""}`, type: "button", onclick: () => passageSheet(passage) },
        isPdf && passage.page !== doc.passages[index - 1]?.page && h("span", { class: "passage-page" }, `Page ${passage.page}`), isPdf ? reflow(passage.text) : passage.text))),
        canWrite() && h("p", { class: "group-note" }, "Tap a passage to use it as evidence.")),
      group("Details", card(
        isPaper && (canWrite() || doc.doi) && row({ title: "DOI", value: doc.doi ?? "Add", chevron: canWrite(), onclick: canWrite() ? doiSheet : undefined }),
        doc.doi && row({ title: "Checked for retractions", value: doc.checkedAt ? when(doc.checkedAt) : "Soon" }),
        !shown.isReference && [row({ title: "File", value: shown.fileName }), row({ title: "Size", value: megabytes(shown.byteSize) })],
        h("div", { class: "row" }, h("div", { class: "row-body" }, h("div", { class: "row-title" }, "Fingerprint (SHA-256)"), h("div", { class: "hash" }, shown.sha256))),
        canWrite() && row({ title: "Rename", tone: "action", onclick: () => sheet("Rename source", (close) => {
          const title = input({ maxlength: 240, value: doc.title });
          return form([field("Title", title)], "Save", async () => { await api.patch(`/research/documents/${id}`, { title: title.value }); close(); refresh(); });
        }) }),
        canWrite() && row({ title: "Delete source", tone: "danger", onclick: () => confirmSheet(`Delete “${doc.title}”?`,
          doc.findings.length ? `${plural(doc.findings.length, "finding")} will lose evidence from it and be marked for review. The original file and every version are removed for good.` : "The original file and every version are removed for good.",
          "Delete source", async () => { await api.del(`/research/documents/${id}`); toast("Source deleted"); go("#/library"); }) })))
    ]
  };
}
