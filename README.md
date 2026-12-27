# Shield Proof — Universal AI/ML & Cybersecurity Defense Suite

Team **Tech Hunter** · Winter Hackathon 2026 · Registration ID: HLT-W26-EANMF

> PREVENT • PROTECT • CATCH

A local-first security suite: prompt-injection scanning, link/scam checking,
data masking, OTP + PIN login, intruder selfie capture and an offline boot guard.

---

## 1. Tech stack

| Layer | Tech |
|---|---|
| Frontend | HTML, CSS, JavaScript (no framework) |
| Backend | Python Flask + SQLite |
| Guard script | Python, OpenCV, smtplib |
| Design | White background, brown theme, mobile responsive |

Detection is **heuristic rules only** — no machine learning is claimed.

---

## 2. Folder structure

```
Shield_Proof_Prototype/
├── frontend/
│   ├── index.html
│   ├── style.css
│   └── script.js
├── backend/
│   ├── app.py
│   ├── database.py
│   └── requirements.txt
├── guard/
│   └── guard.py
├── .env.example
├── .gitignore
└── README.md
```

---

## 3. Setup (simple steps)

### Step 1 — Install Python packages

```bash
cd backend
pip install -r requirements.txt
pip install opencv-python python-dotenv      # for guard.py
```

### Step 2 — Create your `.env`

Copy `.env.example` to `.env` in the project root and fill in:

```
SECRET_KEY=<any long random string>
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your.email@gmail.com
SMTP_PASS=your-16-char-app-password
FROM_EMAIL=your.email@gmail.com
ALERT_TO=your.email@gmail.com
```

> Gmail needs an **App Password** (Google Account → Security → App passwords).
> If SMTP is left empty, email OTP is shown as a clearly-labelled demo OTP
> and the app still works for testing.

### Step 3 — Run the backend

```bash
cd backend
python app.py
```

Open **http://127.0.0.1:5000** in Chrome or Edge.

The Flask server also serves the frontend, so you only need this one command.

### Step 4 — (Optional) Run the boot guard

```bash
cd guard
python guard.py --watch            # takes one photo at startup, emails when online
python guard.py --enable-autostart # Windows: start automatically at login
python guard.py --disable-autostart
```

Photos go to `guard/offline_queue/` and are deleted after a successful email.

---

## 4. How to test (all 5 test cases must pass)

| # | Test | Steps | Pass condition |
|---|---|---|---|
| 1 | Verification & PIN | Enter email/phone → OTP → set a 4–6 digit PIN | Only correct OTP and PIN open the dashboard; expired OTP fails |
| 2 | Prompt injection | Prompt Scanner → tap **Jailbreak sample** → Scan | Red alert banner appears |
| 3 | Unsafe link / scam | Link Scanner → **Phishing sample**; Scam tab → **Fake KYC** | Risk is flagged |
| 4 | Data hiding | Data Masker → paste an email, phone, `password: abc123` → Mask | Chosen data shows as `****` |
| 5 | Intruder capture | Alert Gallery → Enable Camera → Lock → wrong PIN twice | Photo appears in the alert gallery |

**Demo OTP:** when SMTP is not configured, the 6-digit code is shown on the OTP
screen (labelled "Demo OTP"). With SMTP configured, email OTP is sent for real.

**Caller ID 140:** the Scam checker marks `140` as *promotional, not fraud*.

---

## 5. Security notes

- Passwords and keys come only from `.env` — never hard-coded.
- PIN is stored as a salted PBKDF2 hash; weak PINs are rejected.
- OTP: 6 digits, 2-minute expiry, 3 attempts, single use.
- Masked text stays in the browser and is never sent to the server.
- Session cookies are HttpOnly and SameSite=Lax.
- `.env`, the SQLite DB and captured photos are in `.gitignore`.

---

## 6. Build phases (what was built)

- **Phase 1** — Terms gate, login, OTP, PIN set / verify
- **Phase 2** — Prompt scanner, link scanner, scam/KYC checker, data masker, red alert banner
- **Phase 3** — Camera intruder capture, voice assistant, audit logs, `.txt` export
- **Phase 4** — `guard.py`, README, full testing
R12: final QA complete
R12: final QA complete
Live demo: https://shield-proof-frontend.vercel.app
