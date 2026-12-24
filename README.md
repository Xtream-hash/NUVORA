# Noor Chat

Noor Chat is an installable, anonymous one-to-one messaging app. Users create a nickname and a unique share link; anyone with that link can open it, search its ID, and start a conversation.

## Privacy and account behavior

**Messages are not end-to-end encrypted.** Message text is sent to and stored by the server, and an administrator with the admin token can review and delete messages. The app tells users this before account creation and in the chat screen. Render HTTPS protects network traffic in transit, but it does not prevent server operators from accessing message content.

There is no email, phone number, or password-based sign-in. Each account is tied to the browser where it was created. The private account token is stored in that browser's local storage; clearing browser data or moving to a new device loses access to the account. The share link contains only the account's public ID, not its private token. Bans apply to that account ID; because there is no verified identity, a person can create a new anonymous account.

The app administrator can see the current online status and account IDs, review and delete messages, send a notification, and ban or unban accounts. Keep `ADMIN_API_TOKEN` secret and use a strong unique value. Admin actions are not currently audited.

## Run locally

Requirements: Node.js 22+ and PostgreSQL.

1. Create a PostgreSQL database and set `DATABASE_URL`.
2. Set `ADMIN_API_TOKEN` to a long random secret (for example, `openssl rand -hex 32`).
3. Run `npm ci`.
4. Run `npm start`, then open `http://localhost:3000`.

The server creates its database tables at startup. `npm run dev` restarts the server when files change, and `npm test` runs the validation tests.

## Deploy to Render

1. Create a PostgreSQL database in Render.
2. Create a Node web service from this repository with build command `npm ci` and start command `npm start`.
3. Set `DATABASE_URL` to the database's internal connection URL, `NODE_ENV` to `production`, and `ADMIN_API_TOKEN` to a securely generated secret in the web service's environment settings.
4. For a database connection that requires TLS, set `DATABASE_SSL` to `true`; keep certificate verification enabled.
5. Once deployed, visit `/adminxtream` on the service URL and enter `ADMIN_API_TOKEN` to open the admin dashboard.

Render's HTTPS URL is required for browser installation of the PWA and secure network transport. Do not commit environment secrets to this repository.

## Technical overview

- Express serves the PWA and JSON APIs.
- Socket.IO provides live message delivery.
- PostgreSQL stores accounts, messages, and pending notifications.
- The admin dashboard is at `/adminxtream`; it uses the `ADMIN_API_TOKEN` request header.
- The service worker caches only the app shell, not API responses or messages.
