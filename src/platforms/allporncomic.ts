import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const APC_BASE = 'https://allporncomic.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#8211;/g, (m) => (m === '&#8211;' ? '–' : "'"))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

async function fetchAPCHtml(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${APC_BASE}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  let lastRes: Response | null = null;
  let lastErr: unknown = null;
  const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];

  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(9000) });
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

interface APCComicCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
}

function parseAPCCards(html: string): APCComicCard[] {
  const items: APCComicCard[] = [];
  const seen = new Set<string>();

  // 1. Search cards (<article class="mdr-sr-card" data-post-id="...">)
  const srParts = html.split('<article class="mdr-sr-card"');
  for (let i = 1; i < srParts.length; i++) {
    const chunk = srParts[i].slice(0, 2000);
    const idMatch = chunk.match(/data-post-id="(\d+)"/i);
    const linkMatch = chunk.match(/href="(https?:\/\/allporncomic\.com\/porncomic\/([^"/?#]+)\/?)"/i);
    if (!linkMatch) continue;
    const url = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const imgMatch = chunk.match(/<img[^>]+(?:data-src|src)="(https?:\/\/[^"]+)"/i);
    const titleMatch =
      chunk.match(/class="mdr-sr-title"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i) ||
      chunk.match(/title="([^"]+)"/i) ||
      chunk.match(/<h3[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);

    items.push({
      id: idMatch?.[1] || slug,
      slug,
      title: decodeHtmlEntities((titleMatch?.[1] || slug).replace(/<[^>]+>/g, '')).trim(),
      url,
      thumbnail: imgMatch?.[1] || '',
    });
  }

  // 2. Collection / grid cards (<div id="manga-item-..." ... data-post-id="...">)
  const cgParts = html.split('class="page-item-detail');
  for (let i = 1; i < cgParts.length; i++) {
    const chunk = cgParts[i].slice(0, 2200);
    const idMatch = chunk.match(/data-post-id="(\d+)"/i);
    const linkMatch = chunk.match(/<a\s+href="(https?:\/\/allporncomic\.com\/porncomic\/([^"/?#]+)\/?)"[^>]*title="([^"]*)"/i);
    if (!linkMatch) continue;
    const url = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const imgMatch = chunk.match(/<img[^>]+(?:data-src|src)="(https?:\/\/[^"]+)"/i);

    items.push({
      id: idMatch?.[1] || slug,
      slug,
      title: decodeHtmlEntities(linkMatch[3] || slug).trim(),
      url,
      thumbnail: imgMatch?.[1] || '',
    });
  }

  return items;
}

function appendTermset(qs: URLSearchParams, key: string, raw: string | undefined) {
  if (!raw) return;
  for (const val of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    qs.append(`termset[${key}][]`, val);
  }
}

