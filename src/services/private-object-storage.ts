import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { env } from "../config/env";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type PrivateStorageMode = "s3_compatible" | "local_development_only" | "disabled_missing_configuration";

let client: S3Client | undefined;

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

function getS3Client(): S3Client {
  if (!hasPrivateObjectStorageConfigured()) {
    throw new Error("Private object storage is not configured.");
  }
  if (!client) {
    client = new S3Client({
      region: env.OBJECT_STORAGE_REGION,
      endpoint: env.OBJECT_STORAGE_ENDPOINT,
      forcePathStyle: true,
      maxAttempts: 3,
      credentials: {
        accessKeyId: env.OBJECT_STORAGE_ACCESS_KEY_ID!,
        secretAccessKey: env.OBJECT_STORAGE_SECRET_ACCESS_KEY!
      }
    });
  }
  return client;
}

function ensureStorageAvailable(): void {
  if (hasPrivateObjectStorageConfigured()) return;
  if (env.NODE_ENV === "production") {
    throw new Error("Private object storage is not configured. PDF uploads are disabled in production until OBJECT_STORAGE_ENDPOINT, OBJECT_STORAGE_BUCKET, OBJECT_STORAGE_ACCESS_KEY_ID and OBJECT_STORAGE_SECRET_ACCESS_KEY are set.");
  }
}

function providerError(operation: string, error: unknown): Error {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  return new Error(`Private object storage ${operation} failed (${errorName}).`);
}

export async function putOriginalPdf(key: string, buffer: Buffer): Promise<void> {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  ensureStorageAvailable();
  if (hasPrivateObjectStorageConfigured()) {
    try {
      await getS3Client().send(new PutObjectCommand({
        Bucket: env.OBJECT_STORAGE_BUCKET!,
        Key: key,
        Body: buffer,
        ContentType: "application/pdf"
      }));
      return;
    } catch (error) {
      throw providerError("upload", error);
    }
  }

  const filePath = localFilePath(key);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, buffer, { flag: "wx", mode: 0o600 });
}

export async function getOriginalPdf(key: string): Promise<Buffer> {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  ensureStorageAvailable();
  if (hasPrivateObjectStorageConfigured()) {
    try {
      const response = await getS3Client().send(new GetObjectCommand({
        Bucket: env.OBJECT_STORAGE_BUCKET!,
        Key: key
      }));
      if (!response.Body) throw new Error("Original PDF object was not found.");
      return Buffer.from(await response.Body.transformToByteArray());
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      if (errorName === "NoSuchKey" || errorName === "NotFound") {
        throw new Error("Original PDF object was not found.");
      }
      throw providerError("download", error);
    }
  }
  return readFile(localFilePath(key));
}

export async function deleteOriginalPdf(key: string): Promise<void> {
  if (!isSafeOriginalPdfStorageKey(key)) throw new Error("Invalid original PDF storage key.");
  ensureStorageAvailable();
  if (hasPrivateObjectStorageConfigured()) {
    try {
      await getS3Client().send(new DeleteObjectCommand({
        Bucket: env.OBJECT_STORAGE_BUCKET!,
        Key: key
      }));
      return;
    } catch (error) {
      throw providerError("delete", error);
    }
  }
  await rm(localFilePath(key), { force: true });
}
