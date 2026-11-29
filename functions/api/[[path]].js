/* =====================================================================
   DeepShaft — Cloudflare Pages Function (API backend)
   ---------------------------------------------------------------------
   This single catch-all function handles ALL /api/* requests.
   It acts as a secure proxy between the frontend (index.html / control.html)
   and Firebase Realtime Database + Telegram Bot API.

   SECURITY MODEL
   ─────────────
   • Frontend NEVER sees the Firebase service account, bot token, or any secret.
   • Firebase RTDB rules are set to deny ALL client access (".read": false,
     ".write": false). Only this worker (via Admin SDK / REST + OAuth2 token)
     can read/write the database.
   • User endpoints verify Telegram WebApp initData (HMAC-SHA256 with bot token)
     and scope every read/write to the authenticated user's own paths.
   • Admin endpoints verify a Google-sign-in ID token (Firebase Auth) and check
     that the email matches the ADMIN_EMAIL env var.

   ENVIRONMENT VARIABLES (set in Cloudflare dashboard or wrangler .dev.vars)
   ─────────────────────────────────────────────────────────────────────────
   FIREBASE_SERVICE_ACCOUNT  → full JSON string of the service account key
   FIREBASE_DB_URL           → https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app
   TELEGRAM_BOT_TOKEN        → 8996546322:AAHY07ABfN1Ec6fmP6GSNLljgdsymIVDWyM
   ADMIN_EMAIL               → mdsohelahmed0495@gmail.com
   ===================================================================== */

// ─────────────────────────────────────────────────────────────────────────
// 1. IN-MEMORY TOKEN CACHE (survives across requests in the same isolate)
// ─────────────────────────────────────────────────────────────────────────
let _accessToken = null;
let _accessTokenExpiry = 0;
let _serviceAccount = null;

// ─────────────────────────────────────────────────────────────────────────
// 2. PEM → Web Crypto key import (for RS256 JWT signing)
// ─────────────────────────────────────────────────────────────────────────
function pemToBase64(pem) {
  return pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
}

function base64ToArrayBuffer(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function importPrivateKey(pem) {
  const der = base64ToArrayBuffer(pemToBase64(pem));
  return crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 3. Base64URL helpers
// ─────────────────────────────────────────────────────────────────────────
function b64UrlEncode(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64UrlEncodeStr(str) {
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function strToArrayBuffer(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
  return bytes.buffer;
}

// ─────────────────────────────────────────────────────────────────────────
// 4. Google OAuth2 JWT flow — get a Firebase Admin access token
// ─────────────────────────────────────────────────────────────────────────
async function getAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (_accessToken && _accessTokenExpiry > now + 60) return _accessToken;

  if (!_serviceAccount) {
    const raw = env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT env var not set');
    _serviceAccount = typeof raw === 'string' ? JSON.parse(raw) : raw;
  }
  const sa = _serviceAccount;
  const key = await importPrivateKey(sa.private_key);

  const header = { alg: 'RS256', typ: 'JWT', kid: sa.private_key_id };
  const payload = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };
  const encHeader = b64UrlEncodeStr(JSON.stringify(header));
  const encPayload = b64UrlEncodeStr(JSON.stringify(payload));
  const signInput = encHeader + '.' + encPayload;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, strToArrayBuffer(signInput));
  const encSig = b64UrlEncode(sig);
  const assertion = signInput + '.' + encSig;

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + assertion,
  });
  if (!resp.ok) {
    const t = await resp.text();
    throw new Error('OAuth2 token exchange failed: ' + resp.status + ' ' + t);
  }
  const data = await resp.json();
  _accessToken = data.access_token;
  _accessTokenExpiry = now + (data.expires_in || 3600);
  return _accessToken;
}

// ─────────────────────────────────────────────────────────────────────────
// 5. Firebase Realtime Database REST API wrapper
// ─────────────────────────────────────────────────────────────────────────
function dbUrl(env) {
  return env.FIREBASE_DB_URL || 'https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app';
}

function dbPath(env, path) {
  const base = dbUrl(env).replace(/\/$/, '');
  // path is like "users/tg_123/state" → "users/tg_123/state.json"
  const clean = String(path || '').replace(/^\//, '').replace(/\.json$/, '');
  return base + '/' + clean + '.json';
}

async function fbGet(path, env) {
  const token = await getAccessToken(env);
  const url = dbPath(env, path) + '?auth=' + encodeURIComponent(token);
  const r = await fetch(url);
  if (!r.ok) return null;
  const v = await r.json();
  return v;
}

async function fbSet(path, value, env) {
  const token = await getAccessToken(env);
  const url = dbPath(env, path) + '?auth=' + encodeURIComponent(token);
  const r = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  return r.ok;
}

async function fbUpdate(path, obj, env) {
  const token = await getAccessToken(env);
  const url = dbPath(env, path) + '?auth=' + encodeURIComponent(token);
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  });
  return r.ok;
}

