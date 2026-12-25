import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeUsername,
  normalizeEmail,
  validGroupName,
  validPassword,
  validMessage,
  validNativeEnvelope,
  validNativeGroupEnvelopes,
  validNativePublicKey,
  validNickname,
  validReport,
  validUserId,
} from "../server/validation.js";

test("nickname validation trims and normalizes whitespace", () => {
  assert.equal(validNickname("  Noor   Chat "), "Noor Chat");
  assert.equal(validNickname("x"), null);
  assert.equal(validNickname("a".repeat(33)), null);
  assert.equal(validNickname("Noor\nChat"), null);
});

test("group names are normalized and limited to 2–48 safe characters", () => {
  assert.equal(validGroupName("  Noor   friends "), "Noor friends");
  assert.equal(validGroupName("x"), null);
  assert.equal(validGroupName("x".repeat(49)), null);
  assert.equal(validGroupName("Noor\nfriends"), null);
});

test("message validation rejects empty and oversized messages", () => {
  assert.equal(validMessage("  hello  "), "hello");
  assert.equal(validMessage("  "), null);
  assert.equal(validMessage("a".repeat(2001)), null);
});

test("user ids must be UUIDs", () => {
  assert.equal(validUserId("123e4567-e89b-42d3-a456-426614174000"), true);
  assert.equal(validUserId("../adminxtream"), false);
});

test("usernames start with four letters, contain a number, and normalize to lowercase", () => {
  assert.equal(normalizeUsername("  Noor_7 "), "noor_7");
  assert.equal(normalizeUsername("noor"), null);
  assert.equal(normalizeUsername("noorchat"), null);
  assert.equal(normalizeUsername("123noor"), null);
  assert.equal(normalizeUsername("noo7"), null);
  assert.equal(normalizeUsername("noor name7"), null);
});

test("reports require a useful description and enforce a size limit", () => {
  assert.equal(validReport("  Please review this behavior.  "), "Please review this behavior.");
  assert.equal(validReport("short"), null);
  assert.equal(validReport("x".repeat(2001)), null);
});

test("passwords require 12–128 characters and letters plus numbers", () => {
  assert.equal(validPassword("secure-chat-pass7"), "secure-chat-pass7");
  assert.equal(validPassword("short7"), null);
  assert.equal(validPassword("letters-only-password"), null);
  assert.equal(validPassword("123456789012"), null);
  assert.equal(validPassword("a".repeat(129)), null);
});

test("recovery email validation normalizes valid email addresses", () => {
  assert.equal(normalizeEmail("  Noor@Example.com "), "noor@example.com");
  assert.equal(normalizeEmail("invalid"), null);
});

test("native encrypted envelope validation rejects plaintext and malformed fields", () => {
  const envelope = {
    version: 1,
    algorithm: "RSA-OAEP-256+A256GCM",
    key: "A".repeat(342),
    iv: "A".repeat(16),
    ciphertext: "A".repeat(24),
    sender_signature: "A".repeat(342),
  };
  assert.equal(validNativeEnvelope(envelope), true);
  assert.equal(validNativeEnvelope({ ...envelope, algorithm: "plaintext" }), false);
  assert.equal(validNativeEnvelope({ ...envelope, iv: "short" }), false);
  assert.equal(validNativeEnvelope({ ...envelope, ciphertext: "contains spaces " }), false);
  assert.equal(validNativeEnvelope("message text"), false);
});

test("native group envelope validation requires unique members and matching group context", () => {
  const groupId = "8d147d4e-6593-4c0d-944d-415579cc3f10";
  const recipientId = "e2acdcb3-bf64-46cb-9b49-e2a2de9a0957";
  const envelope = {
    version: 1,
    algorithm: "RSA-OAEP-256+A256GCM",
    context_id: groupId,
    key: "A".repeat(342),
    iv: "A".repeat(16),
    ciphertext: "A".repeat(24),
    sender_signature: "A".repeat(342),
  };
  assert.equal(validNativeGroupEnvelopes(groupId, [{ recipientId, envelope }]), true);
  assert.equal(
    validNativeGroupEnvelopes(groupId, [
      { recipientId, envelope },
      { recipientId, envelope },
    ]),
    false,
  );
  assert.equal(
    validNativeGroupEnvelopes(groupId, [{
      recipientId,
      envelope: { ...envelope, context_id: "a5e69d5d-78c4-4e77-8f08-6b7457ef33e8" },
    }]),
    false,
  );
});

test("native public key validation enforces bounded base64 data", () => {
  assert.equal(validNativePublicKey("A".repeat(392)), true);
  assert.equal(validNativePublicKey("short"), false);
  assert.equal(validNativePublicKey("A".repeat(300) + "!"), false);
  assert.equal(validNativePublicKey("A".repeat(4097)), false);
});
