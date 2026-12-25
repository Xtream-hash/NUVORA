# Noor Chat

Noor Chat is an installable messaging app. Users create a unique username and password plus a display nickname; they can share a chat link or be found by username.

## Privacy and account behavior

**Messages are not end-to-end encrypted.** Message text is sent to and stored by the server, and an authenticated administrator can review and delete messages. The app tells users this before account creation and in the chat screen. Render HTTPS protects network traffic in transit, but it does not prevent server operators from accessing message content.

Passwords are salted and hashed with Node.js scrypt. Account tokens remain in the browser's local storage so existing accounts continue working; clearing browser data loses the local session, but users can sign in again with username and password. Older accounts created before passwords were introduced can request admin-reviewed recovery. The administrator must independently verify a user's identity before sharing a single-use recovery code through a trusted channel.

Users can update their profile photo, create groups with a name and photo, invite members by username, and discover/join groups by searching their names. Group names, photos, and member counts are visible to signed-in users so groups can be found. Group members can send text, images (up to 2 MB), voice recordings (up to 2 MB), and videos (up to 10 MB). Attachment storage is in PostgreSQL; media is not end-to-end encrypted.

The app administrator can see current online status and account IDs, review and delete messages, send notifications, ban/unban accounts, and reply to user reports. Set `ADMIN_PHONE`, `ADMIN_EMAIL`, and `ADMIN_KEY`; all three must match exactly to create an admin session. Keep all admin secrets in Render environment settings. Admin sessions expire after one hour.

## Run locally

Requirements: Node.js 22+ and PostgreSQL.

1. Create a PostgreSQL database and set `DATABASE_URL`.
2. Set `ADMIN_PHONE`, `ADMIN_EMAIL`, and `ADMIN_KEY`; use a unique key such as `openssl rand -hex 32`.
3. Run `npm ci`.
4. Run `npm start`, then open `http://localhost:3000`.

The server creates its database tables at startup. `npm run dev` restarts the server when files change, and `npm test` runs the validation tests.

## Deploy to Render

1. Create a PostgreSQL database in Render.
2. Create a Node web service from this repository with build command `npm ci` and start command `npm start`.
3. Set `DATABASE_URL` to the database's internal connection URL, `NODE_ENV` to `production`, `ADMIN_PHONE`, `ADMIN_EMAIL`, and `ADMIN_KEY` in the web service's environment settings.
4. For a database connection that requires TLS, set `DATABASE_SSL` to `true`; keep certificate verification enabled.
5. Once deployed, visit `/adminxtream` and enter the configured phone number, email, and admin key.

Render's HTTPS URL is required for browser installation of the PWA and secure network transport. `render.yaml` documents the existing Node service build/start and health-check commands; it intentionally does not declare or overwrite database credentials. Keep existing `DATABASE_URL`, `DATABASE_SSL`, and admin secret values in Render's dashboard. Do not commit environment secrets to this repository.

## Install as an app

Open the HTTPS site in Chrome. If the browser offers native installation, Noor Chat shows an **Install Noor Chat** button that opens the real browser prompt. Otherwise, use Chrome's menu → **Install app** / **Add to Home screen**. The service worker caches only public app shell assets and an offline help page; it never stores API responses, messages, or admin data.

## Android APK

The `android/` folder is a native Android WebView shell for `com.noorchat.app`, with the Noor Chat launcher artwork, HTTPS-only navigation, microphone permission handling, and file-picker support. The GitHub Actions workflow builds an installable debug APK on pushes to `main` and on manual dispatch. The workflow uploads `noor-chat-android-apk`; download the `.apk` file from the run's **Artifacts** section.

For a signed release build, configure GitHub repository Actions secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS`, `ANDROID_KEYSTORE_PASSWORD`, and `ANDROID_KEY_PASSWORD`. Generate and store the signing keystore securely outside the repository. Without these secrets, the workflow intentionally produces only the debug APK. This is a native WebView APK, not a Trusted Web Activity, so Digital Asset Links are not required.

## Technical overview

- Express serves the PWA and JSON APIs.
- Socket.IO provides live message delivery.
- PostgreSQL stores accounts, profile photos, public group listings and memberships, messages, group messages, and pending notifications.
- The Android WebView requests microphone permission only when the user starts recording; browser-based recording requires HTTPS and microphone permission.
- The admin dashboard is at `/adminxtream`; it requires the configured phone, email, and key and uses an HttpOnly one-hour session cookie.
- The service worker caches only the app shell, not API responses or messages.
- Password recovery requests are reviewed at the admin dashboard; recovery codes are single-use and expire after 30 minutes.
