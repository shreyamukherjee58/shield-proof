"""
Shield Proof — SQLite database layer.
Stores users, OTP records and audit logs. No secrets are hard-coded.
"""
import os
import sqlite3
from datetime import datetime, timezone

DB_PATH = os.environ.get("SHIELD_DB", os.path.join(os.path.dirname(__file__), "shieldproof.db"))


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    conn = get_conn()
    with conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                identifier TEXT NOT NULL UNIQUE,
                mode TEXT NOT NULL DEFAULT 'email',
                pin_hash TEXT,
                pin_salt TEXT,
                created_at TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS otps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                identifier TEXT NOT NULL,
                code TEXT NOT NULL,
                expires_at REAL NOT NULL,
                attempts_left INTEGER NOT NULL DEFAULT 3,
                used INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                type TEXT NOT NULL,
                detail TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)
    conn.close()


def utcnow_iso():
    return datetime.now(timezone.utc).isoformat()
# R10 audit log schema
# R10 final audit log schema
