const accountKey = "noor-chat-account";
const onboarding = document.querySelector("#onboarding");
const appShell = document.querySelector("#chat-app");
const toast = document.querySelector("#toast");
let account = readAccount();
let socket;
let activePeer = null;
let toastTimer;
let mediaRecorder = null;
let voiceChunks = [];
let usernameCheckTimer;
let installPrompt = null;

function readAccount() {
  try {
    const value = JSON.parse(localStorage.getItem(accountKey));
    return value && typeof value.id === "string" && typeof value.token === "string" ? value : null;
  } catch {
    return null;
  }
}

async function loadNotifications() {
  try {
    const notifications = await api("/api/notifications");
    if (notifications.length) showToast(`Noor Chat notice: ${notifications[notifications.length - 1].body}`);
  } catch (error) {
    showToast(error.message);
  }
}

function api(path, options = {}) {
  return fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(account?.token ? { Authorization: `Bearer ${account.token}` } : {}),
      ...options.headers,
    },
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = data.reference
        ? `${data.error || "Something went wrong."} Reference: ${data.reference}`
        : data.error || "Something went wrong.";
      throw new Error(message);
    }
    return data;
  });
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function setError(selector, message) {
  document.querySelector(selector).textContent = message;
}

function initials(name) {
  return (name || "?").trim().slice(0, 1).toUpperCase();
}

function shareUrl(id = account.id) {
  return `${location.origin}/u/${id}`;
}

async function copyLink(id = account.id) {
  try {
    await navigator.clipboard.writeText(shareUrl(id));
    showToast(id === account.id ? "Your chat link is copied" : "Chat link copied");
  } catch {
    showToast(shareUrl(id));
  }
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function chatIdFromInput(input) {
  const value = input.trim();
  if (isUuid(value)) return value;
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/u\/([0-9a-f-]+)\/?$/i);
    return match && isUuid(match[1]) ? match[1] : null;
  } catch {
    return null;
  }
}

function showApp() {
  onboarding.classList.add("hidden");
  appShell.classList.remove("hidden");
  document.querySelector("#my-name").textContent = account.nickname;
  document.querySelector("#my-username").textContent = `@${account.username}`;
  document.querySelector("#my-id").textContent = `ID · ${account.id.slice(0, 8)}`;
  document.querySelector("#my-avatar").textContent = initials(account.nickname);
  document.title = `Noor Chat · ${account.nickname}`;
  connectSocket();
  loadNotifications();
  loadConversations();
  updateInstallControls();
  const sharedId = location.pathname.match(/^\/u\/([0-9a-f-]+)\/?$/i)?.[1];
  if (sharedId && isUuid(sharedId) && sharedId !== account.id) {
    openPeerById(sharedId);
  }
}

function connectSocket() {
  socket?.disconnect();
  socket = window.io({ auth: { token: account.token } });
  socket.on("connect_error", (error) => {
    if (error.message.includes("banned")) {
      localStorage.removeItem(accountKey);
      account = null;
      showOnboarding("This account has been banned.");
    }
  });
  socket.on("message:new", (message) => {
    const peerId = message.sender_id === account.id ? message.recipient_id : message.sender_id;
    loadConversations();
    if (activePeer?.id === peerId) {
      appendMessage(message);
    } else if (message.sender_id !== account.id) {
      showToast("New message received");
    }
  });
  socket.on("message:deleted", ({ id }) => {
    document.querySelector(`[data-message-id="${CSS.escape(id)}"]`)?.remove();
  });
  socket.on("notification:new", (notification) => {
    showToast(`Noor Chat notice: ${notification.body}`);
  });
  socket.on("report:reply", (reply) => {
    showToast(`Admin reply: ${reply.reply}`);
  });
}

function showOnboarding(error = "") {
  appShell.classList.add("hidden");
  onboarding.classList.remove("hidden");
  setError("#onboarding-error", error);
}

function showAccountForm(form) {
  for (const id of ["create-account-form", "login-form", "recovery-form", "reset-form"]) {
    document.querySelector(`#${id}`).classList.toggle("hidden", id !== form);
  }
  document.querySelector("#show-create").classList.toggle("selected", form === "create-account-form");
  document.querySelector("#show-login").classList.toggle("selected", form === "login-form" || form === "recovery-form");
}

function storeAccount(nextAccount) {
  account = nextAccount;
  localStorage.setItem(accountKey, JSON.stringify(account));
  showApp();
}

function isInstalled() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    navigator.standalone === true;
}

