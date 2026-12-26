import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

type JoPornDomain = 'tube' | 'space';
type JoPornLang = 'en' | 'ru';

function resolveJoPornBase(
  rawDomain: string | undefined,
  rawLang: string | undefined
): { domain: JoPornDomain; lang: JoPornLang; baseUrl: string } {
  const d = (rawDomain || 'tube').trim().toLowerCase();
  const domain: JoPornDomain =
    d === 'space' || d === 'en.joporn.space' || d === 'joporn.space' ? 'space' : 'tube';

  const l = (rawLang || 'en').trim().toLowerCase();
  const lang: JoPornLang = l === 'ru' || l === 'russian' ? 'ru' : 'en';

  const host = lang === 'ru' ? `joporn.${domain}` : `en.joporn.${domain}`;
  return { domain, lang, baseUrl: `https://${host}` };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

async function fetchJoPornHtml(targetUrl: string, baseUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${baseUrl}/`,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  let lastRes: Response | null = null;
  let lastErr: unknown = null;
  const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];

  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'GET', headers });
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

interface JoPornVideoCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  duration: string | null;
  views: number | null;
}

function parseJoPornVideos(html: string): JoPornVideoCard[] {
  const items: JoPornVideoCard[] = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="videofile">');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 2000);
    const idMatch = chunk.match(/<div class="videoimage[^"]*"\s+id="(\d+)"/i);
    const linkMatch = chunk.match(/<a\s+href="(https?:\/\/[^"]+\/movies\/([^"/?#]+))"/i);
    if (!linkMatch) continue;

    const url = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const imgMatch = chunk.match(/<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/i)
      || chunk.match(/<img[^>]+alt="([^"]*)"[^>]*src="([^"]+)"/i);
    let thumbnail = '';
    let altTitle = '';
    if (imgMatch) {
      if (imgMatch[1].startsWith('http')) {
        thumbnail = imgMatch[1];
        altTitle = decodeHtmlEntities(imgMatch[2] || '').trim();
      } else {
        altTitle = decodeHtmlEntities(imgMatch[1] || '').trim();
        thumbnail = imgMatch[2];
      }
    }

    const titleDescMatch = chunk.match(/<div class="opisanie">[\s\S]*?<a[^>]*>([^<]+)<\/a>/i);
    const title = decodeHtmlEntities(titleDescMatch?.[1] || altTitle || slug).trim();

    const durMatch = chunk.match(/<span class="duration">([^<]+)<\/span>/i);
    const viewsMatch = chunk.match(/<span class="views">(\d+)<\/span>/i);

    items.push({
      id: idMatch?.[1] || slug,
      slug,
      title,
      url,
      thumbnail,
      duration: durMatch?.[1]?.trim() || null,
      views: viewsMatch?.[1] ? Number(viewsMatch[1]) : null,
    });
  }

  return items;
}

export async function handleJoPornSearch(c: Context<{ Bindings: Env }>) {
  const { domain, lang, baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const query = (c.req.query('q') ?? c.req.query('text') ?? c.req.query('s') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required query parameter: q (or text, s)' }, 400);
  }

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const qs = new URLSearchParams({ text: query });
  if (page > 1) qs.set('page', String(page));

  try {
    const res = await fetchJoPornHtml(`${baseUrl}/search/?${qs.toString()}`, baseUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${baseUrl}/search returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const results = parseJoPornVideos(html);
    return c.json({
      ok: true,
      platform: 'joporn',
      domain,
      lang,
      query,
      page,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

function buildJoPornListingPath(opts: {
  list: string;
  sort: string;
  category?: string;
  page?: number;
}): string {
  const listRaw = opts.list.trim().toLowerCase();
  const list = listRaw === 'top-rated' || listRaw === 'top_rated' || listRaw === 'rating'
    ? 'top-rated'
    : listRaw === 'latest' || listRaw === 'new'
      ? 'latest'
      : 'most-popular';

  const sortNum = opts.sort.trim();
  const sortSegment = sortNum === '2' ? 'sort_2/' : sortNum === '3' ? 'sort_3/' : '';
  const cat = (opts.category || '').trim().replace(/^\/+|\/+$/g, '');

  let path = '/';
  if (cat) {
    if (list === 'latest') {
      path = `/${encodeURIComponent(cat)}/`;
    } else {
      path = `/${encodeURIComponent(cat)}/${list}/${sortSegment}`;
    }
  } else {
    const baseList = list === 'latest' ? 'most-popular' : list;
    path = `/${baseList}/${sortSegment}`;
  }

  if (opts.page && opts.page > 1) {
    path += `?page=${opts.page}`;
  }
  return path;
}

export async function handleJoPornVideos(c: Context<{ Bindings: Env }>) {
  const { domain, lang, baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const list = c.req.query('list') ?? 'popular';
  const sort = c.req.query('sort') ?? '1';
  const category = (c.req.query('category') ?? c.req.query('cat') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const path = buildJoPornListingPath({ list, sort, category, page });

  try {
    const res = await fetchJoPornHtml(`${baseUrl}${path}`, baseUrl);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `${baseUrl}${path} returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const html = await res.text();
    const results = parseJoPornVideos(html);
    return c.json({
      ok: true,
      platform: 'joporn',
      domain,
      lang,
      list: list === 'top-rated' || list === 'rating' ? 'top-rated' : list === 'latest' ? 'latest' : 'most-popular',
      sort: sort === '2' ? 2 : sort === '3' ? 3 : 1,
      category: category || null,
      page,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn videos', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJoPornCategories(c: Context<{ Bindings: Env }>) {
  const { domain, lang, baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  try {
    const res = await fetchJoPornHtml(`${baseUrl}/categories/`, baseUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${baseUrl}/categories/ returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const categories: Array<{ slug: string; name: string; url: string }> = [];
    const seen = new Set<string>();
    const excluded = new Set(['most-popular', 'top-rated', 'models', 'search', 'categories']);

    const regex = /<li>\s*<a\s+href="(https?:\/\/[^/]+\/([a-z0-9-]+)\/)">([^<]+)<\/a>\s*<\/li>/gi;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(html)) !== null) {
      const url = m[1];
      const slug = m[2];
      const name = decodeHtmlEntities(m[3]).trim();
      if (!slug || excluded.has(slug) || seen.has(slug)) continue;
      seen.add(slug);
      categories.push({ slug, name, url });
    }

    return c.json({
      ok: true,
      platform: 'joporn',
      domain,
      lang,
      count: categories.length,
      results: categories,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn categories', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJoPornModels(c: Context<{ Bindings: Env }>) {
  const { domain, lang, baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const iso = (c.req.query('iso') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const qs = new URLSearchParams();
  if (iso) qs.set('iso', iso);
  if (page > 1) qs.set('page', String(page));
  const queryStr = qs.toString() ? `?${qs.toString()}` : '';

  try {
    const res = await fetchJoPornHtml(`${baseUrl}/models/${queryStr}`, baseUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${baseUrl}/models/ returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const models: Array<{
      slug: string;
      name: string;
      url: string;
      thumbnail: string;
      views: number | null;
      videosCount: number | null;
    }> = [];
    const seen = new Set<string>();
    const parts = html.split('<div class="videofile">');

    for (let i = 1; i < parts.length; i++) {
      const chunk = parts[i].slice(0, 1600);
      const linkMatch = chunk.match(/<a\s+href="(https?:\/\/[^"]+\/models\/([^"/?#]+)\/?)"/i);
      if (!linkMatch) continue;
      const url = linkMatch[1];
      const slug = linkMatch[2];
      if (seen.has(slug)) continue;
      seen.add(slug);

      const imgMatch = chunk.match(/<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/i);
      const viewsMatch = chunk.match(/<span class="views">(\d+)<\/span>/i);
      const countMatch = chunk.match(/<span class="modelsvideo">(\d+)<\/span>/i);

      models.push({
        slug,
        name: decodeHtmlEntities(imgMatch?.[2] || slug.replace(/-/g, ' ')).trim(),
        url,
        thumbnail: imgMatch?.[1] || '',
        views: viewsMatch?.[1] ? Number(viewsMatch[1]) : null,
        videosCount: countMatch?.[1] ? Number(countMatch[1]) : null,
      });
    }

    return c.json({
      ok: true,
      platform: 'joporn',
      domain,
      lang,
      page,
      count: models.length,
      results: models,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn models', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJoPornModelDetail(c: Context<{ Bindings: Env }>) {
  const { domain, lang, baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const slug = (c.req.query('slug') ?? c.req.query('model') ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!slug) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or model)' }, 400);
  }

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const qs = page > 1 ? `?page=${page}` : '';

  try {
    const res = await fetchJoPornHtml(`${baseUrl}/models/${encodeURIComponent(slug)}/${qs}`, baseUrl);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `${baseUrl}/models/${slug}/ returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const html = await res.text();
    const results = parseJoPornVideos(html);
    return c.json({
      ok: true,
      platform: 'joporn',
      domain,
      lang,
      slug,
      page,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn model detail', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function fetchJoPornVideoDetails(rawId: string, baseUrl: string) {
  let targetUrl = rawId;
  let slug = rawId;
  if (rawId.startsWith('http://') || rawId.startsWith('https://')) {
    const m = rawId.match(/\/movies\/([^/?#]+)/);
    slug = m?.[1] || rawId;
  } else {
    slug = rawId.replace(/^\/?movies\//, '').replace(/^\/+|\/+$/g, '');
    targetUrl = `${baseUrl}/movies/${slug}`;
  }

  const res = await fetchJoPornHtml(targetUrl, baseUrl);
  if (!res.ok) {
    return {
      ok: false as const,
      status: res.status === 404 ? 404 : 502,
      error: `${targetUrl} returned HTTP ${res.status}`,
    };
  }
  const html = await res.text();

  const fileMatch = html.match(/file\s*:\s*['"]([^'"]+)['"]/i);
  const sources: Array<{ label: string; src: string; type: string }> = [];
  if (fileMatch?.[1]) {
    const parts = fileMatch[1].split(',');
    for (const p of parts) {
      const trimmed = p.trim();
      const qMatch = trimmed.match(/^\[([^\]]+)\]\s*(https?:\/\/\S+)$/i);
      if (qMatch) {
        sources.push({ label: qMatch[1], src: qMatch[2], type: 'video/mp4' });
      } else if (trimmed.startsWith('http')) {
        sources.push({ label: `Server ${sources.length + 1}`, src: trimmed, type: 'video/mp4' });
      }
    }
  }

  const orderedSources = [...sources].reverse();
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/i) || html.match(/<title>([^<]+)<\/title>/i);
  const posterMatch = html.match(/poster\s*:\s*['"]([^'"]+)['"]/i)
    || html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
  const descMatch = html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/i);
  const viewsMatch = html.match(/<span[^>]+class="[^"]*views[^"]*"[^>]*>(\d+)<\/span>/i);

  if (orderedSources.length === 0) {
    return {
      ok: false as const,
      status: 404,
      error: 'Could not extract video sources from page',
    };
  }

  return {
    ok: true as const,
    slug,
    title: decodeHtmlEntities(titleMatch?.[1] || slug).trim(),
    thumbnail: posterMatch?.[1] || '',
    url: orderedSources[0].src,
    sources: orderedSources,
    views: viewsMatch?.[1] ? Number(viewsMatch[1]) : null,
    description: descMatch?.[1] ? decodeHtmlEntities(descMatch[1]).trim() : '',
  };
}

export async function handleJoPornVideo(c: Context<{ Bindings: Env }>) {
  const { domain, lang, baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const rawId = (c.req.query('slug') ?? c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or id, url)' }, 400);
  }

  try {
    const details = await fetchJoPornVideoDetails(rawId, baseUrl);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    return c.json({
      ok: true,
      platform: 'joporn',
      domain,
      lang,
      slug: details.slug,
      title: details.title,
      thumbnail: details.thumbnail,
      url: details.url,
      sources: details.sources,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJoPornTubeDetail(c: Context<{ Bindings: Env }>) {
  const { baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const rawId = (c.req.query('id') ?? c.req.query('slug') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or slug, url)' }, 400);
  }

  try {
    const details = await fetchJoPornVideoDetails(rawId, baseUrl);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    return c.json({
      id: details.slug,
      title: details.title,
      url: details.url,
      sources: details.sources,
      thumbnail: details.thumbnail,
      views: details.views,
      likes: null,
      dislikes: null,
      user: 'JoPorn',
      avatar: '',
      description: details.description,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJoPornTube(c: Context<{ Bindings: Env }>) {
  const { baseUrl } = resolveJoPornBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const query = (c.req.query('s') ?? c.req.query('q') ?? c.req.query('text') ?? '').trim();
  const category = (c.req.query('category') ?? '').trim();
  const list = c.req.query('list') ?? 'popular';
  const sort = c.req.query('sort') ?? '1';
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let targetUrl: string;
  if (query) {
    const qs = new URLSearchParams({ text: query });
    if (page > 1) qs.set('page', String(page));
    targetUrl = `${baseUrl}/search/?${qs.toString()}`;
  } else {
    targetUrl = `${baseUrl}${buildJoPornListingPath({ list, sort, category, page })}`;
  }

  try {
    const res = await fetchJoPornHtml(targetUrl, baseUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const videos = parseJoPornVideos(html);
    return c.json(
      videos.map((v) => ({
        id: v.slug,
        postId: v.id,
        title: v.title,
        type: 'video',
        thumbnail: v.thumbnail,
        duration: v.duration,
        views: v.views,
      }))
    );
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach joporn', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createJoPornRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/search', handleJoPornSearch);
  router.get('/v1/videos', handleJoPornVideos);
  router.get('/v1/categories', handleJoPornCategories);
  router.get('/v1/models', handleJoPornModels);
  router.get('/v1/model', handleJoPornModelDetail);
  router.get('/v1/video', handleJoPornVideo);
  router.get('/v1/tube', handleJoPornTube);
  router.get('/v1/tube-detail', handleJoPornTubeDetail);
  return router;
}
