# AIO Scraper Worker (OSS)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aioscraper/aioscraper-worker-oss)

![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-Edge%20Router-E36002?logo=hono&logoColor=white)
![Auth](https://img.shields.io/badge/Auth-Keyless%20OSS-16A34A)

**AIO Scraper Worker (OSS)** is a high-speed, edge-native multi-platform REST API built with **Hono** and **TypeScript** for **Cloudflare Workers**. It exposes unified JSON endpoints across **27 platforms**—including search, feeds, media/stream extraction, social media downloading, and standardized tube-compatible endpoints—with **zero database dependencies and no API key required**.

---

## Key Features

- **One-Click Edge Deployment:** Deploy your own isolated Cloudflare Worker instance in seconds with no external database or auth setup.
- **Keyless Open-Source Access:** Every endpoint is open and ready to call directly (`?key=` and `x-api-key` gates are removed).
- **27 Integrated Platforms:** Covers search, social feeds, galleries, stories/comics, live streams, tube video/shortz feeds, and multi-mirror social downloading.
- **Built-in Failover & Proxy Resilience:** Automatic mirror rotation and proxy fallbacks for upstream resilience.
- **Standardized Tube & Downloader Contracts:** Unified `/v1/tube`, `/v1/tube-detail`, `/v1/tube-shorts`, and `/downloader/v1/download` schemas for seamless client integration.
- **CORS Enabled:** Ready for direct browser, mobile, and server-to-server requests out of the box.

---

## Quick Start

### Option 1: One-Click Deploy (Recommended)

Click the **Deploy to Cloudflare Workers** button at the top of this page to fork and deploy directly to your Cloudflare account.

### Option 2: Local Development

```bash
git clone https://github.com/aioscraper/aioscraper-worker-oss.git
cd aioscraper-worker-oss
npm install
npm run dev
```

Your local worker will start at `http://localhost:8787`.

### Option 3: Manual Deploy with Wrangler

```bash
npm install
npx wrangler login
npx wrangler deploy
```

### Optional Environment Variables

| Variable | Required | Description |
| :--- | :---: | :--- |
| `NOTRACK_SESSION_POOL` | No | Comma-separated NoTrack session cookies for `/notrack/v1/search`. |
| `SESSION_POOL` | No | Fallback comma-separated session pool if `NOTRACK_SESSION_POOL` is unset. |

---

## Quick API Examples

```bash
# Health & service metadata
curl https://your-worker.workers.dev/
curl https://your-worker.workers.dev/health

# Web search
curl "https://your-worker.workers.dev/notrack/v1/search?q=cloudflare+workers"

# Imgur gallery feed
curl "https://your-worker.workers.dev/imgur/v1/gallery?section=hot&sort=viral&page=1"

# Reddit subreddit posts
curl "https://your-worker.workers.dev/reddit/v1/posts?sub=pics&sort=hot&limit=10"

# Social media downloader (auto-detect + mirror failover)
curl -X POST https://your-worker.workers.dev/downloader/v1/download \
  -H "Content-Type: application/json" \
  -d '{"url":"https://x.com/Susasmita07/status/2135988357444583670","type":"auto","format":".mp4"}'
```

---

## Supported Platforms (27)

| Category | Platforms |
| :--- | :--- |
| **Search & Social** | `notrack`, `reddit`, `imgur`, `scored` |
| **Downloader** | `downloader` (multi-mirror failover: `genspark`, `turboscribe`, `snapwc`, `snapany`, `vidssave`, `vidssave-net`, `x-downloader`) |
| **Stories, Comics & Manga** | `desitales2`, `kkstories`, `hentai20`, `allporncomic` |
| **GIFs & Short Clips** | `gifcandy`, `porngif-xxx`, `porngifs`, `tikporn`, `fyptt`, `fikfap`, `kamareels3` |
| **Video & Live** | `xhamster`, `joporn`, `camsoda`, `javguru`, `xmovix`, `noodlemagazine`, `cartoonporn`, `milfnut`, `fapnut`, `aznude`, `azmen` |

Call `GET /` on your deployed worker for the complete live list of all mounted endpoints.

---

## Share Your Community Worker

Once deployed, you can verify and register your `https://*.workers.dev` URL so it appears in the public community worker pool (`/workers.json`):

- **Main Docs Portal:** [aioscraper.pages.dev/community-workers](https://aioscraper.pages.dev/community-workers)
- **GitHub Pages Docs:** [aioscraper.github.io/community-workers](https://aioscraper.github.io/community-workers/)

Submitted URLs are automatically verified against live keyless endpoints before being listed.

---

## Documentation

- **Full Interactive Docs:** [https://aioscraper.pages.dev](https://aioscraper.pages.dev)
- **Static Docs (GitHub Pages):** [https://aioscraper.github.io](https://aioscraper.github.io)
- **LLMs Index:** [https://aioscraper.pages.dev/llms.txt](https://aioscraper.pages.dev/llms.txt)
