/**
 * Password verification is the gate in front of every workspace, and its failure mode is
 * silent: a verifier that returns true too easily still looks like a working sign-in.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { hashPassword, verifyPassword } from "../lib/auth/password.ts";

describe("password hashing", () => {
  it("accepts the correct password", async () => {
    const hash = await hashPassword("correct horse battery staple");
    assert.equal(await verifyPassword("correct horse battery staple", hash), true);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("correct horse battery staple");
    assert.equal(await verifyPassword("correct horse battery stapl", hash), false);
    assert.equal(await verifyPassword("", hash), false);
  });

  it("salts each hash, so identical passwords do not collide", async () => {
    const first = await hashPassword("same password");
    const second = await hashPassword("same password");
    assert.notEqual(first, second);
    assert.equal(await verifyPassword("same password", second), true);
  });

  it("rejects rather than throws on a malformed stored hash", async () => {
    for (const stored of ["", "plaintext", "scrypt:only-two", "bcrypt:aaaa:bbbb", "scrypt::"]) {
      assert.equal(await verifyPassword("anything", stored), false, `stored: ${stored}`);
    }
  });
});
