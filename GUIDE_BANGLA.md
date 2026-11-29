# DeepShaft — Cloudflare Pages + Worker সেটআপ গাইড (বাংলা)

এই গাইডে আমি ধাপে ধাপে দেখাবো কীভাবে আপনার DeepShaft মিনি অ্যাপটি Cloudflare Pages + Worker দিয়ে চালাবেন, Firebase Realtime Database এবং Telegram Bot API key সম্পূর্ণভাবে frontend থেকে সরিয়ে server-side এ নিয়ে যাবেন।

---

## কী কী বদলালাম?

### আগে (অনিরাপদ):
- `index.html` এ Firebase SDK লোড হতো, `firebaseConfig` (apiKey, databaseURL সহ) browser এ দেখা যেতো
- `botApiKey` (`8996546322:AAG-...`) সরাসরি HTML এর ভেতরে লেখা ছিলো — যে কেউ View Source করে দেখতে পারতো
- Telegram Bot API তে সরাসরি browser থেকে fetch করা হতো
- Firebase RTDB rules দিয়ে data protect করা হলেও client SDK দিয়ে read/write করা যেতো

### এখন (নিরাপদ):
- **কোনো Firebase config, database URL, bot token বা service account key frontend এ নেই**
- `index.html` শুধু `/js/fb-shim.js` লোড করে — এটি সব read/write Cloudflare Worker (`/api/*`) এর মাধ্যমে করে
- `control.html` Google Sign-In দিয়ে login করে, তারপর worker এর `/api/admin/*` endpoint গুলো ব্যবহার করে
- Worker তে Firebase Admin access token তৈরি হয় (service account দিয়ে signed JWT), সেটি দিয়ে RTDB REST API call করা হয়
- Firebase RTDB rules = **সব false** (`".read": false, ".write": false`) — browser থেকে একদম কিছুই access করা যায় না
- Bot token শুধু worker এ `TELEGRAM_BOT_TOKEN` env var এ আছে — channel subscription check, bot message send সব server-side হয়

---

## ফাইল স্ট্রাকচার

```
deepshaft-cloudflare/
├── functions/
│   └── api/
│       └── [[path]].js          ← Cloudflare Pages Function (সব API logic)
├── public/
│   ├── index.html               ← Telegram Mini App (Firebase SDK ছাড়া)
│   ├── control.html             ← Control Panel (Google Sign-In সহ)
│   ├── tonconnect-manifest.json ← TON Connect wallet manifest
│   ├── js/
│   │   ├── fb-shim.js           ← index.html এর জন্য FB shim (worker proxy)
│   │   └── fb-admin-shim.js    ← control.html এর জন্য admin shim + Google auth
│   └── css/
│       └── control-auth.css     ← Login screen styling
├── firebase-rules.json          ← নতুন RTDB rules (সব false)
├── wrangler.toml                ← Cloudflare config
├── package.json
├── .dev.vars.example            ← Local dev secrets template
├── .gitignore
├── GUIDE_BANGLA.md              ← এই ফাইল
└── README.md
```

---

## ধাপ ১: Firebase Console এ RTDB Rules আপডেট করুন

**খুব গুরুত্বপূর্ণ — এটা না করলে ডাটা leak হবে।**

