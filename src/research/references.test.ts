import { describe, expect, it } from "vitest";
import { severityOf, standingFlag } from "../services/registry";
import { findDois, fullCitation, normaliseDoi, parseBibtex, parseReferences, parseRis, plainText, shortCitation, titleAppearsIn, toBibtex, toRis } from "./references";

describe("reading identifiers", () => {
  it.each([
    ["10.1016/S0140-6736(97)11096-0", "10.1016/s0140-6736(97)11096-0"], ["https://doi.org/10.1371/journal.pmed.0020124", "10.1371/journal.pmed.0020124"],
    ["doi:10.1038/nature12968.", "10.1038/nature12968"], ["https://www.nature.com/articles/10.1038/nature12968?x=1", "10.1038/nature12968"],
    ["arXiv:1706.03762v5", "10.48550/arxiv.1706.03762"], ["https://arxiv.org/pdf/1706.03762v7.pdf", "10.48550/arxiv.1706.03762"], ["hep-th/9901001", "10.48550/arxiv.hep-th/9901001"],
    ["https%3A%2F%2Fdoi.org%2F10.1000%2Fxyz", "10.1000/xyz"], ["not a doi", null], ["http://localhost/10.5/x", null], ["10.1000/a b", null]
  ])("%s", (input, expected) => { expect(normaliseDoi(input)).toBe(expected); });

  it("finds a paper's own DOI, brackets and all, and only trusts it with the title", () => {
    const page = "The Lancet (doi: 10.1016/S0140-6736(97)11096-0). See also (10.1000/other.1), arXiv:1706.03762v5 [cs.CL]\nIleal-lymphoid-\nnodular hyperplasia";
    expect(findDois(page)).toEqual(["10.1016/s0140-6736(97)11096-0", "10.1000/other.1", "10.48550/arxiv.1706.03762"]);
    expect(titleAppearsIn("Ileal-lymphoid-nodular hyperplasia", page)).toBe(true);
    expect(titleAppearsIn("Some other cited work entirely", page)).toBe(false);
  });

  it("turns registry markup into plain text", () => { expect(plainText("<jats:p>H<sub>2</sub>O &amp; caf&#233;</jats:p>")).toBe("H 2 O & café"); });
});

describe("importing from a reference manager", () => {
  it("reads BibTeX with nested braces, accents, joins and arXiv ids", () => {
    const entries = parseBibtex(String.raw`@comment{ignored} @string{x = "y"}
      @article{a, title = {The {DNA} of {\"O}zg{\"u}r: 50\% done}, author = {G{\"o}del, Kurt and Asha Rao and others}, year = 1931, journal = "Monatshefte" # " Math", doi = {10.1007/BF01700692}, abstract = {We show, {among} other things.} }
      @inproceedings{b, title="Attention is all you need", author="Vaswani, Ashish", date={2017-06-12}, eprint={1706.03762}, archivePrefix={arXiv}}`);
    expect(entries).toEqual([
      { title: "The DNA of Özgür: 50% done", authors: ["Kurt Gödel", "Asha Rao"], year: 1931, venue: "Monatshefte Math", doi: "10.1007/bf01700692", abstract: "We show, among other things." },
      { title: "Attention is all you need", authors: ["Ashish Vaswani"], year: 2017, venue: null, doi: "10.48550/arxiv.1706.03762", abstract: null }
    ]);
  });

  it("reads RIS, including wrapped lines", () => {
    expect(parseRis("TY  - JOUR\r\nAU  - Rao, Asha\r\nAU  - Okafor, Ben\r\nTI  - Label smoothing\r\n and calibration\r\nPY  - 2024/03/01\r\nJO  - TMLR\r\nDO  - 10.1000/abc\r\nER  - \r\n"))
      .toEqual([{ title: "Label smoothing and calibration", authors: ["Asha Rao", "Ben Okafor"], year: 2024, venue: "TMLR", doi: "10.1000/abc", abstract: null }]);
  });

  it("reads a pasted list of DOIs and ignores the rest", () => {
    expect(parseReferences("10.1000/abc, https://arxiv.org/abs/1706.03762\nhello").map((item) => item.doi)).toEqual(["10.1000/abc", "10.48550/arxiv.1706.03762"]);
    expect(parseReferences("nothing here")).toEqual([]);
  });

  it("does not hang or crash on broken files", () => {
    for (const text of ["@article{", "@article{a, title = {never closed", "@article{a, title = \"x", "TY  - JOUR\nTI  - no end", `@a{b,${"{".repeat(50_000)}`]) expect(Array.isArray(parseReferences(text))).toBe(true);
  });
});

describe("citing", () => {
  const paper = { title: "Label smoothing & calibration", authors: ["Asha Rao", "Ben Okafor", "Chen Wu"], year: 2024, venue: "TMLR", doi: "10.1000/abc", abstract: null };
  it("formats citations", () => {
    expect(shortCitation(paper)).toBe("Rao et al., 2024");
    expect(shortCitation({ ...paper, authors: ["Asha Rao", "Ben Okafor"], year: null })).toBe("Rao and Okafor, n.d.");
    expect(fullCitation(paper)).toBe("Asha Rao, Ben Okafor, Chen Wu. (2024). Label smoothing & calibration. TMLR. https://doi.org/10.1000/abc");
  });
  it("writes BibTeX and RIS that read back the same, with a unique key each", () => {
    const bib = toBibtex([paper, paper]);
    expect(bib).toContain("@article{rao2024label,"); expect(bib).toContain("@article{rao2024label2,");
    expect(parseBibtex(bib)).toEqual([paper, paper]);
    expect(parseRis(toRis([paper]))).toEqual([paper]);
  });
});

describe("retraction notices", () => {
  const notice = (label: string, publishedOn: string) => ({ label, publishedOn, severity: severityOf(label) });
  it("ranks what registries report", () => {
    expect(["retraction", "withdrawal", "removal", "partial_retraction", "expression_of_concern", "corrigendum", "erratum", "new_edition"].map(severityOf))
      .toEqual(["retracted", "retracted", "retracted", "concern", "concern", "corrected", "corrected", "info"]);
  });
  it("keeps the worst standing notice, and lets a reinstatement clear it", () => {
    expect(standingFlag([notice("correction", "2004-03-06"), notice("retraction", "2010-02-06")])).toBe("retracted");
    expect(standingFlag([notice("retraction", "2010-02-06"), notice("reinstatement", "2011-01-01")])).toBeNull();
    expect(standingFlag([notice("reinstatement", "2009-01-01"), notice("retraction", "2010-02-06")])).toBe("retracted");
    expect(standingFlag([])).toBeNull();
  });
});
