/* =====================================================================
   DeepShaft — Control Panel Auth + Admin FB Shim
   ---------------------------------------------------------------------
   Replaces the Firebase Realtime Database client SDK in control.html.

   AUTH FLOW
   ─────────
   1. Admin clicks "Continue with Google".
   2. Firebase Auth (client SDK, Auth-only config — NO databaseURL, NO secrets)
      opens the Google popup and returns an ID token.
   3. We POST the ID token to /api/admin/verify. The worker verifies the
      token against Google's public JWKS and checks the email matches the
      ADMIN_EMAIL env var (mdsohelahmed0495@gmail.com).
   4. On success we store the ID token in sessionStorage and expose it as
      a bearer header for every subsequent admin API call.

   DATA ACCESS
   ───────────
   All reads/writes go through /api/admin/db (generic proxy). The worker
   authenticates with the Firebase service account (in env vars) and has
   full admin access to every path. The browser never sees the service
   account key, the bot token, or the database URL.

   REAL-TIME
   ─────────
   onValue uses polling (2 s batch read) — same UX as the user shim.
   ===================================================================== */
(function () {
  'use strict';

  // ── Firebase Auth config (Auth-only — these identifiers are PUBLIC and
  //    NOT secrets. The apiKey here is Firebase Auth's web API key, which is
  //    designed to be exposed in client code. Security comes from:
  //      (a) Firebase Auth rules (Google sign-in restricted to authorised domains)
  //      (b) The Worker verifying the resulting ID token against ADMIN_EMAIL.
  //    No databaseURL is present — we do NOT use the Realtime Database SDK.)
  const firebaseAuthConfig = {
    apiKey: 'AIzaSyA2Ku-RIMgs37TLFO_aU6K88EQmUXpRrWI',
    authDomain: 'deep-shaft.firebaseapp.com',
    projectId: 'deep-shaft',
    appId: '1:172565666879:web:8cca80ca07b2eef7846c8a',
  };

  // ── Token storage
  const TOKEN_KEY = 'cp_admin_token';
  function getToken() { return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || ''; }
  function setToken(t, remember) {
    if (remember) localStorage.setItem(TOKEN_KEY, t); else sessionStorage.setItem(TOKEN_KEY, t);
  }
  function clearToken() {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  }

  // ── Admin API helpers
  async function adminPost(path, body) {
    const token = getToken();
    if (!token) throw new Error('Not authenticated');
    const r = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
        'X-Admin-Token': token,
      },
      body: JSON.stringify(body),
    });
    if (r.status === 401) { clearToken(); throw new Error('Session expired — please sign in again'); }
    if (!r.ok) {
      let msg = 'API ' + path + ' failed: ' + r.status;
      try { const j = await r.json(); if (j.error) msg = j.error; } catch (e) {}
      throw new Error(msg);
    }
    return r.json();
  }
  async function adminGet(path) {
    const token = getToken();
    if (!token) throw new Error('Not authenticated');
    const r = await fetch(path, {
      headers: {
        'Authorization': 'Bearer ' + token,
        'X-Admin-Token': token,
      },
    });
    if (r.status === 401) { clearToken(); throw new Error('Session expired — please sign in again'); }
    if (!r.ok) throw new Error('API ' + path + ' failed: ' + r.status);
    return r.json();
  }

  // ── Generic admin DB proxy
  async function adminDb(action, path, valueOrObj) {
    const body = { action, path };
    if (action === 'set') body.value = valueOrObj;
    if (action === 'update') body.obj = valueOrObj;
    return adminPost('/api/admin/db', body);
  }

  // ── Polling listeners
  const listeners = new Map();
  const lastValues = new Map();
  let pollTimer = null;

  function snapshotWrap(value) {
    return {
      exists: () => value !== null && value !== undefined,
      val: () => value,
    };
  }
  async function pollAll() {
    const paths = [...listeners.keys()];
    if (!paths.length) return;
    try {
      // Batch read via admin/db get (sequential — small N)
      const results = {};
      for (const p of paths) {
        try {
          const d = await adminDb('get', p);
          results[p] = d.exists ? d.value : null;
        } catch (e) { results[p] = undefined; }
      }
      for (const p of paths) {
        const curStr = JSON.stringify(results[p]);
        if (curStr !== lastValues.get(p)) {
          lastValues.set(p, curStr);
          const cb = listeners.get(p);
          if (cb) { try { cb(snapshotWrap(results[p])); } catch (e) {} }
        }
      }
    } catch (e) {}
  }
  function onValue(r, cb) {
    const p = typeof r === 'string' ? r : (r && r.path);
    if (!p) return;
    listeners.set(p, cb);
    adminDb('get', p).then(d => {
      const v = d.exists ? d.value : null;
      lastValues.set(p, JSON.stringify(v));
      try { cb(snapshotWrap(v)); } catch (e) {}
    }).catch(() => {});
    if (!pollTimer) pollTimer = setInterval(pollAll, 2000);
  }

  // ── Public window.FB object (admin version — full access via worker)
  function ref(db, path) { return typeof path === 'string' ? path : String(path || ''); }

  window.FB = {
    db: {},
    ref,
    set: (r, value) => adminDb('set', typeof r === 'string' ? r : (r && r.path), value).then(() => true),
    get: (r) => adminDb('get', typeof r === 'string' ? r : (r && r.path)).then(d => ({
      exists: () => !!d.exists,
      val: () => (d.exists ? d.value : null),
    })),
    update: (r, obj) => adminDb('update', typeof r === 'string' ? r : (r && r.path), obj).then(() => true),
    remove: (r) => adminDb('remove', typeof r === 'string' ? r : (r && r.path)).then(() => true),
    onValue,
    child: (parentRef, childPath) => {
      const p = typeof parentRef === 'string' ? parentRef : (parentRef && parentRef.path);
      return (p ? p.replace(/\/$/, '') + '/' : '') + String(childPath || '').replace(/^\//, '');
    },
    push: (r, value) => {
      const p = typeof r === 'string' ? r : (r && r.path);
      const id = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      return adminDb('set', p ? p.replace(/\/$/, '') + '/' + id : id, value).then(() => ({ key: id }));
    },
    serverTimestamp: () => Date.now(),
    ready: true,
  };

  // ── Admin API surface (used by control.html's async helpers)
  window.ADMIN_API = {
    fetchAllUsers: () => adminGet('/api/admin/users').then(d => d.users || {}),
    fetchBannedUsers: () => adminGet('/api/admin/banned').then(d => d.banned || {}),
    fetchDevices: () => adminGet('/api/admin/devices').then(d => d.devices || {}),
    fetchReferrals: () => adminGet('/api/admin/referrals').then(d => d.referrals || {}),
    fetchOnlineUsers: () => adminGet('/api/admin/onlineUsers').then(d => d.onlineUsers || {}),
    botPush: (chat, message) => adminPost('/api/admin/botPush', { chat, message }),
    verify: () => adminPost('/api/admin/verify', {}),
    getToken: getToken,
    clearToken: clearToken,
    isAuthenticated: () => !!getToken(),
  };

  // ── Expose auth config + login functions
  window.CONTROL_AUTH = {
    config: firebaseAuthConfig,
    googleProvider: null,  // set after SDK loads
    initAuth: () => {
      return new Promise((resolve, reject) => {
        // Load Firebase Auth SDK dynamically (Auth only — no RTDB)
        import('https://www.gstatic.com/firebasejs/13.3.0/firebase-app.js')
          .then(appMod => import('https://www.gstatic.com/firebasejs/13.3.0/firebase-auth.js'))
          .then(authMod => {
            const app = appMod.initializeApp(firebaseAuthConfig, 'control-panel');
            const auth = authMod.getAuth(app);
            window.CONTROL_AUTH._auth = auth;
            window.CONTROL_AUTH._authMod = authMod;
            window.CONTROL_AUTH.googleProvider = new authMod.GoogleAuthProvider();
            resolve(auth);
          })
          .catch(reject);
      });
    },
    signInWithGoogle: async (remember) => {
      const auth = window.CONTROL_AUTH._auth;
      const authMod = window.CONTROL_AUTH._authMod;
      if (!auth || !authMod) throw new Error('Auth not initialised');
      const provider = window.CONTROL_AUTH.googleProvider;
      // popup
      const cred = await authMod.signInWithPopup(auth, provider);
      const idToken = await cred.user.getIdToken();
      // verify with worker
      setToken(idToken, remember);
      const r = await fetch('/api/admin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': idToken },
        body: '{}',
      });
      if (!r.ok) {
        clearToken();
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || 'Verification failed');
      }
      const data = await r.json();
      return data; // { ok, email, name, picture }
    },
    signOut: () => {
      clearToken();
      try { if (window.CONTROL_AUTH._auth) window.CONTROL_AUTH._authMod.signOut(window.CONTROL_AUTH._auth); } catch (e) {}
    },
  };

  // ── Fire ready event (the control.html script listens for 'fb-init')
  window.dispatchEvent(new Event('fb-init'));
})();
