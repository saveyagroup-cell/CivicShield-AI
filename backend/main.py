"""CivicShield AI · FastAPI backend.
Login and roles come from the app_users table (no Supabase Auth).
The database is reached through the backend with the service key."""
import logging
import os
import re
import traceback
import uuid
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import auth
from supa import Supa, SupabaseError

load_dotenv()
BASE = Path(__file__).resolve().parent.parent

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SERVICE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
SESSION_SECRET = os.getenv("SESSION_SECRET", "")
for name, value in [("SUPABASE_URL", SUPABASE_URL), ("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY), ("SESSION_SECRET", SESSION_SECRET)]:
    if not value or value.startswith("YOUR_") or value.startswith("GENERATE"):
        raise SystemExit(f"Set {name} in backend/.env (see .env.example)")
if len(SESSION_SECRET) < 32:
    raise SystemExit("SESSION_SECRET must be at least 32 characters (see .env.example)")

supa = Supa(SUPABASE_URL, SERVICE_KEY)
app = FastAPI(title="CivicShield AI", version="3.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

MAX_PHOTO_BYTES = 5 * 1024 * 1024
PHOTO_TYPES = {"image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp"}
STATUSES = ["reported", "under_verification", "verified", "assigned",
            "in_progress", "resolution_submitted", "community_verified", "closed"]
USERNAME_RE = re.compile(r"^[a-z0-9_]{3,30}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
KEY_RE = re.compile(r"^[a-z][a-z0-9_]{1,39}$")
SAFE_IDENT_RE = re.compile(r"^[A-Za-z0-9_.@+\-]{3,120}$")


log = logging.getLogger("civicshield")


@app.exception_handler(SupabaseError)
async def supabase_error_handler(request: Request, exc: SupabaseError):
    status = exc.status
    message = exc.message
    if status == 409:
        message = "That username or email is already in use"
    log.error("Supabase error on %s: %s %s", request.url.path, status, message)
    return JSONResponse(status_code=status, content={"detail": message})


@app.exception_handler(Exception)
async def unexpected_error_handler(request: Request, exc: Exception):
    # Show the real reason (and print the full trace in the terminal) instead of a bare 500
    log.error("Unexpected error on %s\n%s", request.url.path, traceback.format_exc())
    return JSONResponse(status_code=500, content={
        "detail": f"Server error ({type(exc).__name__}): {exc}"})


# ---------- who is calling ----------
def get_user_by_id(user_id: str):
    rows = supa.rest("GET", "app_users", params={
        "select": "id,username,full_name,email,role", "id": f"eq.{user_id}"})
    return rows[0] if rows else None


def current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Please log in first")
    user_id = auth.read_token(authorization.split(" ", 1)[1].strip())
    if not user_id:
        raise HTTPException(401, "Your session has ended. Please log in again.")
    user = get_user_by_id(user_id)
    if not user:
        raise HTTPException(401, "Your session has ended. Please log in again.")
    return user


def admin_user(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "admin":
        raise HTTPException(403, "Admins only")
    return user


def session_response(user: dict) -> dict:
    return {"token": auth.make_token(user["id"]), "user": user}


# ---------- models ----------
class SignupBody(BaseModel):
    username: str
    full_name: str
    email: str
    password: str


class LoginBody(BaseModel):
    identifier: str
    password: str


class StatusBody(BaseModel):
    status: str
    note: Optional[str] = None


class ProblemTypeCreate(BaseModel):
    key: str
    label: str
    department: str
    severity: int


class ProblemTypeUpdate(BaseModel):
    label: Optional[str] = None
    department: Optional[str] = None
    severity: Optional[int] = None
    active: Optional[bool] = None


# ---------- login & account ----------
@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/signup", status_code=201)
def signup(body: SignupBody):
    username = body.username.strip().lower()
    email = body.email.strip().lower()
    if not USERNAME_RE.match(username):
        raise HTTPException(400, "Username: 3-30 characters, letters, numbers and underscore only")
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Please enter a valid email address")
    if len(body.full_name.strip()) < 2:
        raise HTTPException(400, "Please enter your full name")
    if len(body.password) < 6:
        raise HTTPException(400, "Password must be at least 6 characters")
    row = {"username": username, "email": email, "full_name": body.full_name.strip(),
           "password_hash": auth.hash_password(body.password), "role": "citizen"}
    created = supa.rest("POST", "app_users", json=row, prefer="return=representation")[0]
    user = {k: created[k] for k in ("id", "username", "full_name", "email", "role")}
    return session_response(user)


@app.post("/api/auth/login")
def login(body: LoginBody):
    ident = body.identifier.strip().lower()
    if not SAFE_IDENT_RE.match(ident):
        raise HTTPException(400, "Enter your username or email")
    rows = supa.rest("GET", "app_users", params={
        "select": "id,username,full_name,email,role,password_hash",
        "or": f"(username.eq.{ident},email.eq.{ident})"})
    row = rows[0] if rows else None
    if not row or not auth.verify_password(body.password, row["password_hash"]):
        raise HTTPException(400, "Wrong username/email or password")
    user = {k: row[k] for k in ("id", "username", "full_name", "email", "role")}
    return session_response(user)


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return user


# ---------- problem types ----------
@app.get("/api/problem-types")
def problem_types(user: dict = Depends(current_user)):
    params = {"select": "*", "order": "label.asc"}
    if user["role"] != "admin":
        params["active"] = "eq.true"
    return supa.rest("GET", "problem_types", params=params)


@app.post("/api/admin/problem-types", status_code=201)
def admin_add_problem_type(body: ProblemTypeCreate, user: dict = Depends(admin_user)):
    key = body.key.strip().lower()
    if not KEY_RE.match(key):
        raise HTTPException(400, "Key: 2-40 characters, lowercase letters, numbers and underscores, starting with a letter")
    if len(body.label.strip()) < 3:
        raise HTTPException(400, "Label must be at least 3 characters")
    if len(body.department.strip()) < 2:
        raise HTTPException(400, "Department is required")
    if not 1 <= body.severity <= 5:
        raise HTTPException(400, "Severity must be between 1 and 5")
    row = {"key": key, "label": body.label.strip(), "department": body.department.strip(),
           "severity": body.severity, "active": True}
    return supa.rest("POST", "problem_types", json=row, prefer="return=representation")[0]


@app.patch("/api/admin/problem-types/{key}")
def admin_update_problem_type(key: str, body: ProblemTypeUpdate, user: dict = Depends(admin_user)):
    changes = {k: (v.strip() if isinstance(v, str) else v) for k, v in body.model_dump().items() if v is not None}
    if not changes:
        raise HTTPException(400, "Nothing to update")
    if "severity" in changes and not 1 <= changes["severity"] <= 5:
        raise HTTPException(400, "Severity must be between 1 and 5")
    updated = supa.rest("PATCH", "problem_types", params={"key": f"eq.{key}"}, json=changes,
                        prefer="return=representation")
    if not updated:
        raise HTTPException(404, "Problem type not found")
    return updated[0]


# ---------- reports & issues ----------
@app.post("/api/reports")
async def create_report(
    problem_key: str = Form(...),
    description: str = Form(...),
    lat: float = Form(...),
    lng: float = Form(...),
    photo: UploadFile = File(...),
    issue_id: Optional[str] = Form(None),
    force: bool = Form(False),
    custom_label: Optional[str] = Form(None),
    user: dict = Depends(current_user),
):
    custom = (custom_label or "").strip()[:60] or None
    if problem_key == "other" and (not custom or len(custom) < 3):
        raise HTTPException(400, "Please describe the problem (3 to 60 characters)")
    if problem_key != "other":
        custom = None
    if len(description.strip()) < 5:
        raise HTTPException(400, "Description must be at least 5 characters")
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise HTTPException(400, "Location is out of range")

    # 1) Suggest similar open issues before creating a new one
    if not issue_id and not force:
        similar = supa.rpc("find_similar_issues", {"p_problem_key": problem_key, "p_lat": lat, "p_lng": lng,
                                                   "p_custom_label": custom})
        if similar:
            return {"status": "possible_duplicate", "candidates": similar,
                    "message": "A similar open issue is already reported nearby."}

    # 2) Photo is required and must be a real image
    content_type = (photo.content_type or "").lower()
    if content_type not in PHOTO_TYPES:
        raise HTTPException(400, "Photo must be a JPG, PNG or WEBP image")
    data = await photo.read()
    if not data:
        raise HTTPException(400, "Photo is required")
    if len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Photo must be under 5 MB")
    path = f"{user['id']}/{uuid.uuid4().hex}.{PHOTO_TYPES[content_type]}"
    try:
        photo_url = supa.upload_photo(path, data, content_type)
    except SupabaseError as exc:
        raise HTTPException(exc.status if exc.status < 500 else 502,
                            f"Photo upload failed: {exc.message}")

    # 3) Save the report (new issue, or added to the chosen issue)
    try:
        result = supa.rpc("submit_report", {
            "p_user_id": user["id"], "p_problem_key": problem_key, "p_description": description.strip(),
            "p_lat": lat, "p_lng": lng, "p_photo_url": photo_url, "p_issue_id": issue_id or None,
            "p_custom_label": custom,
        })
    except SupabaseError as exc:
        raise HTTPException(exc.status if exc.status < 500 else 502, f"Saving report failed: {exc.message}")
    return {"message": "Report submitted." if result["status"] == "created"
            else "Your report was added to the existing issue.", **result}


@app.get("/api/issues")
def list_issues(status: Optional[str] = None, problem_key: Optional[str] = None, user: dict = Depends(current_user)):
    params = {"select": "*", "order": "priority_score.desc,created_at.desc"}
    if status:
        params["status"] = f"eq.{status}"
    if problem_key:
        params["problem_key"] = f"eq.{problem_key}"
    return supa.rest("GET", "issues", params=params)


@app.get("/api/issues/{issue_id}")
def issue_detail(issue_id: str, user: dict = Depends(current_user)):
    rows = supa.rest("GET", "issues", params={"select": "*", "id": f"eq.{issue_id}"})
    if not rows:
        raise HTTPException(404, "Issue not found")
    events = supa.rest("GET", "issue_events", params={
        "select": "status,note,created_at", "issue_id": f"eq.{issue_id}", "order": "created_at.asc"})
    reports = supa.rest("GET", "reports", params={
        "select": "id,description,photo_url,lat,lng,created_at", "issue_id": f"eq.{issue_id}",
        "order": "created_at.asc"})
    confirmed = supa.rest("GET", "issue_confirmations", params={
        "select": "issue_id", "issue_id": f"eq.{issue_id}", "user_id": f"eq.{user['id']}"})
    return {"issue": rows[0], "events": events, "reports": reports,
            "i_confirmed": bool(confirmed), "steps": STATUSES}


@app.post("/api/issues/{issue_id}/confirm")
def confirm_issue(issue_id: str, user: dict = Depends(current_user)):
    return supa.rpc("confirm_issue", {"p_user_id": user["id"], "p_issue_id": issue_id})


@app.get("/api/stats")
def stats(user: dict = Depends(current_user)):
    issues = supa.rest("GET", "issues", params={"select": "status,priority,report_count"})
    open_issues = [i for i in issues if i["status"] != "closed"]
    return {
        "total_issues": len(issues),
        "open_issues": len(open_issues),
        "high_priority": sum(1 for i in open_issues if i["priority"] == "High"),
        "reports_received": sum(i["report_count"] for i in issues),
    }


# ---------- admin ----------
@app.post("/api/admin/issues/{issue_id}/status")
def admin_set_status(issue_id: str, body: StatusBody, user: dict = Depends(admin_user)):
    if body.status not in STATUSES:
        raise HTTPException(400, "Invalid status")
    return supa.rpc("admin_set_status", {"p_user_id": user["id"], "p_issue_id": issue_id,
                                         "p_status": body.status, "p_note": body.note})


@app.delete("/api/admin/issues/{issue_id}")
def admin_delete_issue(issue_id: str, user: dict = Depends(admin_user)):
    if not supa.rest("GET", "issues", params={"select": "id", "id": f"eq.{issue_id}"}):
        raise HTTPException(404, "Issue not found")
    result = supa.rpc("admin_delete_issue", {"p_user_id": user["id"], "p_issue_id": issue_id})
    removed = supa.delete_photos(result.get("photos") or [])
    return {"message": "Issue deleted.", "photos_removed": removed}


# Serve the frontend locally. On Vercel the static files are served by Vercel itself.
if (BASE / "frontend").is_dir():
    app.mount("/", StaticFiles(directory=str(BASE / "frontend"), html=True), name="frontend")
