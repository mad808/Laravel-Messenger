# Family Messenger

Real-time Messenger & PWA built with **Node.js, Express, EJS, and WebSockets (`ws`)**.

## Project Structure

```
messenger/
├── backend/                  # Server logic, API/Web routes, WebSocket hub, security & i18n
│   ├── server.ts             # Entry point (HTTP + /ws WebSocket server on port 3000)
│   ├── store.ts              # In-memory seeded store & media bootstrap
│   ├── security.ts           # Captcha, CSRF, rate-limiting, XSS-safe linkifier, snow season
│   ├── helpers.ts            # Privacy-aware serialization, uploads, template helpers
│   ├── middleware.ts         # Session, auth, admin & CSRF middleware
│   ├── realtime.ts           # WebSocket presence & conversation broadcaster
│   ├── i18n.ts               # Multi-language loader (en, ru, tk)
│   ├── types.ts              # TypeScript interfaces
│   ├── routes/
│   │   ├── auth.ts           # 2-way Login (Password + OTP), Register, Password Reset, Captcha
│   │   ├── front.ts          # Chats, Groups, Stories, Contacts, Profile, Subscriptions, FAQs
│   │   └── admin.ts          # Dashboard, Users, Plans, Payments, Stories, Settings
│   └── lang/                 # Translation JSON files (en.json, ru.json, tk.json)
├── frontend/                 # Templates, static assets, PWA & uploads
│   ├── views/                # EJS templates (auth, front, admin, partials, errors)
│   └── public/               # Bootstrap 5 CSS/JS, snow.js, realtime.js, pwa.js, sw.js, icons
├── package.json
├── tsconfig.json
└── .env.example
```

## Run Locally

```bash
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:3000`.
- **Admin Login**: `+99362240774` / `241124@wedding`
- **Dev OTP Code**: `111111` (when `APP_ENV=local` or `development`; production uses random 6-digit OTPs).

## Run on Ubuntu Server (Nginx + PM2)

```bash
npm install
npm run build
NODE_ENV=production APP_ENV=production PORT=3000 SESSION_SECRET="your-long-secret" pm2 start npx --name messenger -- tsx backend/server.ts
pm2 save
```

Proxy both HTTP and WebSocket (`/ws`) traffic in Nginx to `http://127.0.0.1:3000`.
