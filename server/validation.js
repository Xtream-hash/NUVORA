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
