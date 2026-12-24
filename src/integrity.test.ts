import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { databaseConfigured, pool } from "./db/pool";
import { draftDeclaration, yearsBefore } from "./research/declaration";
import { normaliseOrcid } from "./services/orcid";
import { checkDuePapers } from "./services/paper-watch";
import { refreshPublications } from "./services/publications";
import { comparePapersWithoutDoi, csvRows, headsIn, syncRetractions } from "./services/retraction-list";
import type { CheckedCitation } from "./services/reference-check";
import { tidyUp } from "./services/upkeep";
import { makePdf, Person, startServer } from "./test/client";
import { forgetAnswers, noticed, paper, registry, useFakeRegistry } from "./test/registry";

useFakeRegistry();
let url = ""; let close: () => Promise<void> = async () => undefined;
beforeAll(async () => { ({ url, close } = await startServer()); });
afterAll(async () => { await close(); });
const withDatabase = databaseConfigured ? describe : describe.skip;

interface Outcome { status: number; error?: { code: string; message: string }; items: CheckedCitation[]; meta: any; complete: any; failed: any; by: (n: number) => CheckedCitation }
/** Reads the events a check sends, the way the page does. */
function outcome(status: number, body: unknown): Outcome {
  const events = Buffer.isBuffer(body) ? [...body.toString("utf8").matchAll(/^event: (.*)\ndata: (.*)$/gm)].map(([, event, data]) => ({ event, data: JSON.parse(data!) })) : [];
  const of = (name: string) => events.find((item) => item.event === name)?.data;
  const items = events.filter((item) => item.event === "items").flatMap((item) => item.data as CheckedCitation[]);
  return { status, error: (body as any)?.error, items, meta: of("meta"), complete: of("complete"), failed: of("error"), by: (n) => items.find((item) => item.n === n)! };
}
const upload = (bytes: Buffer | string, name: string) => { const form = new FormData(); form.append("file", new Blob([new Uint8Array(Buffer.from(bytes))]), name); return form; };
const check = async (body: string | FormData, person = new Person(url), path = "/check") => { const reply = await person.post(path, typeof body === "string" ? { references: body } : body); return outcome(reply.status, reply.body); };

