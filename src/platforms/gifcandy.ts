import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const GIFCANDY_BASE = 'https://gifcandy.net';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

export const GIFCANDY_CATEGORIES = [
  { slug: 'amateur', name: 'Amateur' },
  { slug: 'anal', name: 'Anal' },
  { slug: 'asian', name: 'Asian' },
  { slug: 'ass', name: 'Ass' },
  { slug: 'asslicking', name: 'Asslicking' },
  { slug: 'ballsucking', name: 'Ballsucking' },
  { slug: 'bdsm', name: 'BDSM' },
  { slug: 'big-boobs', name: 'Big boobs' },
  { slug: 'black-and-white', name: 'Black and white' },
  { slug: 'blonde', name: 'Blonde' },
  { slug: 'blowjob', name: 'Blowjob' },
  { slug: 'brunette', name: 'Brunette' },
  { slug: 'celebrities', name: 'Celebrities' },
  { slug: 'creampie', name: 'Creampie' },
  { slug: 'cum-in-mouth', name: 'Cum in mouth' },
  { slug: 'cumshot', name: 'Cumshot' },
  { slug: 'deep-throat', name: 'Deep throat' },
  { slug: 'doggystyle', name: 'Doggystyle' },
  { slug: 'double-penetration', name: 'Double penetration' },
  { slug: 'face-fucking', name: 'Face fucking' },
  { slug: 'female-orgasm', name: 'Female orgasm' },
  { slug: 'fingering', name: 'Fingering' },
  { slug: 'funny', name: 'Funny' },
  { slug: 'gangbang', name: 'Gangbang' },
  { slug: 'gloryhole', name: 'Gloryhole' },
  { slug: 'handjob', name: 'Handjob' },
  { slug: 'huge-cock', name: 'Huge cock' },
  { slug: 'interracial', name: 'Interracial' },
  { slug: 'kissing', name: 'Kissing' },
  { slug: 'lesbians', name: 'Lesbians' },
  { slug: 'masturbation', name: 'Masturbation' },
  { slug: 'milf', name: 'MILF' },
  { slug: 'oily', name: 'Oily' },
  { slug: 'outdoors', name: 'Outdoors' },
  { slug: 'panties', name: 'Panties' },
  { slug: 'pornstars', name: 'Pornstars' },
  { slug: 'pov', name: 'POV' },
  { slug: 'public-sex', name: 'Public sex' },
  { slug: 'pussy-licking', name: 'Pussy licking' },
  { slug: 'redhead', name: 'Redhead' },
  { slug: 'squirt', name: 'Squirt' },
  { slug: 'stockings', name: 'Stockings' },
  { slug: 'strap-on', name: 'Strap-on' },
  { slug: 'tattoo', name: 'Tattoo' },
  { slug: 'threesome', name: 'Threesome' },
  { slug: 'titfuck', name: 'Titfuck' },
  { slug: 'toys', name: 'Toys' },
  { slug: 'webcam', name: 'Webcam' },
];

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

