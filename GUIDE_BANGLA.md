# DeepShaft — Cloudflare Pages + Worker সেটআপ গাইড (বাংলা)

**শুধু GitHub + Cloudflare Dashboard + Firebase Console দিয়ে সব হবে। কোনো Node.js, terminal, বা command লাগবে না।**

---

## ফাইল স্ট্রাকচার (সম্পূর্ণ flat)

```
deepshaft-cloudflare/
├── functions/
│   └── api/
│       └── [[path]].js          ← Cloudflare Worker (API backend)
├── build.sh                     ← Build script (Cloudflare এটা চালাবে)
├── index.html                   ← Mini App (সব JS inline, self-contained)
├── control.html                 ← Control Panel (Google Sign-In সহ)
├── tonconnect-manifest.json
├── firebase-rules.json
├── package.json
├── .dev.vars.example
├── .gitignore
├── GUIDE_BANGLA.md
└── README.md
```

---

## ধাপ ১: ZIP extract করুন

1. `deepshaft-cloudflare.zip` কম্পিউটারে extract করুন
2. `deepshaft-cloudflare` ফোল্ডার পাবেন

---

## ধাপ ২: GitHub Repository তৈরি করুন

1. [github.com](https://github.com) → login করুন
2. **New repository** ক্লিক করুন
   - Repository name: `deepshaft`
   - **Private** রাখুন
   - **Create repository** ক্লিক করুন

3. ZIP এর ভেতরের সব ফাইল GitHub-এ আপলোড করুন:
   - Repository পেজে **uploading an existing file** লিংকে ক্লিক করুন
   - `functions/` folder সহ সব ফাইল drag-drop করুন
   - **Commit changes** ক্লিক করুন

> **গুরুত্বপূর্ণ:** `functions/api/[[path]].js` এবং `build.sh` ফাইল অবশ্যই আপলোড হতে হবে।

---

## ধাপ ৩: Cloudflare Pages Project তৈরি করুন

1. [dash.cloudflare.com](https://dash.cloudflare.com) → login করুন
2. বাম মেনু → **Workers & Pages**
3. **Create** বাটন → **Pages** tab → **Connect to Git**

4. **GitHub** ক্লিক করুন → Cloudflare কে GitHub access authorize করুন
5. আপনার `deepshaft` repository নির্বাচন করুন → **Begin setup**

6. Setup এ ঠিক এই value গুলো দিন:

| Field | Value |
|-------|-------|
| **Project name** | `deepshaft` |
| **Production branch** | `main` (বা `master`) |
| **Framework preset** | `None` |
| **Build command** | `bash build.sh` |
| **Build output directory** | `dist` |
| **Root directory** | *(খালি)* |

> **গুরুত্বপূর্ণ:**
> - Build command = `bash build.sh` (হুবহু এভাবে লিখুন)
> - Build output directory = `dist` (ছোট হাতের)
> - `build.sh` ফাইলটি আপনার repository তে আছে — এটা সব static ফাইল `dist/` ফোল্ডারে কপি করবে, `functions/` কে বাদ দেবে (Cloudflare সেটা root থেকে নেয়)

7. **Save and Deploy** ক্লিক করুন

---

## ধাপ ৪: Environment Variables (Secrets) সেট করুন

**এটি সবচেয়ে গুরুত্বপূর্ণ ধাপ — এখানে সব secret রাখা হবে।**

1. Cloudflare Dashboard → **Workers & Pages** → আপনার `deepshaft` project
2. **Settings** tab → **Environment variables**
3. প্রতিটি variable **Add** ক্লিক করে যোগ করুন:

### Variable ১: FIREBASE_SERVICE_ACCOUNT
- **Type**: Text
- **Variable name**: `FIREBASE_SERVICE_ACCOUNT`
- **Value**: আপনার দেওয়া পুরো service account JSON

```json
{
  "type": "service_account",
  "project_id": "deep-shaft",
  "private_key_id": "7e95dd4ba651b90a0802f127d22d0b6a7b393303",
  "private_key": "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDzTeizlpXKxcQH\nX8hUO0Wb/oxISUcjShfLNOYVp4K/1bTUgn6DY4TN4U4cpqUqRl7GEk1J4aUN7DCF\nJfZfdkhxqbx4hA37XMGCgdDOfb+Y+JAS0Us1+LmZRWJIK05aIHQrkUG2Um0MrG0C\nNR5/mMLAWA5j9vcV/y9ZlOHREDd8SqKptv0Caiwu/zW5wfqfkJ8oiUrQDpFApNDb\nE7HeUanf/LfdOwQrpNM0G9PSL5aK+FEgXz/hfnXlU00+87j87qaI2YZ72vH0nNBj\nA1sHTOygIkeHcksqy2hLOE544qHArgJh+Wi3XyGZkFqpvmOYREGoF8VmmZzEMRnu\nHPEHj067AgMBAAECggEAdI2W8ykpGtlAfhPZYNiAESmQxDQuWu5slZECw87aKNHU\nbZURzBlJjmLnS3xdVPIfBp3P3pu0uQWzfKVh7/s22xRn0AfattaJcN6FS9YbiclR\nI2KVuAYtywnc+huczjoLzK8qHpA/4zlagxs1QATLDt9gDW1KkoQLh8t1nfQ50FT1\nlT338x+eR4aTnc8dV6RWxQuIaXz0X+5kliXLeVqRqmN8RqYNwfRkHh9zXxaTfc5b\nmTQOdY9JxdVLmYzFQgndILWGOeZuFc1P1WHi2cD7Z74ROzwutUczcEh0tQkDlJh5\nNQQXL0y0/e4Lodg33tUbhqJ5AI7OSr3IueJz41E64QKBgQD8Dhscdksbszf+CkaB\nRqfuJlQd2KfaUKI4VshMwpimB6cyvZ3r/BGe73PAmdVsck1C01qj2//peqKlRqxI\n/hfnhu578YdqPTIjSGqhAl3DCH/TFIPzcwRRWcxpnyRynL0QYqfR4rVwtHqf/I6n\nOsWKfk9nLqnCFVD77MOZJ1dhkQKBgQD3HL3tZ90BFEEMOHuN5+tWk2gNzQ/TLzs0\ntqr3AFtjhKm26WbuYzS6u/z0tgQ2/j3kjAUX4ugLXBwf3rRe22Iwa0oBTm24sEEN\nWZkTS0PoS8fbtfigIZpqTqpKKXwZB4xGjVIw4livZb/HnCMn//FDI8PSK6RbJcM3\nDKYyuB2FiwKBgEqpjwRWUhdJdjuNJadjm5jix6XzqHz1x6eypTB/sCH2QGO6YU4m\n471Vps8Vgm/WR+aUntPM9jhd+FHG5n/UrJYLlRcny3n/2Js090jsX4PHP73x5Mg3\neL70P6XF21EL9sEkyBtW8XIKNAyyDjuhICTPF4wz+VshX1TQpHv4eFzRAoGBALfx\nnS9rcQesm/8MzGwFhxkbAQnE61K4hcnnb7wNd/nMdsjBVO1+y3F1HgbKtrh46HmI\nAQKW1UQffI/8pyc1BxIjyyLNzr779HCLkXbbP+FbB5p1Cm2oldksVXZ/CvFWvQSH\njfb1hi6J/wgHIeRUkLL5nHqGIgH3SilgMRbwFomhAoGBAKg0glAub8EY1slwvRio\nvOl1KtFdURMyoi9A8PSqZfYn/PgGlLJVj9bmyBV8MpHMOWrUBkdMD+yKfq04M5f9\nU0Y+z+l3hYzpYqNj6/nqC7mkjNwGmVhVvO+o38+2r4ihIgNlx8hi0uMR5hjfHg6u\nS1sKrdzYYZAg1NOjHuCuxImh\n-----END PRIVATE KEY-----\n",
  "client_email": "firebase-adminsdk-fbsvc@deep-shaft.iam.gserviceaccount.com",
  "client_id": "112663775900904005374",
  "auth_uri": "https://accounts.google.com/o/oauth2/auth",
  "token_uri": "https://oauth2.googleapis.com/token",
  "auth_provider_x509_cert_url": "https://www.googleapis.com/oauth2/v1/certs",
  "client_x509_cert_url": "https://www.googleapis.com/oauth2/v1/metadata/x509/firebase-adminsdk-fbsvc%40deep-shaft.iam.gserviceaccount.com",
  "universe_domain": "googleapis.com"
}
```

### Variable ২: FIREBASE_DB_URL
- **Type**: Encrypted text
- **Value**: `https://deep-shaft-default-rtdb.europe-west1.firebasedatabase.app`

### Variable ৩: TELEGRAM_BOT_TOKEN
- **Type**: Encrypted text
- **Value**: `8996546322:AAHY07ABfN1Ec6fmP6GSNLljgdsymIVDWyM`

### Variable ৪: ADMIN_EMAIL
- **Type**: Encrypted text
- **Value**: `mdsohelahmed0495@gmail.com`

---

## ধাপ ৫: নতুন Deployment Trigger করুন

Environment variables সেট করার পর:

1. GitHub-এ যেকোনো ফাইল খুলুন (যেমন `README.md`)
2. ✏️ Edit ক্লিক করুন → শেষে একটি স্পেস যোগ করুন
3. **Commit changes** ক্লিক করুন

GitHub এ commit করলে Cloudflare স্বয়ংক্রিয়ভাবে নতুন deployment শুরু করবে।

---

## ধাপ ৬: Firebase RTDB Rules আপডেট করুন (গুরুত্বপূর্ণ)

1. [console.firebase.google.com](https://console.firebase.google.com) → **deep-shaft** project
2. **Realtime Database** → **Rules** tab
3. সব মুছে এই কোড পেস্ট করুন:

```json
{
  "rules": {
    ".read": false,
    ".write": false
  }
}
```

4. **Publish** ক্লিক করুন

---

## ধাপ ৭: Firebase Auth Authorized Domains যোগ করুন

1. Firebase Console → **Authentication** → **Settings** tab
2. **Authorized domains** → **Add domain**
3. আপনার Cloudflare Pages domain যোগ করুন: `deepshaft.pages.dev`

---

## ধাপ ৮: TON Connect Manifest আপডেট করুন

1. GitHub-এ `tonconnect-manifest.json` ফাইল খুলুন
2. ✏️ Edit ক্লিক করুন
3. `YOUR-PAGES-DOMAIN.pages.dev` বদলে আপনার আসল Cloudflare domain বসানো:

```json
{
  "url": "https://deepshaft.pages.dev",
  "name": "DeepShaft",
  "iconUrl": "https://deepshaft.pages.dev/icon.png",
  "termsOfUseUrl": "https://deepshaft.pages.dev/",
  "privacyPolicyUrl": "https://deepshaft.pages.dev/"
}
```

4. **Commit changes** ক্লিক করুন

---

## ধাপ ৯: Telegram Bot Web App URL আপডেট করুন

1. Telegram-এ [@BotFather](https://t.me/BotFather) খুলুন
2. `/setmenubutton` command পাঠান → bot নির্বাচন করুন
3. URL দিন: `https://deepshaft.pages.dev/`

---

## ধাপ ১০: টেস্ট করুন

### সঠিক build log এমন হবে:

```
Success: Finished initializing build environment
Cloning repository...
Executing user deploy command: bash build.sh
Build complete — dist/ contains:
index.html
control.html
tonconnect-manifest.json
package.json
firebase-rules.json
Success: Uploaded 6 files
Success: Built site
Deploying...
Success: Deployment complete
```

### Mini App test:
1. Telegram-এ bot খুলুন → Mini App launch করুন
2. Mining screen দেখা উচিত

### Control Panel test:
1. `https://deepshaft.pages.dev/control.html` খুলুন
2. **Continue with Google** → `mdsohelahmed0495@gmail.com` দিয়ে login

### API test:
- `https://deepshaft.pages.dev/api/admin/verify` খুলুন
- `{"error":"No token"}` দেখাবে — Worker কাজ করছে

---

## সমস্যা হলে

### "Hello World" দেখাচ্ছে
**কারণ:** Build command ভুল বা `dist/` খালি।
**সমাধান:**
1. Cloudflare Pages → Settings → Build & deployments
2. Build command = `bash build.sh` (ঠিক এভাবে)
3. Build output directory = `dist`
4. নতুন deployment retry করুন

### Build log এ "for f in ;" error
**কারণ:** `*` হারিয়ে গেছে।
**সমাধান:** `build.sh` ফাইলটি ব্যবহার করুন — এতে `*` সুরক্ষিত আছে। Build command = `bash build.sh`

### Control panel এ "Unauthorized email"
শুধু `mdsohelahmed0495@gmail.com` দিয়ে login করুন।

### Firebase Auth "unauthorized domain"
Firebase Console → Authentication → Settings → Authorized domains → আপনার domain যোগ করুন।

### API error 500
Cloudflare Pages → Settings → Environment variables এ ৪টি variable যাচাই করুন।

---

## Cloudflare Pages Settings (চূড়ান্ত যাচাই)

| Field | Value |
|-------|-------|
| **Production branch** | `main` |
| **Build command** | `bash build.sh` |
| **Build output directory** | `dist` |
| **Deploy command** | *(খালি)* |
| **Root directory** | *(খালি)* |
| **Environment variables** | ৪টি (FIREBASE_SERVICE_ACCOUNT, FIREBASE_DB_URL, TELEGRAM_BOT_TOKEN, ADMIN_EMAIL) |

---

## ZIP ফাইল

[deepshaft-cloudflare.zip](/home/z/my-project/download/deepshaft-cloudflare.zip)
