# NUVORA

NUVORA is a native Android client for the existing Render-backed messaging service. The browser client and `/adminxtream` remain in the repository for legacy administration and account/data continuity.

## Privacy and account behavior

Legacy browser messages and previously stored message history are still plaintext in the existing PostgreSQL tables; they have not been removed or converted. New native text messages use AES-GCM content encryption, RSA-OAEP recipient key wrapping, and RSA signatures. The Android app keeps private keys in Android Keystore and stores its local message body encrypted in Room. The server queues only the encrypted envelope, clears it after the recipient confirms local storage, and expires undelivered envelopes after seven days. It retains temporary message IDs and delivery/read timestamps for receipts.

The native client displays a safety-code fingerprint and gates sending and inbox acknowledgement until the user compares and pins the contact key on-device. Public keys are still initially delivered by the server, and this protocol has not received an independent cryptographic audit; do not treat it as a high-risk-communications guarantee. Do not describe legacy browser messaging as encrypted.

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

## Android app

The `android/` project is a standalone Kotlin/Jetpack Compose application with application ID `com.nuvora.app`; it has no WebView. Implemented native screens include welcome, registration, sign-in, recovery, chats, direct conversations, contacts, group discovery/create/join, encrypted group text conversations, profile photo, settings/privacy, notifications, channels/calls status, and navigation. Native messaging uses the encrypted temporary inbox APIs, local Room history, delivery/read ticks, presence heartbeats, and WorkManager synchronization.

Native group text and channel posts are encrypted separately to each current member and stored only in the temporary inbox until each recipient saves them locally; each recipient key must be safety-code verified first. The native client supports public channel discovery/subscription and private-channel invitations. Only owners/admins can publish. Existing browser/group history remains plaintext and is not imported into native chats. Native media, voice/video calls, and FCM push delivery are not implemented; calling remains unavailable and is not simulated. Foreground synchronization polls the HTTPS API; no native WebSocket service is currently exposed. The GitHub Actions workflow builds a debug APK on pushes to `main` and on manual dispatch, uploading it as `nuvora-native-android`. Download the APK from a successful workflow run's **Artifacts** section.

For a signed release build, configure GitHub repository Actions secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS`, `ANDROID_KEYSTORE_PASSWORD`, and `ANDROID_KEY_PASSWORD`. Generate and store the signing keystore securely outside the repository. Without these secrets, the workflow intentionally produces only the debug APK.

## Technical overview

- Express serves the PWA and JSON APIs.
- Socket.IO provides live message delivery.
- PostgreSQL stores existing accounts, profile photos, groups/memberships, channels/subscriptions, legacy messages, and notifications. Native pending encrypted envelopes share a separate inbox table; schema startup adds channel tables and native conversation metadata and adjusts that inbox's key while leaving existing accounts and legacy message records untouched.
- The native Android app uses Kotlin, Jetpack Compose, Retrofit/OkHttp, DataStore, Room, and WorkManager.
- The admin dashboard is at `/adminxtream`; it requires the configured phone, email, and key and uses an HttpOnly one-hour session cookie.
- The service worker caches only the app shell, not API responses or messages.
- Password recovery requests are reviewed at the admin dashboard; recovery codes are single-use and expire after 30 minutes.
