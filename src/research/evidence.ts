import type { RetrievedDocument } from "../services/moss";

export interface CitationReference {
  label: string;
  sourceId: string;
  title: string;
  page?: string;
  version?: string;
  documentId?: string;
  originalFileName?: string;
  sourceType?: string;
  entityType?: string;
  relationType?: string;
  sourceEntityId?: string;
  targetEntityId?: string;
  snippet?: string;
  sourceKey?: string;
  downloadPath?: string;
  score: number;
}

export function buildCitationReferences(documents: RetrievedDocument[]): CitationReference[] {
  return documents.map((document, index) => ({
    label: `E${index + 1}`,
    sourceId: document.id,
    title: document.metadata?.title ?? document.id,
    page: document.metadata?.page,
    version: document.metadata?.source_version,
    documentId: document.metadata?.source_document_id,
    originalFileName: document.metadata?.original_file_name,
    sourceType: document.metadata?.source_type,
    entityType: document.metadata?.entity_type,
    relationType: document.metadata?.relation_type,
    sourceEntityId: document.metadata?.source_entity_id,
    targetEntityId: document.metadata?.target_entity_id,
    snippet: document.text.slice(0, 280),
    sourceKey: document.metadata?.source_key,
    downloadPath: document.metadata?.source_key
      ? `/api/v1/research/source/${document.metadata.source_key}`
      : undefined,
    score: document.score
  }));
}

export function extractKnownCitations(
  answer: string,
  references: CitationReference[]
): CitationReference[] {
  const available = new Map(references.map((reference) => [reference.label, reference]));
  const labels = new Set<string>();
  for (const match of answer.matchAll(/\[(E\d+)\]/g)) {
    if (match[1] && available.has(match[1])) labels.add(match[1]);
  }
  return [...labels].map((label) => available.get(label)!);
}

export function unknownCitationLabels(
  answer: string,
  references: CitationReference[]
): string[] {
  const available = new Set(references.map((reference) => reference.label));
  const unknown = new Set<string>();
  for (const match of answer.matchAll(/\[(E\d+)\]/g)) {
    if (match[1] && !available.has(match[1])) unknown.add(match[1]);
  }
  return [...unknown];
}
