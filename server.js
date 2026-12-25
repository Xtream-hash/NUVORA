import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import express from "express";
import pg from "pg";
import { Server as SocketServer } from "socket.io";
import { hashPassword, verifyPassword } from "./server/passwords.js";
import {
  normalizeEmail,
  normalizeUsername,
  validGroupName,
  validMessage,
  validNativeEnvelope,
  validNativeGroupEnvelopes,
  validNativePublicKey,
  validNickname,
  validPassword,
  validReport,
  validUserId,
} from "./server/validation.js";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required. Configure a PostgreSQL database before starting Noor Chat.");
}

const pool = new Pool({
  connectionString: databaseUrl,
  ssl: process.env.DATABASE_SSL === "true" ? true : undefined,
});
pool.on("error", (error) => {
  console.error("Unexpected idle database connection error:", error);
});
const app = express();
const server = createServer(app);
const io = new SocketServer(server, { serveClient: true });
const publicDir = path.join(__dirname, "public");
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const adminLoginAttempts = new Map();
const accountLoginAttempts = new Map();
const resetRequestAttempts = new Map();
const usernameCheckAttempts = new Map();
const userActionAttempts = new Map();
const nativeMessageAttempts = new Map();
const adminSessionCookie = "noor_admin_session";
const adminSessionLifetimeMs = 60 * 60 * 1000;
const mediaTypes = {
  image: new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  voice: new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"]),
  video: new Set(["video/mp4", "video/webm"]),
};
const maxImageBytes = 2 * 1024 * 1024;
const maxVideoBytes = 10 * 1024 * 1024;
const maxAudioBytes = 2 * 1024 * 1024;

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), geolocation=(), payment=()",
    "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data: blob:; media-src 'self' data: blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  });
  next();
});
app.use(express.json({ limit: "16mb" }));

