import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const CP_BASE = 'https://cartoonporn.pro';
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

async function fetchCPHtml(targetUrl: string, lang?: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': lang ? `${lang},en-US;q=0.9,en;q=0.8` : 'en-US,en;q=0.9',
    Referer: `${CP_BASE}/`,
    'X-Requested-With': 'XMLHttpRequest',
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

interface CPVideoCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  previewUrl: string | null;
  duration: string | null;
  views: string | null;
  rating: string | null;
  isHD: boolean;
}

function parseCPVideoCards(html: string): CPVideoCard[] {
  const items: CPVideoCard[] = [];
  const seen = new Set<string>();
  const parts = html.split('<a href="https://cartoonporn.pro/vids/');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 2000);
    const linkMatch = chunk.match(/^(\d+)\/([^"/?#]+)\/?"/);
    if (!linkMatch) continue;

    const id = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(id)) continue;
    seen.add(id);

    const url = `${CP_BASE}/vids/${id}/${slug}/`;
    const titleMatch =
      chunk.match(/<strong class="title"[^>]*>([\s\S]*?)<\/strong>/i) ||
      chunk.match(/title="([^"]+)"/i) ||
      chunk.match(/alt="([^"]+)"/i);
    const title = decodeHtmlEntities((titleMatch?.[1] || slug).replace(/<[^>]+>/g, '')).trim();

    const imgMatch = chunk.match(/<img[^>]+(?:data-original|src)="(https?:\/\/[^"]+)"/i);
    const previewMatch = chunk.match(/data-preview="([^"]+)"/i);
    const durMatch = chunk.match(/<div class="duration"[^>]*>([^<]+)<\/div>/i);
    const viewsMatch = chunk.match(/<div class="views"[^>]*>([^<]+)<\/div>/i);
    const ratingMatch = chunk.match(/<div class="rating[^"]*"[^>]*>[\s\S]*?(\d+%)/i);

    items.push({
      id,
      slug,
      title,
      url,
      thumbnail: imgMatch?.[1] || '',
      previewUrl: previewMatch?.[1] || null,
      duration: durMatch?.[1]?.trim() || null,
      views: viewsMatch?.[1]?.trim() || null,
      rating: ratingMatch?.[1]?.trim() || null,
      isHD: chunk.includes('is-hd') || chunk.includes('>HD<'),
    });
  }

  return items;
}

interface CPEntityCard {
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  videosCount: string | null;
}

function parseCPEntityCards(html: string, segment: string): CPEntityCard[] {
  const items: CPEntityCard[] = [];
  const seen = new Set<string>();
  const re = new RegExp(`href="https:\\/\\/cartoonporn\\.pro\\/${segment}\\/([^"/?#]+)\\/?"`, 'gi');
  const parts = html.split(re);

  for (let i = 1; i < parts.length; i += 2) {
    const slug = parts[i];
    const chunk = (parts[i + 1] || '').slice(0, 1200);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const url = `${CP_BASE}/${segment}/${slug}/`;
    const titleMatch =
      chunk.match(/<strong class="title"[^>]*>([\s\S]*?)<\/strong>/i) ||
      chunk.match(/title="([^"]+)"/i) ||
      chunk.match(/alt="([^"]+)"/i);
    const imgMatch = chunk.match(/<img[^>]+(?:data-original|src)="(https?:\/\/[^"]+)"/i);
    const videosMatch = chunk.match(/<div class="videos"[^>]*>([^<]+)<\/div>/i);

    items.push({
      slug,
      title: decodeHtmlEntities((titleMatch?.[1] || slug).replace(/<[^>]+>/g, '')).trim(),
      url,
      thumbnail: imgMatch?.[1] || '',
      videosCount: videosMatch?.[1]?.trim() || null,
    });
  }

  return items;
}

function parseCPPicsCards(html: string) {
  const items: Array<{ id: string; slug: string; title: string; url: string; thumbnail: string }> = [];
  const seen = new Set<string>();
  const parts = html.split('<a href="https://cartoonporn.pro/pics/');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1400);
    const m = chunk.match(/^(\d+)\/([^"/?#]+)\/?"/);
    if (!m) continue;
    const id = m[1];
    const slug = m[2];
    if (seen.has(id)) continue;
    seen.add(id);

    const titleMatch =
      chunk.match(/<strong class="title"[^>]*>([\s\S]*?)<\/strong>/i) ||
      chunk.match(/title="([^"]+)"/i);
    const imgMatch = chunk.match(/<img[^>]+(?:data-original|src)="(https?:\/\/[^"]+)"/i);

    items.push({
      id,
      slug,
      title: decodeHtmlEntities((titleMatch?.[1] || slug).replace(/<[^>]+>/g, '')).trim(),
      url: `${CP_BASE}/pics/${id}/${slug}/`,
      thumbnail: imgMatch?.[1] || '',
    });
  }

  return items;
}

