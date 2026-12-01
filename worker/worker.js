/* =============================================================================
   DeepShaft - Cloudflare Worker (secure backend)  —  v8  (shared app config + real broadcast)
   =============================================================================
   WHAT WAS WRONG (v1 - v3)
   -----------------------------------------------------------------------------
   The old code verified the Google sign-in token ONLY by calling Google's
   `oauth2.googleapis.com/tokeninfo` endpoint. That endpoint answers HTTP 400
   for anything it does not accept, and the old code then returned `admin:false`
   with no explanation - so the control panel said "not an authorized admin"
   even for the correct account. v3 tried to "fix" this by accepting extra `aud`
   values, but (a) v3 was never actually deployed and (b) the real weak point
   was the single, silent tokeninfo call.

   WHAT v4 DID
   -----------------------------------------------------------------------------
   1. Verifies the Firebase ID token LOCALLY: RS256 signature checked against
      Google's public keys (JWK), exactly like the official Firebase Admin SDK.
      tokeninfo is kept only as a fallback for the rare case the key fetch fails.
   2. Every env value is cleaned before use: surrounding quotes ("..."), spaces,
      tabs and line breaks are stripped; the admin e-mail is compared without
      case sensitivity. ADMIN_EMAIL may hold several addresses (comma separated).
   3. `/api/auth/check` returns a `reason` field (OK / ADMIN_EMAIL_MISMATCH /
      AUD_MISMATCH / TOKEN_EXPIRED / TOKEN_VERIFY_FAILED / ...) so a failure is
      explained instead of silent. control.html ignores the extra field.
   4. `/api/health` returns `"version":"v8"`. Open it after deploying to be
      sure the new code is really live.
   5. Debug endpoints never print secret values any more.
   6. Non-/api/ paths are handed to the static-assets binding when it exists.

   WHAT v5 CHANGED
   -----------------------------------------------------------------------------
   v4 checked the token's issuer against the OLD documented form
   `https://securetoken.googleapis.com/<PROJECT_ID>`. Firebase now issues ID
   tokens with `https://securetoken.google.com/<PROJECT_ID>` (the official
   firebase-admin-node SDK accepts only that form), so v4 rejected every real
   token with ISS_MISMATCH. v5 accepts both hosts; the project part must still
   equal the token's `aud` (or this project's id), so a token from another
   project is still rejected.

   WHAT v6 CHANGES (panel empty / app "resets" diagnosis)
   -----------------------------------------------------------------------------
   The panel reads via /api/fb/batch and the mini-app via /api/fb/get - both
   SWALLOW database errors: batch returned {exists:false} with HTTP 200 and the
   app fell back to its default state, so a broken DB layer looked like "empty
   panel" / "data reset" with no clue why. v6:
   1. New admin-only `GET /api/debug-db`: probes the DB unauthenticated (rules
      state), mints the service-account OAuth token (reports Google's EXACT
      error when it fails), reads the key nodes (users/config/events/... with
      counts, no raw user data), and runs a write+read-back+delete test under
      `__diag/`. This pinpoints WHERE the DB layer breaks.
   2. /api/fb/get|set|update|remove now return the real error (HTTP 500 +
      {error:'fb_failed', detail}) instead of an opaque crash, and fb/batch
      puts the error into the per-path result instead of silently pretending
      the path is empty.
   3. debug-login page gains STEP 5 = /api/debug-db.

   WHAT v7 CHANGES (STEP 5 proved: "FB token exchange failed: Invalid JWT
   Signature" - the stored private key does NOT belong to FIREBASE_CLIENT_
   EMAIL's service account: old key deleted/rotated, or pasted from another
   JSON file). While that stays broken every /api/fb/* call fails -> empty
   panel + app "reset". v7:
   1. fbGet/fbSet/fbUpdate FALL BACK to unauthenticated REST calls when the
      token mint fails. That works ONLY while the RTDB security rules are
      open (true today); after the rules are locked it fails LOUDLY and the
      endpoints report the error instead of silently showing empty data.
   2. A 60s negative cache after a failed mint stops every call of a batch
      from re-attempting the failing token exchange; the mint error is kept
      and surfaced in fb error details and in /api/debug-db.
   3. /api/debug-db also reports the service-account e-mail and the fallback
      state, and always runs reads+writeTest through whatever auth path
      works, so the report shows exactly what the panel/app will see.
   THE REAL FIX: Firebase Console -> Project settings -> Service accounts ->
   Generate new private key, then set BOTH FIREBASE_CLIENT_EMAIL and
   FIREBASE_PRIVATE_KEY from that same JSON.

   WHAT v8 CHANGES (panel features were localStorage-only -> never reached the
   apps; the panel was built as a same-browser demo and its config layer was
   never wired to the database. Balance/ban worked because they use /api/fb/*
   on users/*, but maintenance/broadcast/announcement/tasks/economy were saved
   with LS.set('cp_config') + BroadcastChannel - same browser only):
   1. NEW GET /api/config - any authenticated caller (user initData or admin)
      gets the shared `config` node from the database. This is what every
      mini-app instance polls so panel settings apply to ALL users, not just
      the admin's browser. (users could not read `config` through /api/fb/*
      because canRead deliberately does not expose it.)
   2. /api/bot/sendMessage now also accepts { photo, ... } and switches to
      Telegram sendPhoto with caption, so broadcasts can carry an image.
   3. Paired frontend files: control_updated_v8.html (panel saves config to
      the DB and broadcast really sends Telegram messages) and
      index_updated_v8.html (app loads config from /api/config, polls it,
      and implements the maintenance overlay + announcement banner).

   This file is a single self-contained ES module: no imports, no build step.
   Deploy: paste the whole file into  Cloudflare Dashboard -> Workers & Pages ->
   deepshaft -> Edit Code -> worker.js -> "Save and Deploy".

   Authentication:
     - Mini-app users  : Telegram WebApp `initData` (HMAC-SHA256 with the bot
                         token, the official Telegram method).
     - Control panel   : Firebase Google Sign-In ID token (signature verified,
                         then the e-mail must match ADMIN_EMAIL).

   Endpoints (all under /api/*):
     GET  /api/health                          -> { ok, ts, version }
     GET  /api/auth/check        (Bearer)      -> { admin, email, reason }
     GET  /api/auth/debug-check  (Bearer)      -> full diagnostics (masked)
     GET  /api/debug-env                       -> which env vars are set (masked)
     GET  /api/debug-db          (Bearer)      -> admin-only: DB reachability,
                                                  OAuth mint test, node counts,
                                                  write test (exact errors),
                                                  service-account e-mail +
                                                  v7 fallback state
     GET  /api/config           (Bearer/X-TG) -> shared app config node for
                                                  the mini-apps (panel writes
                                                  it via /api/fb/set config)
     GET  /api/debug-login                     -> small HTML page that signs in
                                                  and prints the diagnostics
     GET  /api/fb/get?path=                    -> { exists, val }
     POST /api/fb/set        { path, value }
     POST /api/fb/update     { path, value }
     POST /api/fb/remove     { path }
     POST /api/fb/batch      { paths:[...] }   -> { results:{path:{exists,val}} }
     GET  /api/bot/chatMember?username=&user_id=   (user)
     POST /api/bot/sendMessage  { chat_id, text }  (admin)
     POST /api/referral/register { referrerTgId, deviceId }  (user)

   Env vars (set as secrets in the Cloudflare dashboard):
     BOT_API_KEY            Telegram bot token
     FIREBASE_PROJECT_ID    e.g. "deep-shaft"
     FIREBASE_CLIENT_EMAIL  service-account e-mail
     FIREBASE_PRIVATE_KEY   PEM private key (real newlines or literal \n)
     FIREBASE_DB_URL        https://<proj>-default-rtdb.<region>.firebasedatabase.app
     ADMIN_EMAIL            the Google account allowed into the panel
   ============================================================================= */

