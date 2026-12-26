import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const PORNGIFS_BASE = 'https://porngifs.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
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

async function fetchPornGifsHtml(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${PORNGIFS_BASE}/`,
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

interface PornGifsItem {
  id: string;
  title: string;
  gifUrl: string;
}

function parsePornGifsItems(html: string, tagLabel: string): PornGifsItem[] {
  const items: PornGifsItem[] = [];
  const seen = new Set<string>();
  const matches = html.matchAll(/https:\/\/cdn\.porngifs\.com\/img\/(\d+)/gi);

  for (const m of matches) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      title: tagLabel ? `${tagLabel} #${id}` : `PornGifs #${id}`,
      gifUrl: `https://cdn.porngifs.com/img/${id}`,
    });
  }

  return items;
}

function parseSidebarTags(html: string): Array<{ slug: string; name: string; url: string }> {
  const tags: Array<{ slug: string; name: string; url: string }> = [];
  const seen = new Set<string>();
  const matches = html.matchAll(/<a[^>]+href="\/tag\/([^"]+)"[^>]*>([^<]+)<\/a>/gi);

  for (const m of matches) {
    const rawSlug = decodeHtmlEntities(m[1]).trim();
    const name = decodeHtmlEntities(m[2]).trim();
    if (!rawSlug || seen.has(rawSlug.toLowerCase())) continue;
    seen.add(rawSlug.toLowerCase());
    tags.push({
      slug: rawSlug,
      name,
      url: `${PORNGIFS_BASE}/tag/${encodeURIComponent(rawSlug)}`,
    });
  }

  return tags;
}

export async function handlePornGifsTags(c: Context<{ Bindings: Env }>) {
  const targetUrl = `${PORNGIFS_BASE}/`;
  try {
    const res = await fetchPornGifsHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const tags = parseSidebarTags(await res.text());
    return c.json({
      ok: true,
      platform: 'porngifs',
      count: tags.length,
      names: tags.map((t) => t.name),
      tags,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach porngifs.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handlePornGifsTag(c: Context<{ Bindings: Env }>) {
  const tag = (c.req.query('tag') ?? c.req.query('q') ?? c.req.query('slug') ?? 'abigail mac').trim();
  const rawLimit = Number.parseInt(c.req.query('limit') || '0', 10);
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  const targetUrl = `${PORNGIFS_BASE}/tag/${encodeURIComponent(tag)}`;
  try {
    const res = await fetchPornGifsHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    }
    const allItems = parsePornGifsItems(await res.text(), tag);
    const sliced =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? allItems.slice(offset, offset + rawLimit)
        : offset > 0
          ? allItems.slice(offset)
          : allItems;

    return c.json({
      ok: true,
      platform: 'porngifs',
      tag,
      totalCount: allItems.length,
      count: sliced.length,
      sourceUrl: targetUrl,
      gifs: sliced,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach porngifs.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handlePornGifsHome(c: Context<{ Bindings: Env }>) {
  const rawLimit = Number.parseInt(c.req.query('limit') || '0', 10);
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  const targetUrl = `${PORNGIFS_BASE}/`;
  try {
    const res = await fetchPornGifsHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const allItems = parsePornGifsItems(await res.text(), '');
    const sliced =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? allItems.slice(offset, offset + rawLimit)
        : offset > 0
          ? allItems.slice(offset)
          : allItems;

    return c.json({
      ok: true,
      platform: 'porngifs',
      totalCount: allItems.length,
      count: sliced.length,
      sourceUrl: targetUrl,
      gifs: sliced,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach porngifs.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handlePornGifsGiphy(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('tag') ?? c.req.query('s') ?? '').trim();
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25;
  const rawOffset = Number.parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  const targetUrl = q ? `${PORNGIFS_BASE}/tag/${encodeURIComponent(q)}` : `${PORNGIFS_BASE}/`;
  try {
    const res = await fetchPornGifsHtml(targetUrl);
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
    const allItems = parsePornGifsItems(await res.text(), q);
    const sliced = allItems.slice(offset, offset + limit);

    return c.json({
      data: sliced.map((g) => ({
        type: 'gif',
        id: g.id,
        url: g.gifUrl,
        slug: g.id,
        title: g.title,
        images: {
          original: { url: g.gifUrl },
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
        meta: { status: 502, msg: err instanceof Error ? err.message : 'Failed to reach porngifs.com' },
      },
      502
    );
  }
}

export function createPornGifsRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/tags', handlePornGifsTags);
  r.get('/v1/tag', handlePornGifsTag);
  r.get('/v1/home', handlePornGifsHome);
  r.get('/v1/giphy', handlePornGifsGiphy);
  return r;
}
