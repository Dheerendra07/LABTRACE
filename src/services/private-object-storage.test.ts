import { describe, expect, it } from "vitest";
import {
  buildOriginalPdfStorageKey,
  getPrivateStorageMode,
  isSafeOriginalPdfStorageKey
} from "./private-object-storage";

const workspaceId = "123e4567-e89b-12d3-a456-426614174000";
const sourceKey = "123e4567-e89b-12d3-a456-426614174001";

describe("private original-file storage", () => {
  it("builds a workspace-scoped, non-user-controlled object key", () => {
    expect(buildOriginalPdfStorageKey(workspaceId, sourceKey)).toBe(
      `workspaces/${workspaceId}/sources/${sourceKey}.pdf`
    );
  });

  it("rejects malformed workspace and source identifiers", () => {
    expect(() => buildOriginalPdfStorageKey("../other-workspace", sourceKey))
      .toThrow("must be UUIDs");
    expect(() => buildOriginalPdfStorageKey(workspaceId, "../../private.pdf"))
      .toThrow("must be UUIDs");
  });

  it("only accepts the expected workspace/source key shape", () => {
    const safeKey = buildOriginalPdfStorageKey(workspaceId, sourceKey);
    expect(isSafeOriginalPdfStorageKey(safeKey)).toBe(true);
    expect(isSafeOriginalPdfStorageKey(`workspaces/${workspaceId}/../../secret.pdf`)).toBe(false);
    expect(isSafeOriginalPdfStorageKey(`workspaces/${workspaceId}/sources/${sourceKey}.txt`)).toBe(false);
  });

  it("reports storage mode without exposing credentials", () => {
    expect(["s3_compatible", "local_development_only", "disabled_missing_configuration"])
      .toContain(getPrivateStorageMode());
  });
});
