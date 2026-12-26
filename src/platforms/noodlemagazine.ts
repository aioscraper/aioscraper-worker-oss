import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const NOODLE_BASE = 'https://noodlemagazine.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#34;/g, (m) => (m === '&#34;' ? '"' : "'"))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

async function fetchNoodle(targetUrl: string, init?: RequestInit): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${NOODLE_BASE}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    ...((init?.headers as Record<string, string>) || {}),
  };

  const method = (init?.method || 'GET').toUpperCase();
  const candidates =
    method === 'GET' ? [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))] : [targetUrl];

  let lastRes: Response | null = null;
  let lastErr: unknown = null;

  for (const url of candidates) {
    try {
      const res = await fetch(url, { ...init, method, headers, signal: AbortSignal.timeout(8000) });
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

interface NoodleCard {
  id: string;
  title: string;
  url: string;
  thumbnail: string;
  trailerUrl: string | null;
  duration: string | null;
  views: string | null;
  isHD: boolean;
}

function parseNoodleCards(html: string): NoodleCard[] {
  const items: NoodleCard[] = [];
  const seen = new Set<string>();
  const parts = html.split('<a href="/watch/');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const idMatch = chunk.match(/^([^"?#]+)"/);
    if (!idMatch) continue;
    const id = idMatch[1].trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const trailerMatch = chunk.match(/data-trailer_url="([^"]+)"/i);
    const imgMatch = chunk.match(/<img[^>]+(?:data-src|src)="(https?:\/\/[^"]+)"/i);
    const titleMatch =
      chunk.match(/<div class="title"[^>]*>([\s\S]*?)<\/div>/i) ||
      chunk.match(/alt="([^"]+)"/i);
    const viewsMatch = chunk.match(/<div class="m_views">[\s\S]*?<\/svg>\s*([^<]+)/i);
    const timeMatch = chunk.match(/<div class="m_time">[\s\S]*?<\/svg>\s*([^<]+)/i);

    items.push({
      id,
      title: decodeHtmlEntities((titleMatch?.[1] || id).replace(/<[^>]+>/g, '')).trim(),
      url: `${NOODLE_BASE}/watch/${id}`,
      thumbnail: imgMatch?.[1] || '',
      trailerUrl: trailerMatch?.[1] ? decodeHtmlEntities(trailerMatch[1]) : null,
      duration: timeMatch?.[1]?.trim() || null,
      views: viewsMatch?.[1]?.trim() || null,
      isHD: chunk.includes('hd_mark'),
    });
  }

  return items;
}

