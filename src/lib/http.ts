import type { NextFunction, Request, Response } from "express";
import type { z } from "zod";

/** An error that is safe to show to the person who made the request. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what: string) => new AppError(404, "NOT_FOUND", `${what} was not found in this workspace.`);

/** Express 4 does not forward rejected promises to the error handler. */
export function route(handler: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join(".");
  throw new AppError(400, "VALIDATION_ERROR", `${field ? `${field}: ` : ""}${issue?.message ?? "Invalid request."}`);
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export function uuidParam(req: Request, name: string, what: string): string {
  const value = req.params[name];
  if (!isUuid(value)) throw notFound(what);
  return value;
}

/** Turns any thrown value into a response, without leaking internals. */
export function describeError(error: unknown): { status: number; code: string; message: string; details?: Record<string, unknown> } {
  if (error instanceof AppError) {
    return { status: error.status, code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  }
  const candidate = error as { type?: string; status?: number; code?: string } | undefined;
  if (candidate?.type === "entity.parse.failed") return { status: 400, code: "INVALID_JSON", message: "The request body is not valid JSON." };
  if (candidate?.type === "entity.too.large") return { status: 413, code: "BODY_TOO_LARGE", message: "The request is too large." };
  switch (candidate?.code) {
    case "23503": return { status: 404, code: "LINKED_RECORD_NOT_FOUND", message: "A linked record does not exist in this workspace." };
    case "23505": return { status: 409, code: "ALREADY_EXISTS", message: "That record already exists." };
    case "40001": case "40P01": return { status: 503, code: "TRY_AGAIN", message: "Someone else was saving at the same moment. Try again." };
    case "57014": return { status: 503, code: "QUERY_TIMEOUT", message: "That took too long. Try a narrower request." };
    case "ECONNREFUSED": case "ENOTFOUND": case "ETIMEDOUT": case "57P01": case "57P03": case "53300": case "42P01":
      return { status: 503, code: "DATABASE_UNAVAILABLE", message: "The research database is not reachable right now. Try again shortly." };
  }
  if (error instanceof Error && /DATABASE_URL|timeout exceeded when trying to connect|Connection terminated/i.test(error.message)) {
    return { status: 503, code: "DATABASE_UNAVAILABLE", message: "The research database is not connected yet." };
  }
  return { status: 500, code: "INTERNAL_ERROR", message: "Something went wrong on our side." };
}
