# CivicShield AI

**Community-Driven Civic Issue Intelligence & Resolution Platform**

Citizens report infrastructure problems (potholes, garbage, broken streetlights, water leakage, blocked drains). CivicShield AI groups repeated reports of the same problem into one tracked issue, recommends a priority, and tracks the issue until the community verifies the fix.

> Prototype for a hackathon / university project. Classification is rule-based (the citizen picks the category). The AI classification hook is ready for a trained model (see "Next steps").

---

## Features

- Report an issue with category, description, optional photo and GPS location
- Duplicate suggestion: similar open reports nearby are offered for linking instead of creating duplicates
- Priority score from severity, community demand and age (High / Medium / Low)
- Issue lifecycle: Reported → Under verification → Verified → Assigned → In progress → Resolution submitted → Community verified → Closed
- Community confirmation ("I confirm this issue"). Three confirmations move an issue to Verified
- Interactive map with priority-coloured markers
- Stats dashboard and filters by category and status
- Two storage modes: **local** (zero setup) or **Supabase** (database + photo storage)

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript, Leaflet + OpenStreetMap |
| Backend | Python, FastAPI, Uvicorn |
| Database & storage | Supabase (PostgreSQL + Storage) with anon key, or local JSON file |

## Project structure

```
civicshield/
├── backend/
│   ├── main.py            # FastAPI app and API routes
│   ├── logic.py           # Categories, lifecycle, duplicate detection, priority
│   ├── store.py           # Storage: Supabase or local JSON (same interface)
│   ├── requirements.txt
│   └── .env.example       # Supabase placeholders (copy to .env)
├── frontend/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── supabase_schema.sql    # Run once in Supabase SQL editor
├── .gitignore
└── README.md
```

---

## Step-by-step: run it locally (no Supabase needed)

### 1. Prerequisites
- Python 3.10 or newer (`python --version`)
- A web browser
- Internet connection (for the map tiles)

### 2. Open the project
```bash
cd civicshield
```

### 3. Create and activate a virtual environment
**Windows (PowerShell)**
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```
**macOS / Linux**
```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 4. Install dependencies
```bash
pip install -r backend/requirements.txt
```

### 5. Start the server
```bash
cd backend
uvicorn main:app --reload
```

### 6. Open the app
Go to **http://localhost:8000** in your browser.

You should see "Online · storage: local-json" at the top. Reports are saved to `data/reports.json` and photos to `uploads/` in the project root.

To stop the server press `Ctrl + C`.

---

## Step-by-step: connect Supabase (optional)

### 1. Create a Supabase project
1. Go to https://supabase.com and sign in.
2. Click **New project**, give it a name and database password, and wait for it to finish.

### 2. Create the tables and storage bucket
1. In the Supabase dashboard open **SQL Editor → New query**.
2. Paste the whole content of `supabase_schema.sql` and click **Run**.

### 3. Get your URL and anon key
1. Go to **Project Settings → API**.
2. Copy the **Project URL** (looks like `https://xxxx.supabase.co`).
3. Copy the **anon public** key.

### 4. Add them to the backend
```bash
cd backend
cp .env.example .env          # Windows: copy .env.example .env
```
Open `backend/.env` and replace the placeholders:
```env
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_ANON_KEY=your-anon-public-key-here
SUPABASE_BUCKET=civic-images
```

### 5. Restart the server
Stop it (`Ctrl + C`), then:
```bash
uvicorn main:app --reload
```
The top bar should now show "storage: supabase".

---

## API reference

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Check server and storage mode |
| GET | `/api/categories` | List problem categories and departments |
| GET | `/api/reports` | List issues (`?category=`, `?status=`), sorted by priority |
| GET | `/api/reports/{id}` | Get one issue |
| POST | `/api/reports` | Submit a report (multipart form). May return `possible_duplicate` |
| POST | `/api/reports/{id}/verify` | Community confirmation |
| PATCH | `/api/reports/{id}/status` | Update lifecycle status (JSON `{"status": "..."}`) |
| GET | `/api/stats` | Totals, priority counts, status and category breakdown |

Interactive API docs: **http://localhost:8000/docs**

### Duplicate flow
1. Citizen submits a report.
2. If a similar open issue exists (same category, within 50 m with similar text, or within 15 m), the API returns `possible_duplicate`.
3. The UI asks: add to existing issue (OK), or submit as new (Cancel).

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `uvicorn: command not found` | Activate the virtual environment (step 3) and run `pip install -r backend/requirements.txt` |
| Page says "Backend offline" | Make sure uvicorn is running in the `backend` folder |
| Map is blank | Check internet connection (map tiles and Leaflet load from CDN) |
| Supabase error 401 / 403 | Check `SUPABASE_ANON_KEY`, and that the SQL policies from `supabase_schema.sql` were created |
| Supabase error 404 on upload | Check the bucket name in `.env` matches the one created in the schema (`civic-images`) |
| Changes to `.env` not applied | Restart uvicorn |
| Port 8000 already in use | Run `uvicorn main:app --reload --port 8001` and open http://localhost:8001 |

---

## Security note (important before any real deployment)

The Supabase policies in `supabase_schema.sql` are **demo policies** that let anyone with the anon key read and change data. Before a real launch:
- Add Supabase Auth (citizen, provider and admin roles)
- Restrict updates (status changes, verification) to authorised providers and admins only
- Move status and verification logic to server-side checks with the service key kept on the server, never in the frontend

Never commit `backend/.env` to Git. It is listed in `.gitignore`.

## Known limitations

- Category is chosen by the citizen. Automatic image classification is not included yet
- Duplicate detection uses location, category and text similarity. Image similarity is not included yet
- No login system in this version
- Local mode is for single-computer demos, not multi-user production

## Next steps

1. Plug a trained YOLO/CNN classifier into `logic.py` to suggest the category from the photo
2. Add image embeddings for duplicate detection
3. Add login with roles (citizen, provider, admin)
4. Add push or WhatsApp notifications on status change
5. Add department performance and leaderboard endpoints

---

**Team:**  Hexora· **Institution:** UTD (University Teaching Department), CSVTU, Bhilai, Chhattisgarh · **Theme:** Gov-Independent CivicTech
