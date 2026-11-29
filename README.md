# DeepShaft — Cloudflare Pages + Worker

Secure backend for the DeepShaft Telegram Mini App. Firebase Realtime Database access and the Telegram Bot API token are kept entirely server-side (in Cloudflare environment variables). The browser never sees any secret.

## What changed from the original

| Before | After |
|--------|-------|
| Firebase SDK loaded in `index.html` | Removed — `fb-shim.js` routes through Worker |
| `botApiKey` hardcoded in `DEFAULT_CONFIG` | Removed — Worker env var `TELEGRAM_BOT_TOKEN` |
| Firebase config (with databaseURL) in HTML | Removed from frontend |
| Direct `api.telegram.org` calls from browser | Removed — Worker proxies them |
| Control panel open (no auth) | Google Sign-In required, email allowlisted |
| RTDB rules permissive | `".read": false, ".write": false` |

## Quick start

```bash
# 1. Install dependencies
npm install

# 2. Copy env template and fill in secrets
cp .dev.vars.example .dev.vars
# Edit .dev.vars with your real values

# 3. Run locally
npm run dev

# 4. Deploy to Cloudflare Pages
npx wrangler login
npx wrangler pages project create deepshaft
npm run deploy
```

Then set the four environment variables in the Cloudflare dashboard (Pages → project → Settings → Environment variables):

- `FIREBASE_SERVICE_ACCOUNT` — full service account JSON
- `FIREBASE_DB_URL` — `https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app`
- `TELEGRAM_BOT_TOKEN` — `8996546322:AAHY07ABfN1Ec6fmP6GSNLljgdsymIVDWyM`
- `ADMIN_EMAIL` — `mdsohelahmed0495@gmail.com`

See **GUIDE_BANGLA.md** for the complete step-by-step guide in Bengali.

## Architecture

```
index.html  ──►  /api/db/*        ──►  Firebase RTDB (rules: false/false)
(TG user)       /api/user/*       ──►  Telegram Bot API
                ↑ Telegram initData verified by worker (HMAC with bot token)

control.html ──►  /api/admin/*    ──►  Firebase RTDB (any path)
(Google auth)    ↑ Google ID token verified against ADMIN_EMAIL
```

## Files

- `functions/api/[[path]].js` — Cloudflare Pages Function (all API endpoints)
- `public/index.html` — Telegram Mini App (Firebase SDK removed)
- `public/control.html` — Control Panel (Google Sign-In + admin shim)
- `public/js/fb-shim.js` — Drop-in `window.FB` replacement for index.html
- `public/js/fb-admin-shim.js` — Admin `window.FB` + Google auth for control.html
- `public/css/control-auth.css` — Login screen styling
- `firebase-rules.json` — RTDB rules (deny all client access)

## Security model

1. **Firebase RTDB rules** are set to `".read": false, ".write": false`. No browser can access the database directly.
2. The **Cloudflare Worker** authenticates with the Firebase service account (stored in `FIREBASE_SERVICE_ACCOUNT` env var) using a signed JWT → OAuth2 access token → REST API calls.
3. **User endpoints** verify Telegram WebApp `initData` (HMAC-SHA256 with `TELEGRAM_BOT_TOKEN`) and scope all reads/writes to the authenticated user's own paths.
4. **Admin endpoints** verify a Google ID token (issued by Firebase Auth) and check that the email matches `ADMIN_EMAIL`.
5. The bot token is used **only** in the Worker for Telegram Bot API calls (channel subscription checks, admin message pushes).

## License

Private project.
