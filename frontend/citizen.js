// Citizen page: login, report a problem, confirm issues, track status.
const STATUS_STEPS = ["reported", "under_verification", "verified", "assigned",
  "in_progress", "resolution_submitted", "community_verified", "closed"];
const MAX_PHOTO = 5 * 1024 * 1024;

let problemTypes = [];
let issues = [];
let map, markerLayer, pickMarker;
let pickMode = false;
let timers = [];

const typeLabel = (key) => (problemTypes.find((t) => t.key === key) || { label: key }).label;
const titleOf = (issue) => issueTitle(issue, typeLabel);

// ---------- auth view ----------
function showAuth(show) {
  $("auth-view").classList.toggle("hidden", !show);
  $("app-view").classList.toggle("hidden", show);
  $("logout").classList.toggle("hidden", show);
  $("who").classList.toggle("hidden", show);
}

function setFormMsg(id, text, ok) {
  const p = $(id);
  p.textContent = text;
  p.className = "form-msg " + (ok ? "ok" : "err");
}

function switchTab(login) {
  $("tab-login").classList.toggle("active", login);
  $("tab-signup").classList.toggle("active", !login);
  $("login-form").classList.toggle("hidden", !login);
  $("signup-form").classList.toggle("hidden", login);
}

async function onLogin(e) {
  e.preventDefault();
  setFormMsg("login-msg", "Logging in…", true);
  try {
    const data = await publicPost("/api/auth/login", {
      identifier: $("login-email").value.trim(), password: $("login-password").value,
    });
    saveSession(data);
    setFormMsg("login-msg", "", true);
    await startApp();
  } catch (err) {
    setFormMsg("login-msg", err.message, false);
  }
}

async function onSignup(e) {
  e.preventDefault();
  setFormMsg("signup-msg", "Creating account…", true);
  try {
    const data = await publicPost("/api/auth/signup", {
      username: $("signup-username").value.trim(),
      full_name: $("signup-name").value.trim(),
      email: $("signup-email").value.trim(),
      password: $("signup-password").value,
    });
    saveSession(data);
    setFormMsg("signup-msg", "", true);
    await startApp();
  } catch (err) {
    setFormMsg("signup-msg", err.message, false);
  }
}

function logout() {
  clearSession();
  timers.forEach(clearInterval);
  timers = [];
  showAuth(true);
  toast("You are logged out.");
}

// ---------- start ----------
async function startApp() {
  let me;
  try {
    me = await api("/api/me");
  } catch (err) {
    showAuth(true);
    setFormMsg("login-msg", err.message, false);
    return;
  }
  showAuth(false);
  $("who").textContent = me.full_name || me.username;
  if (!map) setupMap();
  await loadTypes();
  await refreshAll();
  if (!timers.length) {
    timers.push(setInterval(() => loadTypes().catch(() => {}), 30000));
    timers.push(setInterval(() => refreshAll().catch(() => {}), 30000));
  }
}

async function loadTypes() {
  problemTypes = await api("/api/problem-types");
  const active = problemTypes.filter((t) => t.active);
  fillSelect($("problem-type"), active.map((t) => [t.key, t.label]), "Select a problem type…");
  fillSelect($("filter-type"), problemTypes.map((t) => [t.key, t.label + (t.active ? "" : " (hidden)")]), "All problem types");
}

function fillSelect(select, options, placeholder) {
  const current = select.value;
  select.innerHTML = "";
  if (placeholder) select.appendChild(new Option(placeholder, ""));
  options.forEach(([value, text]) => select.appendChild(new Option(text, value)));
  if ([...select.options].some((o) => o.value === current)) select.value = current;
}

async function refreshAll() {
  await Promise.all([loadStats(), loadIssues()]);
}

async function loadStats() {
  const s = await api("/api/stats");
  const cards = [
    [s.total_issues, "Issues"],
    [s.open_issues, "Open issues"],
    [s.high_priority, "High priority (open)"],
    [s.reports_received, "Reports received"],
  ];
  $("stats").innerHTML = "";
  cards.forEach(([n, label]) => {
    const box = el("div", "stat");
    box.append(el("div", "num", String(n)), el("div", "label", label));
    $("stats").appendChild(box);
  });
}

// ---------- map & location ----------
function setupMap() {
  map = L.map("map").setView([21.25, 81.63], 12);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  map.on("click", (e) => {
    if (pickMode) {
      setLocation(e.latlng.lat, e.latlng.lng, "map");
      setPickMode(false);
    }
  });
}

function setLocMsg(text, kind) {
  $("loc-text").textContent = text;
  $("loc-text").className = "small " + (kind === "ok" ? "loc-ok" : kind === "err" ? "loc-err" : "muted");
}

