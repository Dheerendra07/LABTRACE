export type SourceType = "uploaded_pdf" | "text_source" | "experiment_record" | "research_finding" | "research_entity" | "research_relationship";

/** Evidence as stored in the database: the only text answers may be built from. */
export type EvidenceFlag = "retracted" | "concern" | "corrected" | "unsettled";

export interface EvidenceRecord {
  id: string;
  sourceType: SourceType;
  title: string;
  text: string;
  contentSha256: string;
  documentId?: string;
  versionId?: string;
  version?: number;
  latestVersion?: number;
  page?: number;
  fileName?: string;
  outcome?: string;
  status?: string;
  /**
   * What the paper registry says about this source today. A finding is
   * "unsettled" while evidence behind it was retracted, questioned or deleted
   * and nobody has reviewed it since.
   */
  flag?: EvidenceFlag;
  recordedAt: string;
}

export interface RankedEvidence extends EvidenceRecord {
  /** 0–1: how much of the question's distinctive wording this record covers. */
  relevance: number;
  channels: string[];
}

export interface CitationReference {
  label: string;
  sourceId: string;
  sourceType: SourceType;
  title: string;
  snippet: string;
  contentSha256: string;
  documentId?: string;
  version?: number;
  page?: number;
  outcome?: string;
  status?: string;
  flag?: EvidenceFlag;
  relevance: number;
  recordedAt: string;
}