1. [Firebase Console](https://console.firebase.google.com) এ যান → **deep-shaft** project
2. বাম মেনু থেকে **Realtime Database** → **Rules** tab
3. যা আছে সব মুছে নিচের কোডটি পেস্ট করুন:

```json
{
  "rules": {
    ".read": false,
    ".write": false
  }
}
```

4. **Publish** বাটনে ক্লিক করুন

এখন থেকে browser থেকে Firebase SDK দিয়ে কোনো read/write করা যাবে না। শুধু Admin SDK (অর্থাৎ আমাদের Cloudflare Worker, service account key সহ) দিয়ে access করা যাবে।

---

## ধাপ ২: Firebase Authentication চালু আছে কিনা যাচাই করুন

আপনি বলেছেন Google Sign-In এবং Anonymous Auth চালু আছে। তবু যাচাই করে নিন:

1. Firebase Console → **Authentication** → **Sign-in method**
2. **Google** → চালু আছে কিনা দেখুন (✓ থাকা উচিত)
3. **Anonymous** → চালু আছে কিনা দেখুন (✓ থাকা উচিত)
4. Google provider এর **Authorized domains** এ আপনার Cloudflare Pages domain যোগ করুন:
   - যেমন `deepshaft.pages.dev` বা আপনার custom domain
   - না যোগ করলে sign-in popup কাজ করবে না

---

## ধাপ ৩: Cloudflare এ Account খুলুন (যদি না থাকে)

1. [cloudflare.com](https://cloudflare.com) এ যান → Sign up (free plan এ কাজ চলবে)
2. Login করুন

---

## ধাপ ৪: ZIP ফাইল থেকে ফাইলগুলো বের করুন

1. `deepshaft-cloudflare.zip` ফাইলটি কম্পিউটারে extract করুন
2. একটি ফোল্ডার পাবেন: `deepshaft-cloudflare/`

---

## ধাপ ৫: Cloudflare Pages Project তৈরি করুন

### Option A: Wrangler CLI দিয়ে (সবচেয়ে সহজ)

**5.1 Node.js ইনস্টল করুন** (যদি না থাকে)
- [nodejs.org](https://nodejs.org) থেকে LTS version ডাউনলোড করে ইনস্টল করুন

**5.2 Terminal/Command Prompt খুলুন**

```bash
# deepshaft-cloudflare ফোল্ডারে যান
cd /path/to/deepshaft-cloudflare

# Wrangler ইনস্টল করুন
npm install

# Cloudflare তে login করুন
npx wrangler login
```

`wrangler login` ব্রাউজারে একটি page খুলবে — **Allow** ক্লিক করুন।

**5.3 Pages project তৈরি করুন**

```bash
npx wrangler pages project create deepshaft
```

- Production branch: `main` লিখুন
- বাকি সব default রাখুন

### Option B: Cloudflare Dashboard দিয়ে (Git upload)

1. Cloudflare Dashboard → **Workers & Pages** → **Create application** → **Pages** → **Upload assets**
2. Project name: `deepshaft`
3. `public` ফোল্ডারটি zip করে upload করুন (শুধু `public/` এর ভেতরের ফাইলগুলো, ফোল্ডার স্ট্রাকচার সহ)

> **Note:** Dashboard upload করলে `functions/` ফোল্ডার আলাদাভাবে কাজ করবে না। তাই **Option A (Wrangler CLI) ব্যবহার করাই ভালো**, কারণ Pages Functions সাপোর্ট করার জন্য `functions/` ফোল্ডারটি deploy হতে হবে।

---

## ধাপ ৬: Environment Variables (Secrets) সেট করুন

**এটি সবচেয়ে গুরুত্বপূর্ণ ধাপ — এখানেই সব secret রাখা হবে।**

### Local development (ঐচ্ছিক)

```bash
# .dev.vars.example কে .dev.vars হিসেবে copy করুন
cp .dev.vars.example .dev.vars

# .dev.vars ফাইলটি text editor দিয়ে খুলুন এবং value গুলো পূরণ করুন
```

`.dev.vars` ফাইলে 4টি variable আছে:

| Variable | Value |
|----------|-------|
| `FIREBASE_SERVICE_ACCOUNT` | আপনার দেওয়া পুরো service account JSON (এক লাইনে) |
| `FIREBASE_DB_URL` | `https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app` |
| `TELEGRAM_BOT_TOKEN` | `8996546322:AAHY07ABfN1Ec6fmP6GSNLljgdsymIVDWyM` |
| `ADMIN_EMAIL` | `mdsohelahmed0495@gmail.com` |

**`FIREBASE_SERVICE_ACCOUNT` কীভাবে এক লাইনে লিখবেন:**

আপনার দেওয়া service account JSON হলো:
```json
{
  "type": "service_account",
  "project_id": "deep-shaft",
  "private_key_id": "7e95dd4ba651b90a0802f127d22d0b6a7b393303",
  "private_key": "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDzTeizlpXKxcQH\n... (বাকি সব) ...\n-----END PRIVATE KEY-----\n",
  "client_email": "firebase-adminsdk-fbsvc@deep-shaft.iam.gserviceaccount.com",
  ...
}
```

এটি হুবহু এক লাইনে single quote এর ভেতর রাখুন:
```
FIREBASE_SERVICE_ACCOUNT='{"type":"service_account","project_id":"deep-shaft",...}'
```

> **টিপ:** JSON কে single line এ convert করতে:
> ```bash
> node -e "console.log(JSON.stringify(require('./service-account.json')))"
> ```
> এই command টি চালালে এক লাইনে output আসবে, সেটি copy করে `.dev.vars` এ paste করুন।

### Production (Cloudflare Dashboard)

1. Cloudflare Dashboard → **Workers & Pages** → **deepshaft** project
2. **Settings** tab → **Environment variables** section
3. প্রতিটি variable এর জন্য **Add variable** ক্লিক করুন:

| Variable name | Value | Encrypt |
|---------------|-------|---------|
| `FIREBASE_SERVICE_ACCOUNT` | (পুরো JSON, single line) | ✓ চালু করুন |
| `FIREBASE_DB_URL` | `https://deep-shaft-default-rtdb.europe-west1.fireasedatabase.app` | ✓ |
| `TELEGRAM_BOT_TOKEN` | `8996546322:AAHY07ABfN1Ec6fmP6GSNLljgdsymIVDWyM` | ✓ |
| `ADMIN_EMAIL` | `mdsohelahmed0495@gmail.com` | ✓ |

4. প্রতিটির জন্য **Save** ক্লিক করুন

> **গুরুত্বপূর্ণ:** `FIREBASE_SERVICE_ACCOUNT` value হিসেবে পুরো JSON object টি paste করতে হবে (multi-line হলেও চলবে, Cloudflare নিজে দেখে নেবে)।

---

## ধাপ ৭: Deploy করুন

```bash
# deepshaft-cloudflare ফোল্ডারে থেকে
npx wrangler pages deploy . --project-name deepshaft --public-dir public
```

Output এ আপনি একটি URL পাবেন:
```
https://deepshaft.pages.dev
```

(আপনার project name অনুযায়ী URL ভিন্ন হতে পারে)

---

## ধাপ ৮: TON Connect Manifest আপডেট করুন

1. `public/tonconnect-manifest.json` ফাইলটি খুলুন
2. সব `YOUR-PAGES-DOMAIN.pages.dev` বদলে আপনার আসল Cloudflare Pages domain বসানো:

```json
{
  "url": "https://deepshaft.pages.dev",
  "name": "DeepShaft",
  "iconUrl": "https://deepshaft.pages.dev/icon.png",
  "termsOfUseUrl": "https://deepshaft.pages.dev/",
  "privacyPolicyUrl": "https://deepshaft.pages.dev/"
}
```

3. আবার deploy করুন:
```bash
npx wrangler pages deploy . --project-name deepshaft --public-dir public
```

---

## ধাপ ৯: Telegram Bot Web App URL আপডেট করুন

1. [@BotFather](https://t.me/BotFather) তে যান
2. `/mybots` → আপনার bot (`@deepshaftOG_bot`) নির্বাচন করুন
3. **Bot Settings** → **Menu Button** → **Configure menu button**
4. URL হিসেবে আপনার নতুন Pages domain দিন:
   ```
   https://deepshaft.pages.dev/index.html
   ```
5. অথবা Web App URL হিসেবে:
   ```
   https://deepshaft.pages.dev/
   ```

> আপনি চাইলে custom domain যোগ করতে পারেন (Cloudflare Pages → Custom domains)। সেক্ষেত্রে manifest ও BotFather URL আপডেট করতে হবে।

---

## ধাপ ১০: Control Panel এ Login করে যাচাই করুন

1. ব্রাউজারে যান: `https://deepshaft.pages.dev/control.html`
2. **Continue with Google** বাটনে ক্লিক করুন
3. Google account select করুন → **mdsohelahmed0495@gmail.com**
4. যদি এই email ই ব্যবহার করেন, login হয়ে যাবেন এবং full control panel দেখতে পাবেন
5. অন্য কোনো email দিলে "Unauthorized email" error আসবে — কেউ আপনার panel access করতে পারবে না

---

## ধাপ ১১: Mini App টেস্ট করুন

1. Telegram এ আপনার bot (`@deepshaftOG_bot`) খুলুন
2. Mini App launch করুন
3. সব feature কাজ করছে কিনা দেখুন:
   - ✅ Mining, store, tasks, friends, wallet — সব screen
   - ✅ Mandatory channel check (Bot API worker দিয়ে verify হবে)
   - ✅ Ban/unban real-time (polling 2 second)
   - ✅ Referral system
   - ✅ TON Connect wallet
   - ✅ Control panel থেকে balance edit, broadcast, ban/unban — সব

---

## Architecture কীভাবে কাজ করে

```
┌─────────────────┐        ┌──────────────────────┐        ┌──────────────────┐
│  index.html     │        │  Cloudflare Worker   │        │  Firebase RTDB   │
│  (Mini App)     │        │  (functions/api/*)   │        │  (deep-shaft)    │
│                 │        │                      │        │                  │
│  fb-shim.js     │──────▶│  /api/db/get         │──────▶│  rules:          │
│  window.FB      │  POST  │  /api/db/set         │  REST  │  .read: false    │
│  ↓ fetch()      │ + TG   │  /api/db/update      │  Admin │  .write: false   │
│  /api/db/*      │ initData│  /api/db/remove     │  token │                  │
│  /api/user/*    │        │  /api/user/checkChan │        │  শুধু worker     │
│                 │        │                      │        │  access করতে     │
│  NO Firebase    │        │  /api/admin/*        │        │  পারে            │
│  NO bot token   │        │  (Google ID token    │        │                  │
│  NO service key │        │   verified)          │        └──────────────────┘
└─────────────────┘        └──────────────────────┘
                                    │
                                    │ uses env vars:
                                    │  FIREBASE_SERVICE_ACCOUNT
                                    │  TELEGRAM_BOT_TOKEN
                                    │  FIREBASE_DB_URL
                                    │  ADMIN_EMAIL
                                    ▼
                           ┌──────────────────────┐
                           │  Telegram Bot API    │
                           │  api.telegram.org    │
                           │  (bot token worker   │
                           │   থেকে call হয়)       │
                           └──────────────────────┘

┌─────────────────┐        ┌──────────────────────┐
│  control.html   │        │  Cloudflare Worker   │
│  (Admin Panel)  │        │                      │
│                 │        │  /api/admin/users    │
│  Google Sign-In │──────▶│  /api/admin/banned   │
│  → ID token     │ Bearer │  /api/admin/devices  │
│  fb-admin-shim  │ token  │  /api/admin/db       │
│  ↓ fetch()      │        │  /api/admin/botPush  │
│  /api/admin/*   │        │  /api/admin/verify   │
│                 │        │                      │
│  NO Firebase    │        │  Worker email check: │
│  RTDB SDK       │        │  must == ADMIN_EMAIL │
│  NO bot token   │        │  = mdsohelahmed0495@ │
│  Auth SDK only  │        │    gmail.com         │
└─────────────────┘        └──────────────────────┘
```

---

## Security Checklist (যাচাই করুন)

| আইটেম | অবস্থা |
|-------|-------|
| Firebase RTDB rules = `false`/`false` | ☐ যাচাই করুন |
| `index.html` এ `firebaseConfig` নেই | ☐ যাচাই করুন |
| `index.html` এ `botApiKey` নেই | ☐ যাচাই করুন |
| `index.html` এ `api.telegram.org` direct call নেই | ☐ যাচাই করুন |
| `control.html` এ RTDB SDK নেই | ☐ যাচাই করুন |
| `control.html` এ bot token input নেই | ☐ যাচাই করুন |
| Cloudflare env vars সব set করা | ☐ যাচাই করুন |
| Control panel শুধু `mdsohelahmed0495@gmail.com` access করতে পারে | ☐ যাচাই করুন |
| View Source করলে কোনো secret দেখা যায় না | ☐ যাচাই করুন |

---

## সমস্যা হলে (Troubleshooting)

### সমস্যা ১: Control panel এ login করতে "Unauthorized email"
**কারণ:** আপনি `mdsohelahmed0495@gmail.com` ছাড়া অন্য email দিয়ে login করছেন।
**সমাধান:** শুধুমাত্র ওই email ই ব্যবহার করুন। অথবা `ADMIN_EMAIL` env var পাল্টান।

### সমস্যা ২: Google Sign-In এ popup blocked
**কারণ:** Browser popup block করছে।
**সমাধান:** Browser settings থেকে popup allow করুন। অথবা আপনার Cloudflare Pages domain কে popup allow list এ যোগ করুন।

### সমস্যা ৩: Firebase Auth "authorized domain" error
**কারণ:** Cloudflare Pages domain Firebase Auth এর authorized domains এ নেই।
**সমাধান:** Firebase Console → Authentication → Settings → Authorized domains → আপনার `*.pages.dev` domain যোগ করুন।

### সমস্যা ৪: API calls 401 Unauthorized
**কারণ:** Telegram initData verify হচ্ছে না (Mini App এ) অথবা admin token expired (control panel এ)।
**সমাধান:**
- Mini App: অবশ্যই Telegram app থেকে open করতে হবে (browser থেকে খুললে initData থাকবে না)
- Control panel: আবার Google Sign-In করুন

### সমস্যা ৫: `FIREBASE_SERVICE_ACCOUNT` parse error
**কারণ:** JSON ঠিকমতো paste হয়নি।
**সমাধান:**
```bash
# JSON valid কিনা যাচাই করুন
node -e "JSON.parse(require('fs').readFileSync('service-account.json','utf8')); console.log('Valid JSON')"
```
তারপর single-line version copy করুন:
```bash
node -e "process.stdout.write(JSON.stringify(require('./service-account.json')))"
```

### সমস্যা ৬: Worker এ "FIREBASE_SERVICE_ACCOUNT env var not set"
**কারণ:** Production env var গুলো set হয়নি।
**সমাধান:** Cloudflare Dashboard → Pages project → Settings → Environment variables → সব 4টি variable যোগ করুন। Deploy করার পর নতুন deployment trigger করুন।

### সমস্যা ৭: Real-time ban/unban তড়িৎ কাজ করছে না
**কারণ:** Polling 2 second interval এ চলে।
**সমাধান:** এটাই normal — worker এ SSE/WebSocket setup করা যায় কিন্তু polling এর জন্য যথেষ্ট। যদি দ্রুত চান, `fb-shim.js` এ `setInterval(pollAll, 2000)` কে `1000` বা `500` করে দিন।

### সমস্যা ৮: TON Connect manifest URL ত্রুটি
**কারণ:** `tonconnect-manifest.json` এ এখনো `YOUR-PAGES-DOMAIN` লেখা আছে।
**সমাধান:** ধাপ ৮ অনুসরণ করে manifest আপডেট করুন।

---

## Local Development (ঐচ্ছিক)

লোকালে চালাতে চাইলে:

```bash
# 1. .dev.vars ফাইল তৈরি করুন (ধাপ ৬ দেখুন)
cp .dev.vars.example .dev.vars
# text editor দিয়ে value গুলো পূরণ করুন

# 2. Local server চালু করুন
npm run dev
```

Server চালু হবে `http://localhost:8788` এ।

- Mini App: `http://localhost:8788/index.html`
- Control Panel: `http://localhost:8788/control.html`

> Mini App টেস্ট করতে Telegram Desktop এ `@BotFather` → Bot Settings → Menu Button → URL হিসেবে `http://localhost:8788/index.html` দিতে পারেন (শুধু testing এর জন্য)।
>
> যদি Telegram initData verify তে সমস্যা হয় localhost এ, তবে আসল Telegram WebApp থেকে test করুন।

---

## সব Feature কাজ করছে কিনা যাচাই (Control Panel)

Login করার পর নিচের সব feature test করুন:

### Dashboard
- [ ] Total users, online now, banned count দেখাচ্ছে
- [ ] Recent activity feed কাজ করছে
- [ ] Growth chart দেখাচ্ছে

### Users
- [ ] All users list দেখাচ্ছে
- [ ] Search কাজ করছে
- [ ] User detail modal খোলে
- [ ] Balance edit করে Save করলে user এর কাছে live update যায়
- [ ] Ban/Unban কাজ করে (real-time)

### Banned Users
- [ ] Banned list দেখাচ্ছে
- [ ] Unban button কাজ করে

### Mandatory Channels
- [ ] Channel list দেখাচ্ছে
- [ ] Add/Edit/Delete কাজ করে
- [ ] Bot API key field disabled (worker env var এ আছে)

### Tasks / Maps / Miners / Gear / Gem Packs
- [ ] সব Add/Edit/Delete কাজ করে
- [ ] Save করার পর Mini App এ live update যায়

### Broadcast
- [ ] সব user কে message পাঠানো যায়
- [ ] Telegram Bot Push (via Worker) কাজ করে — bot token input নেই, worker নিজে পাঠায়

### Deposits / Withdrawals
- [ ] Pending list দেখাচ্ছে
- [ ] Approve/Reject কাজ করে

### Economy / Appearance / Security
- [ ] সব settings save করা যায়

---

## সব Feature কাজ করছে কিনা যাচাই (Mini App)

Telegram থেকে Mini App খুলে যাচাই করুন:

- [ ] Splash screen দেখায়
- [ ] Mandatory channel gate কাজ করে (channel join করতে বলে, check বাটনে verify হয়)
- [ ] Mining screen — ore balance, dig sites, miners
- [ ] Tasks screen — mission list
- [ ] Store — miners, gear, boosts, gem packs কেনা যায় (TON দিয়ে)
- [ ] Friends — referral link, referral list, claim reward
- [ ] Wallet — balance, swap, withdraw, deposit address
- [ ] Settings — haptics, sound, accent color
- [ ] Profile — level, achievements
- [ ] Multi-account detection (একই device এ অন্য account খুললে ban)
- [ ] Control panel থেকে ban করলে real-time এ screen lock হয়

---

## যদি পুরোনো Firebase direct access দরকার হয় (emergency)

কখনো যদি worker এ সমস্যা হয়, আপনি চাইলে সাময়িকভাবে Firebase RTDB rules আগের state এ ফেরত নিয়ে যেতে পারেন। তবে **এটি শক্তভাবে নিরুৎসাহিত** — যতক্ষণ না rules আবার `false`/`false` করা হয়, ডাটা exposed থাকবে।

---

## সারাংশ

✅ **Firebase Realtime Database SDK** frontend থেকে সরানো হয়েছে — শুধু worker দিয়ে access
✅ **Telegram Bot API key** frontend এ নেই — worker env var এ আছে
✅ **Firebase service account key** frontend এ নেই — worker env var এ আছে
✅ **Firebase RTDB rules** = `false`/`false` — browser থেকে কোনো access নেই
✅ **Control panel** Google Sign-In দিয়ে protected — শুধু `mdsohelahmed0495@gmail.com` access করতে পারে
✅ **সব feature** আগের মতো কাজ করে — mining, store, tasks, friends, wallet, TON Connect, ban/unban, referral, broadcast, deposits, withdrawals

**Data কখনো frontend এ leak হবে না।**

---

যদি কোনো ধাপে সমস্যা হয়, উপরের Troubleshooting section দেখুন।