function extractNoodleId(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/\/watch\/([^/?#]+)/i);
  if (m) return m[1];
  return trimmed.replace(/^\/+/, '');
}

function buildSearchUrl(c: Context<{ Bindings: Env }>, query: string): string {
  const qs = new URLSearchParams();
  const hd = (c.req.query('hd') ?? '').trim();
  const sort = (c.req.query('sort') ?? '').trim();
  const lengthMin = (c.req.query('length_min') ?? '').trim();
  const lengthMax = (c.req.query('length_max') ?? '').trim();
  const page = (c.req.query('p') ?? c.req.query('page') ?? '').trim();

  if (hd) qs.set('hd', hd);
  if (sort) qs.set('sort', sort);
  if (lengthMin) qs.set('length_min', lengthMin);
  if (lengthMax) qs.set('length_max', lengthMax);
  if (page) qs.set('p', page);

  const qStr = qs.toString();
  return `${NOODLE_BASE}/video/${encodeURIComponent(query)}${qStr ? `?${qStr}` : ''}`;
}

function buildBrowseUrl(c: Context<{ Bindings: Env }>): { targetUrl: string; section: string } {
  const rawSection = (c.req.query('section') ?? 'home').trim().toLowerCase();
  const section = rawSection === 'now' ? 'now' : rawSection === 'trending' ? 'popular/trending' : 'home';

  const qs = new URLSearchParams();
  const range = (c.req.query('range') ?? '').trim();
  const sortOrder = (c.req.query('sort_order') ?? '').trim();
  const lengthMin = (c.req.query('length_min') ?? '').trim();
  const lengthMax = (c.req.query('length_max') ?? '').trim();
  const country = (c.req.query('country') ?? '').trim();
  const page = (c.req.query('p') ?? c.req.query('page') ?? '').trim();

  if (range) qs.set('range', range);
  if (sortOrder) qs.set('sort_order', sortOrder);
  if (lengthMin) qs.set('length_min', lengthMin);
  if (lengthMax) qs.set('length_max', lengthMax);
  if (country) qs.set('country', country);
  if (page) qs.set('p', page);

  const qStr = qs.toString();
  return {
    section: rawSection,
    targetUrl: `${NOODLE_BASE}/${section}${qStr ? `?${qStr}` : ''}`,
  };
}

export async function handleNoodleSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  }
  const targetUrl = buildSearchUrl(c, q);

  try {
    const res = await fetchNoodle(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const items = parseNoodleCards(await res.text());
    return c.json({
      ok: true,
      platform: 'noodlemagazine',
      query: q,
      sourceUrl: targetUrl,
      count: items.length,
      videos: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach noodlemagazine.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleNoodleBrowse(c: Context<{ Bindings: Env }>) {
  const { targetUrl, section } = buildBrowseUrl(c);

  try {
    const res = await fetchNoodle(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const items = parseNoodleCards(await res.text());
    return c.json({
      ok: true,
      platform: 'noodlemagazine',
      section,
      sourceUrl: targetUrl,
      count: items.length,
      videos: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach noodlemagazine.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function fetchNoodleVideoDetails(rawId: string) {
  const id = extractNoodleId(rawId);
  const targetUrl = `${NOODLE_BASE}/watch/${id}`;
  const res = await fetchNoodle(targetUrl);
  if (!res.ok) {
    return { ok: false as const, status: res.status === 404 ? 404 : 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();

  let playlist: { image?: string; sources?: Array<{ file?: string; label?: string; type?: string; default?: boolean }> } = {};
  const playlistMatch = html.match(/window\.playlist\s*=\s*(\{[\s\S]*?\});/);
  if (playlistMatch) {
    try {
      playlist = JSON.parse(playlistMatch[1]);
    } catch {
      // ignore
    }
  }

  const sources = (playlist.sources || [])
    .filter((s) => s?.file)
    .map((s) => ({
      quality: s.label ? `${s.label}p` : 'auto',
      url: s.file!,
      type: s.type || 'mp4',
      default: Boolean(s.default),
    }));

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titleRaw = h1Match?.[1] || html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1] || '';
  const title = decodeHtmlEntities(titleRaw.replace(/<i class="hd_mark">[\s\S]*?<\/i>/gi, '').replace(/<[^>]+>/g, '')).trim();
  const description = decodeHtmlEntities(
    html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1] || ''
  ).trim();
  const viewsMatch = html.match(/<div class="m_views">[\s\S]*?<\/svg>\s*([^<]+)/i);
  const related = parseNoodleCards(html).filter((v) => v.id !== id).slice(0, 12);

  return {
    ok: true as const,
    id,
    title,
    description,
    url: sources[0]?.url || '',
    pageUrl: targetUrl,
    thumbnail: playlist.image || html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] || '',
    views: viewsMatch?.[1]?.trim() || null,
    sources,
    related,
  };
}

export async function handleNoodleVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or url)' }, 400);
  }
  try {
    const details = await fetchNoodleVideoDetails(rawId);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    const { ok: _ok, ...rest } = details;
    return c.json({ ok: true, platform: 'noodlemagazine', ...rest });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach noodlemagazine video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleNoodleRating(c: Context<{ Bindings: Env }>) {
  const body = c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, any>) : {};
  const rawId = String(body.id ?? c.req.query('id') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required parameter: id' }, 400);
  }
  const id = extractNoodleId(rawId);
  const action = String(body.action ?? c.req.query('action') ?? '').trim().toLowerCase();

  let payload: Record<string, number>;
  if (action === 'unlike') payload = { like: -1 };
  else if (action === 'dislike') payload = { dislike: 1 };
  else if (action === 'undislike') payload = { dislike: -1 };
  else if (action === 'like') payload = { like: 1 };
  else if (body.dislike !== undefined) payload = { dislike: Number(body.dislike) };
  else payload = { like: body.like !== undefined ? Number(body.like) : 1 };

  try {
    const res = await fetchNoodle(`${NOODLE_BASE}/api/like/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: NOODLE_BASE,
        Referer: `${NOODLE_BASE}/watch/${id}`,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return c.json({ ok: false, error: `noodlemagazine returned HTTP ${res.status}`, data }, 502);
    }
    return c.json({ ok: true, platform: 'noodlemagazine', id, payload, result: data });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to submit rating', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleNoodleTube(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('s') ?? c.req.query('q') ?? c.req.query('query') ?? '').trim();
  const targetUrl = q ? buildSearchUrl(c, q) : buildBrowseUrl(c).targetUrl;

  try {
    const res = await fetchNoodle(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const items = parseNoodleCards(await res.text());
    return c.json(
      items.map((v) => ({
        id: v.id,
        title: v.title,
        type: 'video',
        thumbnail: v.thumbnail,
        duration: v.duration,
        views: v.views,
      }))
    );
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach noodlemagazine.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleNoodleTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  }
  try {
    const details = await fetchNoodleVideoDetails(rawId);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    return c.json({
      id: details.id,
      title: details.title,
      url: details.url,
      sources: details.sources,
      thumbnail: details.thumbnail,
      views: details.views,
      likes: null,
      dislikes: null,
      user: 'NoodleMagazine',
      avatar: '',
      description: details.description,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach noodlemagazine video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createNoodleMagazineRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/search', handleNoodleSearch);
  r.get('/v1/browse', handleNoodleBrowse);
  r.get('/v1/video', handleNoodleVideo);
  r.post('/v1/rating', handleNoodleRating);
  r.get('/v1/rating', handleNoodleRating);
  r.get('/v1/tube', handleNoodleTube);
  r.get('/v1/tube-detail', handleNoodleTubeDetail);
  return r;
}
