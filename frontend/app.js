// CivicShield AI – citizen page. Talks to the FastAPI backend on the same origin.
const STATUS_LIST = [
  "reported", "under_verification", "verified", "assigned",
  "in_progress", "resolution_submitted", "community_verified", "closed",
];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const $ = (id) => document.getElementById(id);

let categories = [];          // all problem types (active + inactive)
let map, reportLayer, pickMarker;
let pickMode = false;

// ---------- helpers ----------
async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error("Cannot reach the server. Check that the backend is running.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : `Request failed (${res.status})`);
  }
  return data;
}

function prettyStatus(s) {
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function labelOf(key) {
  const c = categories.find((x) => x.key === key);
  return c ? c.label : key;
}

function toast(message, ok = true) {
  const t = $("toast");
  t.textContent = message;
  t.className = "toast show " + (ok ? "ok" : "err");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast"), 4000);
}

function fillSelect(select, options, placeholder) {
  const current = select.value;
  select.innerHTML = "";
  if (placeholder !== undefined) {
    select.appendChild(new Option(placeholder, ""));
  }
  options.forEach(([value, text]) => select.appendChild(new Option(text, value)));
  if ([...select.options].some((o) => o.value === current)) select.value = current;
}

// ---------- problem types (reflect admin changes) ----------
async function loadCategories() {
  categories = await api("/api/categories");
  fillSelect($("category"),
    categories.filter((c) => c.active).map((c) => [c.key, c.label]),
    "Select a problem type…");
  fillSelect($("filter-category"),
    categories.map((c) => [c.key, c.label + (c.active ? "" : " (inactive)")]),
    "All problem types");
}

// ---------- health & stats ----------
async function checkHealth() {
  try {
    const h = await api("/api/health");
    $("health").textContent = `Online · storage: ${h.storage}`;
  } catch {
    $("health").textContent = "Backend offline";
  }
}

async function loadStats() {
  const s = await api("/api/stats");
  const items = [
    [s.total_issues, "Total issues"],
    [s.open_issues, "Open issues"],
    [s.high_priority, "High priority (open)"],
    [s.citizen_reports_merged, "Reports merged into issues"],
  ];
  $("stats").innerHTML = "";
  items.forEach(([n, l]) => {
    const box = document.createElement("div");
    box.className = "stat";
    box.innerHTML = `<div class="num"></div><div class="label"></div>`;
    box.querySelector(".num").textContent = n;
    box.querySelector(".label").textContent = l;
    $("stats").appendChild(box);
  });
}

// ---------- map & location ----------
function setupMap() {
  map = L.map("map").setView([21.25, 81.63], 12);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);
  reportLayer = L.layerGroup().addTo(map);
  map.on("click", (e) => {
    if (pickMode) {
      setLocation(e.latlng.lat, e.latlng.lng, "map");
      setPickMode(false);
    }
  });
}

function setLocMsg(text, kind) {
  const el = $("loc-text");
  el.textContent = text;
  el.className = "small " + (kind === "ok" ? "loc-ok" : kind === "err" ? "loc-err" : "muted");
}

function setLocation(lat, lng, source) {
  $("lat").value = Number(lat).toFixed(6);
  $("lng").value = Number(lng).toFixed(6);
  setLocMsg(`Location set (${source}): ${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}`, "ok");
  placePickMarker(lat, lng);
}

function placePickMarker(lat, lng) {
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
  document.getElementById("map").classList.toggle("picking", on);
}

function useMyLocation() {
  if (!window.isSecureContext) {
    setLocMsg("Browser location needs http://localhost or https. Open the app at http://localhost:8000.", "err");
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
        1: "Permission denied. Allow location for this site (click the lock icon in the address bar), or enter coordinates, or pick on the map.",
        2: "Your position could not be found. Try again, or pick the spot on the map.",
        3: "Location request timed out. Try again, or pick the spot on the map.",
      };
      setLocMsg(messages[err.code] || "Could not get location.", "err");
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

function onCoordsTyped() {
  const lat = parseFloat($("lat").value);
  const lng = parseFloat($("lng").value);
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
    setLocation(lat, lng, "typed");
  }
}

// ---------- reporting ----------
function validateForm() {
  if (!$("category").value) return "Please choose a problem type.";
  if ($("description").value.trim().length < 5) return "Description must be at least 5 characters.";
  const hasLat = $("lat").value !== "", hasLng = $("lng").value !== "";
  if (hasLat !== hasLng) return "Enter both latitude and longitude, or leave both empty.";
  if (hasLat) {
    const lat = parseFloat($("lat").value), lng = parseFloat($("lng").value);
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return "Location is out of range.";
  }
  const file = $("image").files[0];
  if (file) {
    if (!file.type.startsWith("image/")) return "The selected file must be an image.";
    if (file.size > MAX_IMAGE_BYTES) return "Image must be under 5 MB.";
  }
  return null;
}

