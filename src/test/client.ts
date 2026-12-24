import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { app } from "../app";

export async function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

export interface Reply { status: number; body: any; headers: Headers }

/** Behaves like one browser: keeps cookies and sends the CSRF header. */
export class Person {
  private cookies = new Map<string, string>();
  email = `person-${randomUUID()}@labtrace.test`;
  password = "seven quiet otters paddle";
  id = "";
  recoveryCode = "";
  constructor(private readonly url: string, readonly name = "Test Person") {}

  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const form = body instanceof FormData;
    const response = await fetch(`${this.url}${path}`, {
      method, redirect: "manual",
      headers: {
        ...(this.cookies.size ? { Cookie: [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; ") } : {}),
        ...(this.cookies.has("labtrace_csrf") ? { "X-Labtrace-CSRF": this.cookies.get("labtrace_csrf")! } : {}),
        ...(body !== undefined && !form ? { "Content-Type": "application/json" } : {}), ...headers
      },
      ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {})
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      if (pair!.slice(at + 1)) this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1)); else this.cookies.delete(pair!.slice(0, at));
    }
    const type = response.headers.get("content-type") ?? "";
    return { status: response.status, headers: response.headers, body: type.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  }
  get = (path: string) => this.send("GET", `/api/v1${path}`);
  post = (path: string, body: unknown = {}) => this.send("POST", `/api/v1${path}`, body);
  patch = (path: string, body: unknown) => this.send("PATCH", `/api/v1${path}`, body);
  delete = (path: string) => this.send("DELETE", `/api/v1${path}`);

  async signUp(): Promise<this> {
    const reply = await this.post("/auth/signup", { email: this.email, password: this.password, displayName: this.name });
    if (reply.status !== 201) throw new Error(`Sign-up failed: ${JSON.stringify(reply.body)}`);
    this.id = reply.body.user.id;
    this.recoveryCode = reply.body.recoveryCode;
    return this;
  }
  /** Creates something and returns its id, failing loudly if refused. */
  async make(path: string, body: unknown, key: string): Promise<string> {
    const reply = await this.post(`/research${path}`, body);
    if (reply.status !== 201) throw new Error(`${path} returned ${reply.status}: ${JSON.stringify(reply.body)}`);
    return reply.body[key].id ?? reply.body[key].documentId;
  }
  forgetCookies(): void { this.cookies.clear(); }
}

/** A minimal but valid PDF: one string per page. */
export function makePdf(pages: string[], title?: string): Buffer {
  const objects: string[] = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}]/Count ${pages.length}>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  for (const page of pages) {
    const lines = (page.match(/.{1,85}(?:\s|$)/g) ?? [page]).map((line) => `(${line.trim().replace(/[()\\]/g, "\\$&")}) Tj 0 -16 Td`).join("\n");
    const stream = `BT /F1 11 Tf 50 740 Td\n${lines}\nET`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${objects.length + 2} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`, `<</Length ${stream.length}>>stream\n${stream}\nendstream`);
  }
  if (title) objects.push(`<</Title(${title})>>`);
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj${object}endobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer<</Size ${objects.length + 1}/Root 1 0 R${title ? `/Info ${objects.length} 0 R` : ""}>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

export function pdfForm(pdf: Buffer, name = "paper.pdf", fields: Record<string, string> = {}): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append("file", new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), name);
  return form;
}