function updateInstallControls() {
  const inWebView = /\bwv\b/.test(navigator.userAgent);
  const androidChrome = /Android/i.test(navigator.userAgent) && /Chrome\//i.test(navigator.userAgent);
  const iosSafari = /iPhone|iPad|iPod/i.test(navigator.userAgent) &&
    /Safari/i.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/i.test(navigator.userAgent);
  const available = !isInstalled() && !inWebView && Boolean(installPrompt || androidChrome || iosSafari);
  document.querySelector("#install-app").classList.toggle("hidden", !available);
  document.querySelector("#install-app-app").classList.toggle("hidden", !available);
  const help = document.querySelector("#install-help");
  help.classList.toggle("hidden", !available || Boolean(installPrompt));
  help.textContent = androidChrome
    ? "If the install prompt is unavailable, open Chrome's ⋮ menu and choose Install app or Add to Home screen."
    : "In Safari, tap Share, then Add to Home Screen.";
}

async function installApp() {
  if (isInstalled()) {
    updateInstallControls();
    return;
  }
  if (!installPrompt) {
    document.querySelector("#install-help").classList.remove("hidden");
    showToast(/Android/i.test(navigator.userAgent)
      ? "Open Chrome's menu and choose Install app."
      : "Use Safari's Share menu to add Noor Chat to your Home Screen.");
    return;
  }
  try {
    installPrompt.prompt();
    await installPrompt.userChoice;
  } catch (error) {
    console.error("The browser installation prompt could not be opened:", error);
    showToast("Use Chrome's menu to install Noor Chat.");
  } finally {
    installPrompt = null;
    updateInstallControls();
  }
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  updateInstallControls();
});

window.addEventListener("appinstalled", () => {
  installPrompt = null;
  updateInstallControls();
});

