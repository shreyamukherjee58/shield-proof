"""
Shield Proof — Flask backend (Phase 1 + Phase 2 APIs).
Run:  python app.py
Env:  SECRET_KEY, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, FROM_EMAIL
"""
import os
import re
import time
import hmac
import hashlib
import secrets
import smtplib
from email.message import EmailMessage

from flask import Flask, request, jsonify, session, send_from_directory

from database import init_db, get_conn, utcnow_iso

# ------------------------------------------------------------------
# Config — everything sensitive comes from .env (python-dotenv optional)
# ------------------------------------------------------------------
try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
except Exception:
    pass

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.join(os.path.dirname(BASE_DIR), "frontend")

app = Flask(__name__, static_folder=None)
app.secret_key = os.environ.get("SECRET_KEY", secrets.token_hex(32))
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=False,   # set True behind HTTPS
    PERMANENT_SESSION_LIFETIME=60 * 60 * 8,
)

SMTP_HOST = os.environ.get("SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASS = os.environ.get("SMTP_PASS", "")
FROM_EMAIL = os.environ.get("FROM_EMAIL", SMTP_USER)

OTP_TTL_SECONDS = 120
OTP_MAX_ATTEMPTS = 3
PIN_RE = re.compile(r"^\d{4,6}$")
WEAK_PINS = {"0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777",
             "8888", "9999", "1234", "12345", "123456", "4321", "43210",
             "654321", "112233", "121212"}

init_db()


# ------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------
def is_email(v: str) -> bool:
    return bool(re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", v or ""))


def is_phone(v: str) -> bool:
    return len(re.sub(r"\D", "", v or "")) >= 10


def hash_pin(pin: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, 120_000).hex()


def current_user():
    uid = session.get("user_id")
    if not uid:
        return None
    conn = get_conn()
    row = conn.execute("SELECT id, identifier, mode FROM users WHERE id = ?", (uid,)).fetchone()
    conn.close()
    return dict(row) if row else None


def send_otp_email(to_email: str, code: str):
    """Send a real OTP by SMTP when credentials exist; else return False."""
    if not SMTP_HOST or not SMTP_USER:
        return False
    msg = EmailMessage()
    msg["Subject"] = "Shield Proof — your verification code"
    msg["From"] = FROM_EMAIL or SMTP_USER
    msg["To"] = to_email
    msg.set_content(
        f"Your Shield Proof OTP is {code}.\n"
        f"It expires in 2 minutes and can be used once.\n"
        f"If you did not request this, ignore this email."
    )
    try:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as s:
            s.starttls()
            s.login(SMTP_USER, SMTP_PASS)
            s.send_message(msg)
        return True
    except Exception as exc:  # noqa: BLE001
        app.logger.warning("SMTP send failed: %s", exc)
        return False


# ------------------------------------------------------------------
# Static frontend
# ------------------------------------------------------------------
@app.route("/")
def index():
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.route("/<path:path>")
def static_files(path):
    return send_from_directory(FRONTEND_DIR, path)


@app.route("/api/health")
def health():
    return jsonify({"ok": True, "service": "shield-proof"})


# ------------------------------------------------------------------
# Auth: register / login (email or phone)
# ------------------------------------------------------------------
@app.post("/api/register")
def register():
    data = request.get_json(silent=True) or {}
    identifier = (data.get("identifier") or "").strip()
    mode = (data.get("mode") or "email").strip()

    if not identifier:
        return jsonify({"error": "Email or phone required"}), 400
    if mode == "email" and not is_email(identifier):
        return jsonify({"error": "Invalid email"}), 400
    if mode == "phone" and not is_phone(identifier):
        return jsonify({"error": "Invalid phone number"}), 400

    conn = get_conn()
    row = conn.execute("SELECT id, identifier FROM users WHERE identifier = ?", (identifier,)).fetchone()
    if row:
        conn.close()
        return jsonify({"ok": True, "user": {"id": row["id"], "identifier": row["identifier"]}})

    with conn:
        cur = conn.execute(
            "INSERT INTO users (identifier, mode, created_at) VALUES (?, ?, ?)",
            (identifier, mode, utcnow_iso()),
        )
    conn.close()
    return jsonify({"ok": True, "user": {"id": cur.lastrowid, "identifier": identifier}})


@app.post("/api/login")
def login():
    """Password-less login: identifier -> OTP flow. Mirrors /api/register."""
    return register()


# ------------------------------------------------------------------
# OTP: send / verify  (6 digits, 2-min expiry, 3 attempts, single use)
# ------------------------------------------------------------------
@app.post("/api/otp/send")
def otp_send():
    data = request.get_json(silent=True) or {}
    identifier = (data.get("identifier") or "").strip()
    mode = (data.get("mode") or ("email" if is_email(identifier) else "phone")).strip()

    if not identifier:
        return jsonify({"error": "Email or phone required"}), 400

    # Ensure the user exists
    conn = get_conn()
    row = conn.execute("SELECT id FROM users WHERE identifier = ?", (identifier,)).fetchone()
    if not row:
        with conn:
            conn.execute(
                "INSERT INTO users (identifier, mode, created_at) VALUES (?, ?, ?)",
                (identifier, mode, utcnow_iso()),
            )
        row = conn.execute("SELECT id FROM users WHERE identifier = ?", (identifier,)).fetchone()

    code = f"{secrets.randbelow(1_000_000):06d}"
    expires_at = time.time() + OTP_TTL_SECONDS

    with conn:
        conn.execute("UPDATE otps SET used = 1 WHERE identifier = ?", (identifier,))
        conn.execute(
            "INSERT INTO otps (identifier, code, expires_at, attempts_left, used, created_at) "
            "VALUES (?, ?, ?, ?, 0, ?)",
            (identifier, code, expires_at, OTP_MAX_ATTEMPTS, utcnow_iso()),
        )
    conn.close()

    payload = {"ok": True, "expires_in": OTP_TTL_SECONDS}
    if mode == "email":
        sent = send_otp_email(identifier, code)
        payload["email_sent"] = sent
        if not sent:
            # SMTP not configured -> expose OTP so the demo still works
            payload["demo_otp"] = code
            payload["note"] = "SMTP not configured — showing demo OTP"
    else:
        # No SMS gateway: clearly labelled demo OTP
        payload["demo_otp"] = code
        payload["note"] = "Demo OTP for phone (no SMS gateway configured)"
    return jsonify(payload)


@app.post("/api/otp/verify")
def otp_verify():
    data = request.get_json(silent=True) or {}
    identifier = (data.get("identifier") or "").strip()
    code = (data.get("code") or "").strip()

    if not identifier or not code:
        return jsonify({"error": "identifier and code required"}), 400

    conn = get_conn()
    row = conn.execute(
        "SELECT * FROM otps WHERE identifier = ? AND used = 0 ORDER BY id DESC LIMIT 1",
        (identifier,),
    ).fetchone()
    if not row:
        conn.close()
        return jsonify({"error": "No active OTP — request a new one"}), 400

    if time.time() > row["expires_at"]:
        with conn:
            conn.execute("UPDATE otps SET used = 1 WHERE id = ?", (row["id"],))
        conn.close()
        return jsonify({"error": "OTP expired"}), 400

    if row["attempts_left"] <= 0:
        conn.close()
        return jsonify({"error": "Too many attempts — request a new OTP"}), 429

    if not hmac.compare_digest(code, row["code"]):
        left = row["attempts_left"] - 1
        with conn:
            conn.execute("UPDATE otps SET attempts_left = ? WHERE id = ?", (left, row["id"]))
            if left <= 0:
                conn.execute("UPDATE otps SET used = 1 WHERE id = ?", (row["id"],))
        conn.close()
        return jsonify({"error": "Wrong OTP", "attempts_left": max(0, left)}), 400

    # Success — single use
    with conn:
        conn.execute("UPDATE otps SET used = 1 WHERE id = ?", (row["id"],))
    user = conn.execute("SELECT id, identifier, mode FROM users WHERE identifier = ?", (identifier,)).fetchone()
    conn.close()

    session.clear()
    session["user_id"] = user["id"]
    session.permanent = True
    return jsonify({"ok": True, "user": {"id": user["id"], "identifier": user["identifier"]}})


# ------------------------------------------------------------------
# PIN: set / verify / status  (4-6 digits, salted hash, weak rejected)
# ------------------------------------------------------------------
@app.get("/api/pin/status")
def pin_status():
    user = current_user()
    if not user:
        return jsonify({"error": "Not logged in"}), 401
    conn = get_conn()
    row = conn.execute("SELECT pin_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
    conn.close()
    return jsonify({"has_pin": bool(row and row["pin_hash"])})


@app.post("/api/pin/set")
def pin_set():
    user = current_user()
    if not user:
        return jsonify({"error": "Not logged in"}), 401

    data = request.get_json(silent=True) or {}
    pin = (data.get("pin") or "").strip()
    current_pin = data.get("current_pin")

    if not PIN_RE.match(pin):
        return jsonify({"error": "PIN must be 4-6 digits"}), 400
    if pin in WEAK_PINS or len(set(pin)) == 1:
        return jsonify({"error": "PIN too weak — avoid repeated or sequential digits"}), 400

    conn = get_conn()
    row = conn.execute("SELECT pin_hash, pin_salt FROM users WHERE id = ?", (user["id"],)).fetchone()

    # Changing an existing PIN requires the current PIN
    if row and row["pin_hash"]:
        if not current_pin:
            conn.close()
            return jsonify({"error": "Current PIN required to change PIN"}), 400
        salt = bytes.fromhex(row["pin_salt"])
        if not hmac.compare_digest(hash_pin(current_pin, salt), row["pin_hash"]):
            conn.close()
            return jsonify({"error": "Current PIN is wrong"}), 400

    salt = secrets.token_bytes(16)
    pin_hash = hash_pin(pin, salt)
    with conn:
        conn.execute(
            "UPDATE users SET pin_hash = ?, pin_salt = ? WHERE id = ?",
            (pin_hash, salt.hex(), user["id"]),
        )
    conn.close()
    return jsonify({"ok": True})


@app.post("/api/pin/verify")
def pin_verify():
    user = current_user()
    if not user:
        return jsonify({"error": "Not logged in"}), 401

    data = request.get_json(silent=True) or {}
    pin = (data.get("pin") or "").strip()

    conn = get_conn()
    row = conn.execute("SELECT pin_hash, pin_salt FROM users WHERE id = ?", (user["id"],)).fetchone()
    conn.close()

    if not row or not row["pin_hash"]:
        return jsonify({"error": "No PIN set"}), 400

    salt = bytes.fromhex(row["pin_salt"])
    if hmac.compare_digest(hash_pin(pin, salt), row["pin_hash"]):
        session["pin_verified"] = True
        return jsonify({"ok": True})
    return jsonify({"error": "Wrong PIN"}), 400


# ------------------------------------------------------------------
# Audit logs — only the logged-in user's own events
# ------------------------------------------------------------------
@app.post("/api/logs")
def add_log():
    user = current_user()
    if not user:
        return jsonify({"error": "Not logged in"}), 401

    data = request.get_json(silent=True) or {}
    log_type = (data.get("type") or "EVENT").strip()[:60]
    detail = (data.get("detail") or "").strip()[:500]

    conn = get_conn()
    with conn:
        conn.execute(
            "INSERT INTO logs (user_id, type, detail, created_at) VALUES (?, ?, ?, ?)",
            (user["id"], log_type, detail, utcnow_iso()),
        )
    conn.close()
    return jsonify({"ok": True})


@app.get("/api/logs")
def get_logs():
    user = current_user()
    if not user:
        return jsonify({"error": "Not logged in"}), 401

    conn = get_conn()
    rows = conn.execute(
        "SELECT id, type, detail, created_at FROM logs WHERE user_id = ? ORDER BY id DESC LIMIT 200",
        (user["id"],),
    ).fetchall()
    conn.close()
    return jsonify({"ok": True, "logs": [dict(r) for r in rows]})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
# R10 audit log endpoints
# R10 final audit log endpoints
