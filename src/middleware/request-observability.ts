import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Adds a server-generated request ID and a low-cardinality access log.
 * Never logs query strings, request bodies, cookies, authorization headers,
 * source text, or raw path parameters.
 */
export function requestObservabilityMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  const startedAt = process.hrtime.bigint();
  res.locals.requestId = requestId;
  res.setHeader("X-Request-ID", requestId);

  res.once("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const routePath = req.route?.path;
    const route = typeof routePath === "string" ? `${req.baseUrl}${routePath}` : req.baseUrl || "unmatched";
    console.log(JSON.stringify({
      level: res.statusCode >= 500 ? "error" : "info",
      event: "http.request.complete",
      requestId,
      method: req.method,
      route,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100
    }));
  });
  next();
}