function buildFormData() {
  const fd = new FormData();
  fd.append("category", $("category").value);
  fd.append("description", $("description").value.trim());
  if ($("lat").value !== "") fd.append("lat", $("lat").value);
  if ($("lng").value !== "") fd.append("lng", $("lng").value);
  const file = $("image").files[0];
  if (file) fd.append("image", file, file.name);
  return fd;
}

// Copy a FormData and replace/add some fields (keeps the photo and all details)
function withExtra(base, extra) {
  const fd = new FormData();
  for (const [k, v] of base.entries()) {
    if (!(k in extra)) fd.append(k, v);
  }
  Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
  return fd;
}

async function sendReport(fd) {
  let res;
  try {
    res = await fetch("/api/reports", { method: "POST", body: fd });
  } catch {
    throw new Error("Network error. Your report was NOT sent. Check the server and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "Could not submit the report.");
  }
  return data;
}

function setBusy(busy) {
  $("submit-btn").disabled = busy;
  $("submit-btn").textContent = busy ? "Submitting…" : "Submit report";
}

function showResult(kind, title, lines = [], actions = []) {
  const box = $("result");
  box.className = "result show " + kind;
  box.innerHTML = "";
  const h = document.createElement("strong");
  h.textContent = title;
  box.appendChild(h);
  lines.forEach((t) => {
    const p = document.createElement("p");
    p.textContent = t;
    box.appendChild(p);
  });
  if (actions.length) {
    const row = document.createElement("div");
    row.className = "btn-row";
    actions.forEach((a) => row.appendChild(a));
    box.appendChild(row);
  }
}

function clearResult() {
  const box = $("result");
  box.className = "result";
  box.innerHTML = "";
}

function resetForm() {
  $("report-form").reset();
  $("lat").value = "";
  $("lng").value = "";
  setLocMsg("No location set. You can still submit without it.", "muted");
  if (pickMarker) { map.removeLayer(pickMarker); pickMarker = null; }
}

function handleResult(res, base) {
  if (res.status === "created") {
    const r = res.report;
    showResult("ok", "Report submitted", [
      `Problem: ${labelOf(r.category)} · Department: ${r.department}`,
      `Priority: ${r.priority} · Status: ${prettyStatus(r.status)}`,
      `Reference: ${r.id.slice(0, 8).toUpperCase()}`,
    ]);
    resetForm();
    toast("Report submitted successfully.");
    return refreshAll();
  }

  if (res.status === "linked") {
    const r = res.report;
    showResult("ok", "Added to an existing issue", [
      `Your report was linked to: ${labelOf(r.category)} (Reference ${r.id.slice(0, 8).toUpperCase()})`,
      `This issue now has ${r.supporting_count} reports. Priority: ${r.priority}.`,
    ]);
    resetForm();
    toast("Thanks! Your report was added to the existing issue.");
    return refreshAll();
  }

  if (res.status === "possible_duplicate") {
    const c = res.candidate;
    const yes = document.createElement("button");
    yes.className = "btn secondary small";
    yes.textContent = "Yes, add my report to this issue";
    const no = document.createElement("button");
    no.className = "btn ghost small";
    no.textContent = "No, submit as a new report";

    const run = async (extra) => {
      yes.disabled = no.disabled = true;
      setBusy(true);
      try {
        const next = await sendReport(withExtra(base, extra));
        handleResult(next, base);
      } catch (err) {
        showResult("err", "Could not submit", [err.message]);
      } finally {
        setBusy(false);
      }
    };
    yes.addEventListener("click", () => run({ link_to: c.id }));
    no.addEventListener("click", () => run({ force: "true" }));

    showResult("warn", "A similar issue is already reported nearby", [
      `"${c.description}"`,
      `${labelOf(c.category)} · status: ${prettyStatus(c.status)} · ${c.supporting_count} report(s)`,
      "Is your problem the same one? Linking helps authorities see the real demand.",
    ], [yes, no]);
  }
}

async function onSubmit(event) {
  event.preventDefault();
  clearResult();
  const problem = validateForm();
  if (problem) {
    showResult("err", "Please fix this", [problem]);
    return;
  }
  const base = buildFormData();
  setBusy(true);
  try {
    handleResult(await sendReport(base), base);
  } catch (err) {
    showResult("err", "Report not submitted", [err.message, "Your details are still in the form. Please try again."]);
  } finally {
    setBusy(false);
  }
}

// ---------- issues list ----------
async function loadIssues() {
  const params = new URLSearchParams();
  if ($("filter-category").value) params.set("category", $("filter-category").value);
  if ($("filter-status").value) params.set("status", $("filter-status").value);
  const reports = await api("/api/reports?" + params.toString());
  renderIssues(reports);
  renderMarkers(reports);
}

function renderIssues(reports) {
  const box = $("issues");
  box.innerHTML = "";
  if (!reports.length) {
    box.innerHTML = `<p class="empty">No issues yet. Submit the first report above.</p>`;
    return;
  }
  reports.forEach((r) => box.appendChild(issueCard(r)));
}

function issueCard(r) {
  const card = document.createElement("article");
  card.className = "issue";

  const top = document.createElement("div");
  top.className = "issue-top";
  const title = document.createElement("h3");
  title.textContent = labelOf(r.category);
  const badge = document.createElement("span");
  badge.className = `badge ${r.priority}`;
  badge.textContent = `${r.priority} priority`;
  top.append(title, badge);
  card.appendChild(top);

  const status = document.createElement("span");
  status.className = "status";
  status.textContent = prettyStatus(r.status);
  card.appendChild(status);

  if (r.image_url) {
    const img = document.createElement("img");
    img.src = r.image_url;
    img.alt = "Issue photo";
    card.appendChild(img);
  }

  const desc = document.createElement("p");
  desc.className = "desc";
  desc.textContent = r.description;
  card.appendChild(desc);

  const meta = document.createElement("div");
  meta.className = "meta";
  const loc = r.lat != null ? `${Number(r.lat).toFixed(4)}, ${Number(r.lng).toFixed(4)}` : "Location not given";
  meta.textContent = `${r.department || ""} · ${loc} · ${r.supporting_count} report(s) · ${r.verified_count} confirmation(s)`;
  card.appendChild(meta);

  const actions = document.createElement("div");
  actions.className = "actions";

  const verifyBtn = document.createElement("button");
  verifyBtn.className = "btn ghost small";
  verifyBtn.textContent = "I confirm this issue";
  verifyBtn.addEventListener("click", async () => {
    try {
      await api(`/api/reports/${r.id}/verify`, { method: "POST" });
      toast("Thanks for confirming.");
      await refreshAll();
    } catch (err) { toast(err.message, false); }
  });

  const select = document.createElement("select");
  STATUS_LIST.forEach((s) => select.appendChild(new Option(prettyStatus(s), s, false, s === r.status)));
  const saveBtn = document.createElement("button");
  saveBtn.className = "btn secondary small";
  saveBtn.textContent = "Update status";
  saveBtn.addEventListener("click", async () => {
    try {
      await api(`/api/reports/${r.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: select.value }),
      });
      toast("Status updated.");
      await refreshAll();
    } catch (err) { toast(err.message, false); }
  });

  actions.append(verifyBtn, select, saveBtn);
  card.appendChild(actions);
  return card;
}

function renderMarkers(reports) {
  reportLayer.clearLayers();
  const colour = { High: "#d64545", Medium: "#e6a23c", Low: "#2e9d5b" };
  const points = [];
  reports.forEach((r) => {
    if (r.lat == null || r.lng == null) return;
    points.push([r.lat, r.lng]);
    const marker = L.circleMarker([r.lat, r.lng], {
      radius: 9, color: "#fff", weight: 2, fillColor: colour[r.priority] || "#16b8a6", fillOpacity: 0.95,
    });
    const popup = document.createElement("div");
    popup.innerHTML = "<strong></strong><br><span></span><br><span></span>";
    popup.querySelector("strong").textContent = labelOf(r.category);
    popup.querySelectorAll("span")[0].textContent = `${r.priority} priority`;
    popup.querySelectorAll("span")[1].textContent = prettyStatus(r.status);
    marker.bindPopup(popup).addTo(reportLayer);
  });
  if (points.length) map.fitBounds(points, { padding: [30, 30], maxZoom: 15 });
}

async function refreshAll() {
  await Promise.all([loadStats(), loadIssues()]);
}

// ---------- start ----------
function bindEvents() {
  $("report-form").addEventListener("submit", onSubmit);
  $("locate").addEventListener("click", useMyLocation);
  $("pick").addEventListener("click", () => setPickMode(!pickMode));
  $("lat").addEventListener("change", onCoordsTyped);
  $("lng").addEventListener("change", onCoordsTyped);
  $("filter-category").addEventListener("change", () => loadIssues().catch((e) => toast(e.message, false)));
  $("filter-status").addEventListener("change", () => loadIssues().catch((e) => toast(e.message, false)));
}

async function init() {
  fillSelect($("filter-status"), STATUS_LIST.map((s) => [s, prettyStatus(s)]), "All statuses");
  setupMap();
  bindEvents();
  await checkHealth();
  try {
    await loadCategories();
    await refreshAll();
  } catch (err) {
    toast(err.message, false);
  }
  // Admin changes reach citizens without a manual reload
  setInterval(() => loadCategories().catch(() => {}), 30000);
  setInterval(() => refreshAll().catch(() => {}), 30000);
}

init();