/** The smallest Word file that Word itself would open. */
function makeDocx(paragraphs: string[], { extra = "" } = {}): Buffer {
  const name = Buffer.from("word/document.xml");
  const xml = Buffer.from(`<?xml version="1.0"?><w:document><w:body>${paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}${extra}</w:body></w:document>`);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(xml.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(xml.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + xml.length, 16);
  return Buffer.concat([local, name, xml, central, name, end]);
}

withDatabase("checking a reference list", () => {
  const four = () => {
    registry.works.set("10.1000/bad", paper("RETRACTED: Dropout in Small Language Models", { "updated-by": [noticed("retraction")] }));
    registry.works.set("10.1000/worry", paper("Sleep and Memory in Adolescents", { "updated-by": [noticed("expression_of_concern")] }));
    registry.works.set("10.1000/fixed", paper("Weight Decay Revisited Once More", { "updated-by": [noticed("correction")] }));
    registry.works.set("10.1000/fine", paper("Sparse Attention Patterns in Practice"));
  };

  it("sorts papers by what is on record, without an account and without keeping the list", async () => {
    four();
    const result = await check("10.1000/bad\n10.1000/worry\n10.1000/fixed\n10.1000/fine\n10.1000/typo");
    expect(result.status).toBe(200);
    expect(result.meta).toEqual({ total: 5, found: 5, own: null, recognised: true, list: null });
    expect([1, 2, 3, 4, 5].map((n) => result.by(n).verdict)).toEqual(["retracted", "concern", "corrected", "clear", "unknown"]);
    expect(result.by(1)).toMatchObject({ title: "Dropout in Small Language Models", doi: "10.1000/bad", matchedBy: "doi", notices: [{ severity: "retracted", doi: "10.1000/retraction", publishedOn: "2025-06-01" }] });
    expect(result.complete.counts).toEqual({ retracted: 1, concern: 1, corrected: 1, clear: 1, unknown: 1 });
    const kept = await pool!.query("SELECT doi, flag, work FROM registry_works ORDER BY doi");
    expect(kept.rows.map((row) => [row.doi, row.flag])).toEqual([["10.1000/bad", "retracted"], ["10.1000/fine", null], ["10.1000/fixed", "corrected"], ["10.1000/typo", null], ["10.1000/worry", "concern"]]);
    expect(kept.rows[3].work).toBeNull();
    expect(JSON.stringify(kept.rows)).not.toContain("abstract");
  });

  it("asks about a long list in a few requests, and not again soon after", async () => {
    const list = Array.from({ length: 90 }, (_, i) => `10.1000/long.${i}`);
    list.forEach((doi, i) => registry.works.set(doi, paper(`Paper number ${i} of the long list`)));
    expect((await check(list.join("\n"))).complete.counts).toEqual({ clear: 90 });
    expect(registry.lists).toHaveLength(3);
    expect((await check(list.join("\n"))).complete.counts).toEqual({ clear: 90 });
    expect(registry.lists).toHaveLength(3);
  });

  it("never calls a paper fine when the registry didn't answer", async () => {
    four(); registry.down = true;
    const result = await check("10.1000/bad\n10.1000/fine\nRao A, Okafor B. Sparse attention patterns in practice. J Small Results 2021.");
    expect(result.complete.counts).toEqual({ unavailable: 3 });
    registry.down = false;
    expect((await check("10.1000/bad\n10.1000/fine")).complete.counts).toEqual({ retracted: 1, clear: 1 });
  });

  it("finds a retracted paper that was cited without a DOI, but only if it is surely the same one", async () => {
    four();
    const list = [
      "1. Rao A, Okafor B. Dropout in small language models. J Small Results. 2021;4:1-9.", "2. Mbeki D. Dropout in small language models. Other Journal. 2021;4:1-9.",
      "3. Lindqvist C. A book that no registry knows about. Oslo: Fjord Press; 2003.", "4. Rao A. Sleep and memory in adolescents (retracted article). J Small Results. 2021."
    ].join("\n");
    const result = await check(list);
    expect([1, 2, 3, 4].map((n) => result.by(n).verdict)).toEqual(["retracted", "unmatched", "unmatched", "concern"]);
    expect(result.by(1)).toMatchObject({ matchedBy: "title", doi: "10.1000/bad", label: "1", admitted: false });
    expect(result.by(4).admitted).toBe(true);
    const searches = registry.searched.length;
    await check(list);
    expect(registry.searched).toHaveLength(searches);
    // Only a digest of the reference is kept.
    expect(JSON.stringify((await pool!.query("SELECT * FROM registry_matches")).rows)).not.toContain("Lindqvist");
  });

  it("tries the title when the DOI has a typing mistake", async () => {
    four();
    const result = await check("[1] Rao A. Dropout in small language models. 2021. doi:10.1000/bda\n[2] Rao A. Sparse attention patterns in practice. 2021. doi:10.1000/fine");
    expect(result.by(1)).toMatchObject({ verdict: "retracted", matchedBy: "title", doi: "10.1000/bad" });
  });

  it("stops searching at a limit and says so", async () => {
    const list = Array.from({ length: 45 }, (_, i) => `${i + 1}. Rao A. An unregistered report about subject number ${i}. Oslo: Fjord Press; 2003.`).join("\n");
    const result = await check(list);
    expect(result.complete.counts).toEqual({ unmatched: 40, unsearched: 5 });
  });

  it("gives up quickly when only the search is down", async () => {
    four(); registry.searchDown = true;
    const list = Array.from({ length: 12 }, (_, i) => `${i + 1}. Rao A. An unregistered report about subject number ${i}. 2003.`).join("\n");
    expect((await check(`${list}\n13. Rao A. Sparse attention. 2021. doi:10.1000/fine`)).complete.counts).toEqual({ clear: 1, unavailable: 12 });
    expect(registry.searched).toHaveLength(3);
  });

  it("clears a paper that was reinstated, and trusts a publisher who only changed the title", async () => {
    registry.works.set("10.1000/back", paper("Back Again After Review", { "updated-by": [noticed("retraction", [2022, 1, 1]), noticed("reinstatement", [2023, 1, 1])] }));
    registry.works.set("10.1000/quiet", paper("RETRACTED ARTICLE: Quietly Withdrawn Results"));
    registry.works.set("10.1000/wiley", paper("[Retracted] Results in Brackets"));
    registry.works.set("10.1000/about", paper("Retracted: A Notice About Another Paper"));
    const result = await check("10.1000/back 10.1000/quiet 10.1000/wiley 10.1000/about");
    expect([1, 2, 3, 4].map((n) => result.by(n).verdict)).toEqual(["clear", "retracted", "retracted", "clear"]);
    expect(result.by(2)).toMatchObject({ title: "Quietly Withdrawn Results", notices: [{ publishedOn: null }] });
  });

  it("prefers the date and notice that Retraction Watch checked by hand", async () => {
    registry.works.set("10.1000/both", paper("Two Accounts of One Retraction", { "updated-by": [
      { ...noticed("retraction", [2020, 5, 22], "10.1000/wrong"), source: "publisher" }, { ...noticed("retraction", [2020, 6, 5], "10.1000/right"), source: "retraction-watch" },
      { ...noticed("erratum", [2020, 5, 30], "10.1000/erratum"), source: "publisher" }, { ...noticed("correction", [2020, 5, 30], "10.1000/erratum"), source: "retraction-watch" }
    ] }));
    expect((await check("10.1000/both")).by(1).notices.map((item) => [item.severity, item.doi, item.publishedOn])).toEqual([["retracted", "10.1000/right", "2020-06-05"], ["corrected", "10.1000/erratum", "2020-05-30"]]);
  });

  it("asks DataCite about preprints, and handles unusual DOIs", async () => {
    registry.preprints.set("10.48550/arxiv.1706.03762", { titles: [{ title: "Attention" }], creators: [], publicationYear: 2017 });
    registry.works.set("10.1000/a,b", paper("A DOI With a Comma In It")); registry.works.set("10.1002/(sici)1097<764::aid>3.0.co;2-b", paper("An Old Wiley DOI"));
    const result = await check("arXiv:1706.03762\n10.1000/plain");
    expect(result.by(1)).toMatchObject({ verdict: "clear", title: "Attention" });
    expect((await check("@article{a, title={A DOI With a Comma In It}, year={2021}, doi={10.1000/a,b}}")).by(1).verdict).toBe("clear");
    expect(registry.lists.flat()).not.toContain("10.1000/a");
  });

  it("reads PDF and Word manuscripts", async () => {
    four();
    const pdf = await check(upload(makePdf(["References", "[1] Rao A. Dropout in small language models. 2021. doi:10.1000/bad", "[2] Rao A. Sparse attention patterns in practice. 2021. doi:10.1000/fine"]), "thesis.pdf"));
    expect(pdf.complete.counts).toMatchObject({ retracted: 1 });
    const docx = await check(upload(makeDocx(["Methods", "We did things.", "References", "Rao A. Dropout in small language models &amp; more. 2021. https://doi.org/10.1000/bad", "Rao A. Sparse attention patterns in practice. 2021. https://doi.org/10.1000/fine"], { extra: "<w:r><w:instrText>10.1000/hidden</w:instrText></w:r>" }), "paper.docx"));
    expect(docx.complete.counts).toEqual({ retracted: 1, clear: 1 });
    expect(docx.by(1).text).toContain("models & more");
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("10.1000/bad\r\n10.1000/fine", "utf16le")]);
    expect((await check(upload(utf16, "dois.txt"))).complete.counts).toEqual({ retracted: 1, clear: 1 });
  });

  it("explains files and text it cannot use", async () => {
    const refused = async (body: string | FormData) => { const { status, error } = await check(body); return [status, error?.code]; };
    expect(await refused("nothing here")).toEqual([422, "NO_REFERENCES"]);
    expect(await refused("")).toEqual([422, "NO_REFERENCES"]);
    expect(await refused(upload("", "empty.bib"))).toEqual([422, "EMPTY_FILE"]);
    expect(await refused(upload("%PDF-1.4 broken", "broken.pdf"))).toEqual([422, "PDF_UNREADABLE"]);
    expect(await refused(upload(Buffer.from([0x50, 0x4b, 3, 4, 1, 2, 3, 4]), "broken.docx"))).toEqual([422, "DOCX_UNREADABLE"]);
    expect(await refused(upload(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "old.doc"))).toEqual([422, "OLD_WORD_FILE"]);
    expect(await refused(upload(Buffer.alloc(500, 1), "photo.jpg"))).toEqual([422, "UNKNOWN_FILE"]);
    expect(await refused(upload(Buffer.alloc(26 * 1024 * 1024, 32), "huge.txt"))).toEqual([413, "FILE_TOO_LARGE"]);
    expect((await new Person(url).post("/check", { references: 7 })).body.error.code).toBe("VALIDATION_ERROR");
    expect((await new Person(url).send("POST", "/api/v1/check", { references: "10.1000/bad" }, { Origin: "https://elsewhere.example" })).status).toBe(403);
  });

  it("stops working when the person leaves, and lets the next one in", async () => {
    registry.slowMs = 150;
    const list = Array.from({ length: 400 }, (_, i) => `10.1000/slow.${i}`).join("\n");
    await Promise.all(Array.from({ length: 20 }, async () => {
      const leave = new AbortController();
      const reply = await fetch(`${url}/api/v1/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ references: list }), signal: leave.signal });
      expect(reply.status).toBe(200);
      const refused = (await fetch(`${url}/api/v1/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ references: "nothing" }) })).status;
      expect([422, 503]).toContain(refused);
      leave.abort();
    }));
    registry.slowMs = 0; registry.works.set("10.1000/fine", paper("Sparse Attention Patterns in Practice"));
    await vi.waitFor(async () => expect((await check("10.1000/fine")).complete?.counts).toEqual({ clear: 1 }), { timeout: 5_000 });
  });

  it("shows which findings rest on a retracted paper, in the right workspace only", async () => {
    four();
    const [asha, other] = await Promise.all([new Person(url, "Asha").signUp(), new Person(url, "Other").signUp()]);
    registry.works.set("10.1000/bad", paper("Dropout in Small Language Models", { abstract: "<p>Dropout of 0.5 reduced validation loss on a small corpus of texts.</p>" }));
    const { documentId } = (await asha.post("/research/documents/doi", { doi: "10.1000/bad" })).body.source;
    const passage = (await asha.get(`/research/documents/${documentId}`)).body.passages[0];
    const finding = await asha.make("/findings", { statement: "Dropout helps small models.", status: "supported", evidence: [{ sourceId: passage.id, role: "supports" }] }, "finding");
    const ask = async (person: Person) => (await person.post("/research/documents/resting-on", { dois: ["10.1000/BAD", "10.1000/fine"] })).body.papers;
    expect(await ask(asha)).toEqual([{ doi: "10.1000/bad", sourceId: documentId, findings: [{ id: finding, statement: "Dropout helps small models." }] }]);
    expect(await ask(other)).toEqual([]);
    expect((await check("10.1000/fine", asha, "/check/member")).complete.counts).toEqual({ clear: 1 });
    expect((await check("10.1000/fine", new Person(url), "/check/member")).status).toBe(401);
    expect((await new Person(url).post("/research/documents/resting-on", { dois: ["10.1000/bad"] })).status).toBe(401);
  });
});

