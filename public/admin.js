const loginSection = document.querySelector("#admin-login");
const dashboard = document.querySelector("#admin-dashboard");

function adminApi(path, options = {}) {
  return fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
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
  loadReports();
  loadResetRequests();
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
      id.textContent = user.online ? "Online now" : `@${user.username} · ${user.id}`;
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
    showLogin(error.message);
  }
}

async function loadMessages(user) {
  document.querySelector("#admin-message-title").textContent = `@${user.username}'s conversations`;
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
      heading.append(sender, time);
      item.append(heading);

      if (message.kind === "image" && message.media_url) {
        const image = document.createElement("img");
        image.className = "message-media";
        image.src = message.media_url;
        image.alt = "Shared conversation image";
        item.append(image);
      } else if (message.kind === "voice" && message.media_url) {
        const audio = document.createElement("audio");
        audio.controls = true;
        audio.src = message.media_url;
        item.append(audio);
      } else {
        const body = document.createElement("p");
        body.textContent = message.body;
        item.append(body);
      }

      const remove = document.createElement("button");
      remove.className = "delete-message-button";
      remove.type = "button";
      remove.textContent = "Delete message";
      remove.addEventListener("click", () => deleteMessage(message.id, user));
      item.append(remove);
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

async function loadReports() {
  const container = document.querySelector("#admin-reports");
  container.replaceChildren();
  try {
    const reports = await adminApi("/api/admin/reports");
    document.querySelector("#admin-report-count").textContent = reports.length;
    for (const report of reports) {
      const item = document.createElement("article");
      item.className = "admin-report";
      const meta = document.createElement("div");
      meta.className = "admin-report-meta";
      const title = document.createElement("strong");
      title.textContent = `@${report.reporter_username} reported @${report.reported_username}`;
      const status = document.createElement("span");
      status.className = `report-status report-${report.status}`;
      status.textContent = report.status;
      meta.append(title, status);
      const body = document.createElement("p");
      body.textContent = report.body;
      const reply = document.createElement("textarea");
      reply.rows = 2;
      reply.maxLength = 2000;
      reply.placeholder = "Reply to the reporter...";
      reply.value = report.admin_reply || "";
      const actionRow = document.createElement("div");
      actionRow.className = "report-actions";
      const replyButton = document.createElement("button");
      replyButton.type = "button";
      replyButton.className = "notify-button";
      replyButton.textContent = "Send reply";
      replyButton.addEventListener("click", () => updateReport(report.id, reply.value, "replied"));
      const closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "ban-button";
      closeButton.textContent = "Close";
      closeButton.addEventListener("click", () => updateReport(report.id, reply.value, "closed"));
      actionRow.append(replyButton, closeButton);
      item.append(meta, body, reply, actionRow);
      container.append(item);
    }
    if (!reports.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty";
      empty.textContent = "No user reports.";
      container.append(empty);
    }
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function loadResetRequests() {
  const container = document.querySelector("#reset-requests");
  container.replaceChildren();
  try {
    const requests = await adminApi("/api/admin/password-reset-requests");
    document.querySelector("#reset-request-count").textContent = requests.length;
    for (const request of requests) {
      const card = document.createElement("article");
      card.className = "admin-report";
      const title = document.createElement("strong");
      title.textContent = `@${request.username} · ${request.nickname}`;
      const email = document.createElement("p");
      email.textContent = `Recovery contact: ${request.recovery_email}`;
      const details = document.createElement("p");
      details.textContent = request.details || "No details provided.";
      const actions = document.createElement("div");
      actions.className = "report-actions";
      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "notify-button";
      approve.textContent = "Approve & issue code";
      approve.addEventListener("click", () => approveResetRequest(request.id, card));
      const deny = document.createElement("button");
      deny.type = "button";
      deny.className = "ban-button";
      deny.textContent = "Deny";
      deny.addEventListener("click", () => denyResetRequest(request.id));
      actions.append(approve, deny);
      card.append(title, email, details, actions);
      container.append(card);
    }
    if (!requests.length) {
      const empty = document.createElement("div");
      empty.className = "admin-empty";
      empty.textContent = "No pending recovery requests.";
      container.append(empty);
    }
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function approveResetRequest(requestId, card) {
  const confirmed = window.confirm("Have you independently verified this person through a trusted contact channel?");
  if (!confirmed) return;
  try {
    const result = await adminApi(`/api/admin/password-reset-requests/${encodeURIComponent(requestId)}/approve`, {
      method: "POST",
    });
    const note = document.createElement("p");
    note.className = "reset-code-note";
    note.textContent = `${result.instruction} Expires in ${result.expiresInMinutes} minutes.`;
    const code = document.createElement("input");
    code.readOnly = true;
    code.value = result.resetToken;
    code.setAttribute("aria-label", "One-time reset code to share after identity verification");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "notify-button";
    copy.textContent = "Copy one-time code";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.value);
        copy.textContent = "Copied";
      } catch {
        code.select();
        document.execCommand("copy");
      }
    });
    card.replaceChildren(note, code, copy);
    const count = document.querySelector("#reset-request-count");
    count.textContent = Math.max(0, Number(count.textContent) - 1);
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function denyResetRequest(requestId) {
  if (!window.confirm("Deny this password recovery request?")) return;
  try {
    await adminApi(`/api/admin/password-reset-requests/${encodeURIComponent(requestId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "denied" }),
    });
    await loadResetRequests();
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function updateReport(reportId, reply, status) {
  try {
    await adminApi(`/api/admin/reports/${encodeURIComponent(reportId)}`, {
      method: "PATCH",
      body: JSON.stringify({ reply, status }),
    });
    await loadReports();
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
}

async function sendNotification(user) {
  const body = window.prompt(`Send a notice to @${user.username}:`);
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
  if (!window.confirm(`${banned ? "Ban" : "Unban"} @${user.username}?`)) return;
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
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  document.querySelector("#admin-login-error").textContent = "";
  try {
    await adminApi("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        phone: document.querySelector("#admin-phone").value,
        email: document.querySelector("#admin-email").value,
        key: document.querySelector("#admin-key").value,
      }),
    });
    showDashboard();
  } catch (error) {
    showLogin(error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#admin-logout").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/logout", { method: "POST" });
    showLogin();
  } catch (error) {
    document.querySelector("#admin-error").textContent = error.message;
  }
});

adminApi("/api/admin/session")
  .then((session) => (session.authenticated ? showDashboard() : showLogin()))
  .catch((error) => showLogin(error.message));
