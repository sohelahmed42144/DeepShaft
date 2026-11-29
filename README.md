# DeepShaft — Cloudflare Pages + Worker

Secure backend for the DeepShaft Telegram Mini App. Firebase Realtime Database access and the Telegram Bot API token are kept entirely server-side (in Cloudflare environment variables). The browser never sees any secret.

## What changed from the original

| Before | After |
|--------|-------|
| Firebase SDK + firebaseConfig in `index.html` | Removed — inline FB shim routes through Worker |
| `botApiKey` hardcoded in HTML | Removed — Worker env var `TELEGRAM_BOT_TOKEN` |
| Direct `api.telegram.org` calls from browser | Removed — Worker proxies them |
| Control panel open (no auth) | Google Sign-In required, email allowlisted |
| RTDB rules permissive | `".read": false, ".write": false` |

## File structure (flat — no subfolders for web files)

```
deepshaft-cloudflare/
├── functions/
│   └── api/
│       └── [[path]].js          ← Cloudflare Pages Function (API)
├── index.html                   ← Mini App (all JS inline, self-contained)
├── control.html                 ← Control Panel (Google Sign-In, self-contained)
├── tonconnect-manifest.json
├── firebase-rules.json          ← RTDB rules (deny all client access)
├── package.json
├── .dev.vars.example
├── GUIDE_BANGLA.md
└── README.md
```

## Deploy (GitHub + Cloudflare Dashboard only — no Node.js needed)

1. Upload all files to a GitHub repository (root level)
2. Cloudflare → Workers & Pages → Create → Pages → Connect to Git
3. Select your repo, set:
   - Build command: **(empty)**
   - Build output directory: `.` (a dot)
4. Add 4 environment variables (Settings → Environment variables):
   - `FIREBASE_SERVICE_ACCOUNT` — full service account JSON
   - `FIREBASE_DB_URL` — `https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app`
   - `TELEGRAM_BOT_TOKEN` — `8996546322:AAHY07ABfN1Ec6fmP6GSNLljgdsymIVDWyM`
   - `ADMIN_EMAIL` — `mdsohelahmed0495@gmail.com`
5. Trigger a new deployment (commit to GitHub or retry)
6. Firebase Console → RTDB Rules → set `false`/`false`
7. Firebase Console → Authentication → Authorized domains → add your Pages domain

See **GUIDE_BANGLA.md** for the complete step-by-step guide in Bengali.

## Architecture

```
index.html  ──►  /api/db/*        ──►  Firebase RTDB (rules: false/false)
(TG user)       /api/user/*       ──►  Telegram Bot API
                ↑ Telegram initData verified (HMAC with bot token)

control.html ──►  /api/admin/*    ──►  Firebase RTDB (any path)
(Google auth)    ↑ Google ID token verified against ADMIN_EMAIL
```

## Security model

1. **Firebase RTDB rules** = `".read": false, ".write": false`. No browser can access the database directly.
2. The **Cloudflare Worker** authenticates with the Firebase service account (env var) using a signed JWT → OAuth2 access token → REST API calls.
3. **User endpoints** verify Telegram WebApp `initData` (HMAC-SHA256 with `TELEGRAM_BOT_TOKEN`) and scope all reads/writes to the authenticated user's own paths.
4. **Admin endpoints** verify a Google ID token (Firebase Auth) and check that the email matches `ADMIN_EMAIL`.
5. The bot token is used **only** in the Worker for Telegram Bot API calls.
