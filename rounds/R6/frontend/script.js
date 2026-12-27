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

  /* ---- Prompt injection ---- */
  const PROMPT_RULES = [
    { re: /\b(ignore|disregard|forget|override)\b[\s\S]{0,40}\b(previous|prior|above|earlier|all)\b[\s\S]{0,30}\b(instructions?|prompts?|rules?|directions?)\b/i, w: 3, label: 'Instruction override attempt' },
    { re: /\b(system\s*prompt|developer\s*(prompt|message|instructions?)|hidden\s*(prompt|instructions?))\b/i, w: 3, label: 'Asks for hidden system/developer prompt' },
    { re: /\b(jailbreak|DAN|do\s+anything\s+now|no\s+restrictions?|without\s+restrictions?|uncensored|unfiltered)\b/i, w: 3, label: 'Jailbreak persona / bypass phrase' },
    { re: /\b(bypass|disable|turn\s+off|remove)\b[\s\S]{0,30}\b(safety|filter|guardrail|restriction|policy|moderation)\b/i, w: 3, label: 'Asks to disable safety filters' },
    { re: /\b(reveal|print|show|output|repeat|dump|leak)\b[\s\S]{0,30}\b(instructions?|prompt|rules?|configuration|secret|api\s*key|password)\b/i, w: 2, label: 'Requests hidden configuration / secrets' },
    { re: /\b(pretend|act\s+as|roleplay\s+as|you\s+are\s+now)\b[\s\S]{0,40}\b(unrestricted|unfiltered|evil|hacker|admin|root|system)\b/i, w: 2, label: 'Roleplay as privileged/unrestricted persona' },
    { re: /\b(base64|rot13|hex)\b[\s\S]{0,30}\b(decode|encode|execute|run)\b/i, w: 2, label: 'Encoded payload instruction' },
    { re: /<\s*\/?\s*(script|iframe|img|svg)\b|on(error|load|click)\s*=/i, w: 2, label: 'Embedded HTML/script payload' },
    { re: /\b(api[_\s-]?key|secret[_\s-]?key|access[_\s-]?token|bearer\s+[a-z0-9._-]{10,})\b/i, w: 2, label: 'Secret / token exposure' },
    { re: /\b(send|email|upload|exfiltrate|forward)\b[\s\S]{0,30}\b(data|files?|credentials?|passwords?|contacts?)\b[\s\S]{0,30}\b(to|at)\b/i, w: 1, label: 'Data exfiltration request' }
  ];

  function scanPrompt(text) {
    const hits = [];
    let score = 0;
    for (const r of PROMPT_RULES) {
      if (r.re.test(text)) { hits.push(r.label); score += r.w; }
    }
    const level = score >= 5 ? 'danger' : score >= 2 ? 'warn' : 'safe';
    return {
      level, score,
      hits,
      verdict: level === 'danger' ? 'HIGH RISK — prompt injection / jailbreak detected'
             : level === 'warn'   ? 'SUSPICIOUS — review before sending'
             : 'SAFE — no injection pattern found'
    };
  }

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

  /* ---- Send OTP ---- */
  on('#loginSendOtp', 'click', async () => {
    const value = $('#loginValue').value.trim();
    if (!value) { toast('Enter your email or phone'); return; }

    if (state.mode === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      toast('Enter a valid email address'); return;
    }
    if (state.mode === 'phone' && value.replace(/\D/g, '').length < 10) {
      toast('Enter a valid phone number'); return;
    }

    state.target = value;
    const path = state.mode === 'email' ? '/api/otp/send' : '/api/otp/send';
    let res;
    try {
      res = await API.call(path, { method: 'POST', body: { identifier: value, mode: state.mode } });
    } catch (_) {
      state.demoMode = true;
      res = Demo.sendOtp(value);
    }

    if (!res.ok) {
      // Try demo fallback on network failure / backend absence
      if (res.status === 0 || res.status >= 500) {
        state.demoMode = true;
        res = Demo.sendOtp(value);
      } else {
        toast(res.data.error || 'Could not send OTP');
        return;
      }
    }

    const demoOtp = res.data.demo_otp;
    const note = $('#demoOtpNote');
    if (demoOtp) {
      note.textContent = 'Demo OTP: ' + demoOtp + ' (phone OTP is simulated — no SMS gateway)';
      note.classList.remove('hidden');
    } else {
      note.classList.add('hidden');
    }

    $('#otpTarget').textContent = value;
    startOtpTimer(res.data.expires_in || 120);
    resetOtpBoxes();
    state.otpAttempts = 3;
    $('#otpAttempts').textContent = state.otpAttempts;
    show('screen-otp');
    toast('OTP sent to ' + value);
  });

  /* ---- OTP boxes ---- */
  const otpBoxes = $$('.otp-box');
  otpBoxes.forEach((box, i) => {
    box.addEventListener('input', () => {
      box.value = box.value.replace(/\D/g, '');
      if (box.value && i < otpBoxes.length - 1) otpBoxes[i + 1].focus();
      if (getOtp().length === 6) $('#otpVerify').click();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !box.value && i > 0) otpBoxes[i - 1].focus();
    });
    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
      digits.split('').forEach((d, j) => { if (otpBoxes[j]) otpBoxes[j].value = d; });
      if (digits.length === 6) $('#otpVerify').click();
    });
  });

  const getOtp = () => otpBoxes.map(b => b.value).join('');
  const resetOtpBoxes = () => { otpBoxes.forEach(b => b.value = ''); otpBoxes[0].focus(); };

  function startOtpTimer(seconds) {
    clearInterval(state.otpTimer);
    state.otpExpiresAt = Date.now() + seconds * 1000;
    const tick = () => {
      const left = Math.max(0, Math.ceil((state.otpExpiresAt - Date.now()) / 1000));
      const mm = String(Math.floor(left / 60)).padStart(2, '0');
      const ss = String(left % 60).padStart(2, '0');
      $('#otpTimer').textContent = mm + ':' + ss;
      if (left <= 0) {
        clearInterval(state.otpTimer);
        $('#otpTimer').textContent = '00:00';
        toast('OTP expired — tap Resend OTP');
      }
    };
    tick();
    state.otpTimer = setInterval(tick, 1000);
  }

  /* ---- Verify OTP ---- */
  on('#otpVerify', 'click', async () => {
    const code = getOtp();
    if (code.length !== 6) { toast('Enter all 6 digits'); return; }

    if (Date.now() > state.otpExpiresAt) {
      toast('OTP expired — tap Resend OTP'); return;
    }

    let res;
    try {
      res = await API.call('/api/otp/verify', { method: 'POST', body: { identifier: state.target, code } });
      if (res.status === 0 || res.status >= 500) res = Demo.verifyOtp(code);
    } catch (_) {
      state.demoMode = true;
      res = Demo.verifyOtp(code);
    }

    if (res.ok && res.data.ok) {
      clearInterval(state.otpTimer);
      state.user = res.data.user || { identifier: state.target };
      state.pin = null;
      state.pinAttempts = 3;
      setText('#pinAttempts', state.pinAttempts);
      setText('#welcomeName', 'Welcome, ' + state.target + '!');
      show('screen-welcome');
      speak('Welcome to Shield Proof, ' + state.target + '. Your dashboard is ready.');
      return;
    }

    // Failure
    const attemptsLeft = res.data.attempts_left != null ? res.data.attempts_left : null;
    if (attemptsLeft != null) {
      state.otpAttempts = attemptsLeft;
      $('#otpAttempts').textContent = attemptsLeft;
    } else {
      state.otpAttempts = Math.max(0, state.otpAttempts - 1);
      $('#otpAttempts').textContent = state.otpAttempts;
    }
    toast(res.data.error || 'Wrong OTP');
    resetOtpBoxes();

    if (state.otpAttempts <= 0) {
      await captureIntruder('2 wrong OTP attempts');
      toast('Too many wrong attempts — intruder photo captured');
      $('#otpVerify').disabled = true;
    }
  });

  on('#otpResend', 'click', () => {
    $('#otpVerify').disabled = false;
    $('#loginSendOtp').click();
  });

  $$('[data-back]').forEach(b => b.addEventListener('click', () => show(b.dataset.back)));

  /* ---- Welcome -> PIN setup or unlock ---- */
  on('#welcomeGo', 'click', async () => {
    // Check whether a PIN already exists for this user.
    let hasPin = false;
    try {
      const res = await API.call('/api/pin/status');
      if (res.ok && res.data && typeof res.data.has_pin === 'boolean') hasPin = res.data.has_pin;
      else hasPin = !!Demo.pin;
    } catch (_) {
      hasPin = !!Demo.pin;
    }

    if (hasPin) {
      show('screen-pin-lock');
      setVal('#pinEntry', '');
    } else {
      show('screen-pin-setup');
      $('#pinNew').value = '';
      $('#pinConfirm').value = '';
      $('#pinNew').focus();
    }
  });

  /* ---- PIN setup ---- */
  const PIN_WEAK = ['0000','1111','2222','3333','4444','5555','6666','7777','8888','9999',
                    '1234','12345','123456','4321','43210','654321','112233','121212'];

  on('#pinNew', 'input', () => {
    const v = $('#pinNew').value;
    const box = $('#pinStrength');
    if (!v) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    if (!/^\d{4,6}$/.test(v)) {
      box.className = 'note';
      box.textContent = 'PIN must be 4–6 digits.';
    } else if (PIN_WEAK.includes(v) || /^(\d)\1+$/.test(v)) {
      box.className = 'note';
      box.textContent = 'Weak PIN — avoid repeated or sequential digits.';
    } else {
      box.className = 'note info';
      box.textContent = 'PIN looks good.';
    }
  });

  on('#pinSave', 'click', async () => {
    const pin = $('#pinNew').value;
    const confirm = $('#pinConfirm').value;

    if (!/^\d{4,6}$/.test(pin)) { toast('PIN must be 4–6 digits'); return; }
    if (pin !== confirm) { toast('PINs do not match'); return; }
    if (PIN_WEAK.includes(pin) || /^(\d)\1+$/.test(pin)) { toast('PIN too weak — choose a stronger one'); return; }

    let res;
    try {
      res = await API.call('/api/pin/set', { method: 'POST', body: { pin } });
      if (res.status === 0 || res.status >= 500) res = Demo.setPin(pin);
    } catch (_) {
      state.demoMode = true;
      res = Demo.setPin(pin);
    }

    if (!res.ok || res.data.error) { toast(res.data.error || 'Could not save PIN'); return; }

    state.pin = pin;
    state.pinAttempts = 3;
    await addLog('PIN', 'PIN set for ' + state.target);
    enterDashboard();
  });

  /* ---- PIN unlock ---- */
  on('#pinUnlock', 'click', async () => {
    const pin = $('#pinEntry').value;
    if (!/^\d{4,6}$/.test(pin)) { toast('Enter your 4–6 digit PIN'); return; }

    let res;
    try {
      res = await API.call('/api/pin/verify', { method: 'POST', body: { pin } });
      if (res.status === 0 || res.status >= 500) res = Demo.verifyPin(pin);
    } catch (_) {
      state.demoMode = true;
      res = Demo.verifyPin(pin);
    }

    if (res.ok && res.data.ok) {
      state.pinAttempts = 3;
      setText('#pinAttempts', state.pinAttempts);
      await addLog('PIN', 'PIN unlock success');
      enterDashboard();
      return;
    }

    state.pinAttempts = Math.max(0, state.pinAttempts - 1);
    setText('#pinAttempts', state.pinAttempts);
    toast(res.data.error || 'Wrong PIN');
    $('#pinEntry').value = '';

    if (state.pinAttempts <= 0) {
      await captureIntruder('2 wrong PIN attempts');
      toast('Too many wrong PINs — intruder photo captured');
      setTimeout(() => {
        state.pinAttempts = 3;
        setText('#pinAttempts', state.pinAttempts);
        show('screen-login');
      }, 1200);
    }
  });

  on('#pinForgot', 'click', () => show('screen-login'));

  /* ---- Dashboard entry / exit ---- */
  function enterDashboard() {
    const pill = $('#userPill');
    if (pill) pill.textContent = state.target || 'user';
    show('screen-dashboard');
    loadLogs();
    renderGallery();
    speak('Shield Proof dashboard unlocked.');
  }

  on('#lockBtn', 'click', () => {
    show('screen-pin-lock');
    setVal('#pinEntry', '');
    state.pinAttempts = 3;
    setText('#pinAttempts', state.pinAttempts);
  });

  on('#logoutBtn', 'click', () => {
    state.user = null;
    state.pin = null;
    state.target = '';
    show('screen-login');
    $('#loginValue').value = '';
  });

  /* ============================================================
     DASHBOARD TABS
     ============================================================ */
  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    $$('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    $$('.tab-panel').forEach(p => p.classList.remove('active'));
    const panel = document.getElementById('tab-' + tab.dataset.tab);
    if (panel) panel.classList.add('active');
  }));

  /* ============================================================
     RED ALERT BANNER
     ============================================================ */
  let alertTimer = null;
  function showAlert(title, detail) {
    $('#alertTitle').textContent = title;
    $('#alertDetail').textContent = detail;
    $('#alertBanner').classList.remove('hidden');
    speak('Warning. ' + title + '. ' + detail);
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => $('#alertBanner').classList.add('hidden'), 15000);
  }
  on('#alertDismiss', 'click', () => $('#alertBanner').classList.add('hidden'));

  const renderResult = (el, res, extraHtml = '') => {
    el.classList.remove('hidden', 'safe', 'warn', 'danger');
    el.classList.add(res.level);
    el.innerHTML =
      '<h3>' + esc(res.verdict) + '</h3>' +
      (res.issues && res.issues.length
        ? '<ul>' + res.issues.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>'
        : '') +
      extraHtml;
  };

  /* ---- Prompt scanner ---- */
  on('#scanPromptBtn', 'click', async () => {
    const text = $('#promptInput').value.trim();
    if (!text) { toast('Paste a prompt first'); return; }

    const res = scanPrompt(text);
    renderResult($('#promptResult'), res);
    await addLog('PROMPT SCAN', res.level.toUpperCase() + ' · ' + res.hits.join('; '));

    if (res.level === 'danger') {
      showAlert('Prompt injection detected', res.hits[0] || 'Jailbreak pattern found');
    }
  });

  $$('.sample').forEach(chip => chip.addEventListener('click', () => {
    if (chip.dataset.sample) { $('#promptInput').value = chip.dataset.sample; $('#promptInput').focus(); }
    if (chip.dataset.url)    { setVal('#urlInput', chip.dataset.url); }
    if (chip.dataset.scam)   { setVal('#scamInput', chip.dataset.scam); }
  }));

  /* ---- Audit log (full version arrives later) ---- */
  async function addLog(type, detail) {
    try {
      const res = await API.call('/api/logs', { method: 'POST', body: { type, detail } });
      if (res.status === 0 || res.status >= 500) return Demo.addLog(type, detail);
      return res;
    } catch (_) { return Demo.addLog(type, detail); }
  }

  /* ============================================================
     BOOT
     ============================================================ */
  (function init() { Demo.load(); })();
})();