const VERSION = 'v8';
const DEFAULT_DB_URL = 'https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app';

/* Values a Firebase ID token for THIS project may carry in `aud`: the project
   id (from FIREBASE_PROJECT_ID) and the project's numeric id, which is the
   "1:<number>:web:..." part of the Firebase appId. */
const KNOWN_PROJECT_IDS = ['deep-shaft', '172565666879'];
const GOOGLE_JWK_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo?id_token=';
/* Accepted issuer prefixes for `iss`. Firebase moved from securetoken.googleapis.com
   to securetoken.google.com (the official firebase-admin-node SDK now accepts only
   the latter); both are accepted here, and the project part after the slash must
   match the token's `aud` / this project's id. */
const FIREBASE_ISSUERS = ['https://securetoken.google.com/', 'https://securetoken.googleapis.com/'];

/* ---------- small helpers ---------- */
function json(obj, extraHeaders, status){
  const h = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Cache-Control': 'no-store'
  };
  if (extraHeaders) Object.assign(h, extraHeaders);
  return new Response(JSON.stringify(obj), { status: status || 200, headers: h });
}
function strToBytes(s){ return new TextEncoder().encode(s); }
function bytesToHex(bytes){
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}
function b64urlFromBytes(bytes){
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK){
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64ToBytes(b64){
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
/* base64url (JWT parts) -> bytes */
function b64urlToBytes(s){
  let b = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return b64ToBytes(b);
}
function bearerToken(request){
  const ah = request.headers.get('Authorization') || '';
  return ah.slice(0, 7).toLowerCase() === 'bearer ' ? ah.slice(7).trim() : '';
}

/* ---------- env cleaning ----------
   Values copied from .dev.vars / .env style files often keep their surrounding
   double quotes, and dashboard inputs sometimes get a stray space or newline.
   None of those ever belong in a config value, so they are stripped here. */
function norm(v){
  let s = String(v == null ? '' : v);
  s = s.replace(/^\uFEFF/, '').replace(/[\u200B-\u200D\uFEFF]/g, '');
  let prev;
  do {
    prev = s;
    s = s.trim().replace(/^["']+/, '').replace(/["']+$/, '').trim();
  } while (s !== prev);
  return s;
}
function normEmail(v){ return norm(v).toLowerCase(); }
/* "mdsohelahmed0495@gmail.com" -> "mds….com"  (keeps leading/trailing quotes
   or spaces visible so a paste mistake can be spotted at a glance) */
function maskMiddle(s){
  s = String(s == null ? '' : s);
  if (!s) return '';
  if (s.length <= 8) return s.slice(0, 1) + '***';
  return s.slice(0, 3) + '…' + s.slice(-4);
}

/* ---------- config (cleaned once per request) ---------- */
const ENV_KEYS = ['BOT_API_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY', 'FIREBASE_DB_URL', 'ADMIN_EMAIL'];
function loadCfg(env){
  env = env || {};
  const cfg = { _raw: {} };
  for (const k of ENV_KEYS){
    cfg._raw[k] = env[k];
    cfg[k] = norm(env[k]);
  }
  cfg.projectIds = new Set([...KNOWN_PROJECT_IDS, cfg.FIREBASE_PROJECT_ID].filter(Boolean));
  cfg.adminEmails = new Set(cfg.ADMIN_EMAIL.split(/[,;\s]+/).map(normEmail).filter(Boolean));
  return cfg;
}
/* Describe one env var WITHOUT revealing its value (used by the debug endpoints). */
function describeEnv(cfg, name, reveal){
  const raw = cfg._raw[name];
  const s = raw == null ? '' : String(raw);
  const t = s.trim();
  const d = {
    set: s.length > 0,
    raw_len: s.length,
    clean_len: cfg[name].length,
    had_quotes: /^["']/.test(t) || /["']$/.test(t),
    had_outer_space: /^\s|\s$/.test(s)
  };
  if (reveal) d.value = cfg[name];
  else if (name === 'ADMIN_EMAIL') d.value_masked = maskMiddle(s);
  return d;
}

/* ---------- Firebase service-account OAuth2 access token (cached) ---------- */
let _fbToken = null, _fbTokenExp = 0, _fbTokenPromise = null;
let _fbMintFailUntil = 0;  /* v7: negative cache after a failed token exchange */
let _fbFallbackUsed = 0;   /* v7: when the unauthenticated fallback last fired */
let _fbMintLastError = null; /* v7: why the mint failed (surfaced in reports) */

async function getFbAccessToken(cfg){
  const now = Math.floor(Date.now() / 1000);
  if (_fbToken && _fbTokenExp > now + 60) return _fbToken;
  // A batch fires many parallel reads on a cold start; share ONE exchange
  // between them instead of asking Google for a token per path.
  if (!_fbTokenPromise){
    _fbTokenPromise = (async () => {
      const jwt = await mintServiceAccountJwt(cfg);
      const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + encodeURIComponent(jwt)
      });
      const data = await resp.json();
      if (!data.access_token) throw new Error('FB token exchange failed: ' + (data.error_description || data.error || JSON.stringify(data)));
      _fbToken = data.access_token;
      _fbTokenExp = now + (data.expires_in || 3600);
      return _fbToken;
    })().finally(() => { _fbTokenPromise = null; });
  }
  return _fbTokenPromise;
}

/* v7: query string for REST calls. On mint failure fall back to an
   UNAUTHENTICATED request - RTDB serves it only while the security rules
   are open (the project's state today). Once the rules are locked this
   fails loudly (401 -> fb endpoints report the error) and the real fix is
   a fresh service-account key. A failed mint is negatively cached for 60s
   so a batch does not retry the failing exchange on every call. */
async function fbAuthQuery(cfg){
  const nowMs = Date.now();
  if (_fbMintFailUntil > nowMs){ _fbFallbackUsed = nowMs; return ''; }
  try {
    const t = await getFbAccessToken(cfg);
    _fbMintFailUntil = 0; _fbMintLastError = null;
    return '?access_token=' + encodeURIComponent(t);
  } catch(e){
    _fbMintFailUntil = nowMs + 60000;
    _fbFallbackUsed = nowMs;
    _fbMintLastError = String((e && e.message) || e).slice(0, 200);
    return '';
  }
}

async function mintServiceAccountJwt(cfg){
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: cfg.FIREBASE_CLIENT_EMAIL,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };
  const header = { alg: 'RS256', typ: 'JWT' };
  const data = b64urlFromBytes(strToBytes(JSON.stringify(header))) + '.' + b64urlFromBytes(strToBytes(JSON.stringify(payload)));
  const key = await importRsaPrivateKey(cfg.FIREBASE_PRIVATE_KEY);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, strToBytes(data)));
  return data + '.' + b64urlFromBytes(sig);
}

