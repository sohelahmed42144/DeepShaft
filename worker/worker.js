/* =============================================================================
   DeepShaft - Cloudflare Worker (secure backend)
   =============================================================================
   This worker is the ONLY thing that can read/write the Firebase Realtime
   Database and call the Telegram Bot API. The frontend (index.html /
   control.html) NEVER sees:
     - the Firebase service-account private key
     - the Firebase database URL
     - the Telegram Bot API key
   Those live in Cloudflare environment variables (secrets), set with
   `wrangler secret put ...` or via the Cloudflare dashboard.

   Firebase RTDB rules are LOCKED (read:false / write:false), so even with the
   public Firebase Web API key no client can touch the database. Only this
   worker, authenticating as the Firebase service account (which bypasses
   rules), can access data.

   Authentication:
     - Mini-app users  : Telegram WebApp `initData` (verified with the bot
                         token via HMAC-SHA256, the official Telegram method).
     - Control panel   : Firebase Google Sign-In ID token (verified against
                         the allowed admin email).

   Endpoints (all under /api/*):
     GET  /api/health
     GET  /api/auth/check                 -> { admin, email }
     GET  /api/fb/get?path=               -> { exists, val }
     POST /api/fb/set        { path, value }
     POST /api/fb/update     { path, value }
     POST /api/fb/remove     { path }
     POST /api/fb/batch      { paths:[...] } -> { results:{path:{exists,val}} }
     GET  /api/bot/chatMember?username=&user_id=   (user)
     POST /api/bot/sendMessage  { chat_id, text } (admin)
     POST /api/referral/register { referrerTgId, deviceId }  (user, atomic)

   Env vars (set as secrets):
     BOT_API_KEY            Telegram bot token
     FIREBASE_PROJECT_ID    e.g. "deep-shaft"
     FIREBASE_CLIENT_EMAIL  service-account email
     FIREBASE_PRIVATE_KEY   PEM private key (with \n line breaks)
     FIREBASE_DB_URL        https://<proj>-default-rtdb.<region>.firebasedatabase.app
     ADMIN_EMAIL            the single Google account allowed into the panel
   ============================================================================= */

const DEFAULT_DB_URL = 'https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app';
const POLL_NOTE = 'shim';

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

/* ---------- Firebase service-account OAuth2 access token (cached) ---------- */
let _fbToken = null, _fbTokenExp = 0;

async function getFbAccessToken(env){
  const now = Math.floor(Date.now() / 1000);
  if (_fbToken && _fbTokenExp > now + 60) return _fbToken;
  const jwt = await mintServiceAccountJwt(env);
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
}

async function mintServiceAccountJwt(env){
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: env.FIREBASE_CLIENT_EMAIL,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };
  const header = { alg: 'RS256', typ: 'JWT' };
  const data = b64urlFromBytes(strToBytes(JSON.stringify(header))) + '.' + b64urlFromBytes(strToBytes(JSON.stringify(payload)));
  const key = await importRsaPrivateKey(env.FIREBASE_PRIVATE_KEY);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, strToBytes(data)));
  return data + '.' + b64urlFromBytes(sig);
}

