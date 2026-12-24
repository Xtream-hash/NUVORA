import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import express from "express";
import pg from "pg";
import { Server as SocketServer } from "socket.io";
import { validMessage, validNickname, validUserId } from "./server/validation.js";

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

app.disable("x-powered-by");
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  });
  next();
});
app.use(express.json({ limit: "16kb" }));

function bearerToken(req) {
  const value = req.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

async function findUserByToken(token) {
  if (!token || token.length > 256) return null;
  const { rows } = await pool.query(
    "SELECT id, nickname, banned FROM users WHERE token_hash = $1",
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

function requireAdmin(req, res, next) {
  const configuredToken = process.env.ADMIN_API_TOKEN;
  if (!configuredToken) {
    return res.status(503).json({ error: "Admin access is not configured on this server." });
  }
  if (!equalSecret(req.get("x-admin-token") || "", configuredToken)) {
    return res.status(401).json({ error: "The admin token is invalid." });
  }
  next();
}

app.get("/api/health", async (_req, res, next) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  } catch (error) {
    next(error);
  }
});

app.post("/api/users", async (req, res, next) => {
  try {
    const nickname = validNickname(req.body?.nickname);
    if (!nickname) {
      return res.status(400).json({ error: "Choose a nickname between 2 and 32 characters." });
    }

    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    await pool.query(
      "INSERT INTO users (id, nickname, token_hash) VALUES ($1, $2, $3)",
      [id, nickname, hashToken(token)],
    );
    res.status(201).json({ id, nickname, token });
  } catch (error) {
    next(error);
  }
});

app.get("/api/me", requireUser, (req, res) => {
  res.json({ id: req.user.id, nickname: req.user.nickname });
});

app.get("/api/users/:id", requireUser, async (req, res, next) => {
  if (!validUserId(req.params.id)) return res.status(400).json({ error: "Enter a valid Noor Chat link or ID." });
  try {
    const { rows } = await pool.query(
      "SELECT id, nickname FROM users WHERE id = $1 AND banned = FALSE",
      [req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: "No active Noor Chat user was found." });
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
});

app.get("/api/conversations", requireUser, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.nickname, MAX(m.created_at) AS last_message_at
       FROM messages m
       JOIN users u ON u.id = CASE WHEN m.sender_id = $1 THEN m.recipient_id ELSE m.sender_id END
       WHERE (m.sender_id = $1 OR m.recipient_id = $1) AND u.banned = FALSE
       GROUP BY u.id, u.nickname
       ORDER BY last_message_at DESC`,
      [req.user.id],
    );
    res.json(rows);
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
      `SELECT id, sender_id, recipient_id, body, created_at
       FROM messages
       WHERE (sender_id = $1 AND recipient_id = $2)
          OR (sender_id = $2 AND recipient_id = $1)
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.user.id, req.params.peerId],
    );
    res.json(rows.reverse());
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
  pool.query("UPDATE users SET last_seen_at = NOW() WHERE id = $1", [sender.id]).catch((error) => {
    console.error("Could not update last-seen time:", error);
  });

  socket.on("message:send", async (payload, acknowledge) => {
    const respond = typeof acknowledge === "function" ? acknowledge : () => {};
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
        `INSERT INTO messages (id, sender_id, recipient_id, body)
         VALUES ($1, $2, $3, $4)
         RETURNING id, sender_id, recipient_id, body, created_at`,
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
      `SELECT id, nickname, banned, created_at, last_seen_at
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
              m.body, m.created_at
       FROM messages m
       JOIN users sender ON sender.id = m.sender_id
       JOIN users recipient ON recipient.id = m.recipient_id
       WHERE m.sender_id = $1 OR m.recipient_id = $1
       ORDER BY m.created_at DESC
       LIMIT 200`,
      [req.params.id],
    );
    res.json(rows.reverse());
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
app.use(express.static(publicDir, { index: "index.html", maxAge: "1h" }));
app.use((error, _req, res, _next) => {
  console.error("Request failed:", error);
  if (res.headersSent) return;
  res.status(500).json({ error: "The server could not complete that request." });
});

async function start() {
  const schema = await readFile(path.join(__dirname, "db/schema.sql"), "utf8");
  await pool.query(schema);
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
