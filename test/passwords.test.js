import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword } from "../server/passwords.js";

test("password hashes are salted and verify without storing plaintext", async () => {
  const password = "my-secure-noor-chat-pass7";
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first, password);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword("wrong-password-7", first), false);
});

test("legacy accounts without a password cannot pass password verification", async () => {
  assert.equal(await verifyPassword("legacy-account-password", null), false);
});