async function fetchGifCandyHtml(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${GIFCANDY_BASE}/`,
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

interface GifCandyItem {
  slug: string;
  title: string;
  url: string;
  gifUrl: string;
  categories: Array<{ slug: string; name: string }>;
}

function parseGifCandyPosts(html: string): GifCandyItem[] {
  const items: GifCandyItem[] = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="post white shadow mb-10">');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1500);
    const linkMatch = chunk.match(/<a\s+href="(https?:\/\/gifcandy\.net\/([^"/?#]+)\/?)"/i);
    if (!linkMatch) continue;

    const url = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const imgMatch =
      chunk.match(/data-origin="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="(https?:\/\/gifcandy\.net\/wp-content\/uploads\/[^"]+)"/i);
    const gifUrl = imgMatch?.[1] || '';

    const titleMatch =
      chunk.match(/<h2[^>]*>[\s\S]*?<a[^>]*>([^<]+)<\/a>/i) ||
      chunk.match(/alt="([^"]+)"/i);
    const title = decodeHtmlEntities(titleMatch?.[1] || slug).trim();

    const categories: Array<{ slug: string; name: string }> = [];
    for (const cm of chunk.matchAll(/href="https?:\/\/gifcandy\.net\/category\/([^"/?#]+)\/?"[^>]*>([^<]+)<\/a>/gi)) {
      categories.push({ slug: cm[1], name: decodeHtmlEntities(cm[2]).trim() });
    }

    items.push({ slug, title, url, gifUrl, categories });
  }

  return items;
}

export async function handleGifCandyCategories(c: Context<{ Bindings: Env }>) {
  return c.json({
    ok: true,
    platform: 'gifcandy',
    count: GIFCANDY_CATEGORIES.length,
    names: GIFCANDY_CATEGORIES.map((cat) => cat.slug),
    categories: GIFCANDY_CATEGORIES.map((cat) => ({
      ...cat,
      url: `${GIFCANDY_BASE}/category/${cat.slug}/`,
    })),
  });
}

export async function handleGifCandyCategory(c: Context<{ Bindings: Env }>) {
  const category = (c.req.query('category') ?? c.req.query('slug') ?? 'anal').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const targetUrl =
    page > 1
      ? `${GIFCANDY_BASE}/category/${encodeURIComponent(category)}/page/${page}/`
      : `${GIFCANDY_BASE}/category/${encodeURIComponent(category)}/`;

  try {
    const res = await fetchGifCandyHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    }
    const items = parseGifCandyPosts(await res.text());
    return c.json({
      ok: true,
      platform: 'gifcandy',
      category,
      page,
      count: items.length,
      sourceUrl: targetUrl,
      gifs: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach gifcandy.net', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleGifCandySearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  }
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const targetUrl =
    page > 1
      ? `${GIFCANDY_BASE}/page/${page}/?s=${encodeURIComponent(q)}`
      : `${GIFCANDY_BASE}/?s=${encodeURIComponent(q)}`;

  try {
    const res = await fetchGifCandyHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const items = parseGifCandyPosts(await res.text());
    return c.json({
      ok: true,
      platform: 'gifcandy',
      query: q,
      page,
      count: items.length,
      sourceUrl: targetUrl,
      gifs: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach gifcandy.net', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleGifCandyHome(c: Context<{ Bindings: Env }>) {
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const targetUrl = page > 1 ? `${GIFCANDY_BASE}/page/${page}/` : `${GIFCANDY_BASE}/`;

  try {
    const res = await fetchGifCandyHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const items = parseGifCandyPosts(await res.text());
    return c.json({
      ok: true,
      platform: 'gifcandy',
      page,
      count: items.length,
      sourceUrl: targetUrl,
      gifs: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach gifcandy.net', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleGifCandyGiphy(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  const category = (c.req.query('category') ?? 'anal').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25;
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  const targetUrl = q
    ? page > 1
      ? `${GIFCANDY_BASE}/page/${page}/?s=${encodeURIComponent(q)}`
      : `${GIFCANDY_BASE}/?s=${encodeURIComponent(q)}`
    : page > 1
      ? `${GIFCANDY_BASE}/category/${encodeURIComponent(category)}/page/${page}/`
      : `${GIFCANDY_BASE}/category/${encodeURIComponent(category)}/`;

  try {
    const res = await fetchGifCandyHtml(targetUrl);
    if (!res.ok) {
      return c.json(
        {
          data: [],
          pagination: { total_count: 0, count: 0, offset },
          meta: { status: res.status, msg: `${targetUrl} returned HTTP ${res.status}` },
        },
        502
      );
    }
    const allItems = parseGifCandyPosts(await res.text());
    const sliced = allItems.slice(offset, offset + limit);

    return c.json({
      data: sliced.map((g) => ({
        type: 'gif',
        id: g.slug,
        url: g.url,
        slug: g.slug,
        title: g.title,
        images: {
          original: { url: g.gifUrl, webp: g.gifUrl },
          fixed_height: { url: g.gifUrl },
          preview_gif: { url: g.gifUrl },
        },
      })),
      pagination: {
        total_count: allItems.length,
        count: sliced.length,
        offset,
      },
      meta: { status: 200, msg: 'OK' },
    });
  } catch (err) {
    return c.json(
      {
        data: [],
        pagination: { total_count: 0, count: 0, offset },
        meta: { status: 502, msg: err instanceof Error ? err.message : 'Failed to reach gifcandy.net' },
      },
      502
    );
  }
}

export function createGifCandyRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/categories', handleGifCandyCategories);
  r.get('/v1/category', handleGifCandyCategory);
  r.get('/v1/search', handleGifCandySearch);
  r.get('/v1/home', handleGifCandyHome);
  r.get('/v1/giphy', handleGifCandyGiphy);
  return r;
}
