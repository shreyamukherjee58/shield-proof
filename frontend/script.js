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

  function demoFallback(path, opts) {
    const b = (opts && opts.body) || {};
    if (path === '/api/otp/send') return Demo.sendOtp(b.identifier);
    if (path === '/api/otp/verify') return Demo.verifyOtp(b.code);
    if (path === '/api/pin/status') return { ok: true, status: 200, data: { has_pin: !!Demo.pin } };
    if (path === '/api/pin/set') return Demo.setPin(b.pin);
    if (path === '/api/pin/verify') return Demo.verifyPin(b.pin);
    if (path === '/api/logs' && opts && opts.method === 'POST') return Demo.addLog(b.type, b.detail);
    if (path === '/api/logs') return Demo.getLogs();
    return { ok: false, status: 404, data: { error: 'Not found' } };
  }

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

  /* ============================================================
     HEURISTIC SCANNERS  (browser-side, no ML claimed)
     ============================================================ */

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

  /* ---- URL checker ---- */
  const SHORTENERS = ['bit.ly','t.co','goo.gl','tinyurl.com','ow.ly','is.gd','buff.ly','rebrand.ly','cutt.ly','rb.gy'];
  const SUSPICIOUS_TLDS = ['.xyz','.top','.club','.tk','.ml','.ga','.cf','.gq','.click','.work','.loan','.buzz','.zip','.mov'];
  const BAIT_WORDS = ['login','verify','kyc','update','secure','account','password','bank','wallet','otp','refund','reward','prize','claim','urgent','confirm','signin','recover'];

  function scanUrl(raw) {
    const issues = [];
    let score = 0;
    let url;
    try {
      url = new URL(raw.trim());
    } catch (_) {
      return { level: 'warn', score: 1, issues: ['Not a valid URL — include http:// or https://'], verdict: 'INVALID URL' };
    }
    if (url.protocol === 'http:') { issues.push('Unencrypted http:// link'); score += 2; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') { issues.push('Unusual protocol: ' + url.protocol); score += 3; }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname)) { issues.push('Hostname is a raw IP address'); score += 3; }
    if (url.hostname.includes('xn--')) { issues.push('Punycode domain (possible look-alike)'); score += 3; }
    if (SHORTENERS.some(s => url.hostname === s || url.hostname.endsWith('.' + s))) { issues.push('URL shortener hides the real destination'); score += 2; }
    if (SUSPICIOUS_TLDS.some(t => url.hostname.endsWith(t))) { issues.push('Suspicious top-level domain: ' + url.hostname.split('.').pop()); score += 2; }
    if (url.hostname.split('.').length > 4) { issues.push('Too many subdomains (look-alike structure)'); score += 2; }
    if (url.hostname.includes('-') && BAIT_WORDS.some(w => url.hostname.includes(w))) { issues.push('Domain contains brand/bait keywords with hyphens'); score += 2; }
    if (BAIT_WORDS.some(w => url.pathname.toLowerCase().includes(w))) { issues.push('Credential-bait path: ' + url.pathname); score += 1; }
    if (url.port && url.port !== '80' && url.port !== '443') { issues.push('Non-standard port: ' + url.port); score += 1; }
    if (url.username || url.password) { issues.push('Embedded credentials in URL'); score += 3; }
    if (raw.length > 120) { issues.push('Very long URL (obfuscation)'); score += 1; }
    if (/@/.test(raw.split('://')[1] || '')) { issues.push('@ trick in URL authority'); score += 2; }

    const level = score >= 4 ? 'danger' : score >= 2 ? 'warn' : 'safe';
    return {
      level, score, issues: issues.length ? issues : ['No red flags found'],
      verdict: level === 'danger' ? 'HIGH RISK — likely phishing / malicious link'
             : level === 'warn'   ? 'SUSPICIOUS — proceed with caution'
             : 'SAFE — looks like a normal link'
    };
  }

  /* ---- Scam / KYC checker ---- */
  function scanScam(text) {
    const t = text.trim();
    if (/^\s*140\s*$/.test(t)) {
      return {
        level: 'warn', score: 1,
        issues: ['140 is a promotional / telemarketing caller ID — not fraud, but treat offers with caution'],
        verdict: 'PROMOTIONAL CALLER — not fraud'
      };
    }
    const rules = [
      { re: /\b(kyc|know\s+your\s+customer)\b/i, w: 3, label: 'KYC mention — banks never ask via SMS/email' },
      { re: /\b(share|send|provide|enter)\b[\s\S]{0,25}\b(otp|one[-\s]?time\s+password|pin|password|cvv|aadhaar|pan)\b/i, w: 4, label: 'Asks to share OTP / PIN / credentials' },
      { re: /\b(blocked|block|suspend|deactivated|expire|expired|closed)\b[\s\S]{0,40}\b(24\s*hours?|immediately|today|now|soon)\b/i, w: 3, label: 'Urgency / account-block threat' },
      { re: /\b(click\s+here|click\s+the\s+link|click\s+below|tap\s+here)\b/i, w: 2, label: 'Pushes a link click' },
      { re: /\b(prize|lottery|winner|won|congratulations|reward|refund|cashback)\b/i, w: 2, label: 'Prize / refund bait' },
      { re: /\b(urgent|immediately|act\s+now|last\s+chance|final\s+notice)\b/i, w: 2, label: 'Urgency language' },
      { re: /\b(verify|update|confirm|reactivate)\b[\s\S]{0,25}\b(account|details|information|identity)\b/i, w: 2, label: 'Account-verification bait' },
      { re: /\b(http:\/\/|bit\.ly|tinyurl|\.xyz|\.top)\b/i, w: 2, label: 'Suspicious link inside message' },
      { re: /\b(bank|upi|wallet|credit\s+card|debit\s+card)\b/i, w: 1, label: 'Financial account reference' }
    ];
    const issues = [];
    let score = 0;
    for (const r of rules) { if (r.re.test(t)) { issues.push(r.label); score += r.w; } }
    const level = score >= 5 ? 'danger' : score >= 2 ? 'warn' : 'safe';
    return {
      level, score,
      issues: issues.length ? issues : ['No scam pattern found'],
      verdict: level === 'danger' ? 'HIGH RISK — likely scam / fake KYC'
             : level === 'warn'   ? 'SUSPICIOUS — verify with the official app'
             : 'SAFE — no scam pattern found'
    };
  }

  /* ---- Data masker (browser-only, never sent to server) ---- */
  function maskText(text, opts) {
    let out = text;
    let count = 0;
    const rep = (m) => { count++; return '*'.repeat(Math.max(4, m.length)); };

    if (opts.email) {
      out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, rep);
    }
    if (opts.phone) {
      // Indian + international phone formats (spaces, dashes, +country code)
      out = out.replace(/\+?\d[\d\s-]{8,}\d/g, (m) => {
        const digits = m.replace(/\D/g, '');
        if (digits.length < 10 || digits.length > 15) return m;
        return rep(m);
      });
    }
    if (opts.password) {
      out = out.replace(/\b(password|passwd|pwd|pass)\s*[:=]\s*\S+/gi, (m) => {
        const idx = m.indexOf(':') >= 0 ? m.indexOf(':') : m.indexOf('=');
        return m.slice(0, idx + 1) + ' ' + rep(m.slice(idx + 1).trim());
      });
      out = out.replace(/\b(api[_\s-]?key|secret|token)\s*[:=]\s*\S+/gi, (m) => {
        const idx = m.indexOf(':') >= 0 ? m.indexOf(':') : m.indexOf('=');
        return m.slice(0, idx + 1) + ' ' + rep(m.slice(idx + 1).trim());
      });
    }
    return { text: out, count };
  }

  /* ============================================================
     SCREEN FLOW
     ============================================================ */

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
      // Try demo fallback when backend is absent (network error, 5xx, or static 404)
      if (res.status === 0 || res.status >= 500 || res.status === 404) {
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
      if (res.status === 0 || res.status >= 500 || res.status === 404) res = demoFallback('/api/otp/verify', { body: { identifier: state.target, code } });
    } catch (_) {
      state.demoMode = true;
      res = Demo.verifyOtp(code);
    }

    if (res.ok && res.data.ok) {
      clearInterval(state.otpTimer);
      state.user = res.data.user || { identifier: state.target };
      state.pin = null;
      state.pinAttempts = 3;
      $('#pinAttempts').textContent = state.pinAttempts;
      $('#welcomeName').textContent = 'Welcome, ' + state.target + '!';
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
      $('#pinEntry').value = '';
      $('#pinEntry').focus();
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
      if (res.status === 0 || res.status >= 500 || res.status === 404) res = demoFallback('/api/pin/set', { body: { pin } });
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
      if (res.status === 0 || res.status >= 500 || res.status === 404) res = demoFallback('/api/pin/verify', { body: { pin } });
    } catch (_) {
      state.demoMode = true;
      res = Demo.verifyPin(pin);
    }

    if (res.ok && res.data.ok) {
      state.pinAttempts = 3;
      $('#pinAttempts').textContent = state.pinAttempts;
      await addLog('PIN', 'PIN unlock success');
      enterDashboard();
      return;
    }

    state.pinAttempts = Math.max(0, state.pinAttempts - 1);
    $('#pinAttempts').textContent = state.pinAttempts;
    toast(res.data.error || 'Wrong PIN');
    $('#pinEntry').value = '';

    if (state.pinAttempts <= 0) {
      await captureIntruder('2 wrong PIN attempts');
      toast('Too many wrong PINs — intruder photo captured');
      setTimeout(() => {
        state.pinAttempts = 3;
        $('#pinAttempts').textContent = state.pinAttempts;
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
    $('#pinEntry').value = '';
    $('#pinEntry').focus();
    state.pinAttempts = 3;
    $('#pinAttempts').textContent = state.pinAttempts;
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

  /* ============================================================
     SCANNERS — UI WIRING
     ============================================================ */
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
    if (chip.dataset.url)    { $('#urlInput').value = chip.dataset.url; $('#urlInput').focus(); }
    if (chip.dataset.scam)   { $('#scamInput').value = chip.dataset.scam; $('#scamInput').focus(); }
  }));

  /* ---- URL scanner ---- */
  on('#scanUrlBtn', 'click', async () => {
    const raw = $('#urlInput').value.trim();
    if (!raw) { toast('Enter a URL'); return; }

    const res = scanUrl(raw);
    renderResult($('#urlResult'), res);
    await addLog('URL SCAN', res.level.toUpperCase() + ' · ' + raw.slice(0, 120));

    if (res.level === 'danger') {
      showAlert('Suspicious link detected', res.issues[0] || 'High-risk URL');
    }
  });

  /* ---- Scam scanner ---- */
  on('#scanScamBtn', 'click', async () => {
    const text = $('#scamInput').value.trim();
    if (!text) { toast('Paste a message or enter a caller ID'); return; }

    const res = scanScam(text);
    renderResult($('#scamResult'), res);
    await addLog('SCAM SCAN', res.level.toUpperCase() + ' · ' + text.slice(0, 80));

    if (res.level === 'danger') {
      showAlert('Scam / fake KYC detected', res.issues[0] || 'High-risk message');
    }
  });

  /* ---- Data masker ---- */
  on('#maskBtn', 'click', async () => {
    const text = $('#maskInput').value;
    if (!text.trim()) { toast('Paste text to mask'); return; }

    const opts = {
      email: $('#maskEmail').checked,
      phone: $('#maskPhone').checked,
      password: $('#maskPassword').checked
    };
    if (!opts.email && !opts.phone && !opts.password) { toast('Choose at least one data type'); return; }

    const res = maskText(text, opts);
    const box = $('#maskResult');
    box.classList.remove('hidden', 'safe', 'warn', 'danger');
    box.classList.add('safe');
    box.innerHTML =
      '<h3>Masked (' + res.count + ' item' + (res.count === 1 ? '' : 's') + ' hidden)</h3>' +
      '<pre style="white-space:pre-wrap;word-break:break-word;margin:8px 0 0;font-family:inherit">' +
      esc(res.text) + '</pre>';
    $('#maskCopy').classList.remove('hidden');
    $('#maskSave').classList.remove('hidden');
    $('#maskCopy').dataset.text = res.text;
    $('#maskSave').dataset.count = res.count;
    // NOTE: masked text is never sent to the server.
  });

  on('#maskCopy', 'click', async () => {
    const text = $('#maskCopy').dataset.text || '';
    try {
      await navigator.clipboard.writeText(text);
      toast('Masked text copied');
    } catch (_) {
      toast('Copy failed — select the text manually');
    }
  });

  on('#maskSave', 'click', async () => {
    const n = $('#maskSave').dataset.count || 0;
    await addLog('DATA MASK', n + ' item(s) masked locally — text not uploaded');
    toast('Saved to audit log');
  });

  /* ============================================================
     CAMERA + INTRUDER CAPTURE
     ============================================================ */
  on('#cameraAsk', 'click', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Camera not supported in this browser');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      state.cameraStream = stream;
      state.cameraGranted = true;
      $('#cameraState').textContent = 'Camera permission: granted — ready for intruder capture';
      toast('Camera enabled');
    } catch (err) {
      state.cameraGranted = false;
      $('#cameraState').textContent = 'Camera permission: denied';
      toast('Camera permission denied');
    }
  });

  async function captureIntruder(reason) {
    if (!state.cameraGranted || !state.cameraStream) {
      await addLog('INTRUDER', 'Wrong attempts (' + reason + ') — camera not granted, no photo');
      return;
    }
    try {
      const video = document.createElement('video');
      video.srcObject = state.cameraStream;
      video.muted = true;
      await video.play();
      await new Promise(r => setTimeout(r, 400));

      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      video.pause();

      const alert = { id: Date.now(), reason, at: new Date().toISOString(), photo: dataUrl };
      state.alerts.unshift(alert);
      try {
        const raw = localStorage.getItem('shieldproof_alerts') || '[]';
        const arr = JSON.parse(raw);
        arr.unshift(alert);
        localStorage.setItem('shieldproof_alerts', JSON.stringify(arr.slice(0, 20)));
      } catch (_) {}

      renderGallery();
      await addLog('INTRUDER', 'Photo captured — ' + reason);
    } catch (err) {
      await addLog('INTRUDER', 'Photo capture failed — ' + reason);
    }
  }

  function renderGallery() {
    const grid = $('#galleryGrid');
    if (!grid) return;
    let alerts = state.alerts;
    try {
      const raw = localStorage.getItem('shieldproof_alerts');
      if (raw) alerts = JSON.parse(raw);
    } catch (_) {}

    if (!alerts.length) {
      grid.innerHTML = '<p class="empty">No intruder photos yet. Enter a wrong PIN twice to test.</p>';
      return;
    }
    grid.innerHTML = alerts.map(a =>
      '<div class="shot">' +
        '<img src="' + a.photo + '" alt="Intruder capture">' +
        '<div class="meta">' + esc(a.reason) + '<br>' + esc(fmtTime(a.at)) + '</div>' +
      '</div>'
    ).join('');
  }

  /* ============================================================
     AUDIT LOGS
     ============================================================ */
  async function addLog(type, detail) {
    let res;
    try {
      res = await API.call('/api/logs', { method: 'POST', body: { type, detail } });
      if (res.status === 0 || res.status >= 500 || res.status === 404) res = demoFallback('/api/logs', { method: 'POST', body: { type, detail } });
    } catch (_) {
      res = Demo.addLog(type, detail);
    }
    return res;
  }

  async function loadLogs() {
    let logs = [];
    try {
      const res = await API.call('/api/logs');
      if (res.ok && res.data && Array.isArray(res.data.logs)) logs = res.data.logs;
      else if (res.status === 404) logs = demoFallback('/api/logs').data.logs;
      else logs = Demo.getLogs().data.logs;
    } catch (_) {
      logs = Demo.getLogs().data.logs;
    }
    state.logs = logs;
    renderLogs();
  }

  function renderLogs() {
    const list = $('#logList');
    if (!list) return;
    if (!state.logs.length) {
      list.innerHTML = '<p class="empty">No audit events yet. Run a scan to create one.</p>';
      return;
    }
    list.innerHTML = state.logs.map(l =>
      '<div class="log-item">' +
        '<div class="log-top"><span class="log-type">' + esc(l.type) + '</span>' +
        '<span class="log-time">' + esc(fmtTime(l.created_at)) + '</span></div>' +
        '<div class="log-detail">' + esc(l.detail) + '</div>' +
      '</div>'
    ).join('');
  }

  on('#refreshLogs', 'click', async () => { await loadLogs(); toast('Logs refreshed'); });

  on('#exportLogs', 'click', () => {
    const lines = [
      'SHIELD PROOF — AUDIT REPORT',
      'Generated: ' + now().toLocaleString(),
      'User: ' + (state.target || 'unknown'),
      'Total events: ' + state.logs.length,
      '='.repeat(50),
      ''
    ];
    state.logs.forEach((l, i) => {
      lines.push((i + 1) + '. [' + fmtTime(l.created_at) + '] ' + l.type);
      lines.push('   ' + l.detail);
      lines.push('');
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'shield_proof_audit_' + new Date().toISOString().slice(0, 10) + '.txt';
    a.click();
    URL.revokeObjectURL(url);
    toast('Audit report exported');
  });

  /* ============================================================
     VOICE — speak + commands
     ============================================================ */
  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-IN';
      u.rate = 1;
      u.pitch = 1;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;

  on('#voiceStart', 'click', () => {
    if (!SpeechRec) {
      $('#voiceStatus').textContent = 'Status: not supported in this browser (Chrome/Edge only)';
      return;
    }
    rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.continuous = false;

    rec.onstart = () => { $('#voiceStatus').textContent = 'Status: listening...'; };
    rec.onerror = (e) => { $('#voiceStatus').textContent = 'Status: error — ' + e.error; };
    rec.onend = () => {
      if ($('#voiceStatus').textContent === 'Status: listening...') {
        $('#voiceStatus').textContent = 'Status: idle';
      }
    };
    rec.onresult = (e) => {
      const heard = e.results[0][0].transcript.toLowerCase();
      $('#voiceHeard').classList.remove('hidden');
      $('#voiceHeard').textContent = 'Heard: "' + heard + '"';
      handleVoiceCommand(heard);
    };
    rec.start();
  });

  on('#voiceStop', 'click', () => {
    if (rec) { try { rec.stop(); } catch (_) {} }
    $('#voiceStatus').textContent = 'Status: stopped';
  });

  function handleVoiceCommand(heard) {
    if (heard.includes('prompt') || heard.includes('scanner')) {
      activateTab('scanner'); toast('Opened Prompt Scanner');
    } else if (heard.includes('link') || heard.includes('url')) {
      activateTab('links'); toast('Opened Link Scanner');
    } else if (heard.includes('scam') || heard.includes('email')) {
      activateTab('scam'); toast('Opened Scam Checker');
    } else if (heard.includes('mask')) {
      activateTab('masker'); toast('Opened Data Masker');
    } else if (heard.includes('gallery') || heard.includes('intruder')) {
      activateTab('gallery'); toast('Opened Alert Gallery');
    } else if (heard.includes('log') || heard.includes('report')) {
      activateTab('logs'); toast('Opened Audit Logs');
    } else if (heard.includes('lock')) {
      $('#lockBtn').click(); toast('Dashboard locked');
    } else if (heard.includes('read alert')) {
      speak($('#alertTitle').textContent + '. ' + $('#alertDetail').textContent);
    } else {
      toast('Command not recognised: ' + heard);
    }
  }

  function activateTab(name) {
    const tab = $('.tab[data-tab="' + name + '"]');
    if (tab) tab.click();
  }

  /* ============================================================
     BOOT
     ============================================================ */
  (function init() {
    Demo.load();
    // Detect backend availability on load
    fetch('/api/health').then(r => r.json()).then(() => { state.demoMode = false; })
      .catch(() => { state.demoMode = true; });
    renderGallery();
  })();
})();
