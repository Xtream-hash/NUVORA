const accountKey = "noor-chat-account";
const onboarding = document.querySelector("#onboarding");
const appShell = document.querySelector("#chat-app");
const toast = document.querySelector("#toast");
let account = readAccount();
let socket;
let activePeer = null;
let toastTimer;

function readAccount() {
  try {
    const value = JSON.parse(localStorage.getItem(accountKey));
    return value && typeof value.id === "string" && typeof value.token === "string" ? value : null;
  } catch {
    return null;
  }

  async function loadNotifications() {
    try {
      const notifications = await api("/api/notifications");
      if (notifications.length) showToast(`Noor Chat notice: ${notifications[notifications.length - 1].body}`);
    } catch (error) {
      showToast(error.message);
    }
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
    if (!response.ok) throw new Error(data.error || "Something went wrong.");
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
  document.querySelector("#my-id").textContent = `ID · ${account.id.slice(0, 8)}`;
  document.querySelector("#my-avatar").textContent = initials(account.nickname);
  document.title = `Noor Chat · ${account.nickname}`;
  connectSocket();
  loadNotifications();
  loadConversations();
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
}

function showOnboarding(error = "") {
  appShell.classList.add("hidden");
  onboarding.classList.remove("hidden");
  setError("#onboarding-error", error);
}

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
  text.textContent = message.body;
  const time = document.createElement("time");
  time.dateTime = message.created_at;
  time.textContent = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
    .format(new Date(message.created_at));
  wrapper.append(text, time);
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
      body: JSON.stringify({ nickname: document.querySelector("#nickname").value }),
    });
    localStorage.setItem(accountKey, JSON.stringify(account));
    showApp();
  } catch (error) {
    setError("#onboarding-error", error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = chatIdFromInput(document.querySelector("#search-input").value);
  if (!id) return setError("#search-error", "Paste a valid Noor Chat link or ID.");
  setError("#search-error", "");
  if (id === account.id) return setError("#search-error", "That is your own chat link.");
  try {
    const peer = await api(`/api/users/${encodeURIComponent(id)}`);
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

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((error) => {
    console.error("Could not register the app service worker:", error);
  });
}

if (account) {
  api("/api/me")
    .then((profile) => {
      account.nickname = profile.nickname;
      showApp();
    })
    .catch((error) => {
      localStorage.removeItem(accountKey);
      account = null;
      showOnboarding(error.message.includes("banned") ? error.message : "");
    });
} else {
  showOnboarding();
}
