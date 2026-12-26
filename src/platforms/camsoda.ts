import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const CAMSODA_BASE = 'https://www.camsoda.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

async function fetchCamSoda(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/html, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${CAMSODA_BASE}/`,
    Origin: CAMSODA_BASE,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  let lastRes: Response | null = null;
  let lastErr: unknown = null;
  const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];

  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'GET', headers });
      if (res.ok) return res;
      lastRes = res;
      if (res.status === 404) return res;
    } catch (err) {
      lastErr = err;
    }
  }

  if (lastRes) return lastRes;
  throw lastErr instanceof Error ? lastErr : new Error('All fetch attempts failed');
}

function applyCategoryParams(qs: URLSearchParams, categoryRaw: string) {
  const cat = categoryRaw.trim().toLowerCase();
  if (cat === 'girls' || cat === 'female' || cat === 'f') {
    qs.set('gender-hide', 'c,t,m');
  } else if (cat === 'couples' || cat === 'c') {
    qs.set('gender-hide', 'f,t,m');
  } else if (cat === 'trans' || cat === 't') {
    qs.set('gender-hide', 'f,c,m');
  } else if (cat === 'men' || cat === 'male' || cat === 'm') {
    qs.set('gender-hide', 'f,c,t');
  } else if (cat === 'elite') {
    qs.set('gender-hide', 'c,t,m');
    qs.set('tab', 'elite');
  } else if (cat && cat !== 'all') {
    qs.set('tab', cat);
  }
}

function buildCamSodaStreamUrls(stream: Record<string, any> | undefined): Array<{ label: string; src: string; type: string }> {
  if (!stream) return [];
  const edges = Array.isArray(stream.edge_servers) ? stream.edge_servers : [];
  const streamName = String(stream.stream_name ?? '').trim();
  const token = String(stream.token ?? '').trim();
  if (!edges.length || !streamName) return [];

  const qCount = Math.max(1, Number.parseInt(String(stream.quality_renditions ?? '4'), 10) || 4);
  const vTracks = Array.from({ length: qCount }, (_, i) => `v${qCount - i}`).join('');
  const filterTracks = `${vTracks}a1a2`;
  const tokenPart = token ? `&token=${encodeURIComponent(token)}` : '';
  const query = `filter.tracks=${filterTracks}&multitrack=true${tokenPart}`;

  const out: Array<{ label: string; src: string; type: string }> = [];
  edges.forEach((edge: string, idx: number) => {
    out.push({
      label: `Edge ${idx + 1}`,
      src: `https://${edge}/${streamName}_v1/tracks-v${qCount}a2/index.ll.m3u8?${query}`,
      type: 'application/x-mpegURL',
    });
    out.push({
      label: `Edge ${idx + 1} (Master)`,
      src: `https://${edge}/${streamName}_v1/index.ll.m3u8?${query}`,
      type: 'application/x-mpegURL',
    });
  });
  return out;
}

export async function handleCamSodaBrowse(c: Context<{ Bindings: Env }>) {
  const category = (c.req.query('category') ?? c.req.query('tab') ?? 'all').trim();
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('search') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') ?? c.req.query('p') ?? '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const perPage = (c.req.query('perPage') ?? '60').trim();

  const qs = new URLSearchParams({ p: String(page), perPage });
  applyCategoryParams(qs, category);
  if (q) qs.set('q', q);

  try {
    const res = await fetchCamSoda(`${CAMSODA_BASE}/api/v1/browse/react?${qs.toString()}`);
    if (!res.ok) {
      return c.json({ ok: false, error: `camsoda browse returned HTTP ${res.status}` }, 502);
    }
    const data = (await res.json()) as {
      perPageCount?: number;
      totalCount?: number;
      userList?: unknown[];
      tabList?: unknown[];
    };
    const results = Array.isArray(data?.userList) ? data.userList : [];
    return c.json({
      ok: true,
      platform: 'camsoda',
      category: category || 'all',
      query: q || null,
      page,
      totalCount: data?.totalCount ?? results.length,
      perPageCount: data?.perPageCount ?? results.length,
      tabList: data?.tabList ?? [],
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach camsoda browse', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleCamSodaSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('search') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q (or s)' }, 400);
  }
  return handleCamSodaBrowse(c);
}