const HEADER = "Record ID,Title,Subject,Institution,Journal,Publisher,Country,Author,URLS,ArticleType,RetractionDate,RetractionDOI,RetractionPubMedID,OriginalPaperDate,OriginalPaperDOI,OriginalPaperPubMedID,RetractionNature,Reason,Paywalled,Notes,";
const line = (id: number, title: string, { author = "Asha Rao;Ben Okafor", year = 2021, doi = "unavailable", nature = "Retraction", on = "6/5/2025 0:00", notice = "10.1000/N" + id } = {}) =>
  `${id},"${title.replace(/"/g, '""')}",(X);,"Institute, City",Journal of Small Results,P,India,${author},,Research Article;,${on},${notice},0,1/2/${year} 0:00,${doi},0,${nature},"A; B
C",No,"says ""no""",`;

withDatabase("the open list of retractions", () => {
  const list = (...lines: string[]) => { registry.list = [HEADER, ...lines].join("\r\n") + "\r\n"; };
  const later = () => pool!.query("UPDATE data_syncs SET next_at = now() - interval '1 minute'");

  it("answers for references without a DOI, at once and without searching", async () => {
    list(line(1, "Dropout in Small Language Models"), line(2, "Sleep and Memory in Adolescents", { doi: "10.1000/WORRY", nature: "Expression of concern" }), line(3, "Sleep and Memory in Adolescents", { doi: "10.1000/worry", nature: "Retraction", on: "7/1/2025 0:00" }),
      line(4, "Back Again After a Long Review", { on: "1/1/2020 0:00" }), line(5, "Back Again After a Long Review", { nature: "Reinstatement", on: "1/1/2022 0:00" }), line(6, "Editorial"));
    expect(await syncRetractions()).toBe(6);
    const result = await check(["1. Rao A, Okafor B. Dropout in small lan-", "guage models. J Small Results. 2021;4:1-9.", "2. Rao A. Sleep and memory in adolescents. 2021.", "3. Rao A. Back again after a long review. 2021.", "4. Lindqvist C. A book that no registry knows about. Oslo: Fjord Press; 2003.", "5. Mbeki D. Dropout in small language models. 2021.", "6. Rao A. Editorial. J Small Results, volume four. 2021."].join("\n"));
    expect([1, 2, 3, 4, 5, 6].map((n) => result.by(n).verdict)).toEqual(["retracted", "retracted", "clear", "compared", "compared", "compared"]);
    expect(result.by(1)).toMatchObject({ doi: null, matchedBy: "title", notices: [{ label: "Retraction", doi: "10.1000/n1", publishedOn: "2025-06-05" }] });
    expect(result.by(2)).toMatchObject({ doi: "10.1000/worry" }); expect(result.by(2).notices).toHaveLength(2);
    expect(result.meta.list.records).toBe(6);
    expect(registry.searched).toEqual([]);
  });

  it("survives text that only looks like DOIs, and characters a database can't hold", async () => {
    list(line(1, "Dropout in Small Language Models")); await syncRetractions();
    expect((await check(`${"10.1000/".repeat(5_000)}\n10.1000/${"a".repeat(290)}\n10.1000/known`)).complete).toBeTruthy();
    const odd = await check("[1] Rao A, Okafor B.\u0000 Dropout in small language models. \ud800 J Small Results. 2021.\n[2] 10.1000/a\u0000b\ud800");
    expect(odd.complete).toBeTruthy(); expect(odd.by(1).verdict).toBe("retracted");
  });

  it("still searches for references that print no title", async () => {
    list(line(1, "Dropout in Small Language Models")); await syncRetractions();
    registry.works.set("10.1000/kerr", paper("Kerr", { volume: "11", page: "237-238", issued: { "date-parts": [[1963]] }, author: [{ given: "Roy P.", family: "Kerr" }] }));
    const result = await check("[1] R. P. Kerr, Phys. Rev. Lett. 11, 237 (1963).\n[2] R. P. Kerr, Phys. Rev. Lett. 12, 999 (1963), and others.");
    expect(registry.searched).toHaveLength(2);
    expect([result.by(1).verdict, result.by(2).verdict]).toEqual(["clear", "unmatched"]);
  });

  it("still gives bad news when the registry is down, but never good news", async () => {
    list(line(1, "Dropout in Small Language Models", { doi: "10.1000/bad" })); await syncRetractions(); registry.down = true;
    expect((await check("10.1000/bad 10.1000/fine")).complete.counts).toEqual({ retracted: 1, unavailable: 1 });
  });

  it("fetches again only when due and changed, and follows corrections to the list", async () => {
    list(line(1, "Dropout in Small Language Models"), ...Array.from({ length: 20 }, (_, i) => line(100 + i, `Filler paper number ${i} with a title`)));
    expect(await syncRetractions()).toBe(21); expect(await syncRetractions()).toBeNull();
    await later(); expect(await syncRetractions()).toBe(21);
    expect(registry.listAsked).toEqual([null, '"1"']);
    list(line(2, "Another Paper Altogether Here"), ...Array.from({ length: 20 }, (_, i) => line(100 + i, `Filler paper number ${i} with a title`))); registry.listVersion = '"2"';
    await later(); expect(await syncRetractions()).toBe(21);
    expect((await pool!.query("SELECT id::int FROM retraction_records WHERE id < 100")).rows).toEqual([{ id: 2 }]);
  });

  it("keeps what it has when the file is cut short, changed or unreachable", async () => {
    list(...Array.from({ length: 20 }, (_, i) => line(i + 1, `Filler paper number ${i} with a title`))); await syncRetractions();
    const broken = async (text: string) => { registry.list = text; registry.listVersion += "x"; await later(); await expect(syncRetractions()).rejects.toThrow(); expect((await pool!.query("SELECT count(*)::int AS n FROM retraction_records")).rows[0].n).toBe(20); };
    await broken([HEADER, line(1, "Filler paper number 0 with a title")].join("\n")); await broken("<html>Sign in</html>\n<p>"); await broken(HEADER.replace("RetractionNature", "Nature")); await broken("");
    registry.down = true; await later(); await expect(syncRetractions()).rejects.toThrow();
    expect((await pool!.query("SELECT next_at > now() + interval '2 hours' AS waits FROM data_syncs")).rows[0].waits).toBe(true);
  });

  it("watches library papers that have no DOI", async () => {
    const person = await new Person(url, "Asha").signUp();
    await person.post("/research/documents/import", { references: "TY  - JOUR\nTI  - Dropout in Small Language Models\nAU  - Rao, Asha\nPY  - 2021\nER  - \nTY  - JOUR\nTI  - A Fine Paper About Something\nAU  - Rao, Asha\nPY  - 2021\nER  - " });
    await checkDuePapers();
    list(line(1, "Dropout in Small Language Models")); await syncRetractions(); await comparePapersWithoutDoi();
    const { documents } = (await person.get("/research/documents")).body;
    expect(Object.fromEntries(documents.map((item: any) => [item.title, item.flag]))).toEqual({ "Dropout in Small Language Models": "retracted", "A Fine Paper About Something": null });
    expect((await person.get("/research/overview")).body.attention.papers).toHaveLength(1);
  });
});