async function importRsaPrivateKey(pem){
  // Accept both pasting formats:
  //   (a) the raw multi-line PEM with real newlines
  //   (b) the JSON-escaped form with literal backslash-n ("\n")
  // Surrounding quotes are already removed by norm().
  const cleaned = String(pem || '')
    .replace(/\\n/g, '\n')                       // (b) literal \n -> real newline
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');                         // strip all whitespace incl newlines
  if (!cleaned) throw new Error('FIREBASE_PRIVATE_KEY is empty - set the secret (wrangler secret put FIREBASE_PRIVATE_KEY or the dashboard)');
  const der = b64ToBytes(cleaned);
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

/* ---------- Firebase RTDB REST API (service account = bypasses rules) ---------- */
function dbUrl(cfg){ return (cfg.FIREBASE_DB_URL || DEFAULT_DB_URL).replace(/\/+$/, ''); }
function fbRestUrl(path, cfg){
  const clean = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
  return dbUrl(cfg) + '/' + clean + '.json';
}

async function fbGet(path, cfg){
  const r = await fetch(fbRestUrl(path, cfg) + await fbAuthQuery(cfg));
  if (!r.ok) throw new Error('FB GET failed ' + r.status + ' ' + (await r.text()).slice(0, 200) + (_fbMintLastError ? ' | auth: ' + _fbMintLastError : ''));
  return await r.json(); // null when path does not exist
}
async function fbSet(path, value, cfg){
  const method = (value === null || value === undefined) ? 'DELETE' : 'PUT';
  const r = await fetch(fbRestUrl(path, cfg) + await fbAuthQuery(cfg), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: (method === 'DELETE') ? undefined : JSON.stringify(value)
  });
  if (!r.ok) throw new Error('FB SET failed ' + r.status + ' ' + (await r.text()).slice(0, 200) + (_fbMintLastError ? ' | auth: ' + _fbMintLastError : ''));
  return value;
}
async function fbUpdate(path, obj, cfg){
  const r = await fetch(fbRestUrl(path, cfg) + await fbAuthQuery(cfg), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj || {})
  });
  if (!r.ok) throw new Error('FB UPDATE failed ' + r.status + ' ' + (await r.text()).slice(0, 200) + (_fbMintLastError ? ' | auth: ' + _fbMintLastError : ''));
  return obj;
}

/* v6: fb endpoints answer with the real error instead of crashing opaquely.
   The page code ignores unknown fields, so this is additive and safe. */
