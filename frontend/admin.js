// Admin page: manage problem types and move issues through tracking statuses.
const STATUS_STEPS = ["reported", "under_verification", "verified", "assigned",
  "in_progress", "resolution_submitted", "community_verified", "closed"];
const SEVERITY_NAMES = { 1: "Low", 2: "Minor", 3: "Moderate", 4: "High", 5: "Safety critical" };

let types = [];
let issues = [];
let issueCounts = {};

function showView(name) {
  ["login-view", "denied-view", "admin-view"].forEach((v) => $(v).classList.toggle("hidden", v !== name));
  $("logout").classList.toggle("hidden", name !== "admin-view");
  $("who").classList.toggle("hidden", name !== "admin-view");
}

function setMsg(id, text, ok) {
  $(id).textContent = text;
  $(id).className = "form-msg " + (ok ? "ok" : "err");
}

async function onLogin(e) {
  e.preventDefault();
  setMsg("login-msg", "Logging in…", true);
  try {
    const data = await publicPost("/api/auth/login", {
      identifier: $("login-email").value.trim(), password: $("login-password").value,
    });
    saveSession(data);
    await start();
  } catch (err) {
    setMsg("login-msg", err.message, false);
  }
}

function logout() {
  clearSession();
  showView("login-view");
  toast("You are logged out.");
}

async function start() {
  let me;
  try {
    me = await api("/api/me");
  } catch (err) {
    showView("login-view");
    setMsg("login-msg", err.message, false);
    return;
  }
  if (me.role !== "admin") {
    showView("denied-view");
    return;
  }
  $("who").textContent = `Admin · ${me.full_name || me.username}`;
  showView("admin-view");
  await refreshAll();
}

async function refreshAll() {
  await Promise.all([loadTypes(), loadIssues(), loadStats()]);
}

// ---------- stats ----------
async function loadStats() {
  const s = await api("/api/stats");
  const cards = [
    [s.total_issues, "Issues"], [s.open_issues, "Open issues"],
    [s.high_priority, "High priority (open)"], [s.reports_received, "Reports received"],
  ];
  $("stats").innerHTML = "";
  cards.forEach(([n, label]) => {
    const box = el("div", "stat");
    box.append(el("div", "num", String(n)), el("div", "label", label));
    $("stats").appendChild(box);
  });
}

// ---------- problem types ----------
async function loadTypes() {
  types = await api("/api/problem-types");
  issueCounts = {};
  issues.forEach((i) => { issueCounts[i.problem_key] = (issueCounts[i.problem_key] || 0) + 1; });
  renderTypes();
}

function renderTypes() {
  const body = $("type-rows");
  body.innerHTML = "";
  if (!types.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No problem types yet. Add the first one above.");
    td.colSpan = 7;
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }
  types.forEach((t) => {
    const tr = el("tr");
    const label = el("input"); label.value = t.label;
    const dept = el("input"); dept.value = t.department;
    const sev = el("select");
    [1, 2, 3, 4, 5].forEach((n) => sev.appendChild(new Option(`${n} · ${SEVERITY_NAMES[n]}`, n, false, n === t.severity)));

    const save = el("button", "btn secondary small", "Save");
    save.addEventListener("click", () => updateType(t.key, {
      label: label.value.trim(), department: dept.value.trim(), severity: parseInt(sev.value, 10),
    }));
    const toggle = el("button", "btn ghost small", t.active ? "Hide" : "Show");
    toggle.addEventListener("click", () => updateType(t.key, { active: !t.active }));

    const actions = el("div", "actions");
    actions.append(save, toggle);

    const shown = el("span", "pill " + (t.active ? "on" : "off"), t.active ? "Visible" : "Hidden");
    const cells = [el("td", null, t.key), el("td"), el("td"), el("td"), el("td", null, String(issueCounts[t.key] || 0)), el("td"), el("td")];
    cells[1].appendChild(label);
    cells[2].appendChild(dept);
    cells[3].appendChild(sev);
    cells[5].appendChild(shown);
    cells[6].appendChild(actions);
    cells.forEach((c) => tr.appendChild(c));
    body.appendChild(tr);
  });
}

async function updateType(key, changes) {
  try {
    await api(`/api/admin/problem-types/${encodeURIComponent(key)}`, { method: "PATCH", json: changes });
    toast("Saved. Citizens see the change within 30 seconds.");
    await loadTypes();
  } catch (err) {
    toast(err.message, false);
  }
}

async function addType(e) {
  e.preventDefault();
  const label = $("new-label").value.trim();
  const key = ($("new-key").value.trim() || label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""));
  try {
    await api("/api/admin/problem-types", {
      method: "POST",
      json: { key, label, department: $("new-dept").value.trim(), severity: parseInt($("new-sev").value, 10) },
    });
    setMsg("type-msg", `Added "${label}". Citizens see it within 30 seconds.`, true);
    $("type-form").reset();
    $("new-sev").value = "2";
    await loadTypes();
    toast("Problem type added.");
  } catch (err) {
    setMsg("type-msg", err.message, false);
  }
}