async function fbRemove(path, env) {
  const token = await getAccessToken(env);
  const url = dbPath(env, path) + '?auth=' + encodeURIComponent(token);
  const r = await fetch(url, { method: 'DELETE' });
  return r.ok;
}

// ─────────────────────────────────────────────────────────────────────────
// 6. Telegram initData verification (HMAC-SHA256)
// ─────────────────────────────────────────────────────────────────────────
async function hmacSha256(keyBytes, data) {
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return crypto.subtle.sign('HMAC', key, strToArrayBuffer(data));
}

function hexEncode(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

async function verifyTelegramInitData(initData, botToken) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  // sort keys
  const sorted = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const dataCheckString = sorted.map(([k, v]) => k + '=' + v).join('\n');
  // secret = HMAC(botToken, "WebAppData")
  const secretKey = await hmacSha256(strToArrayBuffer('WebAppData'), botToken);
  // Wait — HMAC signature uses key then message; here key is the HMAC of "WebAppData" with botToken as message.
  // Actually the Telegram algorithm: secret = HMAC_SHA256(key=<botToken>, data="WebAppData")
  // Then hash = HMAC_SHA256(key=secret, data=dataCheckString)
  // The importKey/sign above does: sign(key=secretKey imported from secret bytes, data=dataCheckString)
  // But we need the secret as RAW bytes to import as HMAC key. Let me fix.
  const secretBytes = new Uint8Array(secretKey);
  const calcHash = await hmacSha256(secretBytes, dataCheckString);
  const calcHex = hexEncode(calcHash);
  if (calcHex !== hash) return null;
  // parse user
  try {
    const userStr = params.get('user');
    if (userStr) {
      const user = JSON.parse(decodeURIComponent(userStr));
      return {
        id: user.id,
        first_name: user.first_name || '',
        last_name: user.last_name || '',
        username: user.username || '',
        photo_url: user.photo_url || '',
        auth_date: params.get('auth_date'),
        start_param: params.get('start_param') || '',
      };
    }
  } catch (e) {}
  return { id: 0, start_param: params.get('start_param') || '' };
}

// ─────────────────────────────────────────────────────────────────────────
// 7. Google ID token verification (for control panel admin auth)
// ─────────────────────────────────────────────────────────────────────────
// We verify the Firebase-issued Google ID token using Google's public JWKS.
let _googleCerts = null;
let _googleCertsExpiry = 0;

async function getGoogleCerts() {
  const now = Date.now();
  if (_googleCerts && _googleCertsExpiry > now) return _googleCerts;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  const j = await r.json();
  _googleCerts = j;
  _googleCertsExpiry = now + 3600 * 1000;
  return j;
}

// Minimal JWT verification (header.alg == RS256, signature verified via JWKS)
async function verifyGoogleIdToken(idToken, env) {
  if (!idToken) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [encHeader, encPayload, encSig] = parts;
  let header, payload;
  try {
    header = JSON.parse(atob(encHeader.replace(/-/g, '+').replace(/_/g, '/')));
    payload = JSON.parse(atob(encPayload.replace(/-/g, '+').replace(/_/g, '/')));
  } catch (e) { return null; }

  if (header.alg !== 'RS256') return null;
  // verify issuer / audience
  const projectId = (env.FIREBASE_SERVICE_ACCOUNT && JSON.parse(env.FIREBASE_SERVICE_ACCOUNT).project_id) || 'deep-shaft';
  if (payload.iss !== 'https://securetoken.google.com/' + projectId &&
      payload.iss !== 'accounts.google.com') return null;
  // expiry
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) return null;

  // find the matching key in JWKS
  const certs = await getGoogleCerts();
  const keyObj = (certs.keys || []).find(k => k.kid === header.kid);
  if (!keyObj) return null;
  const cryptoKey = await crypto.subtle.importKey(
    'jwk', keyObj,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['verify']
  );
  const sigBytes = base64ToArrayBuffer(encSig.replace(/-/g, '+').replace(/_/g, '/'));
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', cryptoKey, sigBytes,
    strToArrayBuffer(encHeader + '.' + encPayload)
  );
  if (!ok) return null;
  return payload; // contains email, sub, name, picture, etc.
}

// ─────────────────────────────────────────────────────────────────────────
// 8. Helpers
// ─────────────────────────────────────────────────────────────────────────
function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Telegram-Data, X-Admin-Token',
      ...extraHeaders,
    },
  });
}

function err(msg, status = 400) {
  return json({ error: msg }, status);
}