async function loadConversations() {
  try {
    const conversations = await api("/api/conversations");
    const list = document.querySelector("#conversation-list");
    list.replaceChildren();
    document.querySelector("#conversation-count").textContent = conversations.length;
    document.querySelector("#empty-conversations").classList.toggle("hidden", conversations.length > 0);
    for (const peer of conversations) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `conversation-item${activePeer?.id === peer.id ? " selected" : ""}`;
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      avatar.textContent = initials(peer.nickname);
      const details = document.createElement("span");
      details.className = "conversation-details";
      const name = document.createElement("strong");
      name.textContent = peer.nickname;
      const preview = document.createElement("span");
      preview.textContent = "Open conversation";
      details.append(name, preview);
      const arrow = document.createElement("span");
      arrow.className = "conversation-arrow";
      arrow.textContent = "›";
      button.append(avatar, details, arrow);
      button.addEventListener("click", () => openPeer(peer));
      list.append(button);
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function openPeerById(id) {
  try {
    const peer = await api(`/api/users/${encodeURIComponent(id)}`);
    await openPeer(peer);
  } catch (error) {
    showToast(error.message);
  }
}

async function openPeer(peer) {
  if (peer.id === account.id) {
    showToast("That is your own chat link.");
    return;
  }
  activePeer = peer;
  document.querySelector("#chat-empty").classList.add("hidden");
  document.querySelector("#active-chat").classList.remove("hidden");
  document.querySelector("#peer-name").textContent = peer.nickname;
  document.querySelector("#peer-avatar").textContent = initials(peer.nickname);
  document.querySelector("#peer-link").onclick = () => copyLink(peer.id);
  appShell.classList.add("mobile-chat-open");
  await loadMessages(peer.id);
  loadConversations();
  document.querySelector("#message-input").focus();
  if (location.pathname !== `/u/${peer.id}`) history.replaceState({}, "", `/u/${peer.id}`);
}

async function loadMessages(peerId) {
  const list = document.querySelector("#message-list");
  list.replaceChildren();
  try {
    const messages = await api(`/api/conversations/${encodeURIComponent(peerId)}/messages`);
    for (const message of messages) appendMessage(message);
    list.scrollTop = list.scrollHeight;
  } catch (error) {
    showToast(error.message);
  }
}

function appendMessage(message) {
  if (document.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`)) return;
  const list = document.querySelector("#message-list");
  const wrapper = document.createElement("article");
  wrapper.className = `message ${message.sender_id === account.id ? "message-own" : "message-theirs"}`;
  wrapper.dataset.messageId = message.id;
  const text = document.createElement("p");
  if (message.kind === "image" && message.media_url) {
    const image = document.createElement("img");
    image.className = "message-media";
    image.src = message.media_url;
    image.alt = "Shared image";
    wrapper.append(image);
  } else if (message.kind === "voice" && message.media_url) {
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = message.media_url;
    wrapper.append(audio);
  } else {
    text.textContent = message.body || "";
    wrapper.append(text);
  }
  const time = document.createElement("time");
  time.dateTime = message.created_at;
  time.textContent = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
    .format(new Date(message.created_at));
  wrapper.append(time);
  list.append(wrapper);
  list.scrollTop = list.scrollHeight;
}

document.querySelector("#create-account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  setError("#onboarding-error", "");
  try {
    account = await api("/api/users", {
      method: "POST",
      body: JSON.stringify({
        username: document.querySelector("#username").value,
        nickname: document.querySelector("#nickname").value,
        password: document.querySelector("#create-password").value,
        termsAccepted: document.querySelector("#terms-accepted").checked,
        privacyAccepted: document.querySelector("#privacy-accepted").checked,
        guidelinesAccepted: document.querySelector("#guidelines-accepted").checked,
      }),
    });
    localStorage.setItem(accountKey, JSON.stringify(account));
    showApp();
  } catch (error) {
    setError("#onboarding-error", error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  setError("#login-error", "");
  try {
    const result = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        username: document.querySelector("#login-username").value,
        password: document.querySelector("#login-password").value,
      }),
    });
    storeAccount(result);
  } catch (error) {
    setError("#login-error", error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#recovery-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  setError("#recovery-error", "");
  try {
    const response = await api("/api/password-reset-requests", {
      method: "POST",
      body: JSON.stringify({
        username: document.querySelector("#recovery-username").value,
        recoveryEmail: document.querySelector("#recovery-email").value,
        details: document.querySelector("#recovery-details").value,
      }),
    });
    setError("#recovery-error", response.message);
  } catch (error) {
    setError("#recovery-error", error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#reset-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  setError("#reset-error", "");
  try {
    const result = await api("/api/password-reset", {
      method: "POST",
      body: JSON.stringify({
        username: document.querySelector("#reset-username").value,
        resetToken: document.querySelector("#reset-code").value,
        password: document.querySelector("#reset-password").value,
      }),
    });
    storeAccount(result);
  } catch (error) {
    setError("#reset-error", error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#show-create").addEventListener("click", () => showAccountForm("create-account-form"));
document.querySelector("#show-login").addEventListener("click", () => showAccountForm("login-form"));
document.querySelector("#show-recovery").addEventListener("click", () => showAccountForm("recovery-form"));
document.querySelector("#show-login-from-recovery").addEventListener("click", () => showAccountForm("login-form"));
document.querySelector("#show-reset-from-recovery").addEventListener("click", () => showAccountForm("reset-form"));
document.querySelector("#switch-account").addEventListener("click", () => {
  socket?.disconnect();
  localStorage.removeItem(accountKey);
  account = null;
  activePeer = null;
  showOnboarding();
  showAccountForm("login-form");
});

for (const id of ["install-app", "install-app-app"]) {
  document.querySelector(`#${id}`).addEventListener("click", installApp);
}

document.querySelector("#search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = document.querySelector("#search-input").value.trim();
  const id = chatIdFromInput(value);
  setError("#search-error", "");
  try {
    let peer;
    if (id) {
      if (id === account.id) return setError("#search-error", "That is your own chat link.");
      peer = await api(`/api/users/${encodeURIComponent(id)}`);
    } else {
      peer = await api(`/api/users/search/${encodeURIComponent(value)}`);
    }
    document.querySelector("#search-input").value = "";
    await openPeer(peer);
  } catch (error) {
    setError("#search-error", error.message);
  }
});

document.querySelector("#message-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.querySelector("#message-input");
  const body = input.value.trim();
  if (!body || !activePeer) return;
  if (!socket?.connected) return showToast("Reconnecting… Please try again in a moment.");
  socket.emit("message:send", { recipientId: activePeer.id, body }, (result) => {
    if (result?.error) return showToast(result.error);
    input.value = "";
    document.querySelector("#character-count").textContent = "";
    input.focus();
  });
});

document.querySelector("#message-input").addEventListener("input", (event) => {
  const input = event.currentTarget;
  document.querySelector("#character-count").textContent = input.value.length > 1700
    ? `${input.value.length}/2000`
    : "";
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
});

for (const selector of ["#share-button", "#copy-link-empty", "#copy-link"]) {
  document.querySelector(selector).addEventListener("click", () => copyLink());
}

document.querySelector("#back-to-list").addEventListener("click", () => {
  appShell.classList.remove("mobile-chat-open");
  history.replaceState({}, "", "/");
});

document.querySelector("#search-input").addEventListener("input", () => setError("#search-error", ""));

document.querySelector("#username").addEventListener("input", (event) => {
  clearTimeout(usernameCheckTimer);
  const status = document.querySelector("#username-status");
  const username = event.currentTarget.value.trim();
  status.className = "field-status";
  if (!username) {
    status.textContent = "";
    return;
  }
  status.textContent = "Checking username…";
  usernameCheckTimer = setTimeout(async () => {
    try {
      const result = await fetch(`/api/users/check-username/${encodeURIComponent(username)}`)
        .then(async (response) => ({ response, data: await response.json().catch(() => ({})) }))
        .then(({ response, data }) => {
          if (!response.ok) throw new Error(data.error || "This username is not valid.");
          return data;
        });
      status.textContent = result.available ? "✓ Username is available" : "Username is already taken";
      status.className = `field-status ${result.available ? "available" : "taken"}`;
    } catch (error) {
      status.textContent = error.message;
      status.className = "field-status invalid";
    }
  }, 350);
});

document.querySelector("#image-button").addEventListener("click", () => {
  document.querySelector("#image-input").click();
});

document.querySelector("#image-input").addEventListener("change", async (event) => {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = "";
  if (!file || !activePeer) return;
  if (file.size > 2 * 1024 * 1024) return showToast("Images must be 2 MB or smaller.");
  const reader = new FileReader();
  reader.onload = async () => {
    const base64 = String(reader.result).split(",")[1];
    try {
      await api(`/api/conversations/${encodeURIComponent(activePeer.id)}/media`, {
        method: "POST",
        body: JSON.stringify({ kind: "image", mediaType: file.type, base64 }),
      });
    } catch (error) {
      showToast(error.message);
    }
  };
  reader.readAsDataURL(file);
});

document.querySelector("#voice-button").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
    button.classList.remove("recording");
    button.textContent = "●";
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return showToast("Voice recording is not supported by this browser.");
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    voiceChunks = [];
    mediaRecorder.addEventListener("dataavailable", (chunkEvent) => {
      if (chunkEvent.data.size) voiceChunks.push(chunkEvent.data);
    });
    mediaRecorder.addEventListener("stop", async () => {
      stream.getTracks().forEach((track) => track.stop());
      if (!activePeer) return;
      const blob = new Blob(voiceChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      if (blob.size > 2 * 1024 * 1024) return showToast("Voice messages must be 2 MB or smaller.");
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = String(reader.result).split(",")[1];
        try {
          await api(`/api/conversations/${encodeURIComponent(activePeer.id)}/media`, {
            method: "POST",
            body: JSON.stringify({ kind: "voice", mediaType: blob.type, base64 }),
          });
        } catch (error) {
          showToast(error.message);
        }
      };
      reader.readAsDataURL(blob);
    });
    mediaRecorder.start();
    button.classList.add("recording");
    button.textContent = "■";
  } catch {
    showToast("Microphone permission was not granted.");
  }
});