export async function handleAPCSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const qs = new URLSearchParams({
    s: q,
    asp_active: '1',
    p_asid: c.req.query('p_asid') ?? '2',
    p_asp_data: '1',
    device: c.req.query('device') ?? '1',
    filters_initial: '1',
    filters_changed: '0',
    qtranslate_lang: '0',
    current_page_id: c.req.query('current_page_id') ?? '-1',
  });

  appendTermset(qs, 'characters', c.req.query('characters'));
  appendTermset(qs, 'series', c.req.query('series'));
  appendTermset(qs, 'wp-manga-artist', c.req.query('artist') ?? c.req.query('wp-manga-artist'));
  appendTermset(qs, 'wp-manga-genre', c.req.query('genre') ?? c.req.query('wp-manga-genre'));

  const basePath = page > 1 ? `/page/${page}/` : '/';
  const targetUrl = `${APC_BASE}${basePath}?${qs.toString()}`;

  try {
    const res = await fetchAPCHtml(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    const comics = parseAPCCards(await res.text());
    return c.json({ ok: true, platform: 'allporncomic', query: q, page, count: comics.length, comics });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach allporncomic.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleAPCCollection(c: Context<{ Bindings: Env }>) {
  const slug = (c.req.query('slug') ?? c.req.query('collection') ?? '').trim();
  if (!slug) return c.json({ ok: false, error: 'Missing required query parameter: slug' }, 400);
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const targetUrl =
    page > 1
      ? `${APC_BASE}/collection/${encodeURIComponent(slug)}/page/${page}/`
      : `${APC_BASE}/collection/${encodeURIComponent(slug)}/`;

  try {
    const res = await fetchAPCHtml(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const comics = parseAPCCards(await res.text());
    return c.json({ ok: true, platform: 'allporncomic', collection: slug, page, count: comics.length, comics });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach allporncomic.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleAPCComic(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('slug') ?? c.req.query('url') ?? '').trim();
  if (!raw) return c.json({ ok: false, error: 'Missing required query parameter: slug (or url)' }, 400);

  const targetUrl = /^https?:\/\//i.test(raw)
    ? raw
    : `${APC_BASE}/porncomic/${raw.replace(/^\/+|\/+$/g, '')}/`;

  try {
    const res = await fetchAPCHtml(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const html = await res.text();

    const title = decodeHtmlEntities(
      (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
        html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1] ||
        ''
      ).replace(/<[^>]+>/g, '')
    ).trim();
    const cover = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] || '';
    const description = decodeHtmlEntities(
      html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1] || ''
    ).trim();

    const chapters: Array<{ id: string; slug: string; title: string; url: string; views: string | null }> = [];
    const seen = new Set<string>();
    const chParts = html.split('wp-manga-chapter');
    for (let i = 1; i < chParts.length; i++) {
      const chunk = chParts[i].slice(0, 1200);
      const idMatch = chunk.match(/data-chapter="(\d+)"/i);
      const viewsMatch = chunk.match(/data-views="(\d+)"/i);
      const linkMatch = chunk.match(/href="(https?:\/\/allporncomic\.com\/porncomic\/[^"]+\/([^"/?#]+)\/?)"[^>]*title="([^"]*)"/i);
      if (!linkMatch) continue;
      const chUrl = linkMatch[1];
      if (seen.has(chUrl)) continue;
      seen.add(chUrl);

      chapters.push({
        id: idMatch?.[1] || linkMatch[2],
        slug: linkMatch[2],
        title: decodeHtmlEntities(linkMatch[3] || linkMatch[2]).trim(),
        url: chUrl,
        views: viewsMatch?.[1] || null,
      });
    }

    return c.json({
      ok: true,
      platform: 'allporncomic',
      title,
      cover,
      description,
      url: targetUrl,
      chaptersCount: chapters.length,
      chapters,
    });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach allporncomic.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleAPCChapter(c: Context<{ Bindings: Env }>) {
  const rawUrl = (c.req.query('url') ?? '').trim();
  const comic = (c.req.query('comic') ?? c.req.query('slug') ?? '').trim();
  const chapter = (c.req.query('chapter') ?? '').trim();

  let targetUrl = '';
  if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    targetUrl = rawUrl;
  } else if (comic && chapter) {
    targetUrl = `${APC_BASE}/porncomic/${comic.replace(/^\/+|\/+$/g, '')}/${chapter.replace(/^\/+|\/+$/g, '')}/`;
  } else if (comic) {
    targetUrl = `${APC_BASE}/porncomic/${comic.replace(/^\/+|\/+$/g, '')}/`;
  }

  if (!targetUrl) {
    return c.json({ ok: false, error: 'Missing required parameter: url (or comic + chapter)' }, 400);
  }

  try {
    const res = await fetchAPCHtml(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const html = await res.text();

    const images: string[] = [];
    const seen = new Set<string>();
    for (const m of html.matchAll(/https?:\/\/[^"'\s]+\/wp-content\/uploads\/WP-manga\/data\/[^"'\s]+\.(?:jpg|jpeg|png|webp|gif)(?:\?[^"'\s]*)?/gi)) {
      if (!seen.has(m[0])) {
        seen.add(m[0]);
        images.push(m[0]);
      }
    }

    const prevUrl = html.match(/class="btn prev_page"[^>]*href="([^"]+)"/i)?.[1] || null;
    const nextUrl = html.match(/class="btn next_page"[^>]*href="([^"]+)"/i)?.[1] || null;

    return c.json({
      ok: true,
      platform: 'allporncomic',
      url: targetUrl,
      prevUrl,
      nextUrl,
      imagesCount: images.length,
      images,
    });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach allporncomic.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export function createAllPornComicRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/search', handleAPCSearch);
  r.get('/v1/collection', handleAPCCollection);
  r.get('/v1/comic', handleAPCComic);
  r.get('/v1/chapter', handleAPCChapter);
  return r;
}
