export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validNickname(value) {
  if (typeof value !== "string") return null;
  if (/[\u0000-\u001f\u007f]/u.test(value)) return null;
  const nickname = value.trim().replace(/\s+/g, " ");
  if (nickname.length < 2 || nickname.length > 32) return null;
  return nickname;
}

export function validGroupName(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 48) return null;
  return name;
}

export function normalizeUsername(value) {
  if (typeof value !== "string") return null;
  const username = value.trim().toLowerCase();
  if (username.length < 5 || username.length > 32) return null;
  if (!/^[a-z]{4,}[a-z0-9_]*$/.test(username) || !/\d/.test(username)) return null;
  return username;
}

export function validPassword(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128) return null;
  if (!/[a-z]/i.test(value) || !/\d/.test(value)) return null;
  return value;
}

export function normalizeEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function validMessage(value) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  if (body.length === 0 || body.length > 2000) return null;
  return body;
}

export function validReport(value) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  if (body.length < 10 || body.length > 2000) return null;
  return body;
}

export function validUserId(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function validNativeEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.version !== 1 || value.algorithm !== "RSA-OAEP-256+A256GCM") {
    return false;
  }
  return typeof value.key === "string" && value.key.length >= 256 && value.key.length <= 1024 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.key) &&
    typeof value.iv === "string" && value.iv.length === 16 &&
    /^[A-Za-z0-9+/]{16}$/.test(value.iv) &&
    typeof value.ciphertext === "string" && value.ciphertext.length >= 24 &&
    value.ciphertext.length <= 14_000_000 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.ciphertext) &&
    typeof value.sender_signature === "string" &&
    value.sender_signature.length >= 300 && value.sender_signature.length <= 1024 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.sender_signature);
}

export function validNativeGroupEnvelopes(groupId, entries) {
  if (!validUserId(groupId) || !Array.isArray(entries) || entries.length < 1 || entries.length > 49) {
    return false;
  }
  const recipients = new Set();
  return entries.every((entry) => {
    if (!entry || !validUserId(entry.recipientId) || recipients.has(entry.recipientId) ||
        !validNativeEnvelope(entry.envelope) || entry.envelope.context_id !== groupId) {
      return false;
    }
    recipients.add(entry.recipientId);
    return true;
  });
}

export function validNativePublicKey(value) {
  return typeof value === "string" && value.length >= 300 && value.length <= 4096 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}
