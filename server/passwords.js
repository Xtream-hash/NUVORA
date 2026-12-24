import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);
const keyLength = 64;
const parameters = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await deriveKey(password, salt, keyLength, parameters);
  return `${salt.toString("base64url")}:${derived.toString("base64url")}`;
}

export async function verifyPassword(password, stored) {
  const [saltText, keyText] = typeof stored === "string" ? stored.split(":") : [];
  if (!saltText || !keyText) {
    await deriveKey(password, Buffer.alloc(16), keyLength, parameters);
    return false;
  }
  let salt;
  let expected;
  try {
    salt = Buffer.from(saltText, "base64url");
    expected = Buffer.from(keyText, "base64url");
  } catch {
    return false;
  }
  if (salt.length !== 16 || expected.length !== keyLength) return false;
  const actual = await deriveKey(password, salt, keyLength, parameters);
  return timingSafeEqual(actual, expected);
}