function fbFail(e){
  return json({ error: 'fb_failed', detail: String((e && e.message) || e).slice(0, 300) }, null, 500);
}

/* ---------- Telegram initData verification ---------- */
async function verifyTelegramInitData(initData, botToken){
  if (!initData || !botToken) return null;
  let params;
  try { params = new URLSearchParams(initData); } catch(e){ return null; }
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const entries = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => k + '=' + v).join('\n');
  // secret_key = HMAC_SHA256("WebAppData", bot_token)
  const secretBuf = await crypto.subtle.importKey('raw', strToBytes('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const secret = new Uint8Array(await crypto.subtle.sign('HMAC', secretBuf, strToBytes(botToken)));
  // hash = HMAC_SHA256(secret_key, data_check_string)
  const hmacKey = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const calc = bytesToHex(new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, strToBytes(dataCheckString))));
  if (calc.length !== hash.length || calc !== hash) return null;
  // reject stale initData (auth_date older than 1 day)
  const authDate = Number(params.get('auth_date') || 0);
  if (authDate && (Math.floor(Date.now() / 1000) - authDate) > 86400) return null;
  const userJson = params.get('user');
  if (!userJson) return null;
  let user;
  try { user = JSON.parse(userJson); } catch(e){ return null; }
  if (!user || !user.id) return null;
  return user;
}

/* ---------- Google public keys for Firebase ID tokens (JWK, cached) ---------- */
let _jwks = null, _jwksExp = 0;
async function getGoogleKeys(forceFresh){
  const now = Date.now();
  if (!forceFresh && _jwks && _jwksExp > now) return _jwks;
  const r = await fetch(GOOGLE_JWK_URL);
  if (!r.ok) throw new Error('key_fetch_failed_' + r.status);
  const data = await r.json();
  if (!data || !Array.isArray(data.keys) || !data.keys.length) throw new Error('key_fetch_bad_json');
  const m = /max-age=(\d+)/i.exec(r.headers.get('cache-control') || '');
  const ttlSec = m ? Math.max(60, Math.min(Number(m[1]), 86400)) : 3600;
  _jwks = data.keys;
  _jwksExp = now + ttlSec * 1000;
  return _jwks;
}
/* Verifies an RS256 JWT against Google's keys and returns its payload.
   Throws Error(<reason>) on any problem so the caller can tell a bad token
   apart from an infrastructure hiccup. */
async function verifyJwtLocally(idToken){
  const parts = String(idToken).split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error('malformed_token');
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch(e){ throw new Error('malformed_token'); }
  if (!header || header.alg !== 'RS256') throw new Error('bad_alg');
  if (typeof header.kid !== 'string' || !header.kid) throw new Error('no_kid');
  const sig = b64urlToBytes(parts[2]);
  const data = strToBytes(parts[0] + '.' + parts[1]);
  let keys = await getGoogleKeys(false);
  let jwk = keys.find(k => k.kid === header.kid);
  if (!jwk){
    // key may have rotated since we cached - refetch once before giving up
    keys = await getGoogleKeys(true);
    jwk = keys.find(k => k.kid === header.kid);
  }
  if (!jwk) throw new Error('kid_not_found');
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  let valid = false;
  try { valid = await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sig, data); }
  catch(e){ throw new Error('verify_error'); }
  if (!valid) throw new Error('bad_signature');
  return payload;
}
/* Legacy fallback: Google's tokeninfo endpoint (HTTP 400 on anything invalid). */
async function verifyViaTokeninfo(idToken){
  const r = await fetch(TOKENINFO_URL + encodeURIComponent(idToken));
  if (!r.ok) throw new Error('tokeninfo_http_' + r.status);
  const c = await r.json();
  if (!c || c.error || typeof c.aud !== 'string') throw new Error('tokeninfo_invalid');
  return c;
}
/* "https://securetoken.google.com/deep-shaft" -> "deep-shaft"; "" if the host is not an accepted issuer. */
function issuerProjectId(iss){
  if (typeof iss !== 'string') return '';
  for (const prefix of FIREBASE_ISSUERS){
    if (iss.startsWith(prefix)) return iss.slice(prefix.length);
  }
  return '';
}

/* ---------- Firebase Google ID-token verification (admin) ----------
   Returns { ok:true, email, uid, exp } or { ok:false, reason, ... }. */