export async function handleCamSodaModel(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? c.req.query('slug') ?? c.req.query('id') ?? '').trim();
  if (!username) {
    return c.json({ ok: false, error: 'Missing required query parameter: username (or slug, id)' }, 400);
  }

  try {
    const res = await fetchCamSoda(`${CAMSODA_BASE}/api/v1/chat/react/${encodeURIComponent(username)}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `camsoda chat returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const data = (await res.json()) as Record<string, any>;
    const sources = buildCamSodaStreamUrls(data?.stream);

    return c.json({
      ok: true,
      platform: 'camsoda',
      username,
      user: data?.user ?? null,
      stream: data?.stream ?? null,
      streamUrls: sources,
      socialMedia: data?.socialMedia ?? null,
      seo: data?.seo ?? null,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach camsoda model', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleCamSodaGames(c: Context<{ Bindings: Env }>) {
  const pathParam = (c.req.query('path') ?? '').trim().replace(/^\/+|\/+$/g, '');
  const targetUrl = pathParam ? `${CAMSODA_BASE}/${pathParam}` : `${CAMSODA_BASE}/games`;

  try {
    const res = await fetchCamSoda(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    const mediaUrls = [...new Set(html.match(/https?:\/\/[^"'\s<>]+\.(?:mp4|m3u8)[^"'\s<>]*/gi) || [])];
    const gameLinks = [...new Set(html.match(/href="(\/(?:porn|games)\/[^"']+)"/gi) || [])]
      .map((m) => m.replace(/^href="|"$|/gi, '').replace(/"/g, ''))
      .map((p) => `${CAMSODA_BASE}${p}`);

    return c.json({
      ok: true,
      platform: 'camsoda',
      url: targetUrl,
      title: titleMatch?.[1]?.trim() || 'CamSoda Games',
      mediaCount: mediaUrls.length,
      mediaUrls,
      linksCount: gameLinks.length,
      links: gameLinks.slice(0, 50),
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach camsoda games', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleCamSodaTubeLives(c: Context<{ Bindings: Env }>) {
  const category = (c.req.query('category') ?? c.req.query('tab') ?? 'all').trim();
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('search') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') ?? c.req.query('p') ?? '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const perPage = (c.req.query('limit') ?? c.req.query('perPage') ?? '24').trim();

  const qs = new URLSearchParams({ p: String(page), perPage });
  applyCategoryParams(qs, category);
  if (q) qs.set('q', q);

  try {
    const res = await fetchCamSoda(`${CAMSODA_BASE}/api/v1/browse/react?${qs.toString()}`);
    if (!res.ok) {
      return c.json({ ok: false, error: `camsoda browse returned HTTP ${res.status}` }, 502);
    }
    const data = (await res.json()) as { userList?: Array<Record<string, any>> };
    const list = Array.isArray(data?.userList) ? data.userList : [];

    return c.json(
      list.map((m) => ({
        id: String(m.username ?? m.id ?? ''),
        title: String(m.displayName || m.username || 'Live'),
        type: 'live',
        thumbnail: String(m.thumbUrl || m.offlinePictureUrl || ''),
        views: m.connectionCount ?? null,
        user: String(m.username ?? ''),
        avatar: String(m.offlinePictureUrl || m.thumbUrl || ''),
      }))
    );
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach camsoda browse', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleCamSodaTubeDetail(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('id') ?? c.req.query('username') ?? c.req.query('slug') ?? '').trim();
  if (!username) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or username)' }, 400);
  }

  try {
    const res = await fetchCamSoda(`${CAMSODA_BASE}/api/v1/chat/react/${encodeURIComponent(username)}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `camsoda chat returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const data = (await res.json()) as Record<string, any>;
    const sources = buildCamSodaStreamUrls(data?.stream);
    const userObj = data?.user ?? {};

    return c.json({
      id: username,
      title: String(userObj.display_name || userObj.username || username),
      type: 'live',
      url: sources[0]?.src || '',
      sources,
      thumbnail: String(userObj.profile_picture_url || userObj.offline_picture_url || ''),
      views: userObj.viewers ?? null,
      user: String(userObj.username || username),
      avatar: String(userObj.profile_picture_url || ''),
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach camsoda model', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createCamSodaRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/browse', handleCamSodaBrowse);
  router.get('/v1/search', handleCamSodaSearch);
  router.get('/v1/model', handleCamSodaModel);
  router.get('/v1/games', handleCamSodaGames);
  router.get('/v1/tube-lives', handleCamSodaTubeLives);
  router.get('/v1/tube-detail', handleCamSodaTubeDetail);
  return router;
}
