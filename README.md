# DeepShaft - Cloudflare Worker + Pages (secured)

This package migrates DeepShaft so that **no secret ever reaches the browser**:

- The Firebase Realtime Database SDK and config are **removed** from the frontend.
- The Telegram Bot API key is **removed** from the frontend.
- The Firebase service account private key, the database URL, and the bot token
  live **only** in encrypted Cloudflare environment variables (secrets).
- Firebase RTDB rules are **locked** (`read:false`, `write:false`) so even the
  public Firebase Web API key cannot read or write any data.
- A single Cloudflare Worker (`worker/worker.js`) is the only thing that talks
  to Firebase (as the service account, which bypasses rules) and to the Telegram
  Bot API. The frontend calls `/api/*` on the same domain.

## Layout

```
deepshaft-cloudflare-migration/
├── worker/
│   ├── worker.js          # Cloudflare Worker - secure backend (FB + Bot + auth)
│   └── (wrangler.toml is at the project root, below)
├── public/                # static frontend, served by the same Worker (Static Assets)
│   ├── index.html         # mini app - no firebase config, no bot key
│   └── control.html       # control panel - Google Sign-In gate, no firebase DB SDK
├── firebase/
│   └── database.rules.json  # LOCKED rules (read:false / write:false)
├── wrangler.toml          # Worker + Static Assets config
├── package.json
└── গাইড_Bangla.docx       # full step-by-step guide in Bangla (read this first)
```

## Quick start

1. Read `গাইড_Bangla.docx` (or the PDF) - it has every step with screenshots-level detail.
2. `npm install` (installs wrangler)
3. `wrangler login`
4. Set the 6 secrets (see guide):
   `wrangler secret put BOT_API_KEY` etc.
5. `wrangler deploy`
6. Apply `firebase/database.rules.json` in the Firebase console.
7. Open `https://deepshaft.<your-subdomain>.workers.dev/control.html` and sign in
   with the admin Google account (`mdsohelahmed0495@gmail.com`).

## What changed vs. the old version

| Thing | Before | After |
|---|---|---|
| Firebase DB SDK in browser | yes | **removed** |
| Firebase DB URL in browser | yes | **removed** |
| Bot API key in browser | yes (in `mandatoryTasks.botApiKey`) | **removed** |
| Firebase Web API key in browser | yes | only in `control.html`, for Google sign-in (public, safe - DB rules are locked) |
| DB reads/writes | direct from browser | through `/api/fb/*` on the worker |
| Telegram Bot API calls | direct from browser | through `/api/bot/*` on the worker |
| Control panel access | open (no auth) | Google Sign-In, worker checks the admin email |
| Firebase RTDB rules | open | `read:false`, `write:false` |

All existing features (mining, tasks, store, friends, referrals, ban/unban,
broadcast, deposits/withdrawals, leaderboard, etc.) work exactly as before -
they just route through the worker now.
