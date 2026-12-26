import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const PORNGIF_BASE = 'https://porngif.xxx';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

export const PORNGIF_CATEGORIES = [
  { id: '1', name: 'Tits' },
  { id: '2', name: 'Pussy' },
  { id: '3', name: 'Ass' },
  { id: '4', name: 'Missionary' },
  { id: '6', name: 'Doggystyle' },
  { id: '5', name: 'Cowgirl' },
  { id: '7', name: 'Blowjob' },
  { id: '8', name: 'Creampie' },
  { id: '11', name: 'Cumshots' },
  { id: '12', name: 'Anal' },
  { id: '20', name: 'Asian' },
  { id: '10', name: 'Anime' },
  { id: '21', name: 'Handjob' },
  { id: '18', name: 'Threesome' },
  { id: '17', name: 'bdsm' },
  { id: '14', name: 'Lesbian' },
  { id: '13', name: 'Ebony' },
  { id: '19', name: 'Toys' },
  { id: '22', name: 'Licking' },
  { id: '23', name: 'Titfuck' },
];

const CATEGORY_BY_NAME = new Map(
  PORNGIF_CATEGORIES.map((c) => [c.name.toLowerCase(), c.id])
);

function resolveCategoryId(raw: string | undefined): string {
  const val = (raw || '7').trim();
  if (/^\d+$/.test(val)) return val;
  return CATEGORY_BY_NAME.get(val.toLowerCase()) || '7';
}

async function fetchPornGifHtml(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${PORNGIF_BASE}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  let lastRes: Response | null = null;
  let lastErr: unknown = null;
  const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];

  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(8000) });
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

interface PornGifItem {
  id: string;
  title: string;
  thumbnail: string;
  gifUrl: string;
}

function parsePornGifItems(html: string): PornGifItem[] {
  const items: PornGifItem[] = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="item">');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 800);
    const smallMatch = chunk.match(/id="(\d+)_small"[^>]*src="([^"]+)"/i);
    const bigMatch = chunk.match(/id="(\d+)"[^>]*src="([^"]+\.gif)"/i);
    const id = bigMatch?.[1] || smallMatch?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const altMatch = chunk.match(/alt="([^"]*)"/i);
    const smallPath = smallMatch?.[2] || `gif/${id}_a.jpg`;
    const bigPath = bigMatch?.[2] || `gif/${id}.gif`;

    items.push({
      id,
      title: (altMatch?.[1] || `pornGIF.xxx #${id}`).trim(),
      thumbnail: smallPath.startsWith('http') ? smallPath : `${PORNGIF_BASE}/${smallPath.replace(/^\/+/, '')}`,
      gifUrl: bigPath.startsWith('http') ? bigPath : `${PORNGIF_BASE}/${bigPath.replace(/^\/+/, '')}`,
    });
  }

  return items;
}

async function searchPornGifItems(query: string, limit: number, offset: number) {
  const qLower = query.trim().toLowerCase();
  const matchedCats = qLower
    ? PORNGIF_CATEGORIES.filter((c) => c.name.toLowerCase().includes(qLower) || qLower.includes(c.name.toLowerCase()))
    : PORNGIF_CATEGORIES.slice(0, 1);

  const catsToFetch = matchedCats.length > 0 ? matchedCats.slice(0, 3) : [PORNGIF_CATEGORIES[0]];
  const allItems: PornGifItem[] = [];
  const seen = new Set<string>();

  for (const cat of catsToFetch) {
    const targetUrl = `${PORNGIF_BASE}/index.php?k=${encodeURIComponent(cat.id)}`;
    const res = await fetchPornGifHtml(targetUrl);
    if (!res.ok) continue;
    for (const item of parsePornGifItems(await res.text())) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        allItems.push(item);
      }
    }
  }

  const sliced =
    limit > 0 ? allItems.slice(offset, offset + limit) : offset > 0 ? allItems.slice(offset) : allItems;

  return {
    matchedCategories: matchedCats,
    totalCount: allItems.length,
    gifs: sliced,
  };
}

export async function handlePornGifCategories(c: Context<{ Bindings: Env }>) {
  return c.json({
    ok: true,
    platform: 'porngif-xxx',
    count: PORNGIF_CATEGORIES.length,
    names: PORNGIF_CATEGORIES.map((cat) => cat.name),
    categories: PORNGIF_CATEGORIES.map((cat) => ({
      ...cat,
      url: `${PORNGIF_BASE}/index.php?k=${cat.id}`,
    })),
  });
}

export async function handlePornGifCategory(c: Context<{ Bindings: Env }>) {
  const k = resolveCategoryId(c.req.query('k') ?? c.req.query('category'));
  const rawLimit = Number.parseInt(c.req.query('limit') || '0', 10);
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  const targetUrl = `${PORNGIF_BASE}/index.php?k=${encodeURIComponent(k)}`;
  try {
    const res = await fetchPornGifHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const allItems = parsePornGifItems(await res.text());
    const sliced =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? allItems.slice(offset, offset + rawLimit)
        : offset > 0
          ? allItems.slice(offset)
          : allItems;

    const catInfo = PORNGIF_CATEGORIES.find((cat) => cat.id === k);
    return c.json({
      ok: true,
      platform: 'porngif-xxx',
      categoryId: k,
      categoryName: catInfo?.name || null,
      totalCount: allItems.length,
      count: sliced.length,
      sourceUrl: targetUrl,
      gifs: sliced,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach porngif.xxx', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handlePornGifSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  }
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25;
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  try {
    const res = await searchPornGifItems(q, limit, offset);
    return c.json({
      ok: true,
      platform: 'porngif-xxx',
      query: q,
      matchedCategories: res.matchedCategories,
      totalCount: res.totalCount,
      count: res.gifs.length,
      gifs: res.gifs,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach porngif.xxx', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handlePornGifGiphy(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('category') ?? '').trim();
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25;
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  try {
    const res = await searchPornGifItems(q || 'Blowjob', limit, offset);
    return c.json({
      data: res.gifs.map((g) => ({
        type: 'gif',
        id: g.id,
        url: g.gifUrl,
        slug: g.id,
        title: g.title,
        images: {
          original: { url: g.gifUrl },
          fixed_height: { url: g.gifUrl },
          preview_gif: { url: g.thumbnail },
          downsized_still: { url: g.thumbnail },
        },
      })),
      pagination: {
        total_count: res.totalCount,
        count: res.gifs.length,
        offset,
      },
      meta: { status: 200, msg: 'OK' },
    });
  } catch (err) {
    return c.json(
      {
        data: [],
        pagination: { total_count: 0, count: 0, offset },
        meta: { status: 502, msg: err instanceof Error ? err.message : 'Failed to reach porngif.xxx' },
      },
      502
    );
  }
}

export function createPornGifRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/categories', handlePornGifCategories);
  r.get('/v1/category', handlePornGifCategory);
  r.get('/v1/search', handlePornGifSearch);
  r.get('/v1/giphy', handlePornGifGiphy);
  return r;
}
