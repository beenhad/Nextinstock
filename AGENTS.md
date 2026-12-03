# Nextinstock

Read ~/code/home/AGENTS.md first (maintainer's standing rules).

Next restocks a single eBay listing: when a copy sells, the next queued copy goes live on the same item number. Next.js 16 app plus a background worker. Runs on the seller's own Mac; the public site (nextinstock.com, `/` and `/docs`) is the same codebase.

**This repo is public.** Never commit keys, `.env.local`, buyer data, or the data folder.

## Layout
- `src/app`: landing page, `/docs`, `/tool` (local only), API routes.
- `src/lib/server`: eBay client, SQLite database (`node:sqlite`), worker, Discord alerts.
- `scripts/`: local setup/start, restock worker, demo and README asset recorders (Playwright + ffmpeg).
- `public/demos`, `.github/readme`: media used by the landing page and README.

## Run locally
```
npm ci
npm run setup:local   # creates .env.local and a private data folder
npm run build
npm run start:local   # app + worker on http://127.0.0.1:3000/tool
```
Dev: `npm run dev`, worker separately with `npm run worker`.
Checks: `npm run check` (tsc), `npm test` (node test runner via tsx), `npm run build`.

## Deploy
The site deploys to Vercel from `main` (production: nextinstock.com). The hosted build blocks tool routes. Never push to main: branch, open a PR, merge with a merge commit.

## Env vars (names only; see `.env.example`)
- eBay: `EBAY_APP_ID`, `EBAY_CERT_ID`, `EBAY_REDIRECT_RU_NAME`, `EBAY_REFRESH_TOKEN`
- App: `NEXTINSTOCK_STORAGE_DRIVER`, `NEXTINSTOCK_DATA_DIR`, `NEXTINSTOCK_EBAY_WRITE_MODE` (`dry-run` default), `NEXTINSTOCK_POLL_SECONDS`, `NEXTINSTOCK_RESTOCK_DELAY_SECONDS`, `NEXTINSTOCK_ITEM_ID`, `NEXTINSTOCK_PUBLIC_URL`
- Demo recording only: `CHROME_PATH`, `NEXTINSTOCK_CAPTURE_URL`
- Set by Vercel: `VERCEL`
