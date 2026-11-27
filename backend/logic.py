"""Business rules: default problem types, lifecycle, duplicate detection and priority."""
import difflib
import math
import re
from datetime import datetime, timezone

# Seed problem types. After the first run they live in the store and are managed from /admin.
DEFAULT_CATEGORIES = [
    {"key": "pothole", "label": "Pothole", "department": "Road Maintenance", "severity": 3, "active": True},
    {"key": "garbage", "label": "Garbage accumulation", "department": "Sanitation", "severity": 2, "active": True},
    {"key": "streetlight", "label": "Broken streetlight", "department": "Electrical Maintenance", "severity": 2, "active": True},
    {"key": "water_leak", "label": "Water leakage", "department": "Water Department", "severity": 4, "active": True},
    {"key": "drainage", "label": "Blocked drain / waterlogging", "department": "Drainage Maintenance", "severity": 3, "active": True},
]

STATUSES = [
    "reported", "under_verification", "verified", "assigned",
    "in_progress", "resolution_submitted", "community_verified", "closed",
]

VERIFY_THRESHOLD = 3       # community confirmations needed to move to "verified"
DUPLICATE_RADIUS_M = 50    # reports this close with similar text are suggested as duplicates
KEY_PATTERN = re.compile(r"^[a-z][a-z0-9_]{1,39}$")


def validate_category_fields(key, label, department, severity):
    """Return an error message, or None if the problem type is valid."""
    if not KEY_PATTERN.match(key or ""):
        return "Key must be 2-40 characters: lowercase letters, numbers and underscores, starting with a letter"
    if not label or len(label.strip()) < 3:
        return "Label must be at least 3 characters"
    if not department or len(department.strip()) < 2:
        return "Department is required"
    if severity not in (1, 2, 3, 4, 5):
        return "Severity must be between 1 (low) and 5 (safety critical)"
    return None


def haversine_m(lat1, lng1, lat2, lng2):
    r = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def text_similarity(a, b):
    return difflib.SequenceMatcher(None, a.lower(), b.lower()).ratio()


def find_duplicate(reports, category, lat, lng, description):
    """Best open report that looks like the same problem, or None.

    Same category AND (within 15 m, or within 50 m with similar text, or
    similar text when no location is given). The citizen confirms any link.
    """
    best, best_score = None, 0.0
    for r in reports:
        if r["category"] != category or r["status"] == "closed":
            continue
        sim = text_similarity(description, r["description"])
        dist = None
        if lat is not None and lng is not None and r.get("lat") is not None and r.get("lng") is not None:
            dist = haversine_m(lat, lng, r["lat"], r["lng"])
        very_close = dist is not None and dist <= 15
        close = dist is not None and dist <= DUPLICATE_RADIUS_M
        if very_close or (close and sim >= 0.3) or (dist is None and sim >= 0.6):
            score = sim + (1.0 if very_close else 0.5 if close else 0.0)
            if score > best_score:
                best, best_score = r, score
    return best


def age_days(created_at):
    if not created_at:
        return 0
    try:
        dt = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
    except ValueError:
        return 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, (datetime.now(timezone.utc) - dt).days)


def priority_for(report, severity):
    """Transparent score: severity + community demand + age (capped)."""
    demand = min(report.get("supporting_count", 1) + report.get("verified_count", 0), 10)
    age = min(age_days(report.get("created_at")), 14)
    score = severity * 10 + demand * 3 + age
    label = "High" if score >= 50 else "Medium" if score >= 30 else "Low"
    return {"priority_score": score, "priority": label}


def make_report_fields(cat, description, lat, lng, image_url):
    fields = {
        "category": cat["key"],
        "department": cat["department"],
        "description": description.strip(),
        "lat": lat,
        "lng": lng,
        "image_url": image_url,
        "status": "reported",
        "supporting_count": 1,
        "verified_count": 0,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    fields.update(priority_for(fields, cat["severity"]))
    return fields