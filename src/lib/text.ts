import { createHash } from "node:crypto";

export const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");

/**
 * PDFs can contain NUL bytes and unpaired surrogates. PostgreSQL rejects the
 * first and silently rewrites the second, which would break content hashes.
 */
export function cleanText(value: string): string {
  const wellFormed = (value as string & { toWellFormed(): string }).toWellFormed();
  // eslint-disable-next-line no-control-regex
  return wellFormed.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

const STOP = new Set(("a an and are as at be been but by can could did do does for from had has have how i if in into is it its " +
  "may might more most no not of on or our over so some such than that the their them then there these they this those to under up " +
  "was we were what when where which while who why will with would you your about after all also any because before between both each " +
  "during only other same should very via using used use").split(" "));

/** Light suffix stripping, applied identically to both sides of a comparison. */
export function stem(word: string): string {
  if (word.length <= 4 || /\d/.test(word)) return word;
  return word.replace(/(?:ational|ations?|ingly|edly|ings?|ness|ments?|ies|ied|ers?|ed|es|ly|s|e|y)$/, "") || word;
}

export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.%-]*/gu) ?? [])
    .map((word) => word.replace(/[.\-]+$/, ""))
    .filter((word) => word.length > 1 && !STOP.has(word))
    .map(stem);
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/-\n(?=[a-z])/g, "")
    .replace(/\s*\n\s*/g, " ")
    .split(/(?<=[.!?])\s+(?=[\p{Lu}\d"“(\[])/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}