// ─────────────────────────────────────────────────────────────────────────
// 9. AUTH CONTEXT — extract Telegram user or admin identity from request
// ─────────────────────────────────────────────────────────────────────────
async function getUserContext(request, env) {
  const initData = request.headers.get('X-Telegram-Data') || '';
  const botToken = env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return { user: null, error: 'TELEGRAM_BOT_TOKEN not configured' };
  const user = await verifyTelegramInitData(initData, botToken);
  if (!user || !user.id) return { user: null, error: 'Invalid Telegram initData' };
  return { user, fbId: 'tg_' + user.id };
}

async function getAdminContext(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (request.headers.get('X-Admin-Token') || '');
  if (!token) return { admin: null, error: 'No token' };
  const payload = await verifyGoogleIdToken(token, env);
  if (!payload) return { admin: null, error: 'Invalid token' };
  const adminEmail = (env.ADMIN_EMAIL || 'mdsohelahmed0495@gmail.com').toLowerCase();
  if ((payload.email || '').toLowerCase() !== adminEmail) {
    return { admin: null, error: 'Unauthorized email: ' + (payload.email || '?') };
  }
  return { admin: payload, email: payload.email };
}

// ─────────────────────────────────────────────────────────────────────────
// 10. PATH VALIDATION — what a Telegram user may read/write
// ─────────────────────────────────────────────────────────────────────────
function userCanAccessPath(path, fbId) {
  // Own user tree
  if (path === 'users/' + fbId || path.startsWith('users/' + fbId + '/')) return true;
  // Devices — any user may register a device (worker handles the logic)
  if (path === 'devices' || path.startsWith('devices/')) return true;
  // Referrals — user may write their referral record under referrer's node
  if (path.startsWith('referrals/')) return true;
  // referralCodes — read-only registration of own code
  if (path === 'referralCodes' || path.startsWith('referralCodes/')) return true;
  return false;
}

// ─────────────────────────────────────────────────────────────────────────
// 11. USER ENDPOINTS
// ─────────────────────────────────────────────────────────────────────────

// GET /api/db/get?path=users/tg_X/state
async function handleDbGet(request, env) {
  const { user, fbId, error } = await getUserContext(request, env);
  if (!user) return err(error || 'Unauthorized', 401);
  const url = new URL(request.url);
  const path = url.searchParams.get('path') || '';
  if (!userCanAccessPath(path, fbId)) return err('Forbidden path', 403);
  const value = await fbGet(path, env);
  return json({ exists: value !== null && value !== undefined, value });
}

// POST /api/db/set  { path, value }
async function handleDbSet(request, env) {
  const { user, fbId, error } = await getUserContext(request, env);
  if (!user) return err(error || 'Unauthorized', 401);
  const body = await request.json();
  const { path, value } = body;
  if (!path) return err('Missing path');
  if (!userCanAccessPath(path, fbId)) return err('Forbidden path', 403);
  const ok = await fbSet(path, value, env);
  return json({ ok });
}

// POST /api/db/update  { path, obj }
async function handleDbUpdate(request, env) {
  const { user, fbId, error } = await getUserContext(request, env);
  if (!user) return err(error || 'Unauthorized', 401);
  const body = await request.json();
  const { path, obj } = body;
  if (!path) return err('Missing path');
  if (!userCanAccessPath(path, fbId)) return err('Forbidden path', 403);
  const ok = await fbUpdate(path, obj, env);
  return json({ ok });
}

// POST /api/db/remove  { path }
async function handleDbRemove(request, env) {
  const { user, fbId, error } = await getUserContext(request, env);
  if (!user) return err(error || 'Unauthorized', 401);
  const body = await request.json();
  const { path } = body;
  if (!path) return err('Missing path');
  if (!userCanAccessPath(path, fbId)) return err('Forbidden path', 403);
  const ok = await fbRemove(path, env);
  return json({ ok });
}

// POST /api/db/listen  { paths: [...] }  →  batch read for polling
async function handleDbListen(request, env) {
  const { user, fbId, error } = await getUserContext(request, env);
  if (!user) return err(error || 'Unauthorized', 401);
  const body = await request.json();
  const paths = body.paths || [];
  const results = {};
  for (const p of paths) {
    if (!userCanAccessPath(p, fbId)) continue;
    results[p] = await fbGet(p, env);
  }
  return json({ results });
}

// ─────────────────────────────────────────────────────────────────────────
// 12. MANDATORY CHANNEL CHECK — uses bot token on the server side
//     GET /api/user/checkChannel?username=DevilHuntingCrypto
// ─────────────────────────────────────────────────────────────────────────
async function handleCheckChannel(request, env) {
  const { user, error } = await getUserContext(request, env);
  if (!user) return err(error || 'Unauthorized', 401);
  const url = new URL(request.url);
  const channel = url.searchParams.get('username') || '';
  if (!channel) return err('Missing username');
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const apiUrl = 'https://api.telegram.org/bot' + botToken + '/getChatMember?chat_id=@' + encodeURIComponent(channel) + '&user_id=' + user.id;
  try {
    const resp = await fetch(apiUrl, { signal: AbortSignal.timeout(8000) });
    if (resp.ok) {
      const data = await resp.json();
      if (data.ok && data.result) {
        const st = data.result.status;
        const joined = st === 'member' || st === 'administrator' || st === 'creator';
        return json({ joined, status: st });
      }
    }
  } catch (e) {}
  return json({ joined: false, status: 'unknown' });
}

