import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const HDPLAY_BASE = 'https://hdplay4u.net';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

const HDPLAY_FILTERS = {
  industries: [
    'hollywood',
    'bollywood',
    'kollywood',
    'tollywood',
    'mollywood',
    'sandalwood',
    'british',
    'korean',
    'japanese',
    'chinese',
    'punjabi',
  ],
  genres: [
    'action',
    'adventure',
    'animation',
    'comedy',
    'crime',
    'documentary',
    'drama',
    'family',
    'fantasy',
    'history',
    'horror',
    'music',
    'mystery',
    'romance',
    'sci-fi',
    'thriller',
    'war',
  ],
  languages: [
    { code: 'en', name: 'English' },
    { code: 'hi', name: 'Hindi' },
    { code: 'ta', name: 'Tamil' },
    { code: 'te', name: 'Telugu' },
    { code: 'ml', name: 'Malayalam' },
    { code: 'kn', name: 'Kannada' },
    { code: 'pa', name: 'Punjabi' },
    { code: 'bn', name: 'Bengali' },
    { code: 'mr', name: 'Marathi' },
    { code: 'ja', name: 'Japanese' },
    { code: 'ko', name: 'Korean' },
  ],
  tags: [
    'south',
    'zee5',
    'netflix',
    'prime-video',
    'jiohotstar',
    'sonyliv',
    'mx-player',
    'apple-tv',
    'lionsgate-play',
    'aha',
    'hoichoi',
  ],
  types: ['movie', 'series'],
};

