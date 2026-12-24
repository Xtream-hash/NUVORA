export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validNickname(value) {
  if (typeof value !== "string") return null;
  if (/[\u0000-\u001f\u007f]/u.test(value)) return null;
  const nickname = value.trim().replace(/\s+/g, " ");
  if (nickname.length < 2 || nickname.length > 32) return null;
  return nickname;
}

export function validMessage(value) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  if (body.length === 0 || body.length > 2000) return null;
  return body;
}

export function validUserId(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}