async function importRsaPrivateKey(pem){
  // Accept both pasting formats:
  //   (a) the raw multi-line PEM with real newlines
  //   (b) the JSON-escaped form with literal backslash-n ("\n")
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
function dbUrl(env){ return (env.FIREBASE_DB_URL || DEFAULT_DB_URL).replace(/\/+$/, ''); }
function fbRestUrl(path, env){
  const clean = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
  return dbUrl(env) + '/' + clean + '.json';
}

async function fbGet(path, env){
  const token = await getFbAccessToken(env);
  const r = await fetch(fbRestUrl(path, env) + '?access_token=' + encodeURIComponent(token));
  if (!r.ok) throw new Error('FB GET failed ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return await r.json(); // null when path does not exist
}
async function fbSet(path, value, env){
  const token = await getFbAccessToken(env);
  const method = (value === null || value === undefined) ? 'DELETE' : 'PUT';
  const r = await fetch(fbRestUrl(path, env) + '?access_token=' + encodeURIComponent(token), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: (method === 'DELETE') ? undefined : JSON.stringify(value)
  });
  if (!r.ok) throw new Error('FB SET failed ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return value;
}
async function fbUpdate(path, obj, env){
  const token = await getFbAccessToken(env);
  const r = await fetch(fbRestUrl(path, env) + '?access_token=' + encodeURIComponent(token), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj || {})
  });
  if (!r.ok) throw new Error('FB UPDATE failed ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return obj;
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
  // timing-safe-ish compare
  if (calc.length !== hash.length || calc !== hash) return null;
  // optional: reject stale initData (auth_date older than 1 day)
  const authDate = Number(params.get('auth_date') || 0);
  if (authDate && (Math.floor(Date.now() / 1000) - authDate) > 86400) return null;
  const userJson = params.get('user');
  if (!userJson) return null;
  let user;
  try { user = JSON.parse(userJson); } catch(e){ return null; }
  if (!user || !user.id) return null;
  return user;
}

/* ---------- Firebase Google ID-token verification (admin) ---------- */
const _idTokenCache = new Map(); // token -> { ok, email, uid, exp }
async function verifyFirebaseIdToken(idToken, env){
  if (!idToken) return null;
  const now = Math.floor(Date.now() / 1000);
  const cached = _idTokenCache.get(idToken);
  if (cached && cached.exp > now + 30) return cached.ok ? cached : null;
  let claims;
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken));
    if (!r.ok) { _idTokenCache.set(idToken, { ok: false, exp: now + 60 }); return null; }
    claims = await r.json();
  } catch(e){ return null; }
  const ok =
    claims.aud === env.FIREBASE_PROJECT_ID &&
    (claims.email_verified === 'true' || claims.email_verified === true) &&
    claims.email === env.ADMIN_EMAIL &&
    Number(claims.exp) > now;
  const result = ok ? { ok: true, email: claims.email, uid: claims.sub, exp: Number(claims.exp) } : { ok: false, exp: now + 60 };
  _idTokenCache.set(idToken, result);
  if (_idTokenCache.size > 200){
    for (const [k, v] of _idTokenCache) if (v.exp < now) _idTokenCache.delete(k);
  }
  return ok ? result : null;
}