const _adminCache = new Map(); // token -> { ok:true, email, uid, exp, sig }
function adminSig(cfg){ return cfg.FIREBASE_PROJECT_ID + '|' + cfg.ADMIN_EMAIL; }
function cacheAdmin(token, entry){
  _adminCache.set(token, entry);
  if (_adminCache.size > 200){
    const now = Math.floor(Date.now() / 1000);
    for (const [k, v] of _adminCache) if (!(v.exp > now)) _adminCache.delete(k);
  }
}
async function verifyFirebaseIdToken(idToken, cfg){
  if (!idToken) return { ok: false, reason: 'NO_TOKEN' };
  const now = Math.floor(Date.now() / 1000);
  const sig = adminSig(cfg);
  const cached = _adminCache.get(idToken);
  // only trust a cached "admin" verdict if the admin config is unchanged
  if (cached && cached.sig === sig && cached.exp > now + 30) return cached;
  if (!cfg.adminEmails.size) return { ok: false, reason: 'ADMIN_EMAIL_NOT_SET' };

  let claims = null, via = null;
  const detail = [];
  try {
    claims = await verifyJwtLocally(idToken);
    via = 'local';
  } catch(e){
    const msg = String(e && e.message || e);
    detail.push('local:' + msg);
    // tokeninfo cannot rescue a token whose signature is wrong; for anything
    // else (key fetch problem, unexpected error) give it a chance.
    if (msg !== 'bad_signature' && msg !== 'malformed_token'){
      try {
        claims = await verifyViaTokeninfo(idToken);
        via = 'tokeninfo';
      } catch(e2){
        detail.push('tokeninfo:' + String(e2 && e2.message || e2));
      }
    }
  }
  if (!claims) return { ok: false, reason: 'TOKEN_VERIFY_FAILED', via: null, detail: detail.join(' | ') };

  const aud = typeof claims.aud === 'string' ? claims.aud : '';
  const issuerId = issuerProjectId(claims.iss);
  const checks = {
    aud_ok: cfg.projectIds.has(aud),
    iss_ok: issuerId !== '' && (issuerId === aud || cfg.projectIds.has(issuerId)),
    exp_ok: Number(claims.exp) > now,
    sub_ok: typeof claims.sub === 'string' && claims.sub.length > 0 && claims.sub.length <= 128,
    email_verified_ok: claims.email_verified === true || claims.email_verified === 'true',
    email_ok: cfg.adminEmails.has(normEmail(claims.email))
  };
  let reason = null;
  if (!checks.aud_ok) reason = 'AUD_MISMATCH';
  else if (!checks.iss_ok) reason = 'ISS_MISMATCH';
  else if (!checks.exp_ok) reason = 'TOKEN_EXPIRED';
  else if (!checks.sub_ok) reason = 'BAD_SUBJECT';
  else if (!checks.email_verified_ok) reason = 'EMAIL_NOT_VERIFIED';
  else if (!checks.email_ok) reason = 'ADMIN_EMAIL_MISMATCH';
  const token = { aud, iss: typeof claims.iss === 'string' ? claims.iss : null, email: typeof claims.email === 'string' ? claims.email : null, exp: Number(claims.exp) };
  if (reason) return { ok: false, reason, via, checks, token };

  const result = { ok: true, reason: 'OK', via, checks, token, email: claims.email, uid: claims.sub, exp: Number(claims.exp), sig };
  cacheAdmin(idToken, result);
  return result;
}

/* ---------- request authentication ---------- */
async function authenticate(request, cfg){
  const token = bearerToken(request);
  if (token){
    const admin = await verifyFirebaseIdToken(token, cfg);
    if (admin.ok) return { type: 'admin', email: admin.email, uid: admin.uid, scope: '*' };
    return null;
  }
  const initData = request.headers.get('X-TG-Init-Data') || '';
  if (initData){
    const user = await verifyTelegramInitData(initData, cfg.BOT_API_KEY);
    if (user && user.id) return { type: 'user', tgId: user.id, fbId: 'tg_' + user.id, user };
    return null;
  }
  return null;
}

/* ---------- path scoping (mini-app user can only touch own data) ---------- */
function canRead(auth, path){
  if (!auth) return false;
  if (auth.type === 'admin') return true;
  if (auth.type !== 'user') return false;
  const p = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!p) return false;
  const parts = p.split('/');
  const me = 'tg_' + auth.tgId;
  if (parts[0] === 'users' && parts[1] === me) return true;
  if (parts[0] === 'users' && parts[2] === 'profile') return true;
  if (parts[0] === 'users' && parts[2] === 'invitedCount') return true;
  if (parts[0] === 'devices') return true;
  if (parts[0] === 'referrals' && parts[1] === me) return true;
  if (parts[0] === 'referralCodes') return true;
  if (parts[0] === 'bannedUsers' && parts[1] === me) return true;
  if (parts[0] === 'onlineUsers' && parts[1] === me) return true;
  return false;
}
function canWrite(auth, path){
  if (!auth) return false;
  if (auth.type === 'admin') return true;
  if (auth.type !== 'user') return false;
  const p = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!p) return false;
  const parts = p.split('/');
  const me = 'tg_' + auth.tgId;
  const myTg = String(auth.tgId);
  if (parts[0] === 'users' && parts[1] === me) return true;
  if (parts[0] === 'devices') return true;
  if (parts[0] === 'referralCodes' && parts[1] === myTg) return true;
  if (parts[0] === 'referrals' && parts[2] === myTg && parts.length === 3) return true;
  if (parts[0] === 'bannedUsers' && parts[1] === me) return true;
  if (parts[0] === 'onlineUsers' && parts[1] === me) return true;
  return false;
}

