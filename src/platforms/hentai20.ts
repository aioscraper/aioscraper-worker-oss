import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const H20_BASE = 'https://hentai20.io';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

function decodeHtml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function stripTags(html: string): string {
  return decodeHtml(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}

async function fetchH20(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${H20_BASE}/`,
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

function parseBsxCards(html: string) {
  const items: Array<{
    slug: string;
    title: string;
    url: string;
    thumbnail: string;
    latestChapter: string | null;
    colored: boolean;
  }> = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="bsx">');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const linkMatch = chunk.match(/<a\s+href="(https?:\/\/hentai20\.io\/manga\/([^"/?#]+)\/?)"[^>]*title="([^"]*)"/i)
      || chunk.match(/<a\s+href="(https?:\/\/hentai20\.io\/manga\/([^"/?#]+)\/?)"/i);
    if (!linkMatch) continue;

    const url = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const ttMatch = chunk.match(/<div class="tt">([\s\S]*?)<\/div>/i);
    const title = stripTags(ttMatch?.[1] || linkMatch[3] || slug);
    const imgMatch = chunk.match(/<img[^>]+src="([^"]+)"/i);
    const epMatch = chunk.match(/<div class="epxs">([\s\S]*?)<\/div>/i);

    items.push({
      slug,
      title,
      url,
      thumbnail: imgMatch?.[1] || '',
      latestChapter: epMatch ? stripTags(epMatch[1]) : null,
      colored: chunk.includes('class="colored"'),
    });
  }

  const hasNextPage = /class="next page-numbers"|rel="next"/i.test(html);
  return { items, hasNextPage };
}

export async function handleH20Autocomplete(c: Context<{ Bindings: Env }>) {
  let body: Record<string, unknown> = {};
  if (c.req.method === 'POST') {
    body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  }
  const q = String(c.req.query('q') ?? c.req.query('ts_ac_query') ?? body?.q ?? body?.ts_ac_query ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q (or ts_ac_query)' }, 400);
  }

  const form = new FormData();
  form.set('action', 'ts_ac_do_search');
  form.set('ts_ac_query', q);

  try {
    const res = await fetch(`${H20_BASE}/wp-admin/admin-ajax.php`, {
      method: 'POST',
      headers: {
        Origin: H20_BASE,
        Referer: `${H20_BASE}/`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: form,
    });
    if (!res.ok) return c.json({ ok: false, error: `admin-ajax.php returned HTTP ${res.status}` }, 502);
    const data = (await res.json()) as { series?: Array<{ all?: unknown[] }> };
    const results = Array.isArray(data?.series?.[0]?.all) ? data.series[0].all : [];
    return c.json({
      ok: true,
      platform: 'hentai20',
      query: q,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach hentai20.io autocomplete', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleH20Search(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q (or s)' }, 400);
  }
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const prefix = page > 1 ? `/page/${page}/` : '/';

  try {
    const res = await fetchH20(`${H20_BASE}${prefix}?s=${encodeURIComponent(q)}`);
    if (!res.ok) return c.json({ ok: false, error: `hentai20.io search returned HTTP ${res.status}` }, 502);
    const { items, hasNextPage } = parseBsxCards(await res.text());
    return c.json({
      ok: true,
      platform: 'hentai20',
      query: q,
      page,
      hasNextPage,
      count: items.length,
      results: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach hentai20.io search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleH20Genre(c: Context<{ Bindings: Env }>) {
  const slug = (c.req.query('slug') ?? c.req.query('genre') ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!slug) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or genre)' }, 400);
  }
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const pagePart = page > 1 ? `page/${page}/` : '';

  try {
    const res = await fetchH20(`${H20_BASE}/genres/${encodeURIComponent(slug)}/${pagePart}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `hentai20.io/genres/${slug} returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const { items, hasNextPage } = parseBsxCards(await res.text());
    return c.json({
      ok: true,
      platform: 'hentai20',
      genre: slug,
      page,
      hasNextPage,
      count: items.length,
      results: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach hentai20.io genre', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleH20Manga(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('slug') ?? c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!raw) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or id, url)' }, 400);
  }

  let targetUrl = raw;
  let slug = raw;
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    const m = raw.match(/\/manga\/([^/?#]+)/);
    slug = m?.[1] || raw;
  } else {
    slug = raw.replace(/^\/?manga\//, '').replace(/^\/+|\/+$/g, '');
    targetUrl = `${H20_BASE}/manga/${encodeURIComponent(slug)}/`;
  }

  try {
    const res = await fetchH20(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    }
    const html = await res.text();

    const h1Match = html.match(/<h1[^>]*class="entry-title"[^>]*>([\s\S]*?)<\/h1>/i)
      || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const postIdMatch = html.match(/post_id["']?\s*[:=]\s*["']?(\d+)/i)
      || html.match(/data-id="(\d+)"/i);
    const coverMatch = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
    const synMatch = html.match(/class="entry-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const genres = [...html.matchAll(/<a[^>]+href="https?:\/\/hentai20\.io\/genres\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => stripTags(m[1]))
      .filter((v, i, a) => v && a.indexOf(v) === i);

    const chapters: Array<{ number: string; title: string; slug: string; url: string; date: string | null }> = [];
    const chParts = html.split('<li data-num="');
    for (let i = 1; i < chParts.length; i++) {
      const numMatch = chParts[i].match(/^([^"]+)"/);
      const chunk = chParts[i].slice(0, 800);
      const aMatch = chunk.match(/<a\s+href="(https?:\/\/hentai20\.io\/([^"/?#]+)\/?)"/i);
      if (!aMatch) continue;
      const chTitle = chunk.match(/class="chapternum"[^>]*>([\s\S]*?)<\/span>/i);
      const chDate = chunk.match(/class="chapterdate"[^>]*>([\s\S]*?)<\/span>/i);
      chapters.push({
        number: numMatch?.[1] || '',
        title: chTitle ? stripTags(chTitle[1]) : aMatch[2],
        slug: aMatch[2],
        url: aMatch[1],
        date: chDate ? stripTags(chDate[1]) : null,
      });
    }

    return c.json({
      ok: true,
      platform: 'hentai20',
      postId: postIdMatch?.[1] || null,
      slug,
      url: targetUrl,
      title: h1Match ? stripTags(h1Match[1]) : slug,
      thumbnail: coverMatch?.[1] || '',
      synopsis: synMatch ? stripTags(synMatch[1]) : '',
      genres,
      chaptersCount: chapters.length,
      chapters,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach hentai20.io manga', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleH20Chapter(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('slug') ?? c.req.query('url') ?? c.req.query('id') ?? '').trim();
  if (!raw) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or url, id)' }, 400);
  }

  let targetUrl = raw;
  let slug = raw;
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    const m = raw.match(/hentai20\.io\/([^/?#]+)/);
    slug = m?.[1] || raw;
  } else {
    slug = raw.replace(/^\/+|\/+$/g, '');
    targetUrl = `${H20_BASE}/${encodeURIComponent(slug)}/`;
  }

  try {
    const res = await fetchH20(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    }
    const html = await res.text();
    const h1Match = html.match(/<h1[^>]*class="entry-title"[^>]*>([\s\S]*?)<\/h1>/i)
      || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const readerMatch = html.match(/ts_reader\.run\((\{[\s\S]*?\})\);/);

    let readerData: Record<string, any> = {};
    if (readerMatch?.[1]) {
      try { readerData = JSON.parse(readerMatch[1]); } catch {}
    }

    const sources = Array.isArray(readerData.sources) ? readerData.sources : [];
    const images = Array.isArray(sources[0]?.images) ? sources[0].images : [];

    return c.json({
      ok: true,
      platform: 'hentai20',
      slug,
      url: targetUrl,
      postId: readerData.post_id ?? null,
      title: h1Match ? stripTags(h1Match[1]) : slug,
      prevUrl: readerData.prevUrl || null,
      nextUrl: readerData.nextUrl || null,
      imagesCount: images.length,
      images,
      sources,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach hentai20.io chapter', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleH20Views(c: Context<{ Bindings: Env }>) {
  let body: Record<string, unknown> = {};
  if (c.req.method === 'POST') {
    body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  }
  const postId = String(c.req.query('post_id') ?? c.req.query('id') ?? body?.post_id ?? body?.id ?? '').trim();
  if (!postId) {
    return c.json({ ok: false, error: 'Missing required parameter: post_id (or id)' }, 400);
  }

  const form = new FormData();
  form.set('action', 'dynamic_view_ajax');
  form.set('post_id', postId);

  try {
    const res = await fetch(`${H20_BASE}/wp-admin/admin-ajax.php`, {
      method: 'POST',
      headers: {
        Origin: H20_BASE,
        Referer: `${H20_BASE}/`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: form,
    });
    if (!res.ok) return c.json({ ok: false, error: `admin-ajax.php returned HTTP ${res.status}` }, 502);
    const data = (await res.json()) as { views?: string; series?: unknown };
    return c.json({
      ok: true,
      platform: 'hentai20',
      postId,
      views: data?.views ?? null,
      series: data?.series ?? null,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach hentai20.io views', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createHentai20Routes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/autocomplete', handleH20Autocomplete);
  router.post('/v1/autocomplete', handleH20Autocomplete);
  router.get('/v1/search', handleH20Search);
  router.get('/v1/genre', handleH20Genre);
  router.get('/v1/manga', handleH20Manga);
  router.get('/v1/chapter', handleH20Chapter);
  router.get('/v1/views', handleH20Views);
  router.post('/v1/views', handleH20Views);
  return router;
}
