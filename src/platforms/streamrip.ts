import { Hono } from 'hono';
import type { Env } from '../lib/types';

const STREAMRIP_BASE = 'https://streamrip.fun';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

function decodeHtml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function fetchStreamRip(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,*/*',
    Referer: `${STREAMRIP_BASE}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];
  let lastRes: Response | null = null;
  let lastErr: unknown = null;

  for (const url of candidates) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(9500) });
      const text = await res.text();
      if (res.ok && !text.includes('<title>Just a moment...</title>')) {
        return new Response(text, { status: res.status, headers: res.headers });
      }
      lastRes = new Response(text, { status: res.status === 200 ? 403 : res.status, headers: res.headers });
      if (res.status === 404) return lastRes;
    } catch (err) {
      lastErr = err;
    }
  }

  if (lastRes) return lastRes;
  throw lastErr instanceof Error ? lastErr : new Error('All fetch attempts failed');
}

function parseStreamRipHtml(html: string) {
  const posterMatch = html.match(/src="(https:\/\/image\.tmdb\.org\/t\/p\/[^"]+)"/i);
  const titleMatch = html.match(/alt="([^"]+)"[^>]*class="[^"]*object-contain/i) || html.match(/<title>([^<]+)<\/title>/i);
  const epInfoMatch = html.match(/Season\s+\d+\s*·\s*Episode\s+\d+[^<]*/i);

  const files: Array<{
    url: string;
    quality: string;
    host: string;
    language: string;
    size: string;
  }> = [];

  const anchorRegex = /<a\s+href="(\/get\?t=[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const relUrl = decodeHtml(match[1]);
    const inner = match[2];
    const spans = [...inner.matchAll(/<span[^>]*>([\s\S]*?)<\/span>/gi)]
      .map((m) => decodeHtml(m[1].replace(/<[^>]+>/g, '').trim()))
      .filter(Boolean);

    const quality = spans.find((s) => /^\d{3,4}p$/i.test(s) || /^4k$/i.test(s)) || '';
    const size = spans.find((s) => /\b(MB|GB|KB|Size unknown)\b/i.test(s)) || '';
    const filtered = spans.filter((s) => s !== quality && s !== size);
    const host = filtered[0] || '';
    const language = filtered[1] || '';

    files.push({
      url: `${STREAMRIP_BASE}${relUrl}`,
      quality,
      host,
      language,
      size,
    });
  }

  return {
    title: titleMatch ? decodeHtml(titleMatch[1]).trim() : '',
    poster: posterMatch ? posterMatch[1] : '',
    episode_info: epInfoMatch ? decodeHtml(epInfoMatch[0]).trim() : undefined,
    files,
  };
}

export function createStreamRipRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/v1/movie', async (c) => {
    const id = (c.req.query('id') || '').trim();
    if (!id) {
      return c.json({ ok: false, error: 'Missing required parameter: id (TMDB ID, e.g. 969681)' }, 400);
    }

    try {
      const pageUrl = `${STREAMRIP_BASE}/movie/${encodeURIComponent(id)}`;
      const res = await fetchStreamRip(pageUrl);
      if (!res.ok) {
        return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      }
      const html = await res.text();
      const parsed = parseStreamRipHtml(html);
      return c.json({
        ok: true,
        type: 'movie',
        id,
        url: pageUrl,
        title: parsed.title,
        poster: parsed.poster,
        count: parsed.files.length,
        files: parsed.files,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'Streamrip movie lookup failed' }, 502);
    }
  });

  app.get('/v1/tv', async (c) => {
    const id = (c.req.query('id') || '').trim();
    const season = Math.max(1, parseInt(c.req.query('season') || c.req.query('s') || '1', 10) || 1);
    const episode = Math.max(1, parseInt(c.req.query('episode') || c.req.query('e') || '1', 10) || 1);
    if (!id) {
      return c.json({ ok: false, error: 'Missing required parameter: id (TMDB ID, e.g. 1399)' }, 400);
    }

    try {
      const pageUrl = `${STREAMRIP_BASE}/tv/${encodeURIComponent(id)}/${season}/${episode}`;
      const res = await fetchStreamRip(pageUrl);
      if (!res.ok) {
        return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      }
      const html = await res.text();
      const parsed = parseStreamRipHtml(html);
      return c.json({
        ok: true,
        type: 'tv',
        id,
        season,
        episode,
        url: pageUrl,
        title: parsed.title,
        episode_info: parsed.episode_info,
        poster: parsed.poster,
        count: parsed.files.length,
        files: parsed.files,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'Streamrip TV lookup failed' }, 502);
    }
  });

  return app;
}