document.querySelector("#report-peer").addEventListener("click", async () => {
  if (!activePeer) return;
  const body = window.prompt(
    `Describe why you are reporting ${activePeer.nickname}. Include only relevant details.`,
  );
  if (body === null) return;
  try {
    await api("/api/reports", {
      method: "POST",
      body: JSON.stringify({ reportedUserId: activePeer.id, body }),
    });
    showToast("Report submitted to Noor Chat administrators.");
  } catch (error) {
    showToast(error.message);
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).then((registration) => {
    if (registration.waiting) showUpdateNotice(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          showUpdateNotice(worker);
        }
      });
    });
  }).catch((error) => {
    console.error("Could not register the app service worker:", error);
  });
}

function showUpdateNotice(worker) {
  if (!window.confirm("A Noor Chat update is ready. Reload to use the latest version?")) return;
  worker.postMessage("SKIP_WAITING");
}

let refreshingForUpdate = false;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshingForUpdate) return;
    refreshingForUpdate = true;
    location.reload();
  });
}

updateInstallControls();
if (account) {
  api("/api/me")
    .then((profile) => {
      account.nickname = profile.nickname;
      account.username = profile.username;
      localStorage.setItem(accountKey, JSON.stringify(account));
      showApp();
    })
    .catch((error) => {
      localStorage.removeItem(accountKey);
      account = null;
      showOnboarding(error.message.includes("banned") ? error.message : "");
    });
} else {
  showOnboarding();
  const resetCode = new URLSearchParams(location.search).get("reset");
  if (resetCode) {
    document.querySelector("#reset-code").value = resetCode;
    showAccountForm("reset-form");
  }
}
