/* ============================================================
   Shield Proof — frontend logic
   Works against the Flask backend (backend/app.py).
   If the backend is not reachable (file:// preview), it falls
   back to a local demo engine so every screen still works.
   ============================================================ */
(() => {
  'use strict';

  /* ---------------- Tiny helpers ---------------- */
  const $  = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
  const setText = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
  const setVal = (sel, v) => { const el = $(sel); if (el) el.value = v; };
  const show = (id) => {
    $$('.screen').forEach(s => s.classList.remove('active'));
    const el = document.getElementById(id);
    if (el) el.classList.add('active');
    window.scrollTo(0, 0);
  };
  const toast = (msg, ms = 2200) => {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), ms);
  };
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  const now = () => new Date();
  const fmtTime = (d) => new Date(d).toLocaleString();

  /* ---------------- App state ---------------- */
  const state = {
    mode: 'email',          // email | phone
    target: '',             // email or phone being verified
    user: null,             // {id, identifier}
    pin: null,              // set after login
    pinAttempts: 3,
    otpAttempts: 3,
    otpTimer: null,
    otpExpiresAt: 0,
    cameraGranted: false,
    cameraStream: null,
    logs: [],
    alerts: [],
    voiceRec: null,
    demoMode: false
  };

  /* ============================================================
     API LAYER — Flask backend with local fallback
     ============================================================ */
  const API = {
    async call(path, opts = {}) {
      const res = await fetch(path, {
        method: opts.method || 'GET',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        credentials: 'same-origin',
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      let data = null;
      try { data = await res.json(); } catch (_) { data = null; }
      return { ok: res.ok, status: res.status, data: data || {} };
    }
  };

  /* ---- Local demo engine (used only when backend is absent) ---- */
  const Demo = {
    user: null,
    pin: null,
    otp: null,
    otpExpires: 0,
    otpAttempts: 3,
    logs: [],

    _key: 'shieldproof_demo',
    load() {
      try {
        const raw = localStorage.getItem(this._key);
        if (raw) Object.assign(this, JSON.parse(raw));
      } catch (_) {}
    },
    save() {
      try {
        localStorage.setItem(this._key, JSON.stringify({
          user: this.user, pin: this.pin, otp: this.otp,
          otpExpires: this.otpExpires, otpAttempts: this.otpAttempts,
          logs: this.logs
        }));
      } catch (_) {}
    },

    register(identifier) {
      this.user = { id: 1, identifier };
      this.save();
      return { ok: true, data: { ok: true, user: this.user } };
    },
    sendOtp(identifier) {
      // Demo OTP is deterministic-ish so testers can always log in.
      this.otp = '123456';
      this.otpExpires = Date.now() + 120000;
      this.otpAttempts = 3;
      this.save();
      return { ok: true, data: { ok: true, demo_otp: '123456', expires_in: 120 } };
    },
    verifyOtp(code) {
      if (Date.now() > this.otpExpires) return { ok: false, data: { error: 'OTP expired' } };
      if (this.otpAttempts <= 0) return { ok: false, data: { error: 'Too many attempts' } };
      if (code !== this.otp) {
        this.otpAttempts--; this.save();
        return { ok: false, data: { error: 'Wrong OTP', attempts_left: this.otpAttempts } };
      }
      this.otp = null; this.save();
      return { ok: true, data: { ok: true, user: this.user } };
    },
    setPin(pin) {
      if (!/^\d{4,6}$/.test(pin)) return { ok: false, data: { error: 'PIN must be 4-6 digits' } };
      if (/^(\d)\1+$/.test(pin) || ['1234','12345','123456','0000','1111'].includes(pin)) {
        return { ok: false, data: { error: 'PIN too weak' } };
      }
      this.pin = pin; this.save();
      return { ok: true, data: { ok: true } };
    },
    verifyPin(pin) {
      if (!this.pin) return { ok: false, data: { error: 'No PIN set' } };
      if (pin === this.pin) return { ok: true, data: { ok: true } };
      return { ok: false, data: { error: 'Wrong PIN' } };
    },
    addLog(type, detail) {
      this.logs.unshift({ id: Date.now(), type, detail, created_at: new Date().toISOString() });
      this.logs = this.logs.slice(0, 100);
      this.save();
      return { ok: true, data: { ok: true } };
    },
    getLogs() {
      return { ok: true, data: { logs: this.logs } };
    }
  };

  /* ---- Terms gate ---- */
  on('#termsCheck', 'change', (e) => {
    $('#termsAgree').disabled = !e.target.checked;
  });
  on('#termsAgree', 'click', () => show('screen-login'));

  /* ---- Login mode toggle ---- */
  $$('.seg-btn').forEach(btn => btn.addEventListener('click', () => {
    $$('.seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.mode = btn.dataset.mode;
    const isEmail = state.mode === 'email';
    $('#loginLabel').textContent = isEmail ? 'Email address' : 'Phone number';
    $('#loginValue').type = isEmail ? 'text' : 'tel';
    $('#loginValue').placeholder = isEmail ? 'you@example.com' : '+91 98765 43210';
  }));

  on('#goRegister', 'click', (e) => {
    e.preventDefault();
    toast('First sign-in creates your account automatically.');
    $('#loginSendOtp').click();
  });

  /* ============================================================
     BOOT
     ============================================================ */
  (function init() { Demo.load(); })();
})();
