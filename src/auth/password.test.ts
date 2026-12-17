import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

describe("scrypt password hashing", () => {
  it("verifies the correct password without storing plaintext", async () => {
    const password = "LABTRACE test password with enough length";
    const encoded = await hashPassword(password);
    expect(encoded).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(encoded).not.toContain(password);
    expect(await verifyPassword(password, encoded)).toBe(true);
    expect(await verifyPassword("a different password", encoded)).toBe(false);
  });

  it("rejects weak passwords and malformed hashes", async () => {
    await expect(hashPassword("too short")).rejects.toThrow("12 and 128");
    expect(await verifyPassword("password long enough", "not-a-valid-hash")).toBe(false);
  });
});
