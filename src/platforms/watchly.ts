import { Hono } from 'hono';
import type { Env } from '../lib/types';

const WATCHLY_BASE = 'https://watchly.bz';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

async function fetchWatchly(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json, */*',
    Referer: `${WATCHLY_BASE}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  for (const url of [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))]) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(9000) });
      if (res.ok) return res;
      if (res.status === 404) return res;
    } catch {}
  }
  throw new Error('Watchly upstream unreachable');
}

function decodeSvelteDataNode(dataArr: any[]): Record<string, any> {
  if (!Array.isArray(dataArr) || dataArr.length === 0) return {};
  const resolve = (val: any, depth = 0): any => {
    if (depth > 4) return val;
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val < dataArr.length) {
      return resolve(dataArr[val], depth + 1);
    }
    if (Array.isArray(val)) return val.map((v) => resolve(v, depth + 1));
    if (val && typeof val === 'object') {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        out[k] = resolve(v, depth + 1);
      }
      return out;
    }
    return val;
  };
  return resolve(dataArr[0]);
}

export function createWatchlyRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/v1/movie', async (c) => {
    const id = (c.req.query('id') || '').trim();
    if (!id) return c.json({ ok: false, error: 'Missing required parameter: id (TMDB ID, e.g. 969681)' }, 400);

    try {
      const watchUrl = `${WATCHLY_BASE}/movie/${encodeURIComponent(id)}/watch`;
      const res = await fetchWatchly(`${watchUrl}/__data.json`);
      if (!res.ok) return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      const json: any = await res.json();
      const node = json?.nodes?.[1]?.data ? decodeSvelteDataNode(json.nodes[1].data) : {};
      const titleObj = node?.title || {};

      return c.json({
        ok: true,
        type: 'movie',
        id,
        watch_url: watchUrl,
        title: titleObj.title || '',
        overview: titleObj.overview || '',
        release_date: titleObj.releaseDate || '',
        year: titleObj.year || '',
        duration: titleObj.duration || '',
        runtime_minutes: titleObj.runtimeMinutes || null,
        genre: titleObj.genre || '',
        score: titleObj.score || null,
        poster: titleObj.poster ? `https://image.tmdb.org/t/p/w500${titleObj.poster}` : '',
        backdrop: titleObj.backdrop ? `https://image.tmdb.org/t/p/w1280${titleObj.backdrop}` : '',
        logo: titleObj.logo ? `https://image.tmdb.org/t/p/w500${titleObj.logo}` : '',
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'Watchly movie lookup failed' }, 502);
    }
  });

  app.get('/v1/tv', async (c) => {
    const id = (c.req.query('id') || '').trim();
    const season = Math.max(1, parseInt(c.req.query('season') || c.req.query('s') || '1', 10) || 1);
    const episode = Math.max(1, parseInt(c.req.query('episode') || c.req.query('e') || '1', 10) || 1);
    if (!id) return c.json({ ok: false, error: 'Missing required parameter: id (TMDB ID, e.g. 1399)' }, 400);

    try {
      const watchUrl = `${WATCHLY_BASE}/tv/${encodeURIComponent(id)}/${season}/${episode}/watch`;
      const res = await fetchWatchly(`${watchUrl}/__data.json`);
      if (!res.ok) return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      const json: any = await res.json();
      const node = json?.nodes?.[1]?.data ? decodeSvelteDataNode(json.nodes[1].data) : {};
      const titleObj = node?.title || {};

      return c.json({
        ok: true,
        type: 'tv',
        id,
        season,
        episode,
        watch_url: watchUrl,
        title: titleObj.title || '',
        episode_name: node.episodeName || '',
        episode_label: node.episodeLabel || '',
        overview: titleObj.overview || '',
        release_date: titleObj.releaseDate || '',
        year: titleObj.year || '',
        poster: titleObj.poster ? `https://image.tmdb.org/t/p/w500${titleObj.poster}` : '',
        backdrop: titleObj.backdrop ? `https://image.tmdb.org/t/p/w1280${titleObj.backdrop}` : '',
        seasons: Array.isArray(node.seasons) ? node.seasons : [],
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'Watchly TV lookup failed' }, 502);
    }
  });

  return app;
}