describe("reading the list", () => {
  const rows = async (...chunks: string[]) => { const all: string[][] = []; for await (const row of csvRows((async function* () { yield* chunks; })())) all.push(row); return all; };
  it("handles quotes, commas and line breaks, wherever the pieces are cut", async () => {
    const text = 'a,"b, c","d ""e""\nf",\r\n"","""q""",z\nlast,1,';
    const whole = [["a", "b, c", 'd "e"\nf', ""], ["", '"q"', "z"], ["last", "1", ""]];
    expect(await rows(text)).toEqual(whole);
    expect(await rows(...text)).toEqual(whole);
  });
  it("starts looking at every word", () => {
    expect(headsIn("Rao A. Dropout in small-language models")).toEqual(["raoadropoutinsma", "adropoutinsmalll", "dropoutinsmallla", "insmalllanguagem", "smalllanguagemod", "languagemodels"].filter((head) => head.length === 16));
    expect(headsIn("Éclair")).toEqual([]);
  });
});

withDatabase("a person's own papers", () => {
  const ORCID = "0000-0002-1825-0097";
  const own = (title: string, doi: string | null, year = 2021) => ({
    "external-ids": { "external-id": doi ? [{ "external-id-type": "doi", "external-id-relationship": "self", "external-id-value": doi, "external-id-normalized": { value: doi } }] : [] },
    "work-summary": [{ title: { title: { value: title } }, "publication-date": { year: { value: String(year) } }, "journal-title": { value: "Journal of Small Results" } }]
  });
  const settled = async (person: Person) => vi.waitFor(async () => { const { body } = await person.get("/publications"); expect(body.checking).toBe(false); expect(body.publications.some((item: any) => item.state === "pending")).toBe(false); return body; }, { timeout: 5_000 });

  it("reads a public ORCID record, checks every paper and drafts a declaration", async () => {
    registry.people.set(ORCID, { name: ["Asha", "Rao"], works: [own("Dropout in small language models", "10.1000/bad"), own("Sparse attention patterns in practice", null), own("A report that no registry knows", null, 2012), own("Old trouble in the archive", "10.1000/old", 2009)] });
    registry.works.set("10.1000/bad", paper("Dropout in Small Language Models", { "updated-by": [noticed("retraction", [2025, 6, 1])] }));
    registry.works.set("10.1000/found", paper("Sparse Attention Patterns in Practice"));
    registry.works.set("10.1000/old", paper("Old trouble in the archive", { "updated-by": [noticed("retraction", [2011, 2, 3])] }));
    const person = await new Person(url, "Asha Rao").signUp();
    const added = await person.post("/publications/orcid", { orcid: `https://orcid.org/${ORCID}` });
    expect(added.body).toMatchObject({ added: 4, found: 4, name: "Asha Rao", orcid: ORCID });
    const list = await settled(person);
    const states = Object.fromEntries(list.publications.map((item: any) => [item.title, item.state]));
    expect(states).toEqual({ "Dropout in small language models": "retracted", "Sparse attention patterns in practice": "clear", "A report that no registry knows": "unmatched", "Old trouble in the archive": "retracted" });

    // It is brought to their attention once, and only theirs.
    expect((await person.get("/research/overview")).body.attention.ownPapers).toHaveLength(2);
    await person.post("/publications/seen");
    expect((await person.get("/research/overview")).body.attention.ownPapers).toEqual([]);

    const bad = list.publications.find((item: any) => item.doi === "10.1000/bad");
    await person.patch(`/publications/${bad.id}`, { reason: "A sample was mislabelled. We asked for the retraction ourselves." });
    const { body } = await person.get("/publications/declaration");
    expect(body).toMatchObject({ retracted: 1, older: 1, undated: 0, pending: 0, unchecked: [{ title: "A report that no registry knows" }] });
    expect(body.text).toContain("Name: Asha Rao"); expect(body.text).toContain("Retracted on: 1 June 2025");
    expect(body.text).toContain("Reason: A sample was mislabelled."); expect(body.text).toContain("Basis: 3 of my publications"); expect(body.text).not.toContain("Old trouble");

    expect((await person.get("/publications/declaration?today=1999-01-01")).body.error.code).toBe("VALIDATION_ERROR");
    expect((await person.get("/publications/declaration?today=nonsense")).body.error.code).toBe("VALIDATION_ERROR");

    // Reading the record again adds nothing twice, not even the paper that was identified by title.
    expect((await person.post("/publications/orcid", { orcid: ORCID })).body.added).toBe(0);
  });

  it("notices a retraction and a new paper by itself, a week later", async () => {
    registry.people.set(ORCID, { works: [own("Dropout in small language models", "10.1000/bad")] });
    registry.works.set("10.1000/bad", paper("Dropout in Small Language Models"));
    const person = await new Person(url, "Asha Rao").signUp();
    await person.post("/publications/orcid", { orcid: ORCID }); await settled(person);
    registry.people.get(ORCID)!.works.push(own("A newer paper of mine altogether", "10.1000/new", 2026));
    registry.works.set("10.1000/new", paper("A Newer Paper of Mine Altogether"));
    registry.works.set("10.1000/bad", paper("RETRACTED: Dropout in Small Language Models", { "updated-by": [noticed("retraction")] }));
    await refreshPublications();
    expect((await person.get("/publications")).body.publications).toHaveLength(1);
    await forgetAnswers(); await pool!.query("UPDATE users SET orcid_synced_at = now() - interval '8 days' WHERE id = $1", [person.id]);
    await refreshPublications();
    const { publications } = (await person.get("/publications")).body;
    expect(publications.map((item: any) => [item.doi, item.state, item.isNew])).toEqual([["10.1000/new", "clear", false], ["10.1000/bad", "retracted", true]]);
  });

  it("takes pasted DOIs, names them, and forgets everything on request", async () => {
    registry.works.set("10.1000/fine", paper("Sparse Attention Patterns in Practice"));
    const person = await new Person(url, "Ben Okafor").signUp();
    expect((await person.post("/publications", { references: "10.1000/fine\n10.1000/typo" })).body).toMatchObject({ added: 2 });
    const { publications } = await settled(person);
    expect(publications.map((item: any) => [item.title, item.state]).sort()).toEqual([["10.1000/typo", "unknown"], ["Sparse Attention Patterns in Practice", "clear"]]);
    expect((await person.delete(`/publications/${publications[0].id}`)).status).toBe(200);
    expect((await person.delete("/publications")).status).toBe(200);
    expect((await person.get("/publications")).body).toMatchObject({ publications: [], orcid: null });
    expect((await person.get("/publications/declaration")).body.error.code).toBe("NO_PUBLICATIONS");
  });

  it("doesn't claim a stranger's paper that has the same title", async () => {
    registry.works.set("10.1000/theirs", paper("Common Title of Many Reports", { "updated-by": [noticed("retraction")] }));
    const person = await new Person(url, "Dina Mbeki").signUp();
    await person.post("/publications", { references: "@misc{a, title={Common Title of Many Reports}, year={2021}}" });
    expect((await settled(person)).publications).toMatchObject([{ state: "unmatched", doi: null }]);
  });

  it("is private: nobody else can read, change or delete it", async () => {
    registry.works.set("10.1000/fine", paper("Sparse Attention Patterns in Practice"));
    const [person, other] = await Promise.all([new Person(url, "Asha").signUp(), new Person(url, "Other").signUp()]);
    await person.post("/publications", { references: "10.1000/fine" });
    const { publications: [item] } = await settled(person);
    expect((await other.get("/publications")).body.publications).toEqual([]);
    expect((await other.patch(`/publications/${item.id}`, { reason: "x" })).status).toBe(404);
    expect((await other.delete(`/publications/${item.id}`)).status).toBe(404);
    expect((await new Person(url).get("/publications")).status).toBe(401);
    await person.post("/auth/account/delete", { currentPassword: person.password });
    expect((await pool!.query("SELECT 1 FROM publications WHERE user_id = $1", [person.id])).rowCount).toBe(0);
  });

  it("explains a wrong, unknown or unreachable ORCID iD", async () => {
    const person = await new Person(url).signUp();
    const code = async (orcid: string) => (await person.post("/publications/orcid", { orcid })).body.error.code;
    expect(await code("0000-0002-1825-0098")).toBe("INVALID_ORCID");
    expect(await code("https://evil.example/0000-0002-1825-0097")).toBe("INVALID_ORCID");
    expect(await code(ORCID)).toBe("ORCID_NOT_FOUND");
    registry.down = true;
    expect(await code(ORCID)).toBe("ORCID_UNAVAILABLE");
  });

  it("survives the same request arriving several times at once", async () => {
    registry.people.set(ORCID, { works: Array.from({ length: 30 }, (_, i) => own(`One of many papers, number ${i}`, `10.1000/many.${i}`)) });
    const person = await new Person(url).signUp();
    const replies = await Promise.all(Array.from({ length: 4 }, () => person.post("/publications/orcid", { orcid: ORCID })));
    expect(replies.map((reply) => reply.status)).toEqual([201, 201, 201, 201]);
    expect((await person.get("/publications")).body.publications).toHaveLength(30);
  });

  it("tidies away old answers, but keeps those somebody watches", async () => {
    const person = await new Person(url).signUp();
    registry.works.set("10.1000/watched", paper("A Watched Paper With a Long Title"));
    await person.post("/publications", { references: "10.1000/watched" }); await settled(person);
    await pool!.query("INSERT INTO registry_works (doi) VALUES ('10.1000/nobody')");
    await pool!.query("UPDATE registry_works SET checked_at = now() - interval '60 days'");
    await tidyUp();
    const left = (await pool!.query("SELECT doi FROM registry_works")).rows.map((row) => row.doi);
    expect(left).toContain("10.1000/watched"); expect(left).not.toContain("10.1000/nobody");
  });
});

