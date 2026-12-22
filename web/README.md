# OfficeCLI Web Studio

Mobile-first, iOS Safari-ready web interface for `officecli`. Create, upload, preview, inspect, edit, validate, and download `.docx`, `.xlsx`, and `.pptx` files from your phone or desktop.

## Features
- **Zero-dependency Node.js backend** (`web/server.mjs`) using `execFile` (no shell injection), per-file locking, path-traversal protection, optional passcode auth (`OFFICECLI_WEB_TOKEN`), `HEAD`/`GET` downloads, `/healthz`, `/favicon.ico`, and an allowlisted CLI runner.
- **Mobile-first UI** (`web/public/`) with `viewport-fit=cover`, safe-area insets, `100dvh`, `16px` inputs (prevents iOS focus zoom), dark/light themes, Apple touch icon, PWA manifest, and 5 tabs: **Files**, **Preview**, **Inspect**, **Edit**, and **CLI**.
- **Mobile DOCX preview** via `?fit=1` CSS injection so documents fit cleanly on iPhone widths.

## Local Run
```bash
dotnet build src/officecli/officecli.csproj -c Release
OFFICECLI_WEB_TOKEN=change-me node web/server.mjs
```
Then open `http://127.0.0.1:8080`.

## Deploy

### Render (Blueprint)
1. Push this repo to GitHub.
2. In Render, click **New → Blueprint** and select this repository (`render.yaml`).
3. Copy the auto-generated `OFFICECLI_WEB_TOKEN` from Render's **Environment** tab.

### Fly.io
```bash
fly launch --no-deploy
fly volumes create officecli_data --size 1
fly secrets set OFFICECLI_WEB_TOKEN="$(openssl rand -hex 16)"
fly deploy
```

### Docker Compose
```bash
OFFICECLI_WEB_TOKEN=your-passcode docker compose up -d --build
```
Place behind an HTTPS proxy (Caddy, Cloudflare Tunnel, or Tailscale Serve) before opening in iOS Safari.

### iOS Safari
Open your deployed `https://...` URL in Safari and tap **Share → Add to Home Screen**.