// ---------- issues & tracking ----------
async function loadIssues() {
  const params = new URLSearchParams();
  if ($("filter-status").value) params.set("status", $("filter-status").value);
  issues = await api("/api/issues?" + params.toString());
  renderIssues();
  renderTypes();
}

function typeLabel(key) {
  const t = types.find((x) => x.key === key);
  return t ? t.label : key;
}

function renderIssues() {
  const box = $("issue-rows");
  box.innerHTML = "";
  if (!issues.length) {
    box.appendChild(el("p", "empty", "No issues yet."));
    return;
  }
  issues.forEach((issue) => {
    const row = el("article", "admin-issue");
    const head = el("div", "issue-top");
    head.append(el("strong", null, issueTitle(issue, typeLabel)), el("span", `badge ${issue.priority}`, issue.priority));
    row.append(
      head,
      el("div", "meta", `${issue.department} · ${issue.report_count} report(s) · ${issue.confirm_count} confirmation(s) · ${new Date(issue.created_at).toLocaleDateString()}`)
    );

    const controls = el("div", "actions");
    const select = el("select");
    STATUS_STEPS.forEach((s) => select.appendChild(new Option(pretty(s), s, false, s === issue.status)));
    const note = el("input");
    note.placeholder = "Note for citizens (optional)";
    note.className = "note-input";
    const update = el("button", "btn secondary small", "Update");
    update.addEventListener("click", () => setStatus(issue.id, select.value, note.value));
    const history = el("button", "btn ghost small", "History");
    history.addEventListener("click", () => openHistory(issue.id));
    const remove = el("button", "btn danger small", "Delete");
    remove.addEventListener("click", () => deleteIssue(issue.id, issueTitle(issue, typeLabel)));
    controls.append(select, note, update, history, remove);
    row.appendChild(controls);
    box.appendChild(row);
  });
}

async function setStatus(issueId, status, note) {
  try {
    await api(`/api/admin/issues/${issueId}/status`, { method: "POST", json: { status, note: note.trim() || null } });
    toast("Status updated. Citizens can see it in their tracking.");
    await refreshAll();
  } catch (err) {
    toast(err.message, false);
  }
}

async function deleteIssue(issueId, label) {
  const ok = confirm(`Delete this "${label}" issue?\n\nAll its reports, photos and history will be removed permanently.`);
  if (!ok) return;
  try {
    const res = await api(`/api/admin/issues/${issueId}`, { method: "DELETE" });
    toast(`${res.message} Photos removed: ${res.photos_removed}`);
    await refreshAll();
  } catch (err) {
    toast(err.message, false);
  }
}

async function openHistory(issueId) {
  const d = await api(`/api/issues/${issueId}`);
  const body = $("modal-body");
  body.innerHTML = "";
  body.appendChild(el("h2", null, issueTitle(d.issue, typeLabel)));
  body.appendChild(el("p", "muted small", `Current status: ${pretty(d.issue.status)}`));
  const list = el("ul", "timeline");
  d.events.forEach((e) => {
    const li = el("li");
    li.append(el("strong", null, pretty(e.status)), el("span", "small muted", " · " + new Date(e.created_at).toLocaleString()));
    if (e.note) li.appendChild(el("div", "small", e.note));
    list.appendChild(li);
  });
  body.appendChild(list);
  $("modal").classList.remove("hidden");
}

// ---------- wire up ----------
window.onAuthLost = () => showView("login-view");

function init() {
  fillStatusFilter();
  $("login-form").addEventListener("submit", onLogin);
  $("logout").addEventListener("click", logout);
  $("type-form").addEventListener("submit", addType);
  $("filter-status").addEventListener("change", () => loadIssues().catch((e) => toast(e.message, false)));
  $("modal-close").addEventListener("click", () => $("modal").classList.add("hidden"));
  $("modal").addEventListener("click", (e) => { if (e.target.id === "modal") $("modal").classList.add("hidden"); });
  $("new-label").addEventListener("input", () => {
    if (!$("new-key").dataset.touched) {
      $("new-key").value = $("new-label").value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    }
  });
  $("new-key").addEventListener("input", () => { $("new-key").dataset.touched = "1"; });
  if (getToken()) start();
  else showView("login-view");
}

function fillStatusFilter() {
  const f = $("filter-status");
  f.appendChild(new Option("All statuses", ""));
  STATUS_STEPS.forEach((s) => f.appendChild(new Option(pretty(s), s)));
}

init();