/* ---------- request authentication ---------- */
async function authenticate(request, env){
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')){
    const admin = await verifyFirebaseIdToken(authHeader.slice(7).trim(), env);
    if (admin) return { type: 'admin', email: admin.email, uid: admin.uid, scope: '*' };
    return null;
  }
  const initData = request.headers.get('X-TG-Init-Data') || '';
  if (initData){
    const user = await verifyTelegramInitData(initData, env.BOT_API_KEY);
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
  // own subtree: users/{me}/**  (state, profile, banned, unbanned, online, ...)
  if (parts[0] === 'users' && parts[1] === me) return true;
  // any user's profile (name/username/photo/level/ore) - needed for referral welcome
  if (parts[0] === 'users' && parts[2] === 'profile') return true;
  // any user's invitedCount (a number shown in the referral flow)
  if (parts[0] === 'users' && parts[2] === 'invitedCount') return true;
  // devices map (device -> user mapping; needed for multi-account check on own device)
  if (parts[0] === 'devices') return true;
  // own referrals tree
  if (parts[0] === 'referrals' && parts[1] === me) return true;
  // any referral code (public directory)
  if (parts[0] === 'referralCodes') return true;
  // own banned entry
  if (parts[0] === 'bannedUsers' && parts[1] === me) return true;
  // own onlineUsers heartbeat slot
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
  // own subtree
  if (parts[0] === 'users' && parts[1] === me) return true;
  // own device record (device id is generated client-side)
  if (parts[0] === 'devices') return true;
  // own referral code
  if (parts[0] === 'referralCodes' && parts[1] === myTg) return true;
  // own slot inside any referrer's referrals list: referrals/{any}/{myTg}
  if (parts[0] === 'referrals' && parts[2] === myTg && parts.length === 3) return true;
  // self-ban entry (multi-account self-ban)
  if (parts[0] === 'bannedUsers' && parts[1] === me) return true;
  // own onlineUsers heartbeat slot
  if (parts[0] === 'onlineUsers' && parts[1] === me) return true;
  return false;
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

    // Static assets (HTML/CSS/JS/images) are served by the Workers Static
    // Assets binding before this handler runs, so anything that reaches here
    // and is NOT /api/* is a 404.
    if (!path.startsWith('/api/')){
      return new Response('Not Found', { status: 404 });
    }

    try {
      // ---- health / auth check ----
      if (path === '/api/health') return json({ ok: true, ts: Date.now() });
      if (path === '/api/auth/check'){
        const auth = await authenticate(request, env);
        return json({ admin: !!(auth && auth.type === 'admin'), email: auth ? auth.email : null });
      }

      // ---- FB shim: GET ----
      if (path === '/api/fb/get' && request.method === 'GET'){
        const auth = await authenticate(request, env);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const fbPath = url.searchParams.get('path') || '';
        if (!canRead(auth, fbPath)) return json({ exists: false, val: null });
        const val = await fbGet(fbPath, env);
        return json({ exists: val !== null && val !== undefined, val });
      }

      // ---- FB shim: SET ----
      if (path === '/api/fb/set' && request.method === 'POST'){
        const auth = await authenticate(request, env);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        if (!canWrite(auth, body.path)) return json({ error: 'forbidden' }, null, 403);
        await fbSet(body.path, body.value, env);
        return json({ ok: true });
      }

      // ---- FB shim: UPDATE ----
      if (path === '/api/fb/update' && request.method === 'POST'){
        const auth = await authenticate(request, env);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        if (!canWrite(auth, body.path)) return json({ error: 'forbidden' }, null, 403);
        await fbUpdate(body.path, body.value, env);
        return json({ ok: true });
      }

      // ---- FB shim: REMOVE ----
      if (path === '/api/fb/remove' && request.method === 'POST'){
        const auth = await authenticate(request, env);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        if (!canWrite(auth, body.path)) return json({ error: 'forbidden' }, null, 403);
        await fbSet(body.path, null, env);
        return json({ ok: true });
      }

      // ---- FB shim: BATCH (one round-trip for all onValue polls) ----
      if (path === '/api/fb/batch' && request.method === 'POST'){
        const auth = await authenticate(request, env);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        const paths = Array.isArray(body.paths) ? body.paths.slice(0, 50) : [];
        const results = {};
        await Promise.all(paths.map(async p => {
          if (!canRead(auth, p)){ results[p] = { exists: false, val: null }; return; }
          try {
            const val = await fbGet(p, env);
            results[p] = { exists: val !== null && val !== undefined, val };
          } catch(e){ results[p] = { exists: false, val: null }; }
        }));
        return json({ results });
      }

      // ---- Bot: channel subscription check (user) ----
      if (path === '/api/bot/chatMember' && request.method === 'GET'){
        const auth = await authenticate(request, env);
        if (!auth) return json({ error: 'unauthorized' }, null, 401);
        const username = (url.searchParams.get('username') || '').replace(/^@/, '').trim();
        const userId = (url.searchParams.get('user_id') || '').trim();
        if (!username || !userId) return json({ ok: false, joined: false }, null, 400);
        const r = await fetch('https://api.telegram.org/bot' + env.BOT_API_KEY +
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
        const auth = await authenticate(request, env);
        if (!auth || auth.type !== 'admin') return json({ error: 'admin only' }, null, 403);
        const body = await request.json();
        if (!body.chat_id || !body.text) return json({ error: 'missing chat_id / text' }, null, 400);
        const r = await fetch('https://api.telegram.org/bot' + env.BOT_API_KEY + '/sendMessage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: body.chat_id, text: body.text, parse_mode: body.parse_mode || 'HTML', disable_web_page_preview: body.disable_web_page_preview !== false })
        });
        const data = await r.json();
        return json(data, null, data.ok ? 200 : 400);
      }

      // ---- Referral register (user, atomic server-side) ----
      if (path === '/api/referral/register' && request.method === 'POST'){
        const auth = await authenticate(request, env);
        if (!auth || auth.type !== 'user') return json({ error: 'unauthorized' }, null, 401);
        const body = await request.json();
        const referrerTgId = body.referrerTgId;
        if (!referrerTgId) return json({ error: 'missing referrerTgId' }, null, 400);
        if (String(referrerTgId) === String(auth.tgId)) return json({ ok: false, reason: 'self' });
        const refFbId = 'tg_' + referrerTgId;
        const myFbId = 'tg_' + auth.tgId;
        const prof = await fbGet('users/' + refFbId + '/profile', env) || {};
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
        await fbSet('referrals/' + refFbId + '/' + auth.tgId, refEntry, env);
        await fbSet('users/' + myFbId + '/referredBy', { tgId: referrerTgId, name: refName, username: refUser, avatar: refAvatar, ts: Date.now(), blocked: false }, env);
        const cur = await fbGet('users/' + refFbId + '/invitedCount', env) || 0;
        await fbSet('users/' + refFbId + '/invitedCount', (Number(cur) || 0) + 1, env);
        return json({ ok: true, referrerProfile: { name: refName, username: refUser, photo: refAvatar, ore: refBalance } });
      }

      return json({ error: 'not found', path }, null, 404);
    } catch(err){
      return json({ error: 'server', message: String(err && err.message || err) }, null, 500);
    }
  }
};
