import { Router, type NextFunction, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { access } from "node:fs/promises";
import multer from "multer";
import { z } from "zod";
import { env, hasMossCredentials } from "../config/env";
import {
  addResearchDocuments,
  createResearchIndex,
  generateResearchAnswer,
  retrieveResearchEvidence,
  type ResearchDocumentInput
} from "../services/moss";
import {
  getOriginalPdfPath,
  persistOriginalPdf,
  preparePdf,
  removeOriginalPdf
} from "../services/pdf-ingestion";
import { buildCitationReferences, extractKnownCitations, unknownCitationLabels } from "../research/evidence";

export const researchRouter = Router();

const pdfUploadHandler = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const looksLikePdf = file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf");
    if (!looksLikePdf) {
      callback(new Error("Only PDF files are accepted."));
      return;
    }
    callback(null, true);
  }
}).single("file");

function receivePdf(req: Request, res: Response, next: NextFunction): void {
  pdfUploadHandler(req, res, (error: unknown) => {
    if (error) {
      const isSizeError = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      res.status(isSizeError ? 413 : 400).json({
        error: {
          code: isSizeError ? "PDF_TOO_LARGE" : "INVALID_PDF_UPLOAD",
          message: isSizeError ? "PDF files are limited to 15 MB." : "Upload one valid PDF using the file field."
        }
      });
      return;
    }
    next();
  });
}

function safeTokenEquals(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function requireAdminToken(req: Request, res: Response, next: NextFunction): void {
  const expected = env.LABTRACE_ADMIN_TOKEN;
  if (!expected || expected.length < 32) {
    res.status(503).json({
      error: { code: "ADMIN_TOKEN_NOT_CONFIGURED", message: "Bootstrap API is disabled until LABTRACE_ADMIN_TOKEN is configured." }
    });
    return;
  }

  const authorization = req.header("authorization") ?? "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!safeTokenEquals(provided, expected)) {
    res.status(401).json({ error: { code: "UNAUTHORIZED", message: "A valid bearer token is required." } });
    return;
  }
  next();
}

const metadataSchema = z.record(z.string(), z.string().max(200));
const documentSchema = z.object({
  id: z.string().min(1).max(128),
  text: z.string().min(1).max(15_000),
  metadata: metadataSchema.default({})
}).strict();

const documentsSchema = z.object({
  documents: z.array(documentSchema).min(1).max(100)
}).strict();

const querySchema = z.object({
  question: z.string().trim().min(5).max(2_000),
  topK: z.number().int().min(1).max(10).default(6)
}).strict();

function validationError(res: Response, message: string): void {
  res.status(400).json({ error: { code: "VALIDATION_ERROR", message } });
}

function handleError(res: Response, error: unknown): void {
  const message = error instanceof Error ? error.message : "Unknown provider error";
  const status = /not configured|not set/i.test(message) ? 503 : 502;
  res.status(status).json({
    error: {
      code: status === 503 ? "MOSS_NOT_CONFIGURED" : "MOSS_PROVIDER_ERROR",
      message: status === 503 ? message : "Moss request failed. Check provider status and server logs."
    }
  });
}

researchRouter.get("/status", (_req, res) => {
  res.json({
    service: "labtrace-research",
    mossConfigured: hasMossCredentials(),
    indexName: env.MOSS_INDEX_NAME,
    model: env.MOSS_MODEL,
    bootstrapAuthConfigured: Boolean(env.LABTRACE_ADMIN_TOKEN && env.LABTRACE_ADMIN_TOKEN.length >= 32)
  });
});

