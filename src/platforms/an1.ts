import { Hono, type Context } from 'hono';
import type { Env } from '../lib/types';

const AN1_BASE = 'https://an1.com';
const AN1_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://an1.com/',
};

function decodeHtml(s: string): string {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toAbsUrl(u: string): string {
  const s = String(u || '').trim();
  if (!s) return '';
  if (s.startsWith('http://') || s.startsWith('https://')) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return s.startsWith('/') ? `${AN1_BASE}${s}` : `${AN1_BASE}/${s}`;
}

function extractNumericId(raw: string): string {
  const s = String(raw || '').trim();
  if (/^\d+$/.test(s)) return s;
  const fileMatch = s.match(/file_(\d+)-dw\.html/i);
  if (fileMatch) return fileMatch[1];
  const slugMatch = s.match(/(?:an1\.com\/|^)(\d+)-/i);
  if (slugMatch) return slugMatch[1];
  return '';
}

function parseDirectDownloadFromHtml(html: string) {
  const preMatch =
    html.match(/<a[^>]+id=["']pre_download["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
    html.match(/<a[^>]+href=["']([^"']+)["'][^>]+id=["']pre_download["'][^>]*>([\s\S]*?)<\/a>/i);

  let directUrl = preMatch?.[1]?.trim() || '';
  let label = preMatch?.[2] ? decodeHtml(preMatch[2]) : '';

  if (!directUrl) {
    const fallbackMatches = [...html.matchAll(/href=["'](https?:\/\/[^"']+\.(?:apk|xapk|zip|obb)(?:\?[^"']*)?)["']/gi)];
    for (const m of fallbackMatches) {
      const candidate = m[1].trim();
      if (!/an1store\.apk/i.test(candidate)) {
        directUrl = candidate;
        break;
      }
    }
  }

  const sizeMatch = label.match(/\(([^)]+)\)/);
  const size = sizeMatch ? sizeMatch[1].trim() : null;
  let fileName: string | null = null;
  if (directUrl) {
    try {
      const pathname = new URL(directUrl).pathname;
      const base = pathname.split('/').pop() || '';
      if (base) fileName = decodeURIComponent(base);
    } catch {}
  }

  const appPageMatch = html.match(/href=["'](https:\/\/an1\.com\/\d+-[^"']+\.html)["']/i);
  const appUrl = appPageMatch?.[1] || null;

  return { directUrl: directUrl || null, fileName, size, appUrl };
}

async function fetchText(url: string): Promise<{ ok: boolean; status: number; html: string }> {
  const res = await fetch(url, { headers: AN1_HEADERS });
  const html = await res.text();
  return { ok: res.ok, status: res.status, html };
}

export async function handleAn1Search(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('story') ?? c.req.query('query') ?? '').trim();
  const page = Math.max(1, parseInt(c.req.query('page') ?? c.req.query('search_start') ?? '1', 10) || 1);

  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  }

  try {
    const searchUrl = `${AN1_BASE}/?story=${encodeURIComponent(q)}&do=search&subaction=search&search_start=${page}`;
    const { ok, status, html } = await fetchText(searchUrl);
    if (!ok) {
      return c.json({ ok: false, error: `an1.com returned HTTP ${status}` }, status >= 400 && status < 600 ? (status as 400) : 502);
    }

    const blocks = html.split(/<div class="item_app">/i).slice(1);
    const seen = new Set<string>();
    const results: Array<Record<string, unknown>> = [];

    for (const block of blocks) {
      const linkMatch = block.match(/<a[^>]+href=["'](https:\/\/an1\.com\/(\d+)-([^"']+)\.html)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;

      const appUrl = linkMatch[1];
      const id = linkMatch[2];
      const slug = `${id}-${linkMatch[3]}`;
      if (seen.has(id)) continue;
      seen.add(id);

      const title = decodeHtml(linkMatch[4]);
      const imgMatch = block.match(/<img[^>]+src=["']([^"']+)["']/i);
      const devMatch = block.match(/<div class="developer[^"]*">([\s\S]*?)<\/div>/i);
      const ratingMatch = block.match(/<li class="current-rating"[^>]*>([\s\S]*?)<\/li>/i);

      results.push({
        id,
        slug,
        title,
        developer: devMatch ? decodeHtml(devMatch[1]) : null,
        rating: ratingMatch ? parseFloat(decodeHtml(ratingMatch[1])) || null : null,
        icon: imgMatch ? toAbsUrl(imgMatch[1]) : null,
        url: appUrl,
        downloadPageUrl: `${AN1_BASE}/file_${id}-dw.html`,
      });
    }

    return c.json({
      ok: true,
      platform: 'an1',
      query: q,
      page,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to search an1.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleAn1App(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (e.g. 7544 or full an1.com URL)' }, 400);
  }

  const numericId = extractNumericId(rawId);
  if (!numericId) {
    return c.json({ ok: false, error: 'Could not extract numeric AN1 app ID' }, 400);
  }

  try {
    const downloadPageUrl = `${AN1_BASE}/file_${numericId}-dw.html`;
    let appUrl = /^https?:\/\/an1\.com\/\d+-[^/]+\.html/i.test(rawId)
      ? rawId
      : /^[a-z0-9-]+$/i.test(rawId) && rawId.includes('-')
        ? `${AN1_BASE}/${rawId.replace(/\.html$/i, '')}.html`
        : '';

    const dwRes = await fetchText(downloadPageUrl);
    const dwInfo = dwRes.ok ? parseDirectDownloadFromHtml(dwRes.html) : { directUrl: null, fileName: null, size: null, appUrl: null };
    if (!appUrl && dwInfo.appUrl) appUrl = dwInfo.appUrl;

    let title: string | null = null;
    let description: string | null = null;
    let icon: string | null = null;
    let developer: string | null = null;
    let operatingSystem: string | null = null;
    let version: string | null = null;
    let size: string | null = dwInfo.size;

    if (appUrl) {
      const appRes = await fetchText(appUrl);
      if (appRes.ok) {
        const h = appRes.html;
        const h1 = h.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        if (h1) title = decodeHtml(h1[1]);

        const descMatch = h.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i);
        if (descMatch) description = decodeHtml(descMatch[1]);

        const figImg = h.match(/<figure[^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']/i);
        if (figImg) icon = toAbsUrl(figImg[1]);

        const devM = h.match(/<div class="developer[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || h.match(/itemprop=["']author["'][^>]*>([\s\S]*?)<\/span>/i);
        if (devM) developer = decodeHtml(devM[1]);

        const osM = h.match(/itemprop=["']operatingSystem["'][^>]*>([\s\S]*?)<\/span>/i);
        if (osM) operatingSystem = decodeHtml(osM[1]);

        const verM = h.match(/itemprop=["']softwareVersion["'][^>]*>([\s\S]*?)<\/span>/i);
        if (verM) version = decodeHtml(verM[1]);

        const sizeM = h.match(/itemprop=["']fileSize["'][^>]*>([\s\S]*?)<\/span>/i);
        if (sizeM) size = decodeHtml(sizeM[1]) || size;
      }
    }

    return c.json({
      ok: true,
      platform: 'an1',
      id: numericId,
      title,
      developer,
      version,
      size,
      operatingSystem,
      icon,
      description,
      url: appUrl || null,
      downloadPageUrl,
      directUrl: dwInfo.directUrl,
      fileName: dwInfo.fileName,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to fetch AN1 app details', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleAn1Download(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (e.g. 7544 or file_7544-dw.html)' }, 400);
  }

  const numericId = extractNumericId(rawId);
  if (!numericId) {
    return c.json({ ok: false, error: 'Could not extract numeric AN1 app ID' }, 400);
  }

  try {
    const downloadPageUrl = `${AN1_BASE}/file_${numericId}-dw.html`;
    const { ok, status, html } = await fetchText(downloadPageUrl);
    if (!ok) {
      return c.json({ ok: false, error: `an1.com returned HTTP ${status}` }, status >= 400 && status < 600 ? (status as 400) : 502);
    }

    const dwInfo = parseDirectDownloadFromHtml(html);
    if (!dwInfo.directUrl) {
      return c.json({ ok: false, error: 'Direct file URL not found on download page', downloadPageUrl }, 404);
    }

    return c.json({
      ok: true,
      platform: 'an1',
      id: numericId,
      downloadPageUrl,
      directUrl: dwInfo.directUrl,
      fileName: dwInfo.fileName,
      size: dwInfo.size,
      appUrl: dwInfo.appUrl,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to resolve AN1 direct download URL', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createAn1Routes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/search', handleAn1Search);
  router.get('/v1/app', handleAn1App);
  router.get('/v1/download', handleAn1Download);
  return router;
}
