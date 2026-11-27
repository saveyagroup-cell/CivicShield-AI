"""Backend's connection to Supabase (database over REST + photo storage).
Uses the SERVICE key, which stays on the server. The browser never gets it."""
import httpx

PHOTO_BUCKET = "issue-photos"
TIMEOUT_MESSAGE = "The database did not respond in time. Please try again."


class SupabaseError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _error_message(response: httpx.Response) -> str:
    try:
        data = response.json()
    except ValueError:
        return f"Request failed ({response.status_code})"
    for key in ("message", "msg", "error_description", "error"):
        if isinstance(data, dict) and data.get(key):
            return str(data[key])
    return f"Request failed ({response.status_code})"


class Supa:
    def __init__(self, url: str, service_key: str):
        self.url = url.rstrip("/")
        self.key = service_key
        # Generous timeouts: uploading a photo over a slow connection can take a while
        self.http = httpx.Client(timeout=httpx.Timeout(30.0, connect=10.0, read=60.0, write=120.0))

    def _headers(self, json_body: bool = False, prefer: str | None = None) -> dict:
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.key}"}
        if json_body:
            headers["Content-Type"] = "application/json"
        if prefer:
            headers["Prefer"] = prefer
        return headers

    def _check(self, response: httpx.Response):
        if response.status_code >= 400:
            raise SupabaseError(response.status_code, _error_message(response))
        return response.json() if response.content else None

    def rest(self, method: str, table: str, params=None, json=None, prefer: str | None = None):
        try:
            r = self.http.request(method, f"{self.url}/rest/v1/{table}", headers=self._headers(json is not None, prefer),
                                  params=params, json=json)
        except httpx.TimeoutException:
            raise SupabaseError(504, TIMEOUT_MESSAGE)
        return self._check(r)

    def rpc(self, function: str, args: dict):
        try:
            r = self.http.post(f"{self.url}/rest/v1/rpc/{function}", headers=self._headers(True), json=args)
        except httpx.TimeoutException:
            raise SupabaseError(504, TIMEOUT_MESSAGE)
        return self._check(r)

    def upload_photo(self, path: str, data: bytes, content_type: str) -> str:
        headers = {**self._headers(), "Content-Type": content_type, "x-upsert": "false"}
        try:
            r = self.http.post(f"{self.url}/storage/v1/object/{PHOTO_BUCKET}/{path}", headers=headers, content=data)
        except httpx.TimeoutException:
            raise SupabaseError(504, "Photo upload timed out. Check your internet connection and try again, "
                                     "or use a smaller photo.")
        self._check(r)
        return f"{self.url}/storage/v1/object/public/{PHOTO_BUCKET}/{path}"