function setLocation(lat, lng, source) {
  $("lat").value = Number(lat).toFixed(6);
  $("lng").value = Number(lng).toFixed(6);
  setLocMsg(`Location set (${source}): ${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}`, "ok");
  if (!pickMarker) {
    pickMarker = L.marker([lat, lng], { draggable: true }).addTo(map);
    pickMarker.on("dragend", () => {
      const p = pickMarker.getLatLng();
      setLocation(p.lat, p.lng, "dragged");
    });
  } else {
    pickMarker.setLatLng([lat, lng]);
  }
  map.setView([lat, lng], Math.max(map.getZoom(), 15));
}

function setPickMode(on) {
  pickMode = on;
  $("pick").textContent = on ? "Click the map… (cancel)" : "Pick on map";
  $("pick").classList.toggle("active", on);
  $("map").classList.toggle("picking", on);
}

function useMyLocation() {
  if (!window.isSecureContext) {
    setLocMsg("Location needs http://localhost or https. Open the app at http://localhost:8000.", "err");
    return;
  }
  if (!navigator.geolocation) {
    setLocMsg("This browser does not support location. Enter coordinates or pick on the map.", "err");
    return;
  }
  setLocMsg("Getting your location… please allow the browser prompt.", "muted");
  navigator.geolocation.getCurrentPosition(
    (pos) => setLocation(pos.coords.latitude, pos.coords.longitude, "GPS"),
    (err) => {
      const messages = {
        1: "Permission denied. Allow location for this site (lock icon in the address bar), or enter coordinates, or pick on the map.",
        2: "Your position could not be found. Try again, or pick the spot on the map.",
        3: "Location request timed out. Try again, or pick the spot on the map.",
      };
      setLocMsg(messages[err.code] || "Could not get your location.", "err");
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

function onCoordsTyped() {
  const lat = parseFloat($("lat").value), lng = parseFloat($("lng").value);
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) setLocation(lat, lng, "typed");
}

// ---------- photo ----------
function onPhotoChosen() {
  const file = $("photo").files[0];
  const preview = $("photo-preview");
  if (!file) { preview.classList.add("hidden"); preview.removeAttribute("src"); return; }
  if (!file.type.startsWith("image/")) {
    toast("Please choose an image file.", false);
    $("photo").value = "";
    return;
  }
  if (file.size > MAX_PHOTO) {
    toast("Photo must be under 5 MB.", false);
    $("photo").value = "";
    return;
  }
  preview.src = URL.createObjectURL(file);
  preview.classList.remove("hidden");
}

// ---------- photo shrinking (faster upload on slow internet) ----------
const PHOTO_MAX_SIDE = 1600;          // pixels, longest side
const PHOTO_SKIP_BELOW = 400 * 1024;  // small photos are sent as they are

async function shrinkPhoto(file) {
  if (file.size <= PHOTO_SKIP_BELOW) return file;
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;                      // browser cannot resize: send original
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    URL.revokeObjectURL(url);
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;                                // unreadable format: send original
  }
}

// ---------- submitting a report ----------
function onTypeChange() {
  const isOther = $("problem-type").value === "other";
  $("custom-wrap").classList.toggle("hidden", !isOther);
  if (!isOther) $("custom-label").value = "";
}

function validateForm() {
  if (!$("problem-type").value) return "Please choose a problem type.";
  if ($("problem-type").value === "other") {
    const label = $("custom-label").value.trim();
    if (label.length < 3 || label.length > 60) return "Please describe the problem (3 to 60 characters).";
  }
  if ($("description").value.trim().length < 5) return "Description must be at least 5 characters.";
  if (!$("photo").files[0]) return "A photo is required. Please add a photo of the problem.";
  if ($("lat").value === "" || $("lng").value === "") return "Location is required. Use 'Use my location', type coordinates, or pick on the map.";
  return null;
}

async function buildForm() {
  const fd = new FormData();
  fd.append("problem_key", $("problem-type").value);
  fd.append("description", $("description").value.trim());
  fd.append("lat", $("lat").value);
  fd.append("lng", $("lng").value);
  if ($("problem-type").value === "other") fd.append("custom_label", $("custom-label").value.trim());
  const photo = await shrinkPhoto($("photo").files[0]);
  fd.append("photo", photo, photo.name);
  return fd;
}

function withExtra(base, extra) {
  const fd = new FormData();
  for (const [k, v] of base.entries()) if (!(k in extra)) fd.append(k, v);
  Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
  return fd;
}

function setBusy(busy, label = "Submitting…") {
  $("submit-btn").disabled = busy;
  $("submit-btn").textContent = busy ? label : "Submit report";
}

function showResult(kind, title, lines = [], nodes = []) {
  const box = $("result");
  box.className = "result show " + kind;
  box.innerHTML = "";
  box.appendChild(el("strong", null, title));
  lines.forEach((t) => box.appendChild(el("p", null, t)));
  nodes.forEach((n) => box.appendChild(n));
}

function clearResult() {
  $("result").className = "result";
  $("result").innerHTML = "";
}

function resetForm() {
  $("report-form").reset();
  onTypeChange();
  $("photo-preview").classList.add("hidden");
  $("lat").value = "";
  $("lng").value = "";
  setLocMsg("No location yet", "muted");
  if (pickMarker) { map.removeLayer(pickMarker); pickMarker = null; }
}

async function onSubmit(e) {
  e.preventDefault();
  clearResult();
  const problem = validateForm();
  if (problem) return showResult("err", "Please fix this", [problem]);
  setBusy(true, "Preparing photo…");
  const fd = await buildForm();
  await sendReport(fd);
}

async function sendReport(fd) {
  setBusy(true);
  try {
    const res = await api("/api/reports", { method: "POST", body: fd });
    handleReportResponse(res, fd);
  } catch (err) {
    showResult("err", "Report not submitted", [err.message, "Your details are still in the form, so you can try again."]);
  } finally {
    setBusy(false);
  }
}

function handleReportResponse(res, fd) {
  if (res.status === "possible_duplicate") return showDuplicates(res.candidates, fd);

  const issue = res.issue;
  showResult("ok", res.status === "created" ? "Report submitted" : "Added to an existing issue", [
    `Problem: ${titleOf(issue)} · Department: ${issue.department}`,
    `Priority: ${issue.priority} · Status: ${pretty(issue.status)}`,
    `Reference: ${issue.id.slice(0, 8).toUpperCase()} · This issue now has ${issue.report_count} report(s).`,
  ]);
  resetForm();
  toast(res.status === "created" ? "Report submitted." : "Added to the existing issue.");
  refreshAll().catch(() => {});
}

function showDuplicates(candidates, fd) {
  const choices = el("div", "candidates");
  candidates.forEach((c) => {
    const card = el("div", "candidate");
    const text = el("div");
    text.append(el("strong", null, titleOf(c)), el("div", "small muted", `${c.report_count} report(s) · ${pretty(c.status)} · ${c.priority} priority`));
    const yes = el("button", "btn secondary small", "Yes, same problem: add my report");
    yes.addEventListener("click", () => sendReport(withExtra(fd, { issue_id: c.id })));
    card.append(text, yes);
    choices.appendChild(card);
  });
  const no = el("button", "btn ghost small", "No, different problem: submit as new");
  no.addEventListener("click", () => sendReport(withExtra(fd, { force: "true" })));
  const row = el("div", "btn-row");
  row.appendChild(no);
  showResult("warn", "A similar issue is already reported nearby. Is it the same problem?", [
    "If yes, your photo and details will be added to that issue. This helps the authorities see the real demand.",
  ], [choices, row]);
}

// ---------- issues list & tracking ----------
async function loadIssues() {
  const params = new URLSearchParams();
  if ($("filter-type").value) params.set("problem_key", $("filter-type").value);
  if ($("filter-status").value) params.set("status", $("filter-status").value);
  issues = await api("/api/issues?" + params.toString());
  renderIssues();
  renderMarkers();
}

function renderIssues() {
  const box = $("issues");
  box.innerHTML = "";
  if (!issues.length) {
    box.appendChild(el("p", "empty", "No issues yet. Be the first to report a problem."));
    return;
  }
  issues.forEach((issue) => box.appendChild(issueCard(issue)));
}

function issueCard(issue) {
  const card = el("article", "issue");
  if (issue.cover_photo_url) {
    const img = el("img");
    img.src = issue.cover_photo_url;
    img.alt = "Issue photo";
    img.loading = "lazy";
    card.appendChild(img);
  }
  const top = el("div", "issue-top");
  top.append(el("h3", null, titleOf(issue)), el("span", `badge ${issue.priority}`, `${issue.priority} priority`));
  card.append(top, el("span", "status", pretty(issue.status)));
  card.appendChild(el("div", "meta", `${issue.department} · ${issue.report_count} report(s) · ${issue.confirm_count} confirmation(s)`));

  const actions = el("div", "actions");
  const track = el("button", "btn ghost small", "Track status");
  track.addEventListener("click", () => openDetail(issue.id));
  const confirm = el("button", "btn secondary small", "This is my problem too");
  confirm.addEventListener("click", () => confirmIssue(issue.id));
  actions.append(track, confirm);
  card.appendChild(actions);
  return card;
}

async function confirmIssue(issueId) {
  try {
    const res = await api(`/api/issues/${issueId}/confirm`, { method: "POST" });
    toast(res.already_confirmed ? "You already confirmed this issue." : "Thanks! Your confirmation was added.");
    await refreshAll();
  } catch (err) {
    toast(err.message, false);
  }
}

async function openDetail(issueId) {
  const d = await api(`/api/issues/${issueId}`);
  const issue = d.issue;
  const body = $("modal-body");
  body.innerHTML = "";
  body.appendChild(el("h2", null, titleOf(issue)));
  body.appendChild(el("p", "muted small", `${issue.department} · Priority ${issue.priority} · ${issue.report_count} report(s) · ${issue.confirm_count} confirmation(s)`));

  // Progress bar
  body.appendChild(el("h3", null, "Progress"));
  const steps = el("div", "steps");
  const current = d.steps.indexOf(issue.status);
  d.steps.forEach((s, i) => {
    const chip = el("span", "step" + (i < current ? " done" : i === current ? " current" : ""), pretty(s));
    steps.appendChild(chip);
  });
  body.appendChild(steps);

  // Timeline
  body.appendChild(el("h3", null, "History"));
  const list = el("ul", "timeline");
  d.events.forEach((e) => {
    const li = el("li");
    li.append(el("strong", null, pretty(e.status)), el("span", "small muted", " · " + new Date(e.created_at).toLocaleString()));
    if (e.note) li.appendChild(el("div", "small", e.note));
    list.appendChild(li);
  });
  body.appendChild(list);

  // Photos from every citizen report
  body.appendChild(el("h3", null, "Photos reported"));
  const gallery = el("div", "gallery");
  d.reports.forEach((r) => {
    const fig = el("figure");
    const img = el("img");
    img.src = r.photo_url;
    img.alt = "Reported photo";
    fig.append(img, el("figcaption", "small", r.description));
    gallery.appendChild(fig);
  });
  body.appendChild(gallery);

  const confirm = el("button", "btn secondary", d.i_confirmed ? "You confirmed this issue" : "This is my problem too");
  confirm.disabled = d.i_confirmed;
  confirm.addEventListener("click", async () => { await confirmIssue(issueId); openDetail(issueId); });
  body.appendChild(confirm);
  $("modal").classList.remove("hidden");
}

function renderMarkers() {
  markerLayer.clearLayers();
  const colour = { High: "#d64545", Medium: "#e6a23c", Low: "#2e9d5b" };
  const points = [];
  issues.forEach((issue) => {
    points.push([issue.lat, issue.lng]);
    const marker = L.circleMarker([issue.lat, issue.lng], {
      radius: 9, color: "#fff", weight: 2, fillColor: colour[issue.priority] || "#16b8a6", fillOpacity: 0.95,
    });
    marker.on("click", () => openDetail(issue.id).catch((e) => toast(e.message, false)));
    marker.bindTooltip(`${titleOf(issue)} · ${pretty(issue.status)}`);
    marker.addTo(markerLayer);
  });
  if (points.length && !pickMode) map.fitBounds(points, { padding: [30, 30], maxZoom: 15 });
}

// ---------- wire up ----------
window.onAuthLost = () => showAuth(true);

function bindEvents() {
  $("tab-login").addEventListener("click", () => switchTab(true));
  $("tab-signup").addEventListener("click", () => switchTab(false));
  $("login-form").addEventListener("submit", onLogin);
  $("signup-form").addEventListener("submit", onSignup);
  $("logout").addEventListener("click", logout);
  $("report-form").addEventListener("submit", onSubmit);
  $("problem-type").addEventListener("change", onTypeChange);
  $("photo").addEventListener("change", onPhotoChosen);
  $("locate").addEventListener("click", useMyLocation);
  $("pick").addEventListener("click", () => setPickMode(!pickMode));
  $("lat").addEventListener("change", onCoordsTyped);
  $("lng").addEventListener("change", onCoordsTyped);
  $("filter-type").addEventListener("change", () => loadIssues().catch((e) => toast(e.message, false)));
  $("filter-status").addEventListener("change", () => loadIssues().catch((e) => toast(e.message, false)));
  $("modal-close").addEventListener("click", () => $("modal").classList.add("hidden"));
  $("modal").addEventListener("click", (e) => { if (e.target.id === "modal") $("modal").classList.add("hidden"); });
}

function init() {
  fillSelect($("filter-status"), STATUS_STEPS.map((s) => [s, pretty(s)]), "All statuses");
  bindEvents();
  if (getToken()) {
    startApp();
  } else {
    showAuth(true);
  }
}

init();