async function fetchHdPlay(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/html, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${HDPLAY_BASE}/`,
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

function extractPaPlay(html: string): any | null {
  const marker = 'window.__PA_PLAY__ = ';
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const start = idx + marker.length;
  const endLine = html.indexOf(';\n', start);
  const endSemi = html.indexOf(';</script>', start);
  let end = -1;
  if (endLine !== -1 && endSemi !== -1) end = Math.min(endLine, endSemi);
  else end = endLine !== -1 ? endLine : endSemi;
  if (end === -1) return null;

  const rawJson = html.slice(start, end).trim();
  try {
    return JSON.parse(rawJson);
  } catch {
    return null;
  }
}

function cleanWatchId(rawId: string): string {
  const s = String(rawId || '').trim();
  if (!s) return '';
  if (s.includes('/watch/')) {
    return s.split('/watch/').pop()?.split(/[?#]/)[0]?.replace(/\/+$/, '') || '';
  }
  return s.replace(/^\/+|\/+$/g, '').split(/[?#]/)[0];
}

function buildSearchApiUrl(c: Context): string {
  const q = (c.req.query('q') || c.req.query('query') || '').trim();
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const perPage = Math.min(60, Math.max(1, parseInt(c.req.query('per_page') || c.req.query('limit') || '30', 10) || 30));

  const sp = new URLSearchParams({
    q,
    per_page: String(perPage),
    page: String(page),
  });

  for (const key of ['tag', 'industry', 'genre', 'lang', 'type']) {
    const val = (c.req.query(key) || '').trim();
    if (val) sp.set(key, val);
  }

  return `${HDPLAY_BASE}/api/search.php?${sp.toString()}`;
}

export function createHdPlay4uRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/v1/filters', (c) => {
    return c.json({
      ok: true,
      ...HDPLAY_FILTERS,
    });
  });

  app.get('/v1/search', async (c) => {
    const q = (c.req.query('q') || c.req.query('query') || '').trim();
    const hasFilter = ['tag', 'industry', 'genre', 'lang', 'type'].some((k) => Boolean(c.req.query(k)?.trim()));
    if (!q && !hasFilter) {
      return c.json({ ok: false, error: 'Missing required parameter: q (or a filter like tag, industry, genre, lang, type)' }, 400);
    }

    try {
      const target = buildSearchApiUrl(c);
      const res = await fetchHdPlay(target);
      if (!res.ok) {
        return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      }
      const data: any = await res.json();
      const items = Array.isArray(data?.items) ? data.items : [];
      return c.json({
        ok: true,
        engine: data?.engine || 'searchdb',
        filter: data?.filter || {},
        page: data?.page ?? 1,
        per_page: data?.per_page ?? items.length,
        pages: data?.pages ?? 1,
        found: data?.found ?? items.length,
        items,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'HDPlay4u search failed' }, 502);
    }
  });

  const handlePlay = async (c: Context) => {
    const rawId = c.req.query('id') || c.req.query('url') || c.req.query('imdb') || '';
    const id = cleanWatchId(rawId);
    if (!id) {
      return c.json({ ok: false, error: 'Missing required parameter: id (e.g. tt38192494)' }, 400);
    }

    try {
      const watchUrl = `${HDPLAY_BASE}/watch/${encodeURIComponent(id)}`;
      const res = await fetchHdPlay(watchUrl);
      if (!res.ok) {
        return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      }
      const html = await res.text();
      const paPlay = extractPaPlay(html);
      if (!paPlay) {
        return c.json({ ok: false, error: 'Could not extract __PA_PLAY__ data from watch page' }, 404);
      }

      const item = paPlay.item || {};
      const movie = paPlay.movie || {};
      const streams = Array.isArray(paPlay.streams) ? paPlay.streams : [];
      const embedUrl = paPlay.embed_url || `${HDPLAY_BASE}/${encodeURIComponent(id)}`;

      return c.json({
        ok: true,
        id,
        title: movie.title || item.title || '',
        original_title: item.original_title || '',
        overview: movie.overview || item.overview || '',
        release_date: movie.release_date || item.release_date || '',
        runtime_minutes: movie.runtime_minutes || item.runtime_minutes || null,
        duration_sec: item.duration_sec || null,
        imdb_id: movie.imdb_id || item.imdb_id || id,
        tmdb_id: movie.tmdb_id || item.tmdb_id || null,
        age_rating: item.age_rating || '',
        vote_average: item.vote_average || null,
        poster: movie.poster_url || item.poster || '',
        cover: movie.cover_url || item.cover || '',
        industry: item.industry || null,
        categories: item.categories || [],
        tags: item.tags || [],
        languages: streams[0]?.languages || item.languages || [],
        qualities: streams[0]?.qualities || item.qualities || [],
        cast: item.cast || [],
        directors: item.directors || [],
        watch_url: watchUrl,
        embed_url: embedUrl,
        streams,
        sealed: paPlay.k || null,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'HDPlay4u play lookup failed' }, 502);
    }
  };

  app.get('/v1/play', handlePlay);
  app.get('/v1/detail', handlePlay);

  app.get('/v1/tube', async (c) => {
    const q = (c.req.query('q') || c.req.query('query') || 'a').trim();
    try {
      const sp = new URLSearchParams({
        q,
        per_page: String(Math.min(40, Math.max(1, parseInt(c.req.query('limit') || '20', 10) || 20))),
        page: String(Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1)),
      });
      for (const key of ['tag', 'industry', 'genre', 'lang', 'type']) {
        const val = (c.req.query(key) || '').trim();
        if (val) sp.set(key, val);
      }
      const res = await fetchHdPlay(`${HDPLAY_BASE}/api/search.php?${sp.toString()}`);
      if (!res.ok) return c.json({ ok: false, results: [] }, res.status as any);
      const data: any = await res.json();
      const items = Array.isArray(data?.items) ? data.items : [];
      const results = items.map((it: any) => {
        const vidId = String(it.imdb || it.imdb_id || it.key || it.id);
        return {
          id: vidId,
          title: it.title || '',
          thumbnail: it.backdrop || it.poster || it.poster_url || '',
          duration: it.runtime_minutes ? Number(it.runtime_minutes) * 60 : null,
          type: 'video',
          user: (Array.isArray(it.industry_names) && it.industry_names[0]) || 'HDPlay4u',
          description: it.overview || '',
          embed_url: it.embed_url || `${HDPLAY_BASE}/${vidId}`,
          watch_url: `${HDPLAY_BASE}/watch/${vidId}`,
          qualities: it.qualities || [],
          languages: it.languages || it.langs || [],
          genres: it.genre_names || [],
        };
      });
      return c.json({ ok: true, results, page: data?.page ?? 1, pages: data?.pages ?? 1, total: data?.found ?? results.length });
    } catch (err: any) {
      return c.json({ ok: false, results: [], error: err?.message || 'HDPlay4u tube search failed' }, 502);
    }
  });

  app.get('/v1/tube-detail', async (c) => {
    const id = cleanWatchId(c.req.query('id') || '');
    if (!id) return c.json({ ok: false, error: 'Missing required parameter: id' }, 400);
    try {
      const watchUrl = `${HDPLAY_BASE}/watch/${encodeURIComponent(id)}`;
      const res = await fetchHdPlay(watchUrl);
      if (!res.ok) return c.json({ ok: false, error: `Upstream returned HTTP ${res.status}` }, res.status as any);
      const html = await res.text();
      const paPlay = extractPaPlay(html);
      if (!paPlay) return c.json({ ok: false, error: 'Play data not found' }, 404);
      const item = paPlay.item || {};
      const movie = paPlay.movie || {};
      const embedUrl = paPlay.embed_url || `${HDPLAY_BASE}/${encodeURIComponent(id)}`;
      return c.json({
        ok: true,
        id,
        title: movie.title || item.title || '',
        thumbnail: movie.cover_url || item.cover || movie.poster_url || '',
        duration: item.duration_sec || null,
        type: 'video',
        description: movie.overview || item.overview || '',
        url: embedUrl,
        embed_url: embedUrl,
        sources: [{ src: embedUrl, label: 'Embed', embed: true }],
        qualities: paPlay.streams?.[0]?.qualities || item.qualities || [],
        languages: paPlay.streams?.[0]?.languages || item.languages || [],
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'HDPlay4u detail failed' }, 502);
    }
  });

  return app;
}
