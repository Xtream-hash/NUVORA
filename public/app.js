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
let groupMembers = [];
let reportingPeer = null;
const mediaObjectUrls = new Set();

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

async function apiMedia(path) {
  const response = await fetch(path, {
    headers: account?.token ? { Authorization: `Bearer ${account.token}` } : {},
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "This attachment could not be loaded.");
  }
  return URL.createObjectURL(await response.blob());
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

function setAvatar(element, name, photoUrl) {
  element.textContent = initials(name);
  element.style.backgroundImage = photoUrl ? `url("${photoUrl}")` : "";
  element.classList.toggle("has-photo", Boolean(photoUrl));
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(",") + 1));
    });
    reader.addEventListener("error", () => reject(new Error("This file could not be read.")));
    reader.readAsDataURL(file);
  });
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
  setAvatar(document.querySelector("#profile-photo-button"), account.nickname, account.photo_url);
  document.title = `Noor Chat · ${account.nickname}`;
  connectSocket();
  loadNotifications();
  loadConversations();
  loadGroups();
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
    const peerId = message.group_id || (message.sender_id === account.id ? message.recipient_id : message.sender_id);
    const peerType = message.group_id ? "group" : "user";
    loadConversations();
    if (message.group_id) loadGroups();
    if (activePeer?.id === peerId && activePeer.type === peerType) {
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
  socket.on("group:updated", () => {
    loadGroups();
    if (document.querySelector("#group-search-input").value.trim()) searchGroups();
  });
  socket.on("profile:updated", ({ id }) => {
    const conversationAvatar = document.querySelector(`[data-user-id="${CSS.escape(id)}"] .avatar`);
    if (activePeer?.id !== id && !conversationAvatar) return;
    api(`/api/users/${encodeURIComponent(id)}`).then((profile) => {
      if (activePeer?.id === id) {
        activePeer.photo_url = profile.photo_url;
        setAvatar(document.querySelector("#peer-avatar"), activePeer.nickname, profile.photo_url);
      }
      if (conversationAvatar) setAvatar(conversationAvatar, profile.nickname, profile.photo_url);
    }).catch((error) => showToast(error.message));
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
  persistAccount();
  showApp();
}

function persistAccount() {
  if (!account) return;
  const { photo_url, ...storedAccount } = account;
  localStorage.setItem(accountKey, JSON.stringify(storedAccount));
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
      button.dataset.userId = peer.id;
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      setAvatar(avatar, peer.nickname, peer.photo_url);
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

async function loadGroups() {
  try {
    const groups = await api("/api/groups");
    const list = document.querySelector("#group-list");
    list.replaceChildren();
    for (const group of groups) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `conversation-item${activePeer?.id === group.id && activePeer.type === "group" ? " selected" : ""}`;
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      setAvatar(avatar, group.name, group.photo_url);
      const details = document.createElement("span");
      details.className = "conversation-details";
      const name = document.createElement("strong");
      name.textContent = group.name;
      const count = document.createElement("span");
      count.textContent = `${group.member_count} members`;
      details.append(name, count);
      button.append(avatar, details);
      button.addEventListener("click", () => openPeer(group));
      list.append(button);
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function searchGroups() {
  const query = document.querySelector("#group-search-input").value.trim();
  const resultList = document.querySelector("#group-search-results");
  setError("#group-search-error", "");
  if (query.length < 2) {
    resultList.replaceChildren();
    resultList.classList.add("hidden");
    return;
  }
  try {
    const groups = await api(`/api/groups/search?name=${encodeURIComponent(query)}`);
    resultList.replaceChildren();
    resultList.classList.toggle("hidden", groups.length === 0);
    for (const group of groups) {
      const row = document.createElement("div");
      row.className = "conversation-item";
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      setAvatar(avatar, group.name, group.photo_url);
      const details = document.createElement("span");
      details.className = "conversation-details";
      const name = document.createElement("strong");
      name.textContent = group.name;
      const count = document.createElement("span");
      count.textContent = `${group.member_count} members`;
      details.append(name, count);
      const action = document.createElement("button");
      action.type = "button";
      action.className = "button quiet";
      action.textContent = group.is_member ? "Open" : "Join";
      action.addEventListener("click", async () => {
        try {
          const joined = group.is_member
            ? group
            : await api(`/api/groups/${encodeURIComponent(group.id)}/join`, { method: "POST" });
          joined.type = "group";
          await openPeer(joined);
          loadGroups();
          searchGroups();
        } catch (error) {
          showToast(error.message);
        }
      });
      row.append(avatar, details, action);
      resultList.append(row);
    }
    if (!groups.length) setError("#group-search-error", "No groups found with that name.");
  } catch (error) {
    setError("#group-search-error", error.message);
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
  if ((peer.type || "user") === "user" && peer.id === account.id) {
    showToast("That is your own chat link.");
    return;
  }
  activePeer = { ...peer, type: peer.type || "user" };
  document.querySelector("#chat-empty").classList.add("hidden");
  document.querySelector("#active-chat").classList.remove("hidden");
  const displayName = activePeer.type === "group" ? activePeer.name : activePeer.nickname;
  document.querySelector("#peer-name").textContent = displayName;
  setAvatar(document.querySelector("#peer-avatar"), displayName, activePeer.photo_url);
  document.querySelector("#peer-link").classList.toggle("hidden", activePeer.type === "group");
  document.querySelector("#report-peer").classList.toggle("hidden", activePeer.type === "group");
  const peerSubtitle = document.querySelector(".chat-peer-copy span");
  peerSubtitle.replaceChildren();
  const dot = document.createElement("i");
  dot.className = "online-dot";
  peerSubtitle.append(dot, document.createTextNode(activePeer.type === "group"
    ? `${activePeer.member_count || "Group"} members · Group chat`
    : "Noor Chat member"));
  document.querySelector("#peer-link").onclick = () => copyLink(peer.id);
  document.querySelector("#message-input").placeholder = activePeer.type === "group"
    ? `Message ${displayName}`
    : "Write a message...";
  appShell.classList.add("mobile-chat-open");
  await loadMessages(peer.id, activePeer.type);
  loadConversations();
  document.querySelector("#message-input").focus();
  const chatPath = activePeer.type === "group" ? "/" : `/u/${peer.id}`;
  if (location.pathname !== chatPath) history.replaceState({}, "", chatPath);
}

async function loadMessages(peerId, type = "user") {
  const list = document.querySelector("#message-list");
  for (const url of mediaObjectUrls) URL.revokeObjectURL(url);
  mediaObjectUrls.clear();
  list.replaceChildren();
  try {
    const path = type === "group" ? `/api/groups/${encodeURIComponent(peerId)}/messages` : `/api/conversations/${encodeURIComponent(peerId)}/messages`;
    const messages = await api(path);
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
  if (message.group_id && message.sender_id !== account.id) {
    const sender = document.createElement("span");
    sender.className = "message-sender";
    sender.textContent = message.sender_nickname || "Group member";
    wrapper.append(sender);
  }
  const text = document.createElement("p");
  if (message.media_url && ["image", "voice", "video"].includes(message.kind)) {
    const attachment = document.createElement("div");
    attachment.className = "message-attachment";
    let mediaElement;
    if (message.kind === "image") {
      mediaElement = document.createElement("img");
      mediaElement.alt = "Shared image";
      mediaElement.loading = "lazy";
    } else if (message.kind === "video") {
      mediaElement = document.createElement("video");
      mediaElement.controls = true;
      mediaElement.playsInline = true;
      mediaElement.preload = "metadata";
    } else {
      mediaElement = document.createElement("audio");
      mediaElement.controls = true;
      mediaElement.preload = "none";
    }
    mediaElement.classList.add("message-media");
    const download = document.createElement("a");
    const extension = message.media_type?.split("/")[1]?.split(";")[0] || "bin";
    download.download = `noor-chat-${message.kind}-${message.id}.${extension}`;
    download.className = "media-download";
    download.textContent = "↓ Download";
    attachment.append(mediaElement, download);
    wrapper.append(attachment);
    apiMedia(message.media_url).then((url) => {
      if (!wrapper.isConnected) {
        URL.revokeObjectURL(url);
        return;
      }
      mediaObjectUrls.add(url);
      mediaElement.src = url;
      download.href = url;
    }).catch((error) => {
      mediaElement.remove();
      download.remove();
      if (wrapper.isConnected) showToast(error.message);
    });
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
  const payload = activePeer.type === "group"
    ? { groupId: activePeer.id, body }
    : { recipientId: activePeer.id, body };
  socket.emit("message:send", payload, (result) => {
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
document.querySelector("#group-search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  searchGroups();
});
document.querySelector("#group-search-input").addEventListener("input", () => {
  setError("#group-search-error", "");
  if (document.querySelector("#group-search-input").value.trim().length < 2) {
    document.querySelector("#group-search-results").classList.add("hidden");
  }
});

document.querySelector("#create-group-button").addEventListener("click", () => {
  groupMembers = [];
  document.querySelector("#create-group-form").reset();
  document.querySelector("#group-member-list").replaceChildren();
  setError("#group-member-error", "");
  setError("#create-group-error", "");
  document.querySelector("#create-group-dialog").showModal();
});
for (const id of ["close-group-dialog", "cancel-group-create"]) {
  document.querySelector(`#${id}`).addEventListener("click", () => document.querySelector("#create-group-dialog").close());
}
document.querySelector("#add-group-member").addEventListener("click", async () => {
  const input = document.querySelector("#group-member-search");
  const username = input.value.trim();
  setError("#group-member-error", "");
  if (!username) return setError("#group-member-error", "Enter a username to add.");
  try {
    const member = await api(`/api/users/search/${encodeURIComponent(username)}`);
    if (member.id === account.id) return setError("#group-member-error", "You are already included as the group creator.");
    if (groupMembers.some(({ id }) => id === member.id)) return setError("#group-member-error", "That member is already selected.");
    groupMembers.push(member);
    const chip = document.createElement("span");
    chip.className = "member-chip";
    chip.dataset.memberId = member.id;
    const name = document.createElement("span");
    name.textContent = `@${member.username}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove @${member.username}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      groupMembers = groupMembers.filter(({ id }) => id !== member.id);
      chip.remove();
    });
    chip.append(name, remove);
    document.querySelector("#group-member-list").append(chip);
    input.value = "";
  } catch (error) {
    setError("#group-member-error", error.message);
  }
});
document.querySelector("#group-member-search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    document.querySelector("#add-group-member").click();
  }
});
document.querySelector("#create-group-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setError("#create-group-error", "");
  if (!groupMembers.length) return setError("#create-group-error", "Add at least one other member to create a group.");
  const photo = document.querySelector("#group-photo-input").files?.[0];
  if (!photo) return setError("#create-group-error", "Choose a group photo.");
  if (!mediaTypesForKind("image").includes(photo.type) || photo.size > 2 * 1024 * 1024) {
    return setError("#create-group-error", "Choose a supported image up to 2 MB.");
  }
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const group = await api("/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: document.querySelector("#group-name").value,
        photoType: photo.type,
        photoBase64: await fileToBase64(photo),
        memberIds: groupMembers.map(({ id }) => id),
      }),
    });
    document.querySelector("#create-group-dialog").close();
    await openPeer(group);
    loadGroups();
    showToast("Your group is ready.");
  } catch (error) {
    setError("#create-group-error", error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#profile-photo-button").addEventListener("click", () => {
  document.querySelector("#profile-photo-input").click();
});
document.querySelector("#change-photo").addEventListener("click", () => {
  document.querySelector("#profile-photo-input").click();
});
document.querySelector("#profile-photo-input").addEventListener("change", async (event) => {
  const photo = event.currentTarget.files?.[0];
  event.currentTarget.value = "";
  if (!photo) return;
  if (!mediaTypesForKind("image").includes(photo.type) || photo.size > 2 * 1024 * 1024) {
    return showToast("Choose a supported profile photo up to 2 MB.");
  }
  try {
    const base64 = await fileToBase64(photo);
    const result = await api("/api/me/photo", {
      method: "PUT",
      body: JSON.stringify({ mediaType: photo.type, base64 }),
    });
    account.photo_url = result.photo_url;
    persistAccount();
    setAvatar(document.querySelector("#profile-photo-button"), account.nickname, account.photo_url);
    showToast("Profile photo updated.");
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#report-peer").addEventListener("click", () => {
  if (!activePeer || activePeer.type === "group") return;
  reportingPeer = { ...activePeer };
  document.querySelector("#report-description").textContent =
    `Describe why you are reporting ${reportingPeer.nickname}. Include only relevant details.`;
  document.querySelector("#report-details").value = "";
  setError("#report-error", "");
  document.querySelector("#report-dialog").showModal();
});
for (const id of ["close-report-dialog", "cancel-report"]) {
  document.querySelector(`#${id}`).addEventListener("click", () => document.querySelector("#report-dialog").close());
}
document.querySelector("#report-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!reportingPeer) return;
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  setError("#report-error", "");
  try {
    await api("/api/reports", {
      method: "POST",
      body: JSON.stringify({
        reportedUserId: reportingPeer.id,
        body: document.querySelector("#report-details").value,
      }),
    });
    document.querySelector("#report-dialog").close();
    showToast("Report submitted to Noor Chat administrators.");
  } catch (error) {
    setError("#report-error", error.message);
  } finally {
    button.disabled = false;
  }
});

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

async function uploadMedia(file, kind, target = activePeer) {
  if (!file || !target) return;
  const maxBytes = kind === "video" ? 10 * 1024 * 1024 : 2 * 1024 * 1024;
  if (file.size === 0 || file.size > maxBytes) {
    return showToast(`${kind === "video" ? "Videos" : kind === "image" ? "Images" : "Voice messages"} must be ${kind === "video" ? "10" : "2"} MB or smaller.`);
  }
  if (!mediaTypesForKind(kind).includes(file.type.split(";")[0])) {
    return showToast("This media format is not supported.");
  }
  try {
    const base64 = await fileToBase64(file);
    const path = target.type === "group"
      ? `/api/groups/${encodeURIComponent(target.id)}/media`
      : `/api/conversations/${encodeURIComponent(target.id)}/media`;
    await api(path, {
      method: "POST",
      body: JSON.stringify({ kind, mediaType: file.type.split(";")[0], base64 }),
    });
  } catch (error) {
    showToast(error.message);
  }
}

function mediaTypesForKind(kind) {
  if (kind === "image") return ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (kind === "video") return ["video/mp4", "video/webm"];
  return ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"];
}

document.querySelector("#image-button").addEventListener("click", () => document.querySelector("#image-input").click());
document.querySelector("#video-button").addEventListener("click", () => document.querySelector("#video-input").click());
for (const [inputId, kind] of [["image-input", "image"], ["video-input", "video"]]) {
  document.querySelector(`#${inputId}`).addEventListener("change", async (event) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    await uploadMedia(file, kind);
  });
}

document.querySelector("#voice-button").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
    button.classList.remove("recording");
    button.setAttribute("aria-pressed", "false");
    button.title = "Record a voice message";
    button.setAttribute("aria-label", "Record a voice message");
    return;
  }
  if (!activePeer) return showToast("Open a conversation before recording a voice message.");
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return showToast("Microphone recording needs a supported browser and a secure connection.");
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]
      .find((type) => window.MediaRecorder.isTypeSupported?.(type));
    mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const recorder = mediaRecorder;
    const target = { ...activePeer };
    voiceChunks = [];
    recorder.addEventListener("dataavailable", (chunkEvent) => {
      if (chunkEvent.data.size) voiceChunks.push(chunkEvent.data);
    });
    recorder.addEventListener("error", () => {
      stream?.getTracks().forEach((track) => track.stop());
      mediaRecorder = null;
      button.classList.remove("recording");
      button.setAttribute("aria-pressed", "false");
      showToast("The microphone could not record audio. Check the app's microphone permission.");
    });
    recorder.addEventListener("stop", async () => {
      stream?.getTracks().forEach((track) => track.stop());
      button.classList.remove("recording");
      button.setAttribute("aria-pressed", "false");
      button.title = "Record a voice message";
      button.setAttribute("aria-label", "Record a voice message");
      const blob = new Blob(voiceChunks, { type: recorder.mimeType || "audio/webm" });
      mediaRecorder = null;
      voiceChunks = [];
      if (!blob.size) return showToast("No audio was captured. Try recording again.");
      await uploadMedia(new Blob([blob], { type: blob.type.split(";")[0] }), "voice", target);
    });
    recorder.start();
    button.classList.add("recording");
    button.setAttribute("aria-pressed", "true");
    button.title = "Recording… tap to stop and send";
    button.setAttribute("aria-label", "Stop recording and send voice message");
    showToast("Recording. Tap the microphone again to stop and send.");
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    const message = error.name === "NotAllowedError" || error.name === "SecurityError"
      ? "Allow microphone access in your browser or app settings, then try again."
      : error.name === "NotFoundError"
        ? "No microphone was found on this device."
        : "The microphone could not start. Check app permissions and try again.";
    showToast(message);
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
      account.photo_url = profile.photo_url;
      persistAccount();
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
