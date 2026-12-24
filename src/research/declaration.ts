/** One of a person's own papers, as far as a declaration needs it. */
export interface DeclaredPaper {
  title: string; authors: string[]; year: number | null; venue: string | null; doi: string | null; reason: string | null;
  notices: Array<{ severity: string; label: string; doi: string | null; publishedOn: string | null }>;
}
export interface Declaration { text: string; retracted: number; older: number; undated: number }

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Five years before today, as a date. 29 February becomes 28 February. */
export function yearsBefore(today: string, years: number): string {
  const [year, month, date] = today.split("-") as [string, string, string];
  return `${Number(year) - years}-${month}-${month === "02" && date === "29" ? "28" : date}`;
}

/** When the paper was first retracted, as far as the registry says. */
export const retractedOn = (paper: Pick<DeclaredPaper, "notices">): string | null =>
  paper.notices.filter((notice) => notice.severity === "retracted").map((notice) => notice.publishedOn).filter((date): date is string => Boolean(date)).sort()[0] ?? null;

/**
 * A draft for funders who ask about retractions. It states only what is on
 * record and leaves gaps for what the author alone can say. `papers` are the
 * retracted ones; `known` and `unknown` say how complete the check was.
 */
export function draftDeclaration({ name, papers, known, unknown, today, years = 5 }: {
  name: string; papers: DeclaredPaper[]; known: number; unknown: number; today: string; years?: number;
}): Declaration {
  const since = yearsBefore(today, years);
  // A notice without a date is included: leaving it out quietly would be worse than one entry too many.
  const recent = papers.filter((paper) => { const date = retractedOn(paper); return !date || date >= since; });
  const undated = recent.filter((paper) => !retractedOn(paper)).length;
  const period = `${day(since)} to ${day(today)}`;
  const basis = `Basis: ${known} of my publications with a registered DOI were looked up in Crossref (including Retraction Watch data) and DataCite on or before ${day(today)}.${unknown ? ` ${unknown} without a registered DOI could not be looked up and ${unknown === 1 ? "was" : "were"} checked by me separately.` : ""}`;
  const lines = [`Declaration of retracted publications`, `Name: ${name}`, `Period: ${period}`, ""];
  if (!recent.length) lines.push(`To the best of my knowledge, none of my publications was retracted in this period.`);
  else {
    lines.push(`The following ${recent.length === 1 ? "publication of mine was" : `${recent.length} publications of mine were`} retracted in this period.`, "");
    recent.forEach((paper, index) => {
      const date = retractedOn(paper); const notice = paper.notices.find((item) => item.severity === "retracted" && item.publishedOn === date) ?? paper.notices.find((item) => item.severity === "retracted");
      const authors = paper.authors.length > 6 ? `${paper.authors.slice(0, 6).join(", ")} et al.` : paper.authors.join(", ");
      lines.push(
        `${index + 1}. ${[authors, paper.year && `(${paper.year})`].filter(Boolean).join(" ")}${authors || paper.year ? ". " : ""}${paper.title}.${paper.venue ? ` ${paper.venue}.` : ""}`,
        ...(paper.doi ? [`   DOI: https://doi.org/${paper.doi}`] : []),
        `   Retracted on: ${date ? day(date) : "[date not on record: please add]"}`,
        ...(notice?.doi && notice.doi !== paper.doi ? [`   Retraction notice: https://doi.org/${notice.doi}`] : []),
        `   Reason: ${paper.reason?.trim() || "[please write the reason given in the notice, and your own account]"}`, "");
    });
  }
  lines.push(...(lines.at(-1) === "" ? [] : [""]), basis);
  return { text: lines.join("\n"), retracted: recent.length, older: papers.length - recent.length, undated };
}
