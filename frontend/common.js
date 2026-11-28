// Shared helpers for the citizen and admin pages.
const SESSION_KEY = "civicshield_session";
const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function pretty(status) {
  return (status || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// What to call an issue: the citizen's own label for "Other", otherwise the problem type label
function issueTitle(issue, typeLabelFn) {
  return issue.custom_label || typeLabelFn(issue.problem_key);
}

function toast(message, ok = true) {
  const t = $("toast");
  t.textContent = message;
  t.className = "toast show " + (ok ? "ok" : "err");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast"), 4000);
}

// ----- session: only the signed token is kept in this browser -----
function getToken() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null")?.token || null; } catch { return null; }
}
function saveSession(data) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ token: data.token }));
}
function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

// Logged-in request. `json` sends JSON, `body` sends FormData or raw data.
async function api(path, opts = {}) {
  const token = getToken();
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = "Bearer " + token;
  let body = opts.body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  const method = opts.method || (body !== undefined ? "POST" : "GET");
  let res;
  try {
    res = await fetch(path, { method, headers, body });
  } catch {
    throw new Error("Cannot reach the server. Check that it is running.");
  }
  if (res.status === 401) {
    clearSession();
    if (window.onAuthLost) window.onAuthLost();
    throw new Error("Your session has ended. Please log in again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : `Request failed (${res.status})`);
  }
  return data;
}

// Not logged in yet (login and sign-up)
async function publicPost(path, json) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(json),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "Request failed");
  }
  return data;
}
