import { describe, expect, it } from "vitest";
import { withoutRunningLines } from "../services/manuscript";
import { doisIn, isSamePaper, MAX_CITATIONS, matchKey, readCitations as read, searchText, type Citation } from "./citations";

const readCitations = (...input: Parameters<typeof read>) => read(...input).citations;
const dois = (list: Citation[]) => list.map((item) => item.dois[0] ?? null);
const labels = (list: Citation[]) => list.map((item) => item.label);

describe("reading a printed reference list", () => {
  it("splits numbered references that wrap over several lines", () => {
    const text = `Introduction\nEarlier work [1, 2] disagrees.\n\nReferences\n[1] A. Rao and B. Okafor, "Dropout in small language models," J. Small\nModels, vol. 12, no. 3, pp. 101-\n119, 2021, doi: 10.1000/small.2021.7.\n[2] C. Lindqvist, Sleep and memory in adolescents. Oslo: Fjord Press,\n2018.\n[3] D. Mbeki et al., "Weight decay revisited," Trans. Learn., 2020.\nAppendix A\n[4] Not a reference 1999.`;
    const found = readCitations(text, { manuscript: true });
    expect(labels(found)).toEqual(["1", "2", "3"]);
    expect(found[0]).toMatchObject({ year: 2021, dois: ["10.1000/small.2021.7"] });
    expect(found[1]!.text).toBe("C. Lindqvist, Sleep and memory in adolescents. Oslo: Fjord Press, 2018.");
  });

  it("isn't fooled by a page or volume number at the start of a line", () => {
    const text = `REFERENCES\n1. Rao A. Dropout in small models. J Small Models. 2021;\n12. 101-119.\n2. Lindqvist C. Sleep and memory in adolescents. Sleep Res. 2018;4:\n3. Mbeki D. Weight decay revisited once more. Trans Learn. 2020.`;
    expect(labels(readCitations(text, { manuscript: true }))).toEqual(["1", "2", "3"]);
  });

  it("splits author-date lists, wrapped or one per line", () => {
    const wrapped = `Bibliography\nLindqvist, C., & Rao, A. (2018). Sleep and memory in adolescents: a longitudinal\nstudy of school starting times. Sleep Research, 4(2), 11–29.\nMbeki, D. (2020). Weight decay revisited. Transactions on Learning, 8, 1–20.\nhttps://doi.org/10.1000/tl.2020.8\nvan der Berg, H. (2016). On the measurement of small effects in noisy\nlaboratories. Metrology Letters, 2, 5–9.`;
    const found = readCitations(wrapped, { manuscript: true });
    expect(found.map((item) => item.year)).toEqual([2018, 2020, 2016]);
    expect(dois(found)).toEqual([null, "10.1000/tl.2020.8", null]);
    const lines = `Lindqvist, C. (2018). Sleep and memory in adolescents. Sleep Research, 4(2), 11–29.\nMbeki, D. (2020). Weight decay revisited. Transactions on Learning, 8, 1–20.`;
    expect(readCitations(lines)).toHaveLength(2);
  });

  it("reads a list per chapter, and numbers that start again", () => {
    const text = `Chapter 1\nReferences\n1. Rao A. Dropout in small models. 2021. doi:10.1000/a.1\n2. Okafor B. Sparse attention patterns. 2019. doi:10.1000/b.2\nChapter 2 Methods\nWe mixed 3 parts.\nReferences\n1. Mbeki D. Weight decay revisited. 2020. doi:10.1000/c.3\n2. Rao A. Dropout in small models. 2021. doi:10.1000/a.1`;
    expect(dois(readCitations(text, { manuscript: true }))).toEqual(["10.1000/a.1", "10.1000/b.2", "10.1000/c.3"]);
  });

  it("finds DOIs outside a list, so a footnote is not missed", () => {
    const text = `Some prose.\nReferences\n1. Rao A. Dropout in small models. 2021. doi:10.1000/a.1\n2. Okafor B. Sparse attention patterns. 2019.\nAppendix\nAs shown in https://doi.org/10.1000/foot.note (accessed 2024).`;
    expect(dois(readCitations(text, { manuscript: true }))).toEqual(["10.1000/a.1", null, "10.1000/foot.note"]);
  });

  it("reads lists labelled with letters, or with no heading at all", () => {
    const named = "References\n[ADG+16] Marcin Andrychowicz and Misha Denil. Learning to learn by gradient\ndescent. In Advances, 2016.\n[AS17] Madhu Advani. High-dimensional dynamics of error. arXiv, 2017, 1710.03667. 11, 18\n[BB01] Michele Banko. Scaling to very large corpora. 2001.";
    const found = readCitations(named, { manuscript: true });
    expect(labels(found)).toEqual(["ADG+16", "AS17", "BB01"]);
    expect(found[1]).toMatchObject({ dois: ["10.48550/arxiv.1710.03667"], year: 2017 });
    const bare = `We thank everyone. See\n[3] for more.\n${["A. Einstein, Sitzungsber. 1, 688\n(1916)", "P. Saulson, Gen. Relativ. 43, 3289 (2011)", "D. Finkelstein, Phys. Rev. 110, 965 (1958)", "M. Kruskal, Phys. Rev. 119, 1743 (1960)", "R. Kerr, Phys. Rev. Lett. 11, 237 (1963)"].map((text, i) => `[${i + 1}] ${text}.`).join("\n")}`;
    const list = readCitations(bare, { manuscript: true });
    expect(labels(list)).toEqual(["1", "2", "3", "4", "5"]);
    expect(list.map((item) => item.year)).toEqual([1916, 2011, 1958, 1960, 1963]);
  });

  it("keeps an author-date list apart from the appendix that follows it", () => {
    const text = "References\nAbramson, J., Ahuja, A., Clark,\nS., et al. (2020). Imitating interactive intelligence. arXiv preprint\narXiv:2012.05672.\nAchiam, J. and Abbeel, P. (2017). Constrained policy optimization. In\nConference on Learning, pages 22–31. PMLR.\nBender, E. M. (2021). On the dangers of parrots. FAccT.\nA Prompt details\n1. Labelers were asked to write prompts.\n2. Labelers were shown some examples.\n3. Labelers were paid for it.";
    expect(readCitations(text, { manuscript: true }).map((item) => item.year)).toEqual([2020, 2017, 2021]);
  });

  it("isn't fooled by the word in a table of contents", () => {
    const text = `Contents\nReferences\n1. Buy it from a shop that offers discounts.\n2. Buy it at an airport without any tax.\n3. Ask a friend who travels more often.\nReferences\n[1] Rao A. Dropout in small models. 2021.\n[2] Okafor B. Sparse attention patterns. 2019.`;
    expect(readCitations(text, { manuscript: true }).map((item) => item.year)).toEqual([2021, 2019]);
  });

  it("drops headers and footers that repeat on every page", () => {
    const page = (n: number, text: string) => `Journal of Things 12 (2020)\n${text}\nTHINGS | https://doi.org/10.1000/own.7 May ${n}, 2020 ${n} / 4`;
    expect(withoutRunningLines([page(1, "One\nalpha"), page(2, "Two\nbeta"), page(3, "Three\ngamma"), page(4, "Four")])).toBe("One\nalpha\nTwo\nbeta\nThree\ngamma\nFour");
  });

  it("keeps a later numbered list out of the references", () => {
    const text = `References\n${[1, 2, 3, 4].map((n) => `[${n}] Rao A. Report number ${n} on small models. 2020.`).join("\n")}\n1. Buy it from a shop that offers discounts on such things.\n2. Buy it at an airport, where there is no tax at all.`;
    expect(labels(readCitations(text, { manuscript: true }))).toEqual(["1", "2", "3", "4"]);
  });

  it("leaves out the paper's own DOI and its figures, and admits when it found no list", () => {
    const text = "Journal of Things. https://doi.org/10.1000/own.7 Received 2020\nBody.\nhttps://doi.org/10.1000/own.7.g001\nReferences\n1. Rao A. Dropout in small models. 2021. doi:10.1000/a.1\n2. Okafor B. Sparse attention patterns. 2019. doi:10.1000/own.77";
    const { citations, own, recognised } = read(text, { manuscript: true });
    expect([dois(citations), own, recognised]).toEqual([["10.1000/a.1", "10.1000/own.77"], "10.1000/own.7", true]);
    expect(read("Title\nBody text that cites\nhttps://doi.org/10.1000/own and later https://doi.org/10.1000/a.1 in prose.\nMore prose.\nAnd more.", { manuscript: true })).toMatchObject({ recognised: false, own: "10.1000/own" });
  });

  it("joins a DOI that was cut by a line break, and keeps the short reading too", () => {
    expect(doisIn("doi:10.1016/j.cell.\n2020.01.001 Next")).toEqual([["10.1016/j.cell", "10.1016/j.cell.2020.01.001"]]);
    expect(doisIn("https://doi.org/10.1000/xyz.12\n[2] Rao A.")).toEqual([["10.1000/xyz.12"]]);
    expect(doisIn("10.1000/xyz.12\nhttps://example.org/3")).toEqual([["10.1000/xyz.12"]]);
    expect(doisIn("10.1000/xyz.12\n10.1000/xyz.13")).toEqual([["10.1000/xyz.12"], ["10.1000/xyz.13"]]);
    expect(doisIn("(doi:10.1016/S0140-6736(97)11096-0).")).toEqual([["10.1016/s0140-6736(97)11096-0"]]);
  });
});

