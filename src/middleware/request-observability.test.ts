import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { requestObservabilityMiddleware } from "./request-observability";

describe("requestObservabilityMiddleware", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sets a generated request ID and logs a route template on response finish", () => {
    const events = new EventEmitter();
    const headers = new Map<string, string>();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const next = vi.fn<NextFunction>();
    const req = { method: "GET", baseUrl: "/api/v1/research", route: { path: "/documents" } } as unknown as Request;
    const res = Object.assign(events, {
      locals: {} as Record<string, unknown>,
      statusCode: 200,
      setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value)
    }) as unknown as Response;

    requestObservabilityMiddleware(req, res, next);
    const requestId = String(res.locals.requestId);
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(headers.get("x-request-id")).toBe(requestId);
    expect(next).toHaveBeenCalledOnce();
    events.emit("finish");

    expect(log).toHaveBeenCalledOnce();
    const record = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(record).toMatchObject({
      level: "info", event: "http.request.complete", requestId,
      method: "GET", route: "/api/v1/research/documents", statusCode: 200
    });
    expect(record).not.toHaveProperty("body");
    expect(record).not.toHaveProperty("headers");
  });

  it("marks 5xx responses as errors", () => {
    const events = new EventEmitter();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const req = { method: "POST", baseUrl: "/api/v1/auth" } as unknown as Request;
    const res = Object.assign(events, { locals: {}, statusCode: 503, setHeader: vi.fn() }) as unknown as Response;
    requestObservabilityMiddleware(req, res, vi.fn());
    events.emit("finish");
    const record = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(record.level).toBe("error");
    expect(record.statusCode).toBe(503);
    expect(record.route).toBe("/api/v1/auth");
  });
});