describe("the declaration text", () => {
  const base = { name: "Asha Rao", known: 12, unknown: 0, today: "2026-12-25" };
  const retracted = (publishedOn: string | null) => ({ title: "Dropout", authors: ["A. Rao"], year: 2021, venue: null, doi: "10.1000/bad", reason: null, notices: [{ severity: "retracted", label: "Retraction", doi: "10.1000/n", publishedOn }] });

  it("counts five years to the day", () => {
    expect(yearsBefore("2028-02-29", 5)).toBe("2023-02-28");
    expect(draftDeclaration({ ...base, papers: [retracted("2021-12-25")] })).toMatchObject({ retracted: 1, older: 0 });
    expect(draftDeclaration({ ...base, papers: [retracted("2021-12-24")] })).toMatchObject({ retracted: 0, older: 1 });
  });
  it("leaves gaps for what only the author knows, and never hides an undated notice", () => {
    const draft = draftDeclaration({ ...base, unknown: 1, papers: [retracted(null)] });
    expect(draft).toMatchObject({ retracted: 1, undated: 1 });
    expect(draft.text).toContain("[date not on record"); expect(draft.text).toContain("Reason: [please write"); expect(draft.text).toContain("1 without a registered DOI could not be looked up and was checked by me");
  });
  it("says so when there is nothing to declare", () => {
    expect(draftDeclaration({ ...base, papers: [] }).text).toContain("none of my publications was retracted");
  });
  it("checks an ORCID iD's own checksum", () => {
    expect(normaliseOrcid("0000-0002-1694-233x")).toBe("0000-0002-1694-233X");
    expect(normaliseOrcid("https://orcid.org/0000-0002-1825-0097")).toBe("0000-0002-1825-0097");
    expect(normaliseOrcid("0000-0002-1825-0079")).toBeNull();
  });
});