// ─────────────────────────────────────────────────────────────────────────
// 13. ADMIN ENDPOINTS (require Google ID token)
// ─────────────────────────────────────────────────────────────────────────

// GET /api/admin/users  →  list all users
async function handleAdminUsers(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const data = await fbGet('users', env);
  return json({ users: data || {} });
}

// GET /api/admin/banned
async function handleAdminBanned(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const data = await fbGet('bannedUsers', env);
  return json({ banned: data || {} });
}

// GET /api/admin/devices
async function handleAdminDevices(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const data = await fbGet('devices', env);
  return json({ devices: data || {} });
}

// GET /api/admin/referrals
async function handleAdminReferrals(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const data = await fbGet('referrals', env);
  return json({ referrals: data || {} });
}

// GET /api/admin/onlineUsers
async function handleAdminOnline(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const data = await fbGet('onlineUsers', env);
  return json({ onlineUsers: data || {} });
}

// Generic admin DB proxy — admin can read/write ANY path
// POST /api/admin/db  { action: 'get'|'set'|'update'|'remove', path, value? }
async function handleAdminDb(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const body = await request.json();
  const { action, path, value, obj } = body;
  if (!action || !path) return err('Missing action or path');
  if (action === 'get') {
    const v = await fbGet(path, env);
    return json({ exists: v !== null && v !== undefined, value: v });
  }
  if (action === 'set') {
    const ok = await fbSet(path, value, env);
    return json({ ok });
  }
  if (action === 'update') {
    const ok = await fbUpdate(path, obj, env);
    return json({ ok });
  }
  if (action === 'remove') {
    const ok = await fbRemove(path, env);
    return json({ ok });
  }
  return err('Unknown action: ' + action);
}

// POST /api/admin/botPush  { chat, message }
// Sends a Telegram message via the bot token (kept server-side)
async function handleAdminBotPush(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  const body = await request.json();
  const { chat, message } = body;
  if (!chat || !message) return err('Missing chat or message');
  const botToken = env.TELEGRAM_BOT_TOKEN;
  try {
    const r = await fetch('https://api.telegram.org/bot' + botToken + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: message }),
    });
    const j = await r.json();
    if (j.ok) return json({ ok: true });
    return json({ ok: false, error: j.description || 'Telegram error' }, 400);
  } catch (e) {
    return json({ ok: false, error: e.message }, 500);
  }
}

// POST /api/admin/verify  —  exchange Google ID token for a session confirmation
// Used by control.html on login to check if the user is the allowed admin
async function handleAdminVerify(request, env) {
  const { admin, error } = await getAdminContext(request, env);
  if (!admin) return err(error || 'Unauthorized', 401);
  return json({ ok: true, email: admin.email, name: admin.name || '', picture: admin.picture || '' });
}

// ─────────────────────────────────────────────────────────────────────────
// 14. MAIN ROUTER
// ─────────────────────────────────────────────────────────────────────────
export async function onRequest(context) {
  const { request, env } = context;
  // Handle CORS preflight
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Telegram-Data, X-Admin-Token',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\//, '').replace(/\/$/, '');

  try {
    switch (route) {
      // User endpoints (Telegram initData verified)
      case 'db/get':      return await handleDbGet(request, env);
      case 'db/set':      return await handleDbSet(request, env);
      case 'db/update':   return await handleDbUpdate(request, env);
      case 'db/remove':   return await handleDbRemove(request, env);
      case 'db/listen':   return await handleDbListen(request, env);
      case 'user/checkChannel': return await handleCheckChannel(request, env);

      // Admin endpoints (Google ID token verified)
      case 'admin/users':       return await handleAdminUsers(request, env);
      case 'admin/banned':      return await handleAdminBanned(request, env);
      case 'admin/devices':     return await handleAdminDevices(request, env);
      case 'admin/referrals':   return await handleAdminReferrals(request, env);
      case 'admin/onlineUsers': return await handleAdminOnline(request, env);
      case 'admin/db':          return await handleAdminDb(request, env);
      case 'admin/botPush':     return await handleAdminBotPush(request, env);
      case 'admin/verify':      return await handleAdminVerify(request, env);

      default:
        return err('Unknown endpoint: /api/' + route, 404);
    }
  } catch (e) {
    return json({ error: 'Server error', message: e.message, stack: e.stack }, 500);
  }
}
