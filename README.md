# Mali — Personal Finance & Tasks PWA

Mali is a calm, mobile-first Progressive Web App for personal finance management with integrated tasks, built with React, TypeScript, Vite, Tailwind CSS, Firebase (Auth + Firestore offline persistence), and a companion Cloudflare Worker (Hono + KV + R2 + Queues + Cron).

## Project Structure

- `/src`, `/public`, `/index.html` — Frontend React + Vite PWA (mounted at root for AI Studio & Cloudflare Pages)
- `/shared` — Shared Zod schemas, TypeScript types, integer money math & rules engine, i18n strings, and Vitest unit tests
- `/worker` — Cloudflare Worker (Hono) for Firebase ID token verification (JWKS), Web Push (VAPID), Cron Triggers, Queues, R2 30-day reset snapshots, KV rate limits/tokens, and Resend email reports
- `/firebase` & `/firestore.rules` — Hardened Firestore security rules, composite indexes, security specification, and rules tests
- `/scripts` — `generate-pwa-icons.mjs` for regenerating all PNG/maskable PWA icons from `public/icon.svg`

## Setup & Local Development

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure Firebase**
   - Enable **Google Sign-In** in Firebase Authentication.
   - Create a Firestore database and deploy `/firestore.rules` and `/firebase/firestore.indexes.json`.
   - Set `VITE_FIREBASE_*` environment variables in `.env` (or Cloudflare Pages / CI), or keep a local gitignored `firebase-applet-config.json` (see `.env.example`).

3. **Run frontend dev server**
   ```bash
   npm run dev
   ```

4. **Run unit tests**
   ```bash
   npm test
   ```

5. **Swap logo & regenerate PWA icons**
   - Replace `public/icon.svg` and `src/components/Logo.tsx`.
   - Run:
     ```bash
     npm run icons:generate
     ```

## Cloudflare Worker & Pages Deployment

1. **Create Cloudflare resources (optional — auto-created by CI / Wrangler v4)**
   ```bash
   npx wrangler r2 bucket create mali-reset-archives
   npx wrangler queues create mali-notifications-and-reports
   ```
   `MALI_KV` is defined by binding name only in `worker/wrangler.toml` and is automatically provisioned on `wrangler deploy`.

2. **Generate VAPID keys for Web Push**
   ```bash
   npx web-push generate-vapid-keys
   ```

3. **Set Worker secrets**
   ```bash
   cd worker
   npx wrangler secret put FIREBASE_PROJECT_ID
   npx wrangler secret put VAPID_PUBLIC_KEY
   npx wrangler secret put VAPID_PRIVATE_KEY
   npx wrangler secret put VAPID_SUBJECT
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put ENCRYPTION_KEY
   ```

4. **Deploy Worker & Frontend**
   ```bash
   npx wrangler deploy
   npm run build
   npx wrangler pages deploy dist --project-name mali
   ```

## GitHub Actions Auto-Deploy (Cloudflare Worker + Resend)

The workflow `.github/workflows/deploy-worker.yml` runs on every push to `main` touching `worker/**` or `shared/**` (or manually via **Run workflow**).

1. **Resend Email Setup**
   - Create an API key in [Resend](https://resend.com/api-keys) and verify your sending domain (e.g. `reports@yourdomain.com`, or use `Mali <onboarding@resend.dev>` for testing).

2. **Add GitHub Repository Secrets** (`Settings → Secrets and variables → Actions`)
   - `CLOUDFLARE_API_TOKEN` (Cloudflare token with Workers Scripts, KV, R2, Queues edit permissions)
   - `CLOUDFLARE_ACCOUNT_ID`
   - `FIREBASE_PROJECT_ID`
   - `RESEND_API_KEY`
   - `EMAIL_FROM` (e.g. `Mali <reports@yourdomain.com>`)
   - `VAPID_PUBLIC_KEY`
   - `VAPID_PRIVATE_KEY`
   - `VAPID_SUBJECT` (e.g. `mailto:you@yourdomain.com`)
   - `ENCRYPTION_KEY`

