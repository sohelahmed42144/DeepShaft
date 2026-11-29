/* =====================================================================
   DeepShaft — Frontend FB Shim  (replaces Firebase Realtime Database SDK)
   ---------------------------------------------------------------------
   This file provides a drop-in `window.FB` object that mimics the
   Firebase Realtime Database client SDK interface used by index.html,
   but routes every read/write through the Cloudflare Worker backend.

   The worker authenticates with the Firebase service account (kept in
   Cloudflare env vars, NEVER exposed to the browser) and validates every
   request using the Telegram WebApp initData (HMAC-SHA256 with the bot
   token, which also lives only in Cloudflare env vars).

   Result: the browser never sees the bot token, the service account key,
   the database URL, or any Firebase secret. Firebase RTDB rules are set to
   deny ALL direct client access — only the worker can read/write data.

   Supported methods (same signatures the app already calls):
     FB.db                                  → dummy handle (kept for compat)
     FB.ref(db, path)                       → returns the path string
     FB.set(refOrPath, value)               → PUT  (write/replace)
     FB.get(refOrPath)                      → GET  (returns {exists,val})
     FB.update(refOrPath, obj)              → PATCH
     FB.remove(refOrPath)                   → DELETE
     FB.onValue(refOrPath, callback)        → polling listener (2 s)
     FB.serverTimestamp()                   → Date.now()
     FB.onDisconnect(...)                   → no-op stub (worker handles cleanup)
     FB.ready                               → true once initData is captured
   ===================================================================== */
(function () {
  'use strict';

  // ── Telegram initData (captured once, sent with every request as a header)
  let TG_INIT_DATA = '';
  try {
    if (window.Telegram && window.Telegram.WebApp) {
      TG_INIT_DATA = window.Telegram.WebApp.initData || '';
    }
  } catch (e) {}

  // ── Generic fetch helpers
  async function apiGet(path) {
    const r = await fetch(path, {
      headers: { 'X-Telegram-Data': TG_INIT_DATA },
    });
    if (!r.ok) throw new Error('API ' + path + ' failed: ' + r.status);
    return r.json();
  }
  async function apiPost(path, body) {
    const r = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Data': TG_INIT_DATA,
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error('API ' + path + ' failed: ' + r.status);
    return r.json();
  }

  // ── ref() just returns the path string (worker expects a string path)
  function ref(db, path) {
    // The app sometimes calls ref(db, 'users/' + id + '/state')
    // and sometimes ref(db, path). Both work — we just want the path string.
    return typeof path === 'string' ? path : String(path || '');
  }

  // ── set / get / update / remove
  async function set(r, value) {
    const p = typeof r === 'string' ? r : (r && r.path);
    return apiPost('/api/db/set', { path: p, value });
  }
  async function get(r) {
    const p = typeof r === 'string' ? r : (r && r.path);
    const data = await apiGet('/api/db/get?path=' + encodeURIComponent(p));
    return {
      exists: () => !!data.exists,
      val: () => (data.exists ? data.value : null),
    };
  }
  async function update(r, obj) {
    const p = typeof r === 'string' ? r : (r && r.path);
    return apiPost('/api/db/update', { path: p, obj });
  }
  async function remove(r) {
    const p = typeof r === 'string' ? r : (r && r.path);
    return apiPost('/api/db/remove', { path: p });
  }

  // ── onValue — polling-based real-time listener
  //    The shim collects all active listeners and polls them in a single
  //    batch request every 2 seconds. Callbacks fire only when a value
  //    actually changes (stringified comparison), matching Firebase semantics.
  const listeners = new Map();   // path → callback
  const lastValues = new Map();  // path → last JSON.stringify(value)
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
      const data = await apiPost('/api/db/listen', { paths });
      for (const p of paths) {
        const cur = data.results ? data.results[p] : undefined;
        const curStr = JSON.stringify(cur);
        if (curStr !== lastValues.get(p)) {
          lastValues.set(p, curStr);
          const cb = listeners.get(p);
          if (cb) {
            try { cb(snapshotWrap(cur)); } catch (e) { /* keep loop alive */ }
          }
        }
      }
    } catch (e) {
      /* network blip — try again next tick */
    }
  }

  function onValue(r, cb) {
    const p = typeof r === 'string' ? r : (r && r.path);
    if (!p) return;
    listeners.set(p, cb);
    // immediate first fetch
    apiGet('/api/db/get?path=' + encodeURIComponent(p)).then(data => {
      lastValues.set(p, JSON.stringify(data.exists ? data.value : null));
      try { cb(snapshotWrap(data.exists ? data.value : null)); } catch (e) {}
    }).catch(() => {});
    // start the batch poller
    if (!pollTimer) pollTimer = setInterval(pollAll, 2000);
  }

  // ── serverTimestamp + onDisconnect stubs
  function serverTimestamp() { return Date.now(); }
  function onDisconnect() {
    // In the original SDK onDisconnect(db, path) set up a disconnect cleanup.
    // The worker handles online/offline tracking via lastSeen timestamps, so
    // this is a safe no-op. We return an object with .set/.remove stubs so
    // any chained call doesn't throw.
    return {
      set: async () => {},
      remove: async () => {},
      update: async () => {},
      onDisconnect: async () => {},
    };
  }

  // ── Public window.FB object — same shape the app expects
  window.FB = {
    db: {},                 // dummy handle (ref() ignores it)
    ref,
    set,
    get,
    update,
    remove,
    onValue,
    serverTimestamp,
    onDisconnect,
    child: (parentRef, childPath) => {
      const p = typeof parentRef === 'string' ? parentRef : (parentRef && parentRef.path);
      return (p ? p.replace(/\/$/, '') + '/' : '') + String(childPath || '').replace(/^\//, '');
    },
    push: (r, value) => {
      // The control panel used push() for lists. For the user shim we just
      // generate an id and set() under that id. Not used by index.html but
      // kept for safety.
      const p = typeof r === 'string' ? r : (r && r.path);
      const id = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      return set(p ? p.replace(/\/$/, '') + '/' + id : id, value).then(() => ({ key: id }));
    },
    ready: true,
  };

  // ── Fire the ready event so the app's initFirebase() listener proceeds
  window.dispatchEvent(new Event('firebase-ready'));
})();
