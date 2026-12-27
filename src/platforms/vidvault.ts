import { Hono } from 'hono';
import type { Env } from '../lib/types';

const VIDVAULT_BASE = 'https://vidvault.to';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

async function fetchVidVault(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json, */*',
    Referer: `${VIDVAULT_BASE}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];
  let lastRes: Response | null = null;
  let lastErr: unknown = null;

  for (const url of candidates) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(9000) });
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

export function createVidVaultRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/v1/movie', async (c) => {
    const id = (c.req.query('id') || '').trim();
    if (!id) {
      return c.json({ ok: false, error: 'Missing required parameter: id (TMDB or IMDb ID, e.g. 969681)' }, 400);
    }

    try {
      const res = await fetchVidVault(`${VIDVAULT_BASE}/api/movie/${encodeURIComponent(id)}`);
      if (!res.ok) {
        return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      }
      const data: any = await res.json();
      const files = Array.isArray(data?.files) ? data.files : [];
      return c.json({
        ok: true,
        type: 'movie',
        id,
        count: files.length,
        files,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'VidVault movie lookup failed' }, 502);
    }
  });

  app.get('/v1/tv', async (c) => {
    const id = (c.req.query('id') || '').trim();
    const season = Math.max(1, parseInt(c.req.query('season') || c.req.query('s') || '1', 10) || 1);
    const episode = Math.max(1, parseInt(c.req.query('episode') || c.req.query('e') || '1', 10) || 1);
    if (!id) {
      return c.json({ ok: false, error: 'Missing required parameter: id (TMDB or IMDb ID, e.g. 1399)' }, 400);
    }

    try {
      const res = await fetchVidVault(`${VIDVAULT_BASE}/api/tv/${encodeURIComponent(id)}/${season}/${episode}`);
      if (!res.ok) {
        return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      }
      const data: any = await res.json();
      const files = Array.isArray(data?.files) ? data.files : [];
      return c.json({
        ok: true,
        type: 'tv',
        id,
        season,
        episode,
        count: files.length,
        files,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'VidVault TV lookup failed' }, 502);
    }
  });

  return app;
}
