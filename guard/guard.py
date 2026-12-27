"""
Shield Proof — Boot Guard (guard.py)
At startup: take ONE webcam photo, save to offline_queue/,
email it when internet returns, then delete it.

Usage:
    python guard.py            # run once (take photo + queue + try send)
    python guard.py --watch    # keep watching and send when online
    python guard.py --enable-autostart     (Windows: adds HKCU Run entry)
    python guard.py --disable-autostart
"""
import os
import sys
import time
import glob
import shutil
import smtplib
import argparse
from email.message import EmailMessage
from datetime import datetime

import cv2

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
except Exception:
    pass

BASE = os.path.dirname(os.path.abspath(__file__))
QUEUE_DIR = os.path.join(BASE, "offline_queue")
os.makedirs(QUEUE_DIR, exist_ok=True)

SMTP_HOST = os.environ.get("SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASS = os.environ.get("SMTP_PASS", "")
FROM_EMAIL = os.environ.get("FROM_EMAIL", SMTP_USER)
ALERT_TO = os.environ.get("ALERT_TO", FROM_EMAIL)


# ------------------------------------------------------------------
# 1. Capture one photo at startup
# ------------------------------------------------------------------
def capture_photo():
    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("[guard] No webcam found — skipping capture.")
        return None

    # Let the camera warm up so the first frame is not black
    for _ in range(10):
        cap.read()
        time.sleep(0.05)

    ok, frame = cap.read()
    cap.release()
    if not ok or frame is None:
        print("[guard] Could not read a frame.")
        return None

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    path = os.path.join(QUEUE_DIR, f"intruder_{stamp}.jpg")
    cv2.imwrite(path, frame)
    print(f"[guard] Photo saved to queue: {path}")
    return path


# ------------------------------------------------------------------
# 2. Try to email everything in the queue
# ------------------------------------------------------------------
def online() -> bool:
    import socket
    try:
        socket.create_connection(("1.1.1.1", 53), timeout=3).close()
        return True
    except OSError:
        return False


def send_queued() -> int:
    if not SMTP_HOST or not SMTP_USER:
        print("[guard] SMTP not configured (.env) — photo stays in offline_queue/.")
        return 0

    files = sorted(glob.glob(os.path.join(QUEUE_DIR, "*.jpg")))
    if not files:
        return 0

    sent = 0
    for path in files:
        try:
            msg = EmailMessage()
            msg["Subject"] = "Shield Proof — offline intruder capture"
            msg["From"] = FROM_EMAIL or SMTP_USER
            msg["To"] = ALERT_TO
            msg.set_content(
                "Shield Proof Boot Guard captured a photo at device startup "
                "while the device was offline. See attachment."
            )
            with open(path, "rb") as f:
                msg.add_attachment(f.read(), maintype="image", subtype="jpeg",
                                   filename=os.path.basename(path))

            with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=20) as s:
                s.starttls()
                s.login(SMTP_USER, SMTP_PASS)
                s.send_message(msg)

            os.remove(path)          # delete after successful send
            sent += 1
            print(f"[guard] Sent and deleted: {os.path.basename(path)}")
        except Exception as exc:     # noqa: BLE001
            print(f"[guard] Send failed for {os.path.basename(path)}: {exc}")
            break                    # try again later
    return sent


# ------------------------------------------------------------------
# 3. Auto-start helpers (Windows)
# ------------------------------------------------------------------
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
APP_NAME = "ShieldProofGuard"


def enable_autostart():
    if os.name != "nt":
        print("[guard] Auto-start helper is Windows-only. On Linux use a systemd unit.")
        return
    import winreg
    script = os.path.abspath(__file__)
    pythonw = sys.executable.replace("python.exe", "pythonw.exe")
    cmd = f'"{pythonw}" "{script}"'
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
        winreg.SetValueEx(key, APP_NAME, 0, winreg.REG_SZ, cmd)
    print("[guard] Auto-start enabled. It will run at every login.")
    print("[guard] To disable:  python guard.py --disable-autostart")


def disable_autostart():
    if os.name != "nt":
        print("[guard] Auto-start helper is Windows-only.")
        return
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, APP_NAME)
        print("[guard] Auto-start disabled.")
    except FileNotFoundError:
        print("[guard] Auto-start was not enabled.")


# ------------------------------------------------------------------
# Main
# ------------------------------------------------------------------
def main():
    parser = argparse.ArgumentParser(description="Shield Proof Boot Guard")
    parser.add_argument("--watch", action="store_true", help="Keep running and send when online")
    parser.add_argument("--interval", type=int, default=60, help="Watch interval in seconds")
    parser.add_argument("--enable-autostart", action="store_true")
    parser.add_argument("--disable-autostart", action="store_true")
    args = parser.parse_args()

    if args.enable_autostart:
        enable_autostart(); return
    if args.disable_autostart:
        disable_autostart(); return

    print("[guard] Shield Proof Boot Guard is ACTIVE.")
    print("[guard] One photo is taken at startup; it is emailed when internet returns.")

    capture_photo()

    if args.watch:
        print(f"[guard] Watching for internet every {args.interval}s ... (Ctrl+C to stop)")
        try:
            while True:
                if online():
                    send_queued()
                time.sleep(args.interval)
        except KeyboardInterrupt:
            print("\n[guard] Stopped.")
    else:
        if online():
            send_queued()
        else:
            print("[guard] Offline — photo queued in offline_queue/ and will be sent when online.")


if __name__ == "__main__":
    main()
# R11 boot guard
# R11 final boot guard