function bearerToken(req) {
  const value = req.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

async function findUserByToken(token) {
  if (!token || token.length > 256) return null;
  const { rows } = await pool.query(
    "SELECT id, username, nickname, banned FROM users WHERE token_hash = $1",
    [hashToken(token)],
  );
  return rows[0] || null;
}

async function requireUser(req, res, next) {
  try {
    const user = await findUserByToken(bearerToken(req));
    if (!user) return res.status(401).json({ error: "Your account could not be verified." });
    if (user.banned) return res.status(403).json({ error: "This account has been banned." });
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

function equalSecret(left, right) {
  if (!left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function getClientKey(req) {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function readMedia(base64, maxBytes) {
  if (typeof base64 !== "string" || base64.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    return null;
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    return null;
  }
  const media = Buffer.from(base64, "base64");
  return media.length > 0 && media.length <= maxBytes ? media : null;
}

function mediaDataUrl(mediaType, base64) {
  return base64 ? `data:${mediaType};base64,${base64}` : null;
}

function mediaMessageUrl(messageId) {
  return `/api/messages/${encodeURIComponent(messageId)}/media`;
}

function withMediaUrl(row) {
  return {
    ...row,
    media_url: row.media_type ? mediaMessageUrl(row.id) : null,
  };
}

async function joinUserToGroup(userId, groupId) {
  const sockets = await io.in(`user:${userId}`).fetchSockets();
  await Promise.all(sockets.map((socket) => socket.join(`group:${groupId}`)));
}

function allowAttempt(store, key, maximum, windowMs) {
  const now = Date.now();
  let entry = store.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    store.set(key, entry);
  }
  if (store.size > 10000) {
    for (const [entryKey, value] of store) {
      if (value.resetAt <= now) store.delete(entryKey);
    }
  }
  if (entry.count >= maximum) return false;
  entry.count += 1;
  return true;
}

function loginRateLimit(req, res, next) {
  const now = Date.now();
  const key = getClientKey(req);
  let attempt = adminLoginAttempts.get(key);
  if (!attempt || attempt.resetAt <= now) {
    attempt = { failures: 0, resetAt: now + 15 * 60 * 1000 };
    adminLoginAttempts.set(key, attempt);
  }
  if (adminLoginAttempts.size > 10000) {
    for (const [ip, value] of adminLoginAttempts) {
      if (value.resetAt <= now) adminLoginAttempts.delete(ip);
    }
  }
  if (attempt.failures >= 5) {
    return res.status(429).json({ error: "Too many login attempts. Please wait 15 minutes." });
  }
  req.loginAttempt = attempt;
  next();
}

function sameOrigin(req) {
  const origin = req.get("origin");
  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;
  if (!origin) return !fetchSite || fetchSite === "same-origin";
  return origin === `${req.protocol}://${req.get("host")}`;
}

async function requireAdmin(req, res, next) {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin admin requests are not allowed." });
  const token = getAdminSessionToken(req);
  if (!token || token.length > 128) return res.status(401).json({ error: "Admin authentication is required." });
  try {
    const { rows } = await pool.query(
      "SELECT token_hash FROM admin_sessions WHERE token_hash = $1 AND expires_at > NOW()",
      [hashToken(token)],
    );
    if (!rows[0]) return res.status(401).json({ error: "Admin session expired. Please sign in again." });
    req.adminSessionHash = rows[0].token_hash;
    next();
  } catch (error) {
    next(error);
  }
}

function sendAdminCookie(res, token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.set(
    "Set-Cookie",
    `${adminSessionCookie}=${token}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=3600${secure}`,
  );
}

function clearAdminCookie(res) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.set(
    "Set-Cookie",
    `${adminSessionCookie}=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secure}`,
  );
}

function getAdminSessionToken(req) {
  return (req.get("cookie") || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${adminSessionCookie}=`))
    ?.slice(adminSessionCookie.length + 1);
}

app.get("/api/health", async (_req, res, next) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/session", async (req, res, next) => {
  if (!sameOrigin(req)) return res.status(403).json({ authenticated: false });
  const token = getAdminSessionToken(req);
  if (!token || token.length > 128) return res.json({ authenticated: false });
  try {
    const { rows } = await pool.query(
      "SELECT 1 FROM admin_sessions WHERE token_hash = $1 AND expires_at > NOW()",
      [hashToken(token)],
    );
    res.json({ authenticated: rows.length > 0 });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/login", loginRateLimit, async (req, res, next) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin admin requests are not allowed." });
  const phone = typeof req.body?.phone === "string"
    ? req.body.phone.replace(/[^\d+]/g, "")
    : "";
  const email = typeof req.body?.email === "string"
    ? req.body.email.trim().toLowerCase()
    : "";
  const key = typeof req.body?.key === "string" ? req.body.key : "";
  const configuredPhone = (process.env.ADMIN_PHONE || "").replace(/[^\d+]/g, "");
  const configuredEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const configuredKey = process.env.ADMIN_KEY || "";

  if (!configuredPhone || !configuredEmail || !configuredKey) {
    return res.status(503).json({ error: "Admin login is not configured on this server." });
  }

  const valid =
    equalSecret(phone, configuredPhone) &&
    equalSecret(email, configuredEmail) &&
    equalSecret(key, configuredKey);
  if (!valid) {
    req.loginAttempt.failures += 1;
    return res.status(401).json({ error: "The phone, email, or admin key is incorrect." });
  }

  req.loginAttempt.failures = 0;
  try {
    await pool.query("DELETE FROM admin_sessions WHERE expires_at <= NOW()");
    const token = randomBytes(32).toString("base64url");
    await pool.query(
      "INSERT INTO admin_sessions (token_hash, expires_at) VALUES ($1, NOW() + ($2 * INTERVAL '1 millisecond'))",
      [hashToken(token), adminSessionLifetimeMs],
    );
    sendAdminCookie(res, token);
    res.json({ authenticated: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/logout", requireAdmin, async (req, res, next) => {
  try {
    await pool.query("DELETE FROM admin_sessions WHERE token_hash = $1", [req.adminSessionHash]);
    clearAdminCookie(res);
    res.json({ authenticated: false });
  } catch (error) {
    next(error);
  }
});

app.post("/api/login", async (req, res, next) => {
  const username = normalizeUsername(req.body?.username);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const key = `${getClientKey(req)}:${username || "invalid"}`;
  if (!allowAttempt(accountLoginAttempts, key, 8, 15 * 60 * 1000)) {
    return res.status(429).json({ error: "Too many sign-in attempts. Please wait 15 minutes." });
  }
  if (!username || password.length > 128) {
    await verifyPassword(password.slice(0, 128), null);
    return res.status(401).json({ error: "Username or password is incorrect." });
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, username, nickname, banned, password_hash, profile_photo_type,
              encode(profile_photo_data, 'base64') AS profile_photo_base64
       FROM users WHERE LOWER(username) = $1`,
      [username],
    );
    const user = rows[0];
    const passwordMatches = await verifyPassword(password, user?.password_hash);
    if (!user || !passwordMatches || user.banned) {
      return res.status(401).json({ error: "Username or password is incorrect. If this account has no password yet, request account recovery." });
    }
    const token = randomBytes(32).toString("base64url");
    await pool.query(
      "UPDATE users SET token_hash = $2, last_seen_at = NOW() - INTERVAL '2 minutes' WHERE id = $1",
      [user.id, hashToken(token)],
    );
    accountLoginAttempts.delete(key);
    res.json({
      id: user.id,
      username: user.username,
      nickname: user.nickname,
      photo_url: mediaDataUrl(user.profile_photo_type, user.profile_photo_base64),
      token,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/password-reset-requests", async (req, res, next) => {
  const username = normalizeUsername(req.body?.username);
  const recoveryEmail = normalizeEmail(req.body?.recoveryEmail);
  const details = typeof req.body?.details === "string" ? req.body.details.trim().slice(0, 1000) : "";
  if (!allowAttempt(resetRequestAttempts, getClientKey(req), 3, 60 * 60 * 1000)) {
    return res.status(429).json({ error: "Too many recovery requests. Try again later." });
  }
  if (!username || !recoveryEmail) {
    return res.status(400).json({ error: "Enter a valid username and recovery email address." });
  }
  try {
    const { rows } = await pool.query(
      "SELECT id FROM users WHERE LOWER(username) = $1 AND banned = FALSE",
      [username],
    );
    if (rows[0]) {
      await pool.query(
        `INSERT INTO password_reset_requests (id, user_id, recovery_email, details)
         VALUES ($1, $2, $3, $4)`,
        [randomUUID(), rows[0].id, recoveryEmail, details || null],
      );
    }
    res.status(202).json({
      message: "If the account exists, your recovery request has been sent for administrator review.",
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/password-reset", async (req, res, next) => {
  if (!allowAttempt(resetRequestAttempts, `reset:${getClientKey(req)}`, 8, 60 * 60 * 1000)) {
    return res.status(429).json({ error: "Too many reset attempts. Try again later." });
  }
  const username = normalizeUsername(req.body?.username);
  const resetToken = typeof req.body?.resetToken === "string" ? req.body.resetToken : "";
  const password = validPassword(req.body?.password);
  if (!username || resetToken.length < 32 || resetToken.length > 128 || !password) {
    return res.status(400).json({ error: "Enter the username, approved reset code, and a valid new password." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT r.id AS request_id, u.id AS user_id, u.nickname,
              u.profile_photo_type,
              encode(u.profile_photo_data, 'base64') AS profile_photo_base64
       FROM password_reset_requests r
       JOIN users u ON u.id = r.user_id
       WHERE LOWER(u.username) = $1 AND r.reset_token_hash = $2
         AND r.status = 'approved' AND r.token_expires_at > NOW() AND u.banned = FALSE
       FOR UPDATE OF r, u`,
      [username, hashToken(resetToken)],
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "That recovery code is invalid or expired. Contact support if you need help." });
    }
    const token = randomBytes(32).toString("base64url");
    const passwordHash = await hashPassword(password);
    await client.query(
      "UPDATE users SET password_hash = $2, token_hash = $3 WHERE id = $1",
      [rows[0].user_id, passwordHash, hashToken(token)],
    );
    await client.query(
      `UPDATE password_reset_requests
       SET status = 'used', reset_token_hash = NULL, token_expires_at = NULL, reviewed_at = NOW()
       WHERE id = $1`,
      [rows[0].request_id],
    );
    await client.query("COMMIT");
    res.json({
      id: rows[0].user_id,
      username,
      nickname: rows[0].nickname,
      photo_url: mediaDataUrl(rows[0].profile_photo_type, rows[0].profile_photo_base64),
      token,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.post("/api/users", async (req, res, next) => {
  try {
    if (!allowAttempt(userActionAttempts, `register:${getClientKey(req)}`, 10, 60 * 60 * 1000)) {
      return res.status(429).json({ error: "Too many registration attempts. Please try again later." });
    }
    const nickname = validNickname(req.body?.nickname);
    const username = normalizeUsername(req.body?.username);
    const password = validPassword(req.body?.password);
    const termsAccepted = req.body?.termsAccepted === true;
    const privacyAccepted = req.body?.privacyAccepted === true;
    const guidelinesAccepted = req.body?.guidelinesAccepted === true;
    if (!nickname) {
      return res.status(400).json({ error: "Choose a nickname between 2 and 32 characters." });
    }
    if (!username) {
      return res.status(400).json({
        error: "Username must start with at least 4 letters, contain at least one number, and be 5–32 characters.",
      });
    }
    if (!password) {
      return res.status(400).json({
        error: "Password must be 12–128 characters and include at least one letter and one number.",
      });
    }
    if (!termsAccepted || !privacyAccepted || !guidelinesAccepted) {
      return res.status(400).json({ error: "Accept the Terms, Privacy Policy, and Community Guidelines first." });
    }

    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const passwordHash = await hashPassword(password);
    try {
      await pool.query(
        `INSERT INTO users
         (id, username, nickname, token_hash, password_hash,
          terms_accepted_at, privacy_accepted_at, guidelines_accepted_at)
         VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), NOW())`,
        [id, username, nickname, hashToken(token), passwordHash],
      );
    } catch (error) {
      if (error.code === "23505" && error.constraint?.includes("username")) {
        return res.status(409).json({ error: "That username is already taken." });
      }
      throw error;
    }
    res.status(201).json({ id, username, nickname, token });
  } catch (error) {
    next(error);
  }
});

app.post("/api/logout", requireUser, async (req, res, next) => {
  try {
    await pool.query(
      "UPDATE users SET token_hash = $2, last_seen_at = NOW() WHERE id = $1",
      [req.user.id, hashToken(randomBytes(32).toString("base64url"))],
    );
    res.json({ authenticated: false });
  } catch (error) {
    next(error);
  }
});

app.get("/api/me", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, username, nickname, profile_photo_type, show_last_seen,
              last_seen_at > NOW() - INTERVAL '90 seconds' AS online,
              CASE WHEN show_last_seen THEN last_seen_at ELSE NULL END AS last_seen_at,
              encode(profile_photo_data, 'base64') AS profile_photo_base64
       FROM users WHERE id = $1`,
      [req.user.id],
    );
    const profile = rows[0];
    res.json({
      id: profile.id,
      username: profile.username,
      nickname: profile.nickname,
      photo_url: mediaDataUrl(profile.profile_photo_type, profile.profile_photo_base64),
      online: profile.show_last_seen ? profile.online : null,
      last_seen_at: profile.last_seen_at,
      show_last_seen: profile.show_last_seen,
    });
  } catch (error) {
    next(error);
  }
});

app.put("/api/me/photo", requireUser, async (req, res, next) => {
  const mediaType = req.body?.mediaType;
  const base64 = req.body?.base64;
  const media = readMedia(base64, maxImageBytes);
  if (!media || !mediaTypes.image.has(mediaType)) {
    return res.status(400).json({ error: "Choose a supported image up to 2 MB." });
  }
  try {
    await pool.query(
      "UPDATE users SET profile_photo_type = $2, profile_photo_data = $3 WHERE id = $1",
      [req.user.id, mediaType, media],
    );
    const photoUrl = mediaDataUrl(mediaType, base64);
    io.emit("profile:updated", { id: req.user.id });
    res.json({ photo_url: photoUrl });
  } catch (error) {
    next(error);
  }
});

app.get("/api/native/settings", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      "SELECT show_last_seen FROM users WHERE id = $1",
      [req.user.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "Account was not found." });
    res.json({ show_last_seen: rows[0].show_last_seen });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/native/settings", requireUser, async (req, res, next) => {
  if (typeof req.body?.showLastSeen !== "boolean") {
    return res.status(400).json({ error: "Choose whether last-seen visibility is enabled." });
  }
  try {
    const { rows } = await pool.query(
      "UPDATE users SET show_last_seen = $2 WHERE id = $1 RETURNING show_last_seen",
      [req.user.id, req.body.showLastSeen],
    );
    if (!rows[0]) return res.status(404).json({ error: "Account was not found." });
    res.json({ show_last_seen: rows[0].show_last_seen });
  } catch (error) {
    next(error);
  }
});

app.post("/api/native/presence", requireUser, async (req, res, next) => {
  try {
    await pool.query("UPDATE users SET last_seen_at = NOW() WHERE id = $1", [req.user.id]);
    res.json({ status: "ok" });
  } catch (error) {
    next(error);
  }
});

app.put("/api/native/key", requireUser, async (req, res, next) => {
  const publicKey = req.body?.publicKey;
  if (!validNativePublicKey(publicKey)) {
    return res.status(400).json({ error: "A valid RSA public key is required." });
  }
  try {
    await pool.query("UPDATE users SET native_public_key = $2 WHERE id = $1", [req.user.id, publicKey]);
    res.json({ registered: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/native/users/:userId/key", requireUser, async (req, res, next) => {
  if (!validUserId(req.params.userId)) return res.status(400).json({ error: "Invalid user ID." });
  try {
    const { rows } = await pool.query(
      `SELECT native_public_key, show_last_seen,
              last_seen_at > NOW() - INTERVAL '90 seconds' AS online,
              CASE WHEN show_last_seen THEN last_seen_at ELSE NULL END AS last_seen_at
       FROM users WHERE id = $1 AND banned = FALSE`,
      [req.params.userId],
    );
    if (!rows[0]) return res.status(404).json({ error: "That account is unavailable." });
    if (!rows[0].native_public_key) {
      return res.status(409).json({ error: "This account has not registered a native encryption key yet." });
    }
    res.json({
      public_key: rows[0].native_public_key,
      online: rows[0].show_last_seen ? rows[0].online : null,
      last_seen_at: rows[0].last_seen_at,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/native/messages", requireUser, async (req, res, next) => {
  const { messageId, recipientId, envelope } = req.body || {};
  if (!validUserId(messageId) || !validUserId(recipientId) ||
      recipientId === req.user.id || !validNativeEnvelope(envelope) || envelope.context_id != null) {
    return res.status(400).json({ error: "A valid recipient and encrypted message envelope are required." });
  }
  if (!allowAttempt(nativeMessageAttempts, req.user.id, 60, 60 * 1000)) {
    return res.status(429).json({ error: "Too many messages. Please wait before sending more." });
  }
  try {
    const { rows: senders } = await pool.query(
      "SELECT id FROM users WHERE id = $1 AND native_public_key IS NOT NULL",
      [req.user.id],
    );
    if (!senders[0]) return res.status(409).json({ error: "Register this device's encryption key before sending messages." });
    const { rows: recipients } = await pool.query(
      "SELECT id FROM users WHERE id = $1 AND banned = FALSE AND native_public_key IS NOT NULL",
      [recipientId],
    );
    if (!recipients[0]) return res.status(409).json({ error: "The recipient cannot receive native encrypted messages yet." });
    const { rows: usage } = await pool.query(
      `SELECT COALESCE(SUM(pg_column_size(encrypted_envelope)), 0)::bigint AS pending_bytes
       FROM native_inbox
       WHERE recipient_id = $1 AND encrypted_envelope IS NOT NULL AND expires_at > NOW()`,
      [recipientId],
    );
    const envelopeSize = Buffer.byteLength(JSON.stringify(envelope));
    if (Number(usage[0].pending_bytes) + envelopeSize > 32 * 1024 * 1024) {
      return res.status(429).json({ error: "The recipient's offline inbox is full. Try again later." });
    }
    const { rows } = await pool.query(
      `INSERT INTO native_inbox (id, sender_id, recipient_id, encrypted_envelope)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (id, recipient_id) DO UPDATE SET id = EXCLUDED.id
         WHERE native_inbox.sender_id = EXCLUDED.sender_id
           AND native_inbox.conversation_id IS NULL
       RETURNING id, created_at,
         CASE WHEN encrypted_envelope IS NULL THEN 'delivered' ELSE 'queued' END AS status`,
      [messageId, req.user.id, recipientId, JSON.stringify(envelope)],
    );
    if (!rows[0]) return res.status(409).json({ error: "That message ID has already been used." });
    res.status(202).json({
      id: rows[0].id,
      created_at: rows[0].created_at,
      status: rows[0].status,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/native/groups/:groupId/messages", requireUser, async (req, res, next) => {
  const { groupId } = req.params;
  const { messageId, envelopes } = req.body || {};
  if (!validUserId(groupId) || !validUserId(messageId) ||
      !validNativeGroupEnvelopes(groupId, envelopes) ||
      envelopes.some(({ envelope }) => Buffer.byteLength(JSON.stringify(envelope)) > 64 * 1024)) {
    return res.status(400).json({ error: "A valid group and recipient-specific encrypted envelopes are required." });
  }
  if (!allowAttempt(nativeMessageAttempts, req.user.id, 60, 60 * 1000)) {
    return res.status(429).json({ error: "Too many messages. Please wait before sending more." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: members } = await client.query(
      `SELECT gm.user_id, u.native_public_key
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id AND u.banned = FALSE
       WHERE gm.group_id = $1
       FOR SHARE OF gm, u`,
      [groupId],
    );
    if (!members.some(({ user_id }) => user_id === req.user.id)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Join this group before sending encrypted messages." });
    }
    const recipients = members.filter(({ user_id }) => user_id !== req.user.id);
    if (recipients.length < 1 || recipients.length !== envelopes.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Refresh the group member list and retry the message." });
    }
    const envelopeByRecipient = new Map(envelopes.map((entry) => [entry.recipientId, entry.envelope]));
    if (recipients.some(({ user_id, native_public_key }) =>
      !native_public_key || !envelopeByRecipient.has(user_id))) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Every group member needs a registered native encryption key." });
    }

    const recipientIds = recipients.map(({ user_id }) => user_id);
    const { rows: usage } = await client.query(
      `SELECT recipient_id, COALESCE(SUM(pg_column_size(encrypted_envelope)), 0)::bigint AS pending_bytes
       FROM native_inbox
       WHERE recipient_id = ANY($1::uuid[]) AND encrypted_envelope IS NOT NULL AND expires_at > NOW()
       GROUP BY recipient_id`,
      [recipientIds],
    );
    const pendingByRecipient = new Map(usage.map((row) => [row.recipient_id, Number(row.pending_bytes)]));
    for (const recipientId of recipientIds) {
      const envelope = envelopeByRecipient.get(recipientId);
      if ((pendingByRecipient.get(recipientId) || 0) + Buffer.byteLength(JSON.stringify(envelope)) > 32 * 1024 * 1024) {
        await client.query("ROLLBACK");
        return res.status(429).json({ error: "A group member's offline inbox is full. Try again later." });
      }
      const { rows } = await client.query(
        `INSERT INTO native_inbox (id, sender_id, recipient_id, conversation_id, encrypted_envelope)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (id, recipient_id) DO UPDATE SET id = EXCLUDED.id
           WHERE native_inbox.sender_id = EXCLUDED.sender_id
             AND native_inbox.conversation_id = EXCLUDED.conversation_id
         RETURNING id`,
        [messageId, req.user.id, recipientId, groupId, JSON.stringify(envelope)],
      );
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "That message ID has already been used." });
      }
    }
    await client.query("COMMIT");
    res.status(202).json({ id: messageId, status: "queued" });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.post("/api/native/channels/:channelId/messages", requireUser, async (req, res, next) => {
  const { channelId } = req.params;
  const { messageId, envelopes } = req.body || {};
  if (!validUserId(channelId) || !validUserId(messageId) ||
      !validNativeGroupEnvelopes(channelId, envelopes) ||
      envelopes.some(({ envelope }) => Buffer.byteLength(JSON.stringify(envelope)) > 64 * 1024)) {
    return res.status(400).json({ error: "A valid channel and recipient-specific encrypted envelopes are required." });
  }
  if (!allowAttempt(nativeMessageAttempts, req.user.id, 60, 60 * 1000)) {
    return res.status(429).json({ error: "Too many messages. Please wait before sending more." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: channelRows } = await client.query(
      `SELECT c.id, c.owner_id, cs.role
       FROM channels c
       LEFT JOIN channel_subscriptions cs ON cs.channel_id = c.id AND cs.user_id = $2
       WHERE c.id = $1
       FOR SHARE OF c`,
      [channelId, req.user.id],
    );
    const channel = channelRows[0];
    if (!channel) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "That channel was not found." });
    }
    if (channel.role !== "owner" && channel.role !== "admin") {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Only channel administrators can publish." });
    }
    const { rows: members } = await client.query(
      `SELECT cs.user_id, u.native_public_key
       FROM channel_subscriptions cs
       JOIN users u ON u.id = cs.user_id AND u.banned = FALSE
       WHERE cs.channel_id = $1
       FOR SHARE OF cs, u`,
      [channelId],
    );
    const recipients = members.filter(({ user_id }) => user_id !== req.user.id);
    if (recipients.length < 1 || recipients.length !== envelopes.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Refresh channel subscribers and retry the post." });
    }
    const envelopeByRecipient = new Map(envelopes.map((entry) => [entry.recipientId, entry.envelope]));
    if (recipients.some(({ user_id, native_public_key }) =>
      !native_public_key || !envelopeByRecipient.has(user_id))) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Every subscriber needs a registered native encryption key." });
    }
    const recipientIds = recipients.map(({ user_id }) => user_id);
    const { rows: usage } = await client.query(
      `SELECT recipient_id, COALESCE(SUM(pg_column_size(encrypted_envelope)), 0)::bigint AS pending_bytes
       FROM native_inbox
       WHERE recipient_id = ANY($1::uuid[]) AND encrypted_envelope IS NOT NULL AND expires_at > NOW()
       GROUP BY recipient_id`,
      [recipientIds],
    );
    const pendingByRecipient = new Map(usage.map((row) => [row.recipient_id, Number(row.pending_bytes)]));
    for (const recipientId of recipientIds) {
      const envelope = envelopeByRecipient.get(recipientId);
      if ((pendingByRecipient.get(recipientId) || 0) + Buffer.byteLength(JSON.stringify(envelope)) > 32 * 1024 * 1024) {
        await client.query("ROLLBACK");
        return res.status(429).json({ error: "A subscriber's offline inbox is full. Try again later." });
      }
      const { rows } = await client.query(
        `INSERT INTO native_inbox (id, sender_id, recipient_id, conversation_id, encrypted_envelope)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (id, recipient_id) DO UPDATE SET id = EXCLUDED.id
           WHERE native_inbox.sender_id = EXCLUDED.sender_id
             AND native_inbox.conversation_id = EXCLUDED.conversation_id
         RETURNING id`,
        [messageId, req.user.id, recipientId, channelId, JSON.stringify(envelope)],
      );
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "That message ID has already been used." });
      }
    }
    await client.query("COMMIT");
    res.status(202).json({ id: messageId, status: "queued" });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.get("/api/native/inbox", requireUser, async (req, res, next) => {
  try {
    await pool.query("DELETE FROM native_inbox WHERE expires_at <= NOW()");
    const { rows } = await pool.query(
      `SELECT id, sender_id, conversation_id,
              CASE WHEN conversation_id IS NULL THEN 'direct'
                   WHEN EXISTS (SELECT 1 FROM channels c WHERE c.id = native_inbox.conversation_id)
                   THEN 'channel' ELSE 'group' END AS conversation_type,
              encrypted_envelope, created_at
       FROM native_inbox
       WHERE recipient_id = $1 AND encrypted_envelope IS NOT NULL AND expires_at > NOW()
       ORDER BY created_at
       LIMIT 100`,
      [req.user.id],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.post("/api/native/messages/:messageId/delivered", requireUser, async (req, res, next) => {
  if (!validUserId(req.params.messageId)) return res.status(400).json({ error: "Invalid message ID." });
  try {
    const { rows } = await pool.query(
      `UPDATE native_inbox
       SET encrypted_envelope = NULL, delivered_at = COALESCE(delivered_at, NOW())
       WHERE id = $1 AND recipient_id = $2
       RETURNING id, sender_id, delivered_at`,
      [req.params.messageId, req.user.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "That pending message was not found." });
    io.to(`user:${rows[0].sender_id}`).emit("native:receipt", {
      message_id: rows[0].id,
      status: "delivered",
      at: rows[0].delivered_at,
    });
    res.json({ delivered: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/native/messages/:messageId/read", requireUser, async (req, res, next) => {
  if (!validUserId(req.params.messageId)) return res.status(400).json({ error: "Invalid message ID." });
  try {
    const { rows } = await pool.query(
      `UPDATE native_inbox
       SET read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND recipient_id = $2 AND delivered_at IS NOT NULL
       RETURNING id, sender_id, read_at`,
      [req.params.messageId, req.user.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "That delivered message was not found." });
    io.to(`user:${rows[0].sender_id}`).emit("native:receipt", {
      message_id: rows[0].id,
      status: "read",
      at: rows[0].read_at,
    });
    res.json({ read: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/native/receipts", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id AS message_id, MIN(recipient_id::text)::uuid AS recipient_id,
              CASE WHEN BOOL_AND(read_at IS NOT NULL) THEN 'read' ELSE 'delivered' END AS status,
              MAX(COALESCE(read_at, delivered_at)) AS at
       FROM native_inbox
       WHERE sender_id = $1
       GROUP BY id
       HAVING BOOL_AND(delivered_at IS NOT NULL)
         AND (BOOL_OR(delivered_at IS NOT NULL AND NOT sender_saw_delivery)
           OR BOOL_OR(read_at IS NOT NULL AND NOT sender_saw_read))
       ORDER BY MAX(created_at)`,
      [req.user.id],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.post("/api/native/receipts/ack", requireUser, async (req, res, next) => {
  const messageIds = req.body?.messageIds;
  if (!Array.isArray(messageIds) || messageIds.length > 100 ||
      messageIds.some((id) => !validUserId(id))) {
    return res.status(400).json({ error: "Provide up to 100 valid message IDs." });
  }
  try {
    await pool.query(
      `UPDATE native_inbox
       SET sender_saw_delivery = TRUE,
           sender_saw_read = CASE WHEN read_at IS NOT NULL THEN TRUE ELSE sender_saw_read END
       WHERE sender_id = $1 AND id = ANY($2::uuid[])`,
      [req.user.id, messageIds],
    );
    res.json({ acknowledged: messageIds.length });
  } catch (error) {
    next(error);
  }
});

app.get("/api/channels", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.description, c.is_public, c.owner_id, cs.role,
              COUNT(all_subs.user_id)::int AS subscriber_count
       FROM channel_subscriptions mine
       JOIN channels c ON c.id = mine.channel_id
       JOIN channel_subscriptions all_subs ON all_subs.channel_id = c.id
       JOIN users u ON u.id = all_subs.user_id AND u.banned = FALSE
       JOIN channel_subscriptions cs ON cs.channel_id = c.id AND cs.user_id = $1
       WHERE mine.user_id = $1
       GROUP BY c.id, cs.role
       ORDER BY c.created_at DESC`,
      [req.user.id],
    );
    res.json(rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      is_public: row.is_public,
      owner_id: row.owner_id,
      role: row.role,
      subscriber_count: row.subscriber_count,
    })));
  } catch (error) {
    next(error);
  }
});

app.get("/api/channels/search", requireUser, async (req, res, next) => {
  const query = typeof req.query.name === "string" ? req.query.name.trim().slice(0, 48) : "";
  if (query.length < 2) return res.status(400).json({ error: "Enter at least 2 characters to search channels." });
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.description, c.owner_id,
              COUNT(cs.user_id)::int AS subscriber_count,
              BOOL_OR(cs.user_id = $2) AS is_subscribed
       FROM channels c
       JOIN channel_subscriptions cs ON cs.channel_id = c.id
       JOIN users u ON u.id = cs.user_id AND u.banned = FALSE
       WHERE c.is_public AND POSITION(LOWER($1) IN LOWER(c.name)) > 0
       GROUP BY c.id
       ORDER BY LOWER(c.name), c.created_at DESC`,
      [query, req.user.id],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.post("/api/channels", requireUser, async (req, res, next) => {
  const name = validGroupName(req.body?.name);
  const description = typeof req.body?.description === "string"
    ? req.body.description.trim()
    : "";
  const isPublic = req.body?.isPublic === true;
  const requestedMembers = req.body?.memberIds ?? [];
  if (!name) return res.status(400).json({ error: "Channel names must be 2–48 characters." });
  if (description.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(description)) {
    return res.status(400).json({ error: "Channel descriptions must be at most 500 safe characters." });
  }
  if (!Array.isArray(requestedMembers) || requestedMembers.length > 49 ||
      requestedMembers.some((id) => !validUserId(id) || id === req.user.id) ||
      new Set(requestedMembers).size !== requestedMembers.length ||
      (isPublic && requestedMembers.length)) {
    return res.status(400).json({ error: "Choose up to 49 unique invitees for a private channel." });
  }
  const channelId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: invitees } = await client.query(
      "SELECT id FROM users WHERE id = ANY($1::uuid[]) AND banned = FALSE AND native_public_key IS NOT NULL",
      [requestedMembers],
    );
    if (invitees.length !== requestedMembers.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "One or more invitees are unavailable or have not registered a native encryption key." });
    }
    await client.query(
      "INSERT INTO channels (id, name, description, is_public, owner_id) VALUES ($1, $2, $3, $4, $5)",
      [channelId, name, description, isPublic, req.user.id],
    );
    await client.query(
      `INSERT INTO channel_subscriptions (channel_id, user_id, role)
       SELECT $1, $2, 'owner'
       UNION ALL
       SELECT $1, unnest($3::uuid[]), 'subscriber'`,
      [channelId, req.user.id, requestedMembers],
    );
    await client.query("COMMIT");
    res.status(201).json({
      id: channelId,
      name,
      description,
      is_public: isPublic,
      owner_id: req.user.id,
      role: "owner",
      subscriber_count: requestedMembers.length + 1,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.post("/api/channels/:channelId/subscribe", requireUser, async (req, res, next) => {
  const { channelId } = req.params;
  if (!validUserId(channelId)) return res.status(400).json({ error: "Choose a valid channel." });
  try {
    const { rows } = await pool.query(
      `INSERT INTO channel_subscriptions (channel_id, user_id)
       SELECT id, $2 FROM channels WHERE id = $1 AND is_public = TRUE
       ON CONFLICT (channel_id, user_id) DO NOTHING
       RETURNING channel_id`,
      [channelId, req.user.id],
    );
    const { rows: channel } = await pool.query(
      `SELECT c.id, c.name, c.description, c.is_public, c.owner_id,
              COUNT(cs.user_id)::int AS subscriber_count
       FROM channels c JOIN channel_subscriptions cs ON cs.channel_id = c.id
       WHERE c.id = $1 GROUP BY c.id`,
      [channelId],
    );
    if (!channel[0]) return res.status(404).json({ error: "That public channel was not found." });
    if (!channel[0].is_public) return res.status(403).json({ error: "This channel is private; request an invitation from an administrator." });
    if (rows.length) {
      io.to(`user:${req.user.id}`).emit("channel:updated", { id: channelId });
    }
    res.json({ ...channel[0], role: "subscriber" });
  } catch (error) {
    next(error);
  }
});

app.post("/api/channels/:channelId/invitations", requireUser, async (req, res, next) => {
  const { channelId } = req.params;
  const userIds = req.body?.userIds;
  if (!validUserId(channelId) || !Array.isArray(userIds) || userIds.length < 1 || userIds.length > 49 ||
      userIds.some((id) => !validUserId(id) || id === req.user.id) || new Set(userIds).size !== userIds.length) {
    return res.status(400).json({ error: "Choose 1–49 unique account IDs to invite." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: roles } = await client.query(
      "SELECT role FROM channel_subscriptions WHERE channel_id = $1 AND user_id = $2 FOR SHARE",
      [channelId, req.user.id],
    );
    if (!roles[0] || !["owner", "admin"].includes(roles[0].role)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Only channel administrators can invite subscribers." });
    }
    const { rows: users } = await client.query(
      "SELECT id FROM users WHERE id = ANY($1::uuid[]) AND banned = FALSE AND native_public_key IS NOT NULL",
      [userIds],
    );
    if (users.length !== userIds.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "One or more selected accounts are unavailable or have not registered a native encryption key." });
    }
    await client.query(
      `INSERT INTO channel_subscriptions (channel_id, user_id)
       SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
      [channelId, userIds],
    );
    await client.query("COMMIT");
    for (const userId of userIds) io.to(`user:${userId}`).emit("channel:updated", { id: channelId });
    res.json({ invited: userIds.length });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.get("/api/channels/:channelId/members", requireUser, async (req, res, next) => {
  const { channelId } = req.params;
  if (!validUserId(channelId)) return res.status(400).json({ error: "Choose a valid channel." });
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.nickname, u.profile_photo_type AS media_type,
              encode(u.profile_photo_data, 'base64') AS photo_base64,
              CASE WHEN u.show_last_seen THEN u.last_seen_at > NOW() - INTERVAL '90 seconds' END AS online,
              CASE WHEN u.show_last_seen THEN u.last_seen_at ELSE NULL END AS last_seen_at,
              (u.native_public_key IS NOT NULL) AS native_key_registered,
              cs.role
       FROM channel_subscriptions cs
       JOIN users u ON u.id = cs.user_id AND u.banned = FALSE
       WHERE cs.channel_id = $1 AND EXISTS (
         SELECT 1 FROM channel_subscriptions self
         WHERE self.channel_id = cs.channel_id AND self.user_id = $2
       )
       ORDER BY CASE cs.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cs.joined_at`,
      [channelId, req.user.id],
    );
    if (!rows.length) {
      const { rows: channel } = await pool.query("SELECT 1 FROM channels WHERE id = $1", [channelId]);
      return res.status(channel.length ? 403 : 404).json({
        error: channel.length ? "Subscribe to this channel to view its members." : "That channel was not found.",
      });
    }
    res.json(rows.map((row) => ({
      id: row.id,
      username: row.username,
      nickname: row.nickname,
      photo_url: mediaDataUrl(row.media_type, row.photo_base64),
      online: row.online,
      last_seen_at: row.last_seen_at,
      native_key_registered: row.native_key_registered,
      role: row.role,
    })));
  } catch (error) {
    next(error);
  }
});

app.get("/api/groups", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT g.id, g.name, g.owner_id,
              encode(g.photo_data, 'base64') AS photo_base64,
              g.photo_type AS media_type, COUNT(DISTINCT gm_all.user_id)::int AS member_count,
              GREATEST(
                MAX(m.created_at),
                (SELECT MAX(ni.created_at) FROM native_inbox ni
                 WHERE ni.conversation_id = g.id AND ni.expires_at > NOW())
              ) AS last_message_at
       FROM group_members mine
       JOIN chat_groups g ON g.id = mine.group_id
       JOIN group_members gm_all ON gm_all.group_id = g.id
       LEFT JOIN group_messages m ON m.group_id = g.id
       WHERE mine.user_id = $1
       GROUP BY g.id, g.name, g.owner_id, g.photo_data, g.photo_type, g.created_at
       ORDER BY last_message_at DESC NULLS LAST, g.created_at DESC`,
      [req.user.id],
    );
    res.json(rows.map((row) => ({
      id: row.id,
      name: row.name,
      owner_id: row.owner_id,
      member_count: row.member_count,
      last_message_at: row.last_message_at,
      photo_url: mediaDataUrl(row.media_type, row.photo_base64),
      type: "group",
    })));
  } catch (error) {
    next(error);
  }
});

app.get("/api/groups/search", requireUser, async (req, res, next) => {
  const query = typeof req.query.name === "string" ? req.query.name.trim().slice(0, 48) : "";
  if (query.length < 2) {
    return res.status(400).json({ error: "Enter at least 2 characters to search group names." });
  }
  try {
    const { rows } = await pool.query(
      `SELECT g.id, g.name, encode(g.photo_data, 'base64') AS photo_base64,
              g.photo_type AS media_type, COUNT(gm.user_id)::int AS member_count,
              BOOL_OR(gm.user_id = $2) AS is_member
       FROM chat_groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE POSITION(LOWER($1) IN LOWER(g.name)) > 0
       GROUP BY g.id
       ORDER BY LOWER(g.name), g.created_at DESC`,
      [query, req.user.id],
    );
    res.json(rows.map((row) => ({
      id: row.id,
      name: row.name,
      member_count: row.member_count,
      is_member: row.is_member,
      photo_url: mediaDataUrl(row.media_type, row.photo_base64),
    })));
  } catch (error) {
    next(error);
  }
});

app.post("/api/groups", requireUser, async (req, res, next) => {
  const name = validGroupName(req.body?.name);
  const mediaType = req.body?.photoType;
  const photoBase64 = req.body?.photoBase64;
  const photo = readMedia(photoBase64, maxImageBytes);
  const requestedMembers = req.body?.memberIds;
  if (!name) {
    return res.status(400).json({ error: "Group names must be 2–48 characters." });
  }
  if (!photo || !mediaTypes.image.has(mediaType)) {
    return res.status(400).json({ error: "Choose a group photo up to 2 MB." });
  }
  if (!Array.isArray(requestedMembers)) {
    return res.status(400).json({ error: "Select at least one other member for the group." });
  }
  const memberIds = [...new Set(requestedMembers)];
  if (memberIds.length < 1 || memberIds.length > 49 ||
      memberIds.some((id) => !validUserId(id) || id === req.user.id)) {
    return res.status(400).json({ error: "Choose 1–49 valid members other than yourself." });
  }
  const client = await pool.connect();
  const groupId = randomUUID();
  try {
    await client.query("BEGIN");
    const { rows: members } = await client.query(
      "SELECT id FROM users WHERE id = ANY($1::uuid[]) AND banned = FALSE",
      [memberIds],
    );
    if (members.length !== memberIds.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "One or more selected accounts are unavailable." });
    }
    await client.query(
      "INSERT INTO chat_groups (id, name, photo_type, photo_data, owner_id) VALUES ($1, $2, $3, $4, $5)",
      [groupId, name, mediaType, photo, req.user.id],
    );
    await client.query(
      `INSERT INTO group_members (group_id, user_id)
       SELECT $1, unnest($2::uuid[])`,
      [groupId, [req.user.id, ...memberIds]],
    );
    await client.query("COMMIT");
    const group = {
      id: groupId,
      name,
      owner_id: req.user.id,
      member_count: memberIds.length + 1,
      photo_url: mediaDataUrl(mediaType, photoBase64),
      type: "group",
    };
    for (const memberId of [req.user.id, ...memberIds]) {
      await joinUserToGroup(memberId, groupId).catch((error) => {
        console.error("Could not add a group member to live delivery:", { groupId, memberId, error });
      });
    }
    io.to([req.user.id, ...memberIds].map((memberId) => `user:${memberId}`))
      .emit("group:updated", { id: groupId });
    res.status(201).json(group);
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.post("/api/groups/:groupId/join", requireUser, async (req, res, next) => {
  const { groupId } = req.params;
  if (!validUserId(groupId)) return res.status(400).json({ error: "Choose a valid group." });
  try {
    const { rows } = await pool.query(
      `INSERT INTO group_members (group_id, user_id)
       SELECT id, $2 FROM chat_groups WHERE id = $1
       ON CONFLICT DO NOTHING
       RETURNING group_id`,
      [groupId, req.user.id],
    );
    const { rows: groups } = await pool.query(
      `SELECT g.id, g.name, g.owner_id, g.photo_type AS media_type,
              encode(g.photo_data, 'base64') AS photo_base64,
              (SELECT COUNT(*)::int FROM group_members WHERE group_id = g.id) AS member_count
       FROM chat_groups g WHERE g.id = $1`,
      [groupId],
    );
    if (!groups[0]) return res.status(404).json({ error: "That group was not found." });
    const group = {
      id: groups[0].id,
      name: groups[0].name,
      owner_id: groups[0].owner_id,
      member_count: groups[0].member_count,
      photo_url: mediaDataUrl(groups[0].media_type, groups[0].photo_base64),
      type: "group",
    };
    await joinUserToGroup(req.user.id, groupId).catch((error) => {
      console.error("Could not add a joined member to live delivery:", { groupId, userId: req.user.id, error });
    });
    if (rows.length) io.to(`group:${groupId}`).emit("group:updated", { id: groupId });
    res.json(group);
  } catch (error) {
    next(error);
  }
});

app.get("/api/groups/:groupId/members", requireUser, async (req, res, next) => {
  const { groupId } = req.params;
  if (!validUserId(groupId)) return res.status(400).json({ error: "Choose a valid group." });
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.nickname, u.profile_photo_type AS media_type,
              encode(u.profile_photo_data, 'base64') AS photo_base64,
              CASE WHEN u.show_last_seen THEN u.last_seen_at > NOW() - INTERVAL '90 seconds' END AS online,
              CASE WHEN u.show_last_seen THEN u.last_seen_at ELSE NULL END AS last_seen_at,
              (u.native_public_key IS NOT NULL) AS native_key_registered
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id AND u.banned = FALSE
       WHERE gm.group_id = $1 AND EXISTS (
         SELECT 1 FROM group_members self
         WHERE self.group_id = gm.group_id AND self.user_id = $2
       )
       ORDER BY gm.joined_at, u.nickname`,
      [groupId, req.user.id],
    );
    if (!rows.length) {
      const { rows: group } = await pool.query("SELECT 1 FROM chat_groups WHERE id = $1", [groupId]);
      return res.status(group.length ? 403 : 404).json({
        error: group.length ? "Join this group to view its members." : "That group was not found.",
      });
    }
    res.json(rows.map((row) => ({
      id: row.id,
      username: row.username,
      nickname: row.nickname,
      photo_url: mediaDataUrl(row.media_type, row.photo_base64),
      online: row.online,
      last_seen_at: row.last_seen_at,
      native_key_registered: row.native_key_registered,
    })));
  } catch (error) {
    next(error);
  }
});

app.get("/api/groups/:groupId/messages", requireUser, async (req, res, next) => {
  const { groupId } = req.params;
  if (!validUserId(groupId)) return res.status(400).json({ error: "Choose a valid group." });
  try {
    const { rows: memberships } = await pool.query(
      "SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2",
      [groupId, req.user.id],
    );
    if (!memberships[0]) return res.status(403).json({ error: "Join this group to view its messages." });
    const { rows } = await pool.query(
      `SELECT m.id, m.group_id, m.sender_id, u.nickname AS sender_nickname,
              m.body, m.kind, m.media_type, m.created_at
       FROM group_messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.group_id = $1
       ORDER BY m.created_at DESC LIMIT 100`,
      [groupId, req.user.id],
    );
    res.json(rows.reverse().map((row) => withMediaUrl(row)));
  } catch (error) {
    next(error);
  }
});

app.post("/api/groups/:groupId/media", requireUser, async (req, res, next) => {
  const { groupId } = req.params;
  const kind = req.body?.kind;
  const mediaType = req.body?.mediaType;
  const base64 = req.body?.base64;
  if (!validUserId(groupId) || !["image", "voice", "video"].includes(kind) ||
      !mediaTypes[kind]?.has(mediaType)) {
    return res.status(400).json({ error: "This group attachment is not supported." });
  }
  const maxBytes = kind === "video" ? maxVideoBytes : kind === "image" ? maxImageBytes : maxAudioBytes;
  const media = readMedia(base64, maxBytes);
  if (!media) return res.status(400).json({ error: `Attachments must be ${maxBytes / 1024 / 1024} MB or smaller.` });
  try {
    const { rows: memberships } = await pool.query(
      `SELECT 1 FROM group_members gm JOIN chat_groups g ON g.id = gm.group_id
       WHERE gm.group_id = $1 AND gm.user_id = $2`,
      [groupId, req.user.id],
    );
    if (!memberships[0]) return res.status(403).json({ error: "Join this group before sending a message." });
    const { rows } = await pool.query(
      `INSERT INTO group_messages (id, group_id, sender_id, kind, media_type, media_data)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, group_id, sender_id, kind, media_type, created_at`,
      [randomUUID(), groupId, req.user.id, kind, mediaType, media],
    );
    const saved = {
      ...rows[0],
      sender_nickname: req.user.nickname,
      media_url: mediaMessageUrl(rows[0].id),
    };
    io.to(`group:${groupId}`).emit("message:new", saved);
    res.status(201).json(saved);
  } catch (error) {
    next(error);
  }
});

app.get("/api/users/check-username/:username", async (req, res) => {
  if (!allowAttempt(usernameCheckAttempts, getClientKey(req), 60, 15 * 60 * 1000)) {
    return res.status(429).json({ error: "Too many username checks. Try again later." });
  }
  const username = normalizeUsername(req.params.username);
  if (!username) {
    return res.status(400).json({
      available: false,
      error: "Start with at least 4 letters, add at least one number, and use 5–32 characters.",
    });
  }
  const { rows } = await pool.query(
    "SELECT 1 FROM users WHERE LOWER(username) = $1 LIMIT 1",
    [username],
  );
  res.json({ available: rows.length === 0, username });
});

app.get("/api/users/search/:username", requireUser, async (req, res) => {
  const username = normalizeUsername(req.params.username);
  if (!username) return res.status(400).json({ error: "Enter a valid Noor Chat username." });
  const { rows } = await pool.query(
    `SELECT id, username, nickname, profile_photo_type, show_last_seen,
            last_seen_at > NOW() - INTERVAL '90 seconds' AS online,
            CASE WHEN show_last_seen THEN last_seen_at ELSE NULL END AS last_seen_at,
            encode(profile_photo_data, 'base64') AS profile_photo_base64
     FROM users WHERE LOWER(username) = $1 AND banned = FALSE`,
    [username],
  );
  if (!rows[0]) return res.status(404).json({ error: "No active Noor Chat account was found." });
  if (rows[0].id === req.user.id) return res.status(409).json({ error: "That is your own account." });
  res.json({
    id: rows[0].id,
    username: rows[0].username,
    nickname: rows[0].nickname,
    photo_url: mediaDataUrl(rows[0].profile_photo_type, rows[0].profile_photo_base64),
    online: rows[0].show_last_seen ? rows[0].online : null,
    last_seen_at: rows[0].last_seen_at,
    type: "user",
  });
});

app.get("/api/users/:id", requireUser, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Enter a valid Noor Chat link or ID." });
  try {
    const { rows } = await pool.query(
      `SELECT id, username, nickname, profile_photo_type, show_last_seen,
              last_seen_at > NOW() - INTERVAL '90 seconds' AS online,
              CASE WHEN show_last_seen THEN last_seen_at ELSE NULL END AS last_seen_at,
              encode(profile_photo_data, 'base64') AS profile_photo_base64
       FROM users WHERE id = $1 AND banned = FALSE`,
      [req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "No active Noor Chat user was found." });
    res.json({
      id: rows[0].id,
      username: rows[0].username,
      nickname: rows[0].nickname,
      photo_url: mediaDataUrl(rows[0].profile_photo_type, rows[0].profile_photo_base64),
      online: rows[0].show_last_seen ? rows[0].online : null,
      last_seen_at: rows[0].last_seen_at,
      type: "user",
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/conversations", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `WITH peers AS (
         SELECT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS peer_id,
                created_at
         FROM messages
         WHERE sender_id = $1 OR recipient_id = $1
         UNION ALL
         SELECT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS peer_id,
                created_at
         FROM native_inbox
         WHERE (sender_id = $1 OR recipient_id = $1)
           AND conversation_id IS NULL AND expires_at > NOW()
       ), latest AS (
         SELECT peer_id, MAX(created_at) AS last_message_at
         FROM peers
         GROUP BY peer_id
       )
       SELECT u.id, u.username, u.nickname, u.profile_photo_type, u.show_last_seen,
              encode(u.profile_photo_data, 'base64') AS profile_photo_base64,
              u.last_seen_at > NOW() - INTERVAL '90 seconds' AS online,
              CASE WHEN u.show_last_seen THEN u.last_seen_at ELSE NULL END AS last_seen_at,
              latest.last_message_at
       FROM latest
       JOIN users u ON u.id = latest.peer_id
       WHERE u.banned = FALSE
       ORDER BY latest.last_message_at DESC`,
      [req.user.id],
    );
    res.json(rows.map((row) => ({
      id: row.id,
      username: row.username,
      nickname: row.nickname,
      last_message_at: row.last_message_at,
      photo_url: mediaDataUrl(row.profile_photo_type, row.profile_photo_base64),
      online: row.show_last_seen ? row.online : null,
      last_seen_at: row.last_seen_at,
      type: "user",
    })));
  } catch (error) {
    next(error);
  }
});

app.get("/api/notifications", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE notifications
       SET read_at = NOW()
       WHERE user_id = $1 AND read_at IS NULL
       RETURNING id, body, created_at`,
      [req.user.id],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.get("/api/conversations/:peerId/messages", requireUser, async (req, res, next) => {
  if (!validUserId(req.params.peerId)) return res.status(400).json({ error: "Invalid chat link." });
  try {
    const { rows } = await pool.query(
      `SELECT id, sender_id, recipient_id, body, kind, media_type, created_at
       FROM messages
       WHERE (sender_id = $1 AND recipient_id = $2)
          OR (sender_id = $2 AND recipient_id = $1)
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.user.id, req.params.peerId],
    );
    res.json(rows.reverse().map((message) => withMediaUrl(message)));
  } catch (error) {
    next(error);
  }
});

app.get("/api/messages/:messageId/media", requireUser, async (req, res, next) => {
  const { messageId } = req.params;
  if (!validUserId(messageId)) {
    return res.status(400).json({ error: "Invalid message attachment." });
  }
  try {
    const { rows } = await pool.query(
      `SELECT media_type, media_data FROM messages
       WHERE id = $1 AND media_data IS NOT NULL AND (sender_id = $2 OR recipient_id = $2)
       UNION ALL
       SELECT m.media_type, m.media_data FROM group_messages m
       JOIN group_members gm ON gm.group_id = m.group_id
       WHERE m.id = $1 AND m.media_data IS NOT NULL AND gm.user_id = $2
       LIMIT 1`,
      [messageId, req.user.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "That attachment was not found." });
    res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" })
      .type(rows[0].media_type)
      .send(rows[0].media_data);
  } catch (error) {
    next(error);
  }
});

app.post("/api/conversations/:peerId/media", requireUser, async (req, res, next) => {
  const recipientId = req.params.peerId;
  const kind = req.body?.kind;
  const mediaType = req.body?.mediaType;
  const base64 = req.body?.base64;
  if (!validUserId(recipientId) || recipientId === req.user.id) {
    return res.status(400).json({ error: "Invalid recipient." });
  }
  if (!["image", "voice", "video"].includes(kind) || typeof base64 !== "string" ||
      !mediaTypes[kind]?.has(mediaType)) {
    return res.status(400).json({ error: "The attachment is too large or unsupported." });
  }
  const maxBytes = kind === "video" ? maxVideoBytes : kind === "image" ? maxImageBytes : maxAudioBytes;
  const media = readMedia(base64, maxBytes);
  if (!media) return res.status(400).json({ error: `Attachments must be ${maxBytes / 1024 / 1024} MB or smaller.` });
  try {
    const { rows: recipients } = await pool.query(
      "SELECT id FROM users WHERE id = $1 AND banned = FALSE",
      [recipientId],
    );
    if (!recipients[0]) return res.status(404).json({ error: "That user is unavailable." });
    const { rows } = await pool.query(
      `INSERT INTO messages
       (id, sender_id, recipient_id, kind, media_type, media_data)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, sender_id, recipient_id, kind, media_type, created_at`,
      [randomUUID(), req.user.id, recipientId, kind, mediaType, media],
    );
    const saved = rows[0];
    saved.media_url = mediaMessageUrl(saved.id);
    io.to(`user:${recipientId}`).emit("message:new", saved);
    io.to(`user:${req.user.id}`).emit("message:new", saved);
    res.status(201).json(saved);
  } catch (error) {
    next(error);
  }
});

app.post("/api/reports", requireUser, async (req, res, next) => {
  const reportedUserId = req.body?.reportedUserId;
  const body = validReport(req.body?.body);
  if (!validUserId(reportedUserId) || reportedUserId === req.user.id) {
    return res.status(400).json({ error: "Choose a valid account to report." });
  }
  if (!body) return res.status(400).json({ error: "Describe the report in 10–2,000 characters." });
  try {
    const { rows } = await pool.query(
      "SELECT id FROM users WHERE id = $1",
      [reportedUserId],
    );
    if (!rows[0]) return res.status(404).json({ error: "The reported account was not found." });
    const result = await pool.query(
      `INSERT INTO reports (id, reporter_id, reported_user_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING id, status, created_at`,
      [randomUUID(), req.user.id, reportedUserId, body],
    );
    io.emit("report:new", { id: result.rows[0].id });
    res.status(201).json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

io.use(async (socket, next) => {
  try {
    const user = await findUserByToken(socket.handshake.auth?.token);
    if (!user) return next(new Error("Account verification failed."));
    if (user.banned) return next(new Error("This account has been banned."));
    socket.user = user;
    next();
  } catch (error) {
    next(error);
  }
});

io.on("connection", (socket) => {
  const sender = socket.user;
  socket.join(`user:${sender.id}`);
  pool.query("SELECT group_id FROM group_members WHERE user_id = $1", [sender.id])
    .then(({ rows }) => Promise.all(rows.map(({ group_id }) => socket.join(`group:${group_id}`))))
    .catch((error) => console.error("Could not join group chat rooms:", error));
  pool.query("UPDATE users SET last_seen_at = NOW() WHERE id = $1", [sender.id]).catch((error) => {
    console.error("Could not update last-seen time:", error);
  });

  socket.on("message:send", async (payload, acknowledge) => {
    const respond = typeof acknowledge === "function" ? acknowledge : () => {};
    const groupId = payload?.groupId;
    if (validUserId(groupId)) {
      const body = validMessage(payload?.body);
      if (!body) return respond({ error: "Enter a message up to 2,000 characters." });
      try {
        const { rows: memberships } = await pool.query(
          "SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2",
          [groupId, sender.id],
        );
        if (!memberships[0]) return respond({ error: "Join this group before sending a message." });
        const { rows } = await pool.query(
          `INSERT INTO group_messages (id, group_id, sender_id, body, kind)
           VALUES ($1, $2, $3, $4, 'text')
           RETURNING id, group_id, sender_id, body, kind, created_at`,
          [randomUUID(), groupId, sender.id, body],
        );
        const saved = { ...rows[0], sender_nickname: sender.nickname };
        io.to(`group:${groupId}`).emit("message:new", saved);
        respond({ message: saved });
      } catch (error) {
        console.error("Could not send group message:", error);
        respond({ error: "Your message could not be sent. Please try again." });
      }
      return;
    }
    const recipientId = payload?.recipientId;
    const body = validMessage(payload?.body);
    if (!validUserId(recipientId) || recipientId === sender.id || !body) {
      return respond({ error: "Enter a valid recipient and a message up to 2,000 characters." });
    }
    try {
      const { rows } = await pool.query(
        "SELECT id FROM users WHERE id = $1 AND banned = FALSE",
        [recipientId],
      );
      if (!rows[0]) return respond({ error: "That user is unavailable." });

      const message = {
        id: randomUUID(),
        sender_id: sender.id,
        recipient_id: recipientId,
        body,
      };
      const result = await pool.query(
        `INSERT INTO messages (id, sender_id, recipient_id, body, kind)
         VALUES ($1, $2, $3, $4, 'text')
         RETURNING id, sender_id, recipient_id, body, kind, created_at`,
        [message.id, message.sender_id, message.recipient_id, message.body],
      );
      const saved = result.rows[0];
      io.to(`user:${recipientId}`).emit("message:new", saved);
      socket.emit("message:new", saved);
      respond({ message: saved });
    } catch (error) {
      console.error("Could not send message:", error);
      respond({ error: "Your message could not be sent. Please try again." });
    }
  });
});

app.get("/api/admin/users", requireAdmin, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, username, nickname, banned, created_at, last_seen_at
       FROM users
       ORDER BY last_seen_at DESC NULLS LAST, created_at DESC
       LIMIT 500`,
    );
    res.json(
       rows.map((user) => ({
         ...user,
         online: io.sockets.adapter.rooms.has(`user:${user.id}`),
       })),
    );
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/users/:id/messages", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Invalid user ID." });
  try {
    const { rows } = await pool.query(
      `SELECT m.id, m.sender_id, sender.nickname AS sender_nickname,
              m.recipient_id, recipient.nickname AS recipient_nickname,
              m.body, m.kind, m.media_type,
              encode(m.media_data, 'base64') AS media_base64, m.created_at
       FROM messages m
       JOIN users sender ON sender.id = m.sender_id
       JOIN users recipient ON recipient.id = m.recipient_id
       WHERE m.sender_id = $1 OR m.recipient_id = $1
       ORDER BY m.created_at DESC
       LIMIT 200`,
      [req.params.id],
    );
    res.json(rows.reverse().map((message) => ({
      ...message,
      media_url: message.media_base64
        ? `data:${message.media_type};base64,${message.media_base64}`
        : null,
      media_base64: undefined,
    })));
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/users/:id/notifications", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Invalid user ID." });
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (!body || body.length > 500) {
    return res.status(400).json({ error: "Notification must be between 1 and 500 characters." });
  }
  try {
    const { rows: users } = await pool.query(
      "SELECT id FROM users WHERE id = $1 AND banned = FALSE",
      [req.params.id],
    );
    if (!users[0]) return res.status(404).json({ error: "Active user not found." });
    const { rows } = await pool.query(
      `INSERT INTO notifications (id, user_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, user_id, body, created_at`,
      [randomUUID(), req.params.id, body],
    );
    io.to(`user:${req.params.id}`).emit("notification:new", rows[0]);
    res.status(201).json(rows[0]);
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/reports", requireAdmin, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.id, r.reporter_id, reporter.username AS reporter_username,
              reporter.nickname AS reporter_nickname,
              r.reported_user_id, reported.username AS reported_username,
              reported.nickname AS reported_nickname, r.body, r.status,
              r.admin_reply, r.created_at, r.replied_at
       FROM reports r
       JOIN users reporter ON reporter.id = r.reporter_id
       JOIN users reported ON reported.id = r.reported_user_id
       ORDER BY r.created_at DESC
       LIMIT 300`,
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/password-reset-requests", requireAdmin, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.id, r.recovery_email, r.details, r.status, r.created_at,
              u.username, u.nickname
       FROM password_reset_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.status = 'pending'
          OR (r.status = 'approved' AND r.token_expires_at <= NOW())
       ORDER BY r.created_at ASC
       LIMIT 200`,
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/password-reset-requests/:id/approve", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Invalid recovery request." });
  const resetToken = randomBytes(32).toString("base64url");
  try {
    const { rows } = await pool.query(
      `UPDATE password_reset_requests
       SET status = 'approved', reset_token_hash = $2,
           token_expires_at = NOW() + INTERVAL '30 minutes', reviewed_at = NOW()
       WHERE id = $1 AND (status = 'pending' OR (status = 'approved' AND token_expires_at <= NOW()))
       RETURNING id`,
      [req.params.id, hashToken(resetToken)],
    );
    if (!rows[0]) return res.status(404).json({ error: "Pending recovery request not found." });
    res.json({
      resetToken,
      expiresInMinutes: 30,
      instruction: "Verify the requester independently and share this one-time code through a trusted channel.",
    });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/password-reset-requests/:id", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id) || req.body?.status !== "denied") {
    return res.status(400).json({ error: "A valid request and denied status are required." });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE password_reset_requests
       SET status = 'denied', reset_token_hash = NULL,
           token_expires_at = NULL, reviewed_at = NOW()
       WHERE id = $1 AND status IN ('pending', 'approved')
       RETURNING id, status`,
      [req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "Recovery request not found." });
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/reports/:id", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Invalid report ID." });
  const reply = typeof req.body?.reply === "string" ? req.body.reply.trim() : "";
  const status = ["open", "replied", "closed"].includes(req.body?.status)
    ? req.body.status
    : null;
  if (reply.length > 2000 || (reply && reply.length < 2)) {
    return res.status(400).json({ error: "Reply must be between 2 and 2,000 characters." });
  }
  if (!status) return res.status(400).json({ error: "Choose a valid report status." });
  try {
    const { rows } = await pool.query(
      `UPDATE reports
       SET admin_reply = NULLIF($2, ''), status = $3,
           replied_at = CASE WHEN NULLIF($2, '') IS NULL THEN replied_at ELSE NOW() END
       WHERE id = $1
       RETURNING id, reporter_id, reported_user_id, status, admin_reply, replied_at`,
      [req.params.id, reply, status],
    );
    if (!rows[0]) return res.status(404).json({ error: "Report not found." });
    if (reply) {
      io.to(`user:${rows[0].reporter_id}`).emit("report:reply", {
        id: rows[0].id,
        reply,
        status,
      });
    }
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
});

app.delete("/api/admin/messages/:id", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Invalid message ID." });
  try {
    const { rows } = await pool.query(
      "DELETE FROM messages WHERE id = $1 RETURNING id, sender_id, recipient_id",
      [req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "Message not found." });
    const event = { id: rows[0].id };
    io.to(`user:${rows[0].sender_id}`).emit("message:deleted", event);
    io.to(`user:${rows[0].recipient_id}`).emit("message:deleted", event);
    res.json(event);
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/users/:id/ban", requireAdmin, async (req, res, next) => {
  if (!validUserId(req.params.id) || typeof req.body?.banned !== "boolean") {
    return res.status(400).json({ error: "Provide a valid user ID and a banned boolean." });
  }
  try {
    const { rows } = await pool.query(
      "UPDATE users SET banned = $2 WHERE id = $1 RETURNING id, banned",
      [req.params.id, req.body.banned],
    );
    if (!rows[0]) return res.status(404).json({ error: "User not found." });
    if (rows[0].banned) {
      for (const socket of await io.in(`user:${rows[0].id}`).fetchSockets()) {
        socket.disconnect(true);
      }
    }
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
});

app.get("/u/:id", (_req, res) => res.sendFile(path.join(publicDir, "index.html")));
app.get("/adminxtream", (_req, res) => res.sendFile(path.join(publicDir, "admin.html")));
app.get(["/terms", "/privacy", "/guidelines", "/support"], (_req, res) => {
  res.sendFile(path.join(publicDir, "policies.html"));
});
app.use(express.static(publicDir, {
  index: "index.html",
  maxAge: "1h",
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) {
      res.setHeader("Cache-Control", "no-cache");
    }
    if (path.basename(filePath) === "manifest.webmanifest") {
      res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    }
    if (path.basename(filePath) === "sw.js") {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Service-Worker-Allowed", "/");
    }
  },
}));
app.use((error, _req, res, _next) => {
  const requestId = randomUUID();
  console.error("Request failed:", { requestId, code: error.code, message: error.message, stack: error.stack });
  if (res.headersSent) return;
  const unavailable = error.code === "ECONNREFUSED" ||
    error.code === "ETIMEDOUT" ||
    error.code === "ENOTFOUND" ||
    error.code === "57P03" ||
    error.code === "53300";
  res.status(unavailable ? 503 : 500).json({
    error: unavailable
      ? "The database is temporarily unavailable. Please retry in a moment."
      : "The server could not complete that request. Please contact support if this continues.",
    reference: requestId,
  });
});

async function start() {
  const schema = await readFile(path.join(__dirname, "db/schema.sql"), "utf8");
  await pool.query(schema);
  await pool.query("DELETE FROM native_inbox WHERE expires_at <= NOW()");
  const inboxCleanup = setInterval(() => {
    pool.query("DELETE FROM native_inbox WHERE expires_at <= NOW()")
      .catch((error) => console.error("Could not expire native encrypted inbox entries:", error));
  }, 60 * 60 * 1000);
  inboxCleanup.unref();
  server.listen(port, () => {
    console.log(`Noor Chat is listening on port ${port}`);
  });
}

start().catch((error) => {
  console.error("Noor Chat could not start:", error);
  process.exitCode = 1;
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
    process.exit(0);
  });
}
