"""Storage layer. Supabase when real credentials are set, otherwise local JSON files.

Both stores expose the same methods, so the API code does not change.
"""
import json
import os
import uuid
from pathlib import Path

import httpx

from logic import DEFAULT_CATEGORIES


def _is_placeholder(value: str) -> bool:
    return not value or value.startswith("YOUR_")


class LocalStore:
    name = "local-json"

    def __init__(self, base: Path):
        self.data_dir = base / "data"
        self.uploads = base / "uploads"
        self.data_dir.mkdir(exist_ok=True)
        self.uploads.mkdir(exist_ok=True)
        self.reports_file = self.data_dir / "reports.json"
        self.types_file = self.data_dir / "problem_types.json"
        if not self.reports_file.exists():
            self.reports_file.write_text("[]", encoding="utf-8")
        if not self.types_file.exists():
            self._save_types([dict(c) for c in DEFAULT_CATEGORIES])

    # ----- reports -----
    def _load(self):
        return json.loads(self.reports_file.read_text(encoding="utf-8"))

    def _save(self, items):
        self.reports_file.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")

    def list_reports(self):
        return self._load()

    def get_report(self, rid):
        return next((r for r in self._load() if r["id"] == rid), None)

    def create_report(self, fields):
        items = self._load()
        record = {"id": str(uuid.uuid4()), **fields}
        items.append(record)
        self._save(items)
        return record

    def update_report(self, rid, changes):
        items = self._load()
        found = None
        for r in items:
            if r["id"] == rid:
                r.update(changes)
                found = r
        if found:
            self._save(items)
        return found

    def save_image(self, data, filename, content_type):
        name = f"{uuid.uuid4().hex}_{Path(filename).name}"
        (self.uploads / name).write_bytes(data)
        return f"/uploads/{name}"

    # ----- problem types -----
    def _load_types(self):
        return json.loads(self.types_file.read_text(encoding="utf-8"))

    def _save_types(self, items):
        self.types_file.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")

    def list_categories(self):
        return self._load_types()

    def get_category(self, key):
        return next((c for c in self._load_types() if c["key"] == key), None)

    def create_category(self, cat):
        items = self._load_types()
        items.append(cat)
        self._save_types(items)
        return cat

    def update_category(self, key, changes):
        items = self._load_types()
        found = None
        for c in items:
            if c["key"] == key:
                c.update(changes)
                found = c
        if found:
            self._save_types(items)
        return found


class SupabaseStore:
    """Talks to Supabase REST (PostgREST) and Storage with the anon key."""
    name = "supabase"

    def __init__(self, url: str, anon_key: str, bucket: str):
        self.url = url.rstrip("/")
        self.bucket = bucket
        self.auth = {"apikey": anon_key, "Authorization": f"Bearer {anon_key}"}
        self.client = httpx.Client(timeout=15)

    def _json_headers(self):
        return {**self.auth, "Content-Type": "application/json", "Prefer": "return=representation"}

    # ----- reports -----
    def list_reports(self):
        r = self.client.get(f"{self.url}/rest/v1/reports", headers=self.auth,
                            params={"select": "*", "order": "priority_score.desc"})
        r.raise_for_status()
        return r.json()

    def get_report(self, rid):
        r = self.client.get(f"{self.url}/rest/v1/reports", headers=self.auth,
                            params={"select": "*", "id": f"eq.{rid}"})
        r.raise_for_status()
        data = r.json()
        return data[0] if data else None

    def create_report(self, fields):
        r = self.client.post(f"{self.url}/rest/v1/reports", headers=self._json_headers(), json=fields)
        r.raise_for_status()
        return r.json()[0]

    def update_report(self, rid, changes):
        r = self.client.patch(f"{self.url}/rest/v1/reports", headers=self._json_headers(),
                              params={"id": f"eq.{rid}"}, json=changes)
        r.raise_for_status()
        data = r.json()
        return data[0] if data else None

    def save_image(self, data, filename, content_type):
        name = f"{uuid.uuid4().hex}_{Path(filename).name}"
        headers = {**self.auth, "Content-Type": content_type}
        r = self.client.post(f"{self.url}/storage/v1/object/{self.bucket}/{name}",
                             headers=headers, content=data)
        r.raise_for_status()
        return f"{self.url}/storage/v1/object/public/{self.bucket}/{name}"

    # ----- problem types -----
    def list_categories(self):
        r = self.client.get(f"{self.url}/rest/v1/problem_types", headers=self.auth,
                            params={"select": "*", "order": "label.asc"})
        r.raise_for_status()
        return r.json()

    def get_category(self, key):
        r = self.client.get(f"{self.url}/rest/v1/problem_types", headers=self.auth,
                            params={"select": "*", "key": f"eq.{key}"})
        r.raise_for_status()
        data = r.json()
        return data[0] if data else None

    def create_category(self, cat):
        r = self.client.post(f"{self.url}/rest/v1/problem_types", headers=self._json_headers(), json=cat)
        r.raise_for_status()
        return r.json()[0]

    def update_category(self, key, changes):
        r = self.client.patch(f"{self.url}/rest/v1/problem_types", headers=self._json_headers(),
                              params={"key": f"eq.{key}"}, json=changes)
        r.raise_for_status()
        data = r.json()
        return data[0] if data else None


def get_store(base: Path):
    url = os.getenv("SUPABASE_URL", "")
    key = os.getenv("SUPABASE_ANON_KEY", "")
    bucket = os.getenv("SUPABASE_BUCKET", "civic-images")
    if _is_placeholder(url) or _is_placeholder(key):
        return LocalStore(base)
    return SupabaseStore(url, key, bucket)