/* ---------- diagnostic HTML page: /api/debug-login ---------- */
function debugLoginPage(){
  return `<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeepShaft Login Diagnostic</title><style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:760px;margin:20px auto;padding:0 16px;background:#0b0f17;color:#e5e7eb;line-height:1.5}h2{color:#f5b942}button{font-size:16px;padding:12px 24px;background:#f5b942;color:#0b0f17;border:0;border-radius:8px;cursor:pointer;font-weight:700}button:hover{background:#ffd76b}pre{background:#111827;border:1px solid #1f2937;border-radius:8px;padding:14px;white-space:pre-wrap;word-break:break-word;font-size:13px;color:#9ae6b4}.mut{color:#94a3b8}</style></head><body><h2>DeepShaft — Login Diagnostic</h2><p class="mut">এই page টা Google sign-in করে Worker-এর কাছ থেকে <b>exact reason</b> বের করে আনে। "Sign in with Google" চাপুন, তারপর নিচে যা আসে সব copy করে পাঠান। STEP 5-এ database (RTDB) ঠিকমতো যুক্ত আছে কি নাও দেখাবে।</p><p><button id="btn" onclick="doLogin()">Sign in with Google</button></p><pre id="out">Ready. এখনো sign-in হয়নি।</pre><script type="module">import{initializeApp}from"https://www.gstatic.com/firebasejs/13.3.0/firebase-app.js";import{getAuth,signInWithPopup,GoogleAuthProvider}from"https://www.gstatic.com/firebasejs/13.3.0/firebase-auth.js";const cfg={apiKey:"AIzaSyA2Ku-RIMgs37TLFO_aU6K88EQmUXpRrWI",authDomain:"deep-shaft.firebaseapp.com",projectId:"deep-shaft",appId:"1:172565666879:web:8cca80ca07b2eef7846c8a"};const app=initializeApp(cfg);const auth=getAuth(app);const prov=new GoogleAuthProvider();const out=document.getElementById("out");const btn=document.getElementById("btn");const WHY={OK:"✅ Login সফল! এখন /control খুলুন — প্যানেল খুলবে।",ADMIN_EMAIL_MISMATCH:"❌ Token-এর email-এর সাথে Cloudflare-এর ADMIN_EMAIL মিলছে না। নিচে server.ADMIN_EMAIL আর token.email মিলিয়ে দেখুন।",ADMIN_EMAIL_NOT_SET:"❌ Cloudflare-এ ADMIN_EMAIL variable set করা নেই। Settings → Variables and Secrets → যোগ করুন।",AUD_MISMATCH:"❌ Token অন্য কোনো Firebase project-এর। control.html-এর Firebase config দেখুন।",ISS_MISMATCH:"❌ Token-এর issuer পরিচিত নয়।",TOKEN_EXPIRED:"❌ Token-এর মেয়াদ শেষ হয়ে গেছে। আবার sign-in করুন।",TOKEN_VERIFY_FAILED:"❌ Google-এর public key দিয়ে signature verify হয়নি। verify.detail দেখুন।",EMAIL_NOT_VERIFIED:"❌ এই Google account-এর email verified নয়।",BAD_SUBJECT:"❌ Token-এ বৈধ user id নেই।",NO_TOKEN:"❌ Authorization header পাঠানো হয়নি।"};window.doLogin=async function(){btn.disabled=true;out.textContent="Signing in...";try{const r=await signInWithPopup(auth,prov);const tok=await r.user.getIdToken();const lines=[];lines.push("=== STEP 1: Google sign-in ===");lines.push("email (browser) = "+r.user.email);lines.push("uid             = "+r.user.uid);lines.push("");lines.push("=== STEP 2: /api/health (deployed version) ===");const h=await(await fetch("/api/health")).json();lines.push(JSON.stringify(h));lines.push("");lines.push("=== STEP 3: /api/auth/check ===");const resp=await fetch("/api/auth/check",{headers:{Authorization:"Bearer "+tok}});const data=await resp.json();lines.push(JSON.stringify(data,null,2));lines.push("");lines.push("=== STEP 4: /api/auth/debug-check ===");const d=await fetch("/api/auth/debug-check",{headers:{Authorization:"Bearer "+tok}});lines.push(JSON.stringify(await d.json(),null,2));lines.push("");lines.push("=== STEP 5: /api/debug-db (database) ===");const db=await fetch("/api/debug-db",{headers:{Authorization:"Bearer "+tok}});lines.push(JSON.stringify(await db.json(),null,2));lines.push("");lines.push("=== RESULT ===");lines.push(WHY[data.reason]||("অজানা reason: "+data.reason));out.textContent=lines.join("\\n")}catch(e){out.textContent=">>> ERROR:\\ncode: "+(e&&e.code||"")+"\\nmessage: "+(e&&e.message||String(e))+(e&&e.code==="auth/unauthorized-domain"?"\\n\\n[HINT] Firebase Console → Authentication → Settings → Authorized domains-এ যোগ করুন: deepshaft.sohelahmed42144.workers.dev":"")}btn.disabled=false};</script></body></html>`;
}

/* =============================================================================
   WORKER ENTRY
   ============================================================================= */