describe("reading what other tools produce", () => {
  it("reads BibTeX, RIS and LaTeX", () => {
    expect(readCitations("@article{a, title={Dropout in Small Models}, author={Rao, Asha and Okafor, Ben}, year={2021}, doi={10.1000/A.1}}\n@misc{b, title={A Report Without DOI}, year={2019}}"))
      .toMatchObject([{ title: "Dropout in Small Models", dois: ["10.1000/a.1"], year: 2021 }, { title: "A Report Without DOI", dois: [], authors: null }]);
    expect(readCitations("TY  - JOUR\nTI  - Dropout in Small Models\nAU  - Rao, Asha\nPY  - 2021\nDO  - 10.1000/a.1\nER  - ")).toMatchObject([{ title: "Dropout in Small Models", dois: ["10.1000/a.1"] }]);
    const bbl = "\\begin{thebibliography}{9}\n\\bibitem[Rao(2021)]{rao}\nA.~Rao.\n\\newblock Dropout in small language models.\n\\newblock {\\em J. Small Models}, 2021.\n\\newblock \\doi{10.1000/a.1}.\n\\bibitem{ok} B. Okafor. \\textit{Sparse attention patterns in practice}. 2019.\n\\end{thebibliography}";
    const found = readCitations(bbl);
    expect(dois(found)).toEqual(["10.1000/a.1", null]);
    expect(found[1]!.text).toContain("Sparse attention patterns in practice");
  });

  it("reads bare DOIs, links and arXiv ids, once each", () => {
    expect(dois(readCitations("10.1000/A.1\nhttps://doi.org/10.1000/a.1, arXiv:1706.03762v5\n10.1000/b.2;"))).toEqual(["10.1000/a.1", "10.48550/arxiv.1706.03762", "10.1000/b.2"]);
  });

  it("doesn't take the start of a DOI for a number in the list", () => {
    expect(dois(readCitations("10.1000/a.1\n10.1000/b.2\nRao A. Dropout in small language models. J Small Models. 2021."))).toEqual(["10.1000/a.1", "10.1000/b.2", null]);
  });

  it("returns nothing for text without references, and stays quick on hostile input", () => {
    expect(readCitations("Dear reviewer, thank you for the comments.")).toEqual([]);
    expect(readCitations("")).toEqual([]);
    const started = performance.now();
    for (const text of ["10.1000/" + "a(".repeat(100_000), "[1] ".repeat(100_000), "\\bibitem[".repeat(50_000), "A, B. ".repeat(80_000), "References\n".repeat(50_000), `References\n${"Rao, A. x\n".repeat(50_000)}`, "@article{".repeat(40_000), " ".repeat(500_000) + "x", "van ".repeat(100_000)]) readCitations(text);
    expect(performance.now() - started).toBeLessThan(6_000);
    expect(readCitations(Array.from({ length: MAX_CITATIONS + 5 }, (_, i) => `10.1000/x.${i}`).join("\n"))).toHaveLength(MAX_CITATIONS + 5);
  });
});