researchRouter.post("/index", requireAdminToken, async (req, res) => {
  const parsed = documentsSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid documents.");

  try {
    await createResearchIndex(parsed.data.documents as ResearchDocumentInput[]);
    res.status(201).json({
      status: "created",
      index: env.MOSS_INDEX_NAME,
      documentsAccepted: parsed.data.documents.length
    });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/documents", requireAdminToken, async (req, res) => {
  const parsed = documentsSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid documents.");

  try {
    await addResearchDocuments(parsed.data.documents as ResearchDocumentInput[]);
    res.status(202).json({
      status: "accepted",
      index: env.MOSS_INDEX_NAME,
      documentsAccepted: parsed.data.documents.length
    });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/query", requireAdminToken, async (req, res) => {
  const parsed = querySchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid query.");

  try {
    const retrieval = await retrieveResearchEvidence(parsed.data.question, parsed.data.topK);
    if (retrieval.documents.length === 0) {
      res.json({
        status: "insufficient_evidence",
        answer: "I could not retrieve supporting research evidence for this question.",
        citations: [],
        retrievalMs: retrieval.retrievalMs
      });
      return;
    }

    const generated = await generateResearchAnswer(parsed.data.question, retrieval.documents);
    const references = buildCitationReferences(retrieval.documents);
    const citations = extractKnownCitations(generated.answer, references);
    const unknownLabels = unknownCitationLabels(generated.answer, references);

    res.json({
      status: "completed",
      answer: generated.answer,
      citations,
      citationValidation: {
        unknownLabels,
        warning: citations.length === 0
          ? "The model did not return a recognized source label; inspect the retrieved evidence before relying on the answer."
          : null
      },
      retrievedEvidence: references,
      retrievalMs: retrieval.retrievalMs,
      model: generated.model,
      requestId: generated.requestId ?? null
    });
  } catch (error) {
    handleError(res, error);
  }
});

async function ingestPdf(req: Request, res: Response, mode: "create" | "add"): Promise<void> {
  if (!req.file) {
    res.status(400).json({ error: { code: "PDF_REQUIRED", message: "Attach one PDF using the file field." } });
    return;
  }

  let prepared: Awaited<ReturnType<typeof preparePdf>>;
  try {
    prepared = await preparePdf(req.file.buffer, req.file.originalname);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to parse PDF.";
    res.status(422).json({ error: { code: "PDF_PARSE_FAILED", message } });
    return;
  }

  try {
    await persistOriginalPdf(prepared.sourceKey, req.file.buffer);
    try {
      if (mode === "create") await createResearchIndex(prepared.documents);
      else await addResearchDocuments(prepared.documents);
    } catch (error) {
      await removeOriginalPdf(prepared.sourceKey);
      throw error;
    }

    res.status(mode === "create" ? 201 : 202).json({
      status: mode === "create" ? "indexed" : "accepted",
      index: env.MOSS_INDEX_NAME,
      source: {
        id: prepared.sourceKey,
        title: prepared.title,
        fileName: req.file.originalname,
        sha256: prepared.sha256,
        pageCount: prepared.pageCount,
        indexedPageCount: prepared.indexedPageCount,
        chunksIndexed: prepared.documents.length,
        downloadPath: `/api/v1/research/source/${prepared.sourceKey}`
      }
    });
  } catch (error) {
    handleError(res, error);
  }
}

researchRouter.post("/index/pdf", requireAdminToken, receivePdf, (req, res) => {
  void ingestPdf(req, res, "create");
});

researchRouter.post("/documents/pdf", requireAdminToken, receivePdf, (req, res) => {
  void ingestPdf(req, res, "add");
});

researchRouter.get("/source/:sourceKey", requireAdminToken, async (req, res) => {
  const sourceKey = req.params.sourceKey;
  if (typeof sourceKey !== "string") {
    res.status(404).json({ error: { code: "SOURCE_NOT_FOUND", message: "Original PDF was not found in local storage." } });
    return;
  }
  try {
    const filePath = getOriginalPdfPath(sourceKey);
    await access(filePath);
    res.type("application/pdf");
    res.sendFile(filePath);
  } catch {
    res.status(404).json({ error: { code: "SOURCE_NOT_FOUND", message: "Original PDF was not found in local storage." } });
  }
});