export default {
  async fetch(request, env, ctx){
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS'){
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
          'Access-Control-Max-Age': '86400'
        }
      });
    }

    // Static pages are normally served by the Workers Static Assets binding
    // before this handler runs. If one ever falls through, hand it back.
    if (!path.startsWith('/api/')){
      if (env && env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('DeepShaft worker ' + VERSION + ' is running. Static pages are served by the Workers Static Assets binding, which is not attached to this Worker.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }

    try {
      const cfg = loadCfg(env);

      // ---- health / version ----
      if (path === '/api/health') return json({ ok: true, ts: Date.now(), version: VERSION });

      // ---- auth check (control panel calls this right after Google sign-in) ----
      if (path === '/api/auth/check'){
        const v = await verifyFirebaseIdToken(bearerToken(request), cfg);
        return json({ admin: v.ok, email: v.ok ? v.email : null, reason: v.reason });
      }

      // ---- full diagnostics for the token in the Authorization header ----
      if (path === '/api/auth/debug-check'){
        const tok = bearerToken(request);
        if (!tok) return json({ error: 'no bearer token', hint: 'call with header: Authorization: Bearer <firebaseIdToken>' });
        const v = await verifyFirebaseIdToken(tok, cfg);
        return json({
          version: VERSION,
          result: { ok: v.ok, reason: v.reason, via: v.via || null },
          checks: v.checks || null,
          token: v.token || null,
          verify_detail: v.detail || null,
          server: {
            FIREBASE_PROJECT_ID: describeEnv(cfg, 'FIREBASE_PROJECT_ID', true),
            ADMIN_EMAIL: describeEnv(cfg, 'ADMIN_EMAIL', v.ok),
            FIREBASE_DB_URL: describeEnv(cfg, 'FIREBASE_DB_URL', false),
            FIREBASE_CLIENT_EMAIL: describeEnv(cfg, 'FIREBASE_CLIENT_EMAIL', false),
            FIREBASE_PRIVATE_KEY: describeEnv(cfg, 'FIREBASE_PRIVATE_KEY', false),
            BOT_API_KEY: describeEnv(cfg, 'BOT_API_KEY', false)
          },
          google_keys: { cached: !!_jwks, count: _jwks ? _jwks.length : 0, expires_in_sec: _jwks ? Math.max(0, Math.round((_jwksExp - Date.now()) / 1000)) : 0 },
          hint: 'reason=OK হলে login কাজ করবে। অন্য কিছু হলে result.reason আর server.ADMIN_EMAIL দেখুন।'
        });
      }

      // ---- which env vars are set (no values) ----
      if (path === '/api/debug-env'){
        const out = {};
        for (const k of ENV_KEYS) out[k] = describeEnv(cfg, k, k === 'FIREBASE_PROJECT_ID');
        return json({
          version: VERSION,
          env: out,
          hint: 'set=true আর had_quotes=false / had_outer_space=false হওয়া উচিত সবগুলোতে। value_masked-এ শুরু/শেষে " বা space দেখলে Cloudflare Settings-এ সেটা ঠিক করুন।'
        });
      }

      // ---- diagnostic HTML page ----
      if (path === '/api/debug-login'){
        return new Response(debugLoginPage(), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      }

      // ---- database diagnostics (admin only): WHERE does the fb layer break? ----
      if (path === '/api/debug-db'){
        const auth = await authenticate(request, cfg);
        if (!auth || auth.type !== 'admin') return json({ error: 'admin only' }, null, 403);
        const rep = { version: VERSION, ts: Date.now() };
        rep.dbUrl = dbUrl(cfg);
        rep.dbUrlSource = cfg.FIREBASE_DB_URL ? 'env' : 'DEFAULT (env FIREBASE_DB_URL missing!)';
        rep.serviceAccountEmail = cfg.FIREBASE_CLIENT_EMAIL || '(FIREBASE_CLIENT_EMAIL missing!)';
        // 1) unauthenticated probe -> rules state + does the instance answer at all
        try {
          const r = await fetch(rep.dbUrl + '/.json?shallow=true');
          rep.unauthProbe = { status: r.status, body: (await r.text()).slice(0, 200) };
        } catch(e){
          rep.unauthProbe = { error: String((e && e.message) || e).slice(0, 200) };
        }
        // 2) service-account OAuth token (the exact error matters most here)
        let tok = null;
        try {
          tok = await getFbAccessToken(cfg);
          _fbMintFailUntil = 0; _fbMintLastError = null;
          rep.oauth = { ok: true, tokenPrefix: tok.slice(0, 6) + '...', tokenLen: tok.length };
        } catch(e){
          _fbMintFailUntil = Date.now() + 60000; _fbFallbackUsed = Date.now();
          _fbMintLastError = String((e && e.message) || e).slice(0, 200);
          rep.oauth = { ok: false, error: String((e && e.message) || e).slice(0, 400) };
        }
        rep.fallback = { inUse: !tok, lastUsedAt: _fbFallbackUsed || null };
        if (!tok){
          rep.fallback.worksOnlyBecauseRulesAreOpen = true;
          rep.fallback.mintLastError = _fbMintLastError;
          rep.fallback.fix = 'Firebase Console → Project settings → Service accounts → Generate new private key → JSON থেকে client_email ও private_key দুটোই নতুন করে Cloudflare-এ বসান';
        }
        // 3) reads of the nodes the panel/app use (counts only) - via token or v7 fallback
        {
          const readNode = async (p) => {
            try {
              const r = await fetch(fbRestUrl(p, cfg) + await fbAuthQuery(cfg));
              const t = await r.text();
              let summary;
              try {
                const j = JSON.parse(t);
                if (j && typeof j === 'object' && !Array.isArray(j)){
                  const ks = Object.keys(j);
                  summary = { count: ks.length, keys: ks.slice(0, 12).map(k => k.slice(0, 4) + '***' + k.slice(-3)) };
                } else summary = { scalar: String(j).slice(0, 80) };
              } catch(_) { summary = { raw: t.slice(0, 80) }; }
              return { ok: r.ok, status: r.status, bytes: t.length, summary };
            } catch(e){
              return { ok: false, error: String((e && e.message) || e).slice(0, 200) };
            }
          };
          rep.reads = {};
          for (const p of ['', 'users', 'config', 'events', 'payments', 'devices']) rep.reads['/' + p] = await readNode(p);
          // 4) write test through the same path the app uses (then clean up)
          const wp = '__diag/db-' + Date.now();
          try {
            await fbSet(wp, { ts: Date.now(), note: 'v7 write test' }, cfg);
            const back = await fbGet(wp, cfg);
            rep.writeTest = { ok: true, readBack: !!back, cleaned: true };
            await fbSet(wp, null, cfg);
          } catch(e){
            rep.writeTest = { ok: false, error: String((e && e.message) || e).slice(0, 300) };
          }
        }
        rep.hint = 'oauth.ok=false হলে আসল ফিক্স: নতুন service-account JSON থেকে FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY দুটোই বসান। fallback.inUse=true মানে আপাতত unauth REST চলছে (rules খোলা)। reads/writeTest ok হলে panel/app এখন কাজ করবে।';
        return json(rep);
      }

      // ---- App config (user or admin): shared control-panel configuration ----
      if (path === '/api/config' && request.method === 'GET'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        let val;
        try { val = await fbGet('config', cfg); } catch(e){ return fbFail(e); }
        return json({ ok: true, ts: Date.now(), config: (val === null || val === undefined) ? null : val });
      }

      // ---- FB shim: GET ----
      if (path === '/api/fb/get' && request.method === 'GET'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const fbPath = url.searchParams.get('path') || '';
        if (!canRead(auth, fbPath)) return json({ exists: false, val: null });
        let val;
        try { val = await fbGet(fbPath, cfg); } catch(e){ return fbFail(e); }
        return json({ exists: val !== null && val !== undefined, val });
      }

      // ---- FB shim: SET ----
      if (path === '/api/fb/set' && request.method === 'POST'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        if (!canWrite(auth, body.path)) return json({ error: 'forbidden' }, null, 403);
        try { await fbSet(body.path, body.value, cfg); } catch(e){ return fbFail(e); }
        return json({ ok: true });
      }

      // ---- FB shim: UPDATE ----
      if (path === '/api/fb/update' && request.method === 'POST'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        if (!canWrite(auth, body.path)) return json({ error: 'forbidden' }, null, 403);
        try { await fbUpdate(body.path, body.value, cfg); } catch(e){ return fbFail(e); }
        return json({ ok: true });
      }

      // ---- FB shim: REMOVE ----
      if (path === '/api/fb/remove' && request.method === 'POST'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        if (!canWrite(auth, body.path)) return json({ error: 'forbidden' }, null, 403);
        try { await fbSet(body.path, null, cfg); } catch(e){ return fbFail(e); }
        return json({ ok: true });
      }

      // ---- FB shim: BATCH (one round-trip for all onValue polls) ----
      if (path === '/api/fb/batch' && request.method === 'POST'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        const paths = Array.isArray(body.paths) ? body.paths.slice(0, 50) : [];
        const results = {};
        await Promise.all(paths.map(async p => {
          if (!canRead(auth, p)){ results[p] = { exists: false, val: null }; return; }
          try {
            const val = await fbGet(p, cfg);
            results[p] = { exists: val !== null && val !== undefined, val };
          } catch(e){ results[p] = { exists: false, val: null, error: String((e && e.message) || e).slice(0, 200) }; }
        }));
        return json({ results });
      }

      // ---- Bot: channel subscription check (user) ----
      if (path === '/api/bot/chatMember' && request.method === 'GET'){
        const auth = await authenticate(request, cfg);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const username = (url.searchParams.get('username') || '').replace(/^@/, '').trim();
        const userId = (url.searchParams.get('user_id') || '').trim();
        if (!username || !userId) return json({ ok: false, joined: false }, null, 400);
        const r = await fetch('https://api.telegram.org/bot' + cfg.BOT_API_KEY +
          '/getChatMember?chat_id=@' + encodeURIComponent(username) + '&user_id=' + encodeURIComponent(userId));
        const data = await r.json();
        if (data.ok && data.result){
          const st = data.result.status;
          return json({ ok: true, joined: (st === 'member' || st === 'administrator' || st === 'creator'), status: st });
        }
        return json({ ok: false, joined: false, status: null });
      }

      // ---- Bot: send message (admin only) ----
      if (path === '/api/bot/sendMessage' && request.method === 'POST'){
        const auth = await authenticate(request, cfg);
        if (!auth || auth.type !== 'admin') return json({ error: 'admin only' }, null, 403);
        const body = await request.json();
        if (!body.chat_id || !body.text) return json({ error: 'missing chat_id / text' }, null, 400);
        /* v8: photo broadcasts go through sendPhoto (caption carries the text) */
        const tgMethod = body.photo ? 'sendPhoto' : 'sendMessage';
        const payload = body.photo
          ? { chat_id: body.chat_id, photo: body.photo, caption: body.text, parse_mode: body.parse_mode || 'HTML' }
          : { chat_id: body.chat_id, text: body.text, parse_mode: body.parse_mode || 'HTML', disable_web_page_preview: body.disable_web_page_preview !== false };
        const r = await fetch('https://api.telegram.org/bot' + cfg.BOT_API_KEY + '/' + tgMethod, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await r.json();
        return json(data, null, data.ok ? 200 : 400);
      }

      // ---- Referral register (user, atomic server-side) ----
      if (path === '/api/referral/register' && request.method === 'POST'){
        const auth = await authenticate(request, cfg);
        if (!auth || auth.type !== 'user') return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        const referrerTgId = body.referrerTgId;
        if (!referrerTgId) return json({ error: 'missing referrerTgId' }, null, 400);
        if (String(referrerTgId) === String(auth.tgId)) return json({ ok: false, reason: 'self' });
        const refFbId = 'tg_' + referrerTgId;
        const myFbId = 'tg_' + auth.tgId;
        const prof = await fbGet('users/' + refFbId + '/profile', cfg) || {};
        const refName = prof.name || 'Miner';
        const refUser = prof.username || '';
        const refAvatar = prof.photo || '';
        const refBalance = prof.ore || 0;
        const refEntry = {
          referredTgId: auth.tgId,
          referredFbId: myFbId,
          referredName: auth.user.first_name || auth.user.name || '',
          referredUsername: auth.user.username || '',
          referredAvatar: auth.user.photo_url || '',
          referrerTgId: referrerTgId,
          referrerFbId: refFbId,
          referralCode: String(referrerTgId),
          ts: Date.now(),
          blocked: false,
          rewarded: true,
          deviceId: body.deviceId || ''
        };
        await fbSet('referrals/' + refFbId + '/' + auth.tgId, refEntry, cfg);
        await fbSet('users/' + myFbId + '/referredBy', { tgId: referrerTgId, name: refName, username: refUser, avatar: refAvatar, ts: Date.now(), blocked: false }, cfg);
        const cur = await fbGet('users/' + refFbId + '/invitedCount', cfg) || 0;
        await fbSet('users/' + refFbId + '/invitedCount', (Number(cur) || 0) + 1, cfg);
        return json({ ok: true, referrerProfile: { name: refName, username: refUser, photo: refAvatar, ore: refBalance } });
      }

      return json({ error: 'not found', path }, null, 404);
    } catch(err){
      return json({ error: 'server', message: String(err && err.message || err) }, null, 500);
    }
  }
};
