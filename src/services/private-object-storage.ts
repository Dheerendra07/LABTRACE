import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { env } from "../config/env";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type PrivateStorageMode = "s3_compatible" | "local_development_only" | "disabled_missing_configuration";

export function hasPrivateObjectStorageConfigured(): boolean {
  return Boolean(
    env.OBJECT_STORAGE_ENDPOINT &&
    env.OBJECT_STORAGE_BUCKET &&
    env.OBJECT_STORAGE_ACCESS_KEY_ID &&
    env.OBJECT_STORAGE_SECRET_ACCESS_KEY
  );
}

export function getPrivateStorageMode(): PrivateStorageMode {
  if (hasPrivateObjectStorageConfigured()) return "s3_compatible";
  return env.NODE_ENV === "production"
    ? "disabled_missing_configuration"
    : "local_development_only";
}

export function buildOriginalPdfStorageKey(workspaceId: string, sourceKey: string): string {
  if (!UUID.test(workspaceId) || !UUID.test(sourceKey)) {
    throw new Error("Workspace and source identifiers must be UUIDs.");
  }
  return `workspaces/${workspaceId}/sources/${sourceKey}.pdf`;
}

export function isSafeOriginalPdfStorageKey(key: string): boolean {
  return /^workspaces\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/sources\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.pdf$/i.test(key);
}

function localFilePath(key: string): string {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  const root = resolve(env.UPLOAD_DIR);
  const filePath = resolve(root, ...key.split("/"));
  if (!filePath.startsWith(root + sep)) throw new Error("Invalid original PDF storage path.");
  return filePath;
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function signedRequest(method: "GET" | "PUT" | "DELETE", key: string, body?: Buffer): {
  url: URL;
  headers: Record<string, string>;
} {
  if (!hasPrivateObjectStorageConfigured()) throw new Error("Private object storage is not configured.");

  const endpoint = new URL(env.OBJECT_STORAGE_ENDPOINT!);
  if (env.NODE_ENV === "production" && endpoint.protocol !== "https:") {
    throw new Error("Private object storage endpoint must use HTTPS in production.");
  }

  const basePath = endpoint.pathname.replace(/\/+$/, "");
  const objectPath = key.split("/").map(awsEncode).join("/");
  const canonicalUri = `${basePath}/${awsEncode(env.OBJECT_STORAGE_BUCKET!)}/${objectPath}`;
  endpoint.pathname = canonicalUri;
  endpoint.search = "";
  endpoint.hash = "";

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256(body ?? Buffer.alloc(0));
  const headers: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };
  if (method === "PUT") headers["content-type"] = "application/pdf";

  const canonicalHeaderEntries: Array<[string, string]> = [
    ["host", endpoint.host],
    ...Object.entries(headers)
  ].sort(([left], [right]) => left.localeCompare(right));
  const canonicalHeaders = canonicalHeaderEntries
    .map(([name, value]) => `${name.toLowerCase()}:${value.trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const signedHeaders = canonicalHeaderEntries.map(([name]) => name.toLowerCase()).join(";");
  const canonicalRequest = [
    method,
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join("\n");

  const region = env.OBJECT_STORAGE_REGION;
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256(Buffer.from(canonicalRequest, "utf8"))
  ].join("\n");

  const dateKey = hmac(`AWS4${env.OBJECT_STORAGE_SECRET_ACCESS_KEY!}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, "s3");
  const signingKey = hmac(serviceKey, "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  return {
    url: endpoint,
    headers: {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${env.OBJECT_STORAGE_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    }
  };
}

async function requestObject(
  method: "GET" | "PUT" | "DELETE",
  key: string,
  body?: Buffer
): Promise<Buffer | null> {
  const signed = signedRequest(method, key, body);
  const response = await fetch(signed.url, {
    method,
    headers: signed.headers,
    ...(method === "PUT" ? { body } : {}),
    signal: AbortSignal.timeout(25_000)
  });

  if (method === "GET" && response.status === 404) return null;
  if (method === "DELETE" && (response.status === 404 || response.ok)) return null;
  if (!response.ok) {
    throw new Error(`Private object storage request failed with HTTP ${response.status}.`);
  }
  if (method === "GET") return Buffer.from(await response.arrayBuffer());
  return null;
}

function ensureStorageAvailable(): void {
  if (hasPrivateObjectStorageConfigured()) return;
  if (env.NODE_ENV === "production") {
    throw new Error("Private object storage is not configured. PDF uploads are disabled in production until OBJECT_STORAGE_ENDPOINT, OBJECT_STORAGE_BUCKET, OBJECT_STORAGE_ACCESS_KEY_ID and OBJECT_STORAGE_SECRET_ACCESS_KEY are set.");
  }
}

export async function putOriginalPdf(key: string, buffer: Buffer): Promise<void> {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  ensureStorageAvailable();
  if (hasPrivateObjectStorageConfigured()) {
    await requestObject("PUT", key, buffer);
    return;
  }

  const filePath = localFilePath(key);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, buffer, { flag: "wx", mode: 0o600 });
}

export async function getOriginalPdf(key: string): Promise<Buffer> {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  ensureStorageAvailable();
  if (hasPrivateObjectStorageConfigured()) {
    const result = await requestObject("GET", key);
    if (!result) throw new Error("Original PDF object was not found.");
    return result;
  }
  return readFile(localFilePath(key));
}

export async function deleteOriginalPdf(key: string): Promise<void> {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  ensureStorageAvailable();
  if (hasPrivateObjectStorageConfigured()) {
    await requestObject("DELETE", key);
    return;
  }
  await rm(localFilePath(key), { force: true });
}