export async function handleCPSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  }
  const sortBy = (c.req.query('sort_by') ?? c.req.query('sort') ?? 'post_date').trim();
  const categoryIds = (c.req.query('category_ids') ?? '').trim();
  const page = (c.req.query('page') ?? c.req.query('from_videos') ?? '1').trim();
  const lang = (c.req.query('lang') ?? '').trim();

  const qs = new URLSearchParams({
    mode: 'async',
    function: 'get_block',
    block_id: 'list_videos_videos_list_search_result',
    q,
    category_ids: categoryIds,
    sort_by: sortBy,
    _: String(Date.now()),
  });
  if (Number(page) > 1) qs.set('from_videos', page);
  if (lang) qs.set('lang', lang);

  const targetUrl = `${CP_BASE}/search/${encodeURIComponent(q)}/?${qs.toString()}`;
  try {
    const res = await fetchCPHtml(targetUrl, lang);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const videos = parseCPVideoCards(await res.text());
    return c.json({
      ok: true,
      platform: 'cartoonporn',
      query: q,
      sortBy,
      page: Number(page) || 1,
      count: videos.length,
      videos,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach cartoonporn.pro', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleCPVideos(c: Context<{ Bindings: Env }>) {
  const section = (c.req.query('section') ?? 'most-popular').trim().toLowerCase();
  const slug = (c.req.query('slug') ?? '').trim();
  const sortBy = (c.req.query('sort_by') ?? c.req.query('sort') ?? '').trim();
  const page = (c.req.query('page') ?? c.req.query('from') ?? '1').trim();
  const lang = (c.req.query('lang') ?? '').trim();

  let basePath = '/most-popular/';
  if (section === 'top-rated') basePath = '/top-rated/';
  else if (section === 'latest' || section === 'latest-updates') basePath = '/latest-updates/';
  else if (section === 'category' && slug) basePath = `/categories/${encodeURIComponent(slug)}/`;
  else if (section === 'artist' && slug) basePath = `/artists/${encodeURIComponent(slug)}/`;
  else if (section === 'character' && slug) basePath = `/characters/${encodeURIComponent(slug)}/`;
  else if ((section === 'channel' || section === 'toons-games') && slug) basePath = `/toons-games/${encodeURIComponent(slug)}/`;

  const qs = new URLSearchParams({
    mode: 'async',
    function: 'get_block',
    block_id: 'list_videos_common_videos_list',
    _: String(Date.now()),
  });
  if (sortBy) qs.set('sort_by', sortBy);
  if (Number(page) > 1) qs.set('from', page);
  if (lang) qs.set('lang', lang);

  const targetUrl = `${CP_BASE}${basePath}?${qs.toString()}`;
  try {
    const res = await fetchCPHtml(targetUrl, lang);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    }
    const videos = parseCPVideoCards(await res.text());
    return c.json({
      ok: true,
      platform: 'cartoonporn',
      section,
      slug: slug || null,
      sortBy: sortBy || null,
      page: Number(page) || 1,
      count: videos.length,
      videos,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach cartoonporn.pro', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function handleCPDirectory(
  c: Context<{ Bindings: Env }>,
  path: string,
  blockId: string,
  segment: string,
  defaultSort: string
) {
  const sortBy = (c.req.query('sort_by') ?? c.req.query('sort') ?? defaultSort).trim();
  const page = (c.req.query('page') ?? c.req.query('from') ?? '1').trim();
  const lang = (c.req.query('lang') ?? '').trim();

  const qs = new URLSearchParams({
    mode: 'async',
    function: 'get_block',
    block_id: blockId,
    sort_by: sortBy,
    _: String(Date.now()),
  });
  if (Number(page) > 1) qs.set('from', page);
  if (lang) qs.set('lang', lang);

  const targetUrl = `${CP_BASE}/${path}/?${qs.toString()}`;
  try {
    const res = await fetchCPHtml(targetUrl, lang);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const items = segment === 'pics' ? parseCPPicsCards(html) : parseCPEntityCards(html, segment);
    return c.json({
      ok: true,
      platform: 'cartoonporn',
      section: path,
      sortBy,
      page: Number(page) || 1,
      count: items.length,
      items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach cartoonporn.pro', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function fetchCPVideoDetails(rawId: string, lang?: string) {
  let targetUrl = rawId.trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    const clean = targetUrl.replace(/^\/+/, '');
    if (/^\d+$/.test(clean)) {
      targetUrl = `${CP_BASE}/vids/${clean}/video/`;
    } else if (clean.startsWith('vids/')) {
      targetUrl = `${CP_BASE}/${clean}`;
    } else {
      targetUrl = `${CP_BASE}/vids/${clean}`;
    }
  }

  const res = await fetchCPHtml(targetUrl, lang);
  if (!res.ok) {
    return { ok: false as const, status: res.status === 404 ? 404 : 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();

  const sources: Array<{ quality: string; url: string; type: string }> = [];
  const seen = new Set<string>();
  const addSource = (quality: string, url: string) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    sources.push({ quality, url, type: 'mp4' });
  };

  for (const m of html.matchAll(/https:\/\/cartoonporn\.pro\/get_file\/\d+\/[^"'\s]+\.mp4[^"'\s]*/gi)) {
    const u = m[0];
    if (u.includes('_preview.mp4')) continue;
    const qMatch = u.match(/_(\d{3,4}p)\.mp4/i);
    addSource(qMatch ? qMatch[1] : 'sd', u);
  }

  const title = decodeHtmlEntities(
    (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1] ||
      ''
    ).replace(/<[^>]+>/g, '')
  ).trim();
  const thumbnail = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] || '';
  const description = decodeHtmlEntities(
    html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1] || ''
  ).trim();
  const idMatch = targetUrl.match(/\/vids\/(\d+)/);
  const id = idMatch?.[1] || rawId;

  return {
    ok: true as const,
    id,
    title,
    description,
    url: sources[0]?.url || '',
    pageUrl: targetUrl,
    thumbnail,
    sources,
    related: parseCPVideoCards(html).filter((v) => v.id !== id).slice(0, 12),
  };
}

export async function handleCPVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  }
  const lang = (c.req.query('lang') ?? '').trim();

  try {
    const details = await fetchCPVideoDetails(rawId, lang);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    const { ok: _ok, ...rest } = details;
    return c.json({ ok: true, platform: 'cartoonporn', ...rest });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach cartoonporn video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleCPTube(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  const lang = (c.req.query('lang') ?? '').trim();

  if (q) {
    const sortBy = (c.req.query('sort_by') ?? c.req.query('sort') ?? 'post_date').trim();
    const page = (c.req.query('page') ?? c.req.query('from_videos') ?? '1').trim();
    const qs = new URLSearchParams({
      mode: 'async',
      function: 'get_block',
      block_id: 'list_videos_videos_list_search_result',
      q,
      sort_by: sortBy,
      _: String(Date.now()),
    });
    if (Number(page) > 1) qs.set('from_videos', page);
    const targetUrl = `${CP_BASE}/search/${encodeURIComponent(q)}/?${qs.toString()}`;
    const res = await fetchCPHtml(targetUrl, lang);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    const videos = parseCPVideoCards(await res.text());
    return c.json(videos.map((v) => ({ id: `${v.id}/${v.slug}/`, postId: v.id, title: v.title, type: 'video', thumbnail: v.thumbnail, duration: v.duration, views: v.views })));
  }

  const section = (c.req.query('section') ?? 'most-popular').trim().toLowerCase();
  const page = (c.req.query('page') ?? '1').trim();
  const basePath = section === 'top-rated' ? '/top-rated/' : section === 'latest' ? '/latest-updates/' : '/most-popular/';
  const qs = new URLSearchParams({
    mode: 'async',
    function: 'get_block',
    block_id: 'list_videos_common_videos_list',
    _: String(Date.now()),
  });
  if (Number(page) > 1) qs.set('from', page);
  const targetUrl = `${CP_BASE}${basePath}?${qs.toString()}`;
  const res = await fetchCPHtml(targetUrl, lang);
  if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
  const videos = parseCPVideoCards(await res.text());
  return c.json(videos.map((v) => ({ id: `${v.id}/${v.slug}/`, postId: v.id, title: v.title, type: 'video', thumbnail: v.thumbnail, duration: v.duration, views: v.views })));
}

export async function handleCPTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  }
  const lang = (c.req.query('lang') ?? '').trim();
  try {
    const details = await fetchCPVideoDetails(rawId, lang);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    return c.json({
      id: details.id,
      title: details.title,
      url: details.url,
      sources: details.sources,
      thumbnail: details.thumbnail,
      views: null,
      likes: null,
      dislikes: null,
      user: 'CartoonPorn',
      avatar: '',
      description: details.description,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach cartoonporn video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createCartoonPornRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/search', handleCPSearch);
  r.get('/v1/videos', handleCPVideos);
  r.get('/v1/categories', (c) => handleCPDirectory(c, 'categories', 'list_categories_categories_list', 'categories', 'total_videos'));
  r.get('/v1/pics', (c) => handleCPDirectory(c, 'pics', 'list_albums_common_albums_list', 'pics', 'most_favourited'));
  r.get('/v1/artists', (c) => handleCPDirectory(c, 'artists', 'list_content_sources_sponsors_list', 'artists', 'title'));
  r.get('/v1/characters', (c) => handleCPDirectory(c, 'characters', 'list_models_models_list', 'characters', 'avg_videos_popularity'));
  r.get('/v1/toons-games', (c) => handleCPDirectory(c, 'toons-games', 'list_dvds_channels_list', 'toons-games', 'avg_videos_rating'));
  r.get('/v1/video', handleCPVideo);
  r.get('/v1/tube', handleCPTube);
  r.get('/v1/tube-detail', handleCPTubeDetail);
  return r;
}