describe("recognising a paper by its title", () => {
  const work = { title: "Dropout in Small Language Models", authors: ["Asha Rao", "Ben Okafor"], year: 2021 };
  const cite = (text: string, extra: Partial<Citation> = {}): Citation => ({ label: null, text, title: null, authors: null, year: Number(/\d{4}/.exec(text)?.[0]) || null, dois: [], ...extra });

  it("needs the whole title, the first author and a fitting year", () => {
    expect(isSamePaper(cite("Rao A, Okafor B. Dropout in small language models. J Small Models 2021."), work)).toBe(true);
    expect(isSamePaper(cite("Rao A. Dropout in small language-models. 2022."), work)).toBe(true);
    expect(isSamePaper(cite("Rao A. Dropout in small language models. 2016."), work)).toBe(false);
    expect(isSamePaper(cite("Mbeki D. Dropout in small language models. 2021."), work)).toBe(false);
    expect(isSamePaper(cite("Rao A. Dropout in small models. 2021."), work)).toBe(false);
    expect(isSamePaper(cite("Rao A. Editorial. 2021."), { ...work, title: "Editorial" })).toBe(false);
  });

  it("copes with Greek letters, translations and swapped names, but only when the title is long", () => {
    const greek = { title: "Downregulation of MMSET Impairs Cancer Through Inhibiting Wnt/Beta-Catenin Signaling", authors: ["Xiaohui Zhao"], year: 2019 };
    expect(isSamePaper(cite("Zhao X. Downregulation of MMSET impairs cancer through inhibiting Wnt/β-catenin signaling. 2019."), greek)).toBe(true);
    expect(isSamePaper(cite("Heck M. Anästhesie in der Gefäßchirurgie. 2014."), { title: "Anästhesie in der Gefäßchirurgie [Anesthesia in Vascular Surgery]", authors: ["Michael Heck"], year: 2014 })).toBe(true);
    const swapped = { title: "Development of the Music Teaching System Based on Speech", authors: ["Zhichao Zhang"], year: 2022 };
    expect(isSamePaper(cite("Zhichao Z. Development of the music teaching system based on speech. 2022."), swapped)).toBe(true);
    expect(isSamePaper(cite("Mbeki D. Development of the music teaching system based on speech. 2022."), swapped)).toBe(false);
    expect(isSamePaper(cite("Asha B. Dropout in small language models. 2021."), work)).toBe(false);
  });

  it("accepts volume, first page and year when no title is printed", () => {
    const kerr = { title: "Gravitational Field of a Spinning Mass", authors: ["Roy P. Kerr"], year: 1963 };
    expect(isSamePaper(cite("R. P. Kerr, Phys. Rev. Lett. 11, 237 (1963)."), kerr, { volume: "11", page: "237" })).toBe(true);
    expect(isSamePaper(cite("R. P. Kerr, Phys. Rev. Lett. 11, 238 (1963)."), kerr, { volume: "11", page: "237" })).toBe(false);
    expect(isSamePaper(cite("R. P. Kerr, Phys. Rev. Lett. 11, 237 (1964)."), kerr, { volume: "11", page: "237" })).toBe(false);
    expect(isSamePaper(cite("W. Press, Astrophys. J. 11, 237 (1963)."), kerr, { volume: "11", page: "237" })).toBe(false);
  });

  it("compares exact titles when the list has them", () => {
    expect(isSamePaper(cite("", { title: "Dropout in small language models", year: 2021 }), work)).toBe(true);
    expect(isSamePaper(cite("", { title: "Dropout in small language models: a reply", year: 2021 }), work)).toBe(false);
    expect(isSamePaper(cite("", { title: "Dropout in small language models", authors: "Dina Mbeki", year: 2021 }), work)).toBe(false);
  });

  it("only calls a paper someone's own if their name is on it", () => {
    const own = (coauthor: string) => cite("", { title: work.title, year: 2021, coauthor });
    expect(isSamePaper(own("Dr. Ben Okafor"), work)).toBe(true);
    expect(isSamePaper(own("Dina Mbeki"), work)).toBe(false);
    expect(isSamePaper(own("A. B."), work)).toBe(false);
    expect(matchKey(own("Ben Okafor"))).not.toBe(matchKey(own("Dina Mbeki")));
  });

  it("searches without links and never sends a whole page", () => {
    expect(searchText(cite("Rao A. Dropout. https://example.org/x doi: 10.1000/a.1 2021"))).toBe("Rao A. Dropout. 2021");
    expect(searchText(cite("x".repeat(2_000))).length).toBeLessThanOrEqual(350);
  });
});
