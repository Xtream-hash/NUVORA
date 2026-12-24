const adminTokenKey = "noor-chat-admin-token";
let adminToken = sessionStorage.getItem(adminTokenKey) || "";
const loginSection = document.querySelector("#admin-login");
const dashboard = document.querySelector("#admin-dashboard");

function adminApi(path, options = {}) {
  return fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      "X-Admin-Token": adminToken,
      ...options.headers,
    },
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The request failed.");
    return data;
  });
}

function showLogin(error = "") {
  dashboard.classList.add("hidden");
  loginSection.classList.remove("hidden");
  document.querySelector("#admin-login-error").textContent = error;
}

function showDashboard() {
  loginSection.classList.add("hidden");
  dashboard.classList.remove("hidden");
  loadUsers();
}

async function loadUsers() {
  const container = document.querySelector("#admin-users");
  container.replaceChildren();
  document.querySelector("#admin-error").textContent = "";
  try {
    const users = await adminApi("/api/admin/users");
    document.querySelector("#admin-user-count").textContent = users.length;
    for (const user of users) {
      const row = document.createElement("article");
      row.className = "admin-user";
      const identity = document.createElement("button");
      identity.className = "admin-user-select";
      identity.type = "button";
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      avatar.textContent = user.nickname.trim().slice(0, 1).toUpperCase();
      const info = document.createElement("span");
      info.className = "admin-user-info";
      const name = document.createElement("strong");
      name.textContent = user.nickname;
      const id = document.createElement("span");
      id.textContent = user.online ? "Online now" : user.id;
      if (user.online) id.className = "admin-online";
      info.append(name, id);
      identity.append(avatar, info);
      identity.addEventListener("click", () => loadMessages(user));
      const action = document.createElement("button");
      action.className = `ban-button${user.banned ? " unban-button" : ""}`;
      action.type = "button";
      action.textContent = user.banned ? "Unban" : "Ban";
      action.addEventListener("click", () => setBanned(user, !user.banned));
      const notify = document.createElement("button");
      notify.className = "notify-button";
      notify.type = "button";
      notify.textContent = "Notify";
      notify.addEventListener("click", () => sendNotification(user));
      row.append(identity, notify, action);
      container.append(row);
    }
    if (users.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty";
      empty.textContent = "No accounts yet.";
      container.append(empty);
    }
  } catch (error) {
    adminToken = "";
    sessionStorage.removeItem(adminTokenKey);
    showLogin(error.message);
  }
}

async function loadMessages(user) {
  document.querySelector("#admin-message-title").textContent = `${user.nickname}'s conversations`;
  document.querySelector("#admin-message-subtitle").textContent = user.id;
  const container = document.querySelector("#admin-messages");
  container.replaceChildren();
  try {
    const messages = await adminApi(`/api/admin/users/${encodeURIComponent(user.id)}/messages`);
    for (const message of messages) {
      const item = document.createElement("article");
      item.className = "admin-message";
      const heading = document.createElement("div");
      heading.className = "admin-message-meta";
      const sender = document.createElement("strong");
      sender.textContent = message.sender_nickname;
      const time = document.createElement("time");
      time.textContent = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(message.created_at));
      const body = document.createElement("p");
      body.textContent = message.body;
      const remove = document.createElement("button");
      remove.className = "delete-message-button";
      remove.type = "button";
      remove.textContent = "Delete message";
      remove.addEventListener("click", () => deleteMessage(message.id, user));
      heading.append(sender, time);
      item.append(heading, body, remove);
      container.append(item);
    }
    if (!messages.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty";
      empty.textContent = "This account has no messages yet.";
      container.append(empty);
    }
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function sendNotification(user) {
  const body = window.prompt(`Send a notice to ${user.nickname}:`);
  if (body === null) return;
  try {
    await adminApi(`/api/admin/users/${encodeURIComponent(user.id)}/notifications`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
    document.querySelector("#admin-error").textContent = "Notification sent.";
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function deleteMessage(messageId, user) {
  if (!window.confirm("Permanently delete this message?")) return;
  try {
    await adminApi(`/api/admin/messages/${encodeURIComponent(messageId)}`, { method: "DELETE" });
    await loadMessages(user);
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function setBanned(user, banned) {
  const action = banned ? "ban" : "unban";
  if (!window.confirm(`${action === "ban" ? "Ban" : "Unban"} ${user.nickname}?`)) return;
  try {
    await adminApi(`/api/admin/users/${encodeURIComponent(user.id)}/ban`, {
      method: "PATCH",
      body: JSON.stringify({ banned }),
    });
    await loadUsers();
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

document.querySelector("#admin-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  adminToken = document.querySelector("#admin-token").value;
  sessionStorage.setItem(adminTokenKey, adminToken);
  showDashboard();
});

document.querySelector("#admin-logout").addEventListener("click", () => {
  adminToken = "";
  sessionStorage.removeItem(adminTokenKey);
  document.querySelector("#admin-token").value = "";
  showLogin();
});

if (adminToken) showDashboard();
