import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const DT_BASE = 'https://www.desitales2.com';
const DT_VIDEOS_BASE = 'https://www.desitales2.com/videos';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#8217;|&#8216;/g, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

async function fetchDT(targetUrl: string, init?: RequestInit): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${DT_BASE}/`,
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
      const res = await fetch(url, { ...init, method, headers, signal: AbortSignal.timeout(8500) });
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

export interface DTStoryCard {
  id: string;
  slug: string;
  url: string;
  title: string;
  author: string;
  date: string;
  views: string;
  categories: string[];
  tags: string[];
  excerpt: string;
}

function parseDTStoryCards(html: string): DTStoryCard[] {
  const results: DTStoryCard[] = [];
  const seen = new Set<string>();
  const matches = html.matchAll(/<article\b[^>]*id="post-(\d+)"[^>]*class="([^"]*)"[\s\S]*?<\/article>/gi);

  for (const m of matches) {
    const id = m[1];
    const classAttr = m[2] || '';
    const block = m[0];

    const linkMatch = block.match(/<h2[^>]*class="entry-title"[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = linkMatch[1].trim();
    if (seen.has(url)) continue;
    seen.add(url);

    const title = stripTags(linkMatch[2]);
    const slug = url.replace(/^https?:\/\/[^/]+\//i, '').replace(/\/+$/, '');
    const author = stripTags(block.match(/<span[^>]*class="author-name"[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const date = stripTags(block.match(/<time[^>]*class="entry-date[^"]*"[^>]*>([\s\S]*?)<\/time>/i)?.[1] || '');
    const views = stripTags(block.match(/<span[^>]*class=['"]post-views-eye['"][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const excerpt = stripTags(block.match(/<div[^>]*class="entry-summary"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');

    const categories: string[] = [];
    const tags: string[] = [];
    for (const cls of classAttr.split(/\s+/)) {
      if (cls.startsWith('category-')) categories.push(cls.slice('category-'.length));
      else if (cls.startsWith('tag-')) tags.push(cls.slice('tag-'.length));
    }

    results.push({ id, slug, url, title, author, date, views, categories, tags, excerpt });
  }

  return results;
}

export interface DTVideoCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  duration: string;
  rating: string;
  views: string;
  added: string;
}

function parseDTVideoCards(html: string): DTVideoCard[] {
  const results: DTVideoCard[] = [];
  const seen = new Set<string>();
  const matches = html.matchAll(/<div class="item\s*[^"]*">[\s\S]*?<a\s+href="(https:\/\/www\.desitales2\.com\/videos\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi);

  for (const m of matches) {
    const url = m[1].trim();
    const inner = m[2];
    if (seen.has(url)) continue;
    if (url.includes('/search/') || url.includes('/login/') || url.includes('/support_us')) continue;
    seen.add(url);

    const slug = url.replace(`${DT_VIDEOS_BASE}/`, '').replace(/\/+$/, '');
    const favId = inner.match(/data-fav-video-id="(\d+)"/i)?.[1] || '';
    const imgMatch =
      inner.match(/data-webp="([^"]+)"/i) ||
      inner.match(/data-original="([^"]+)"/i) ||
      inner.match(/src="([^"]+)"/i);
    const thumbnail = imgMatch?.[1] || '';
    const thumbId = thumbnail.match(/\/videos_screenshots\/\d+\/(\d+)\//i)?.[1] || '';
    const id = favId || thumbId || slug;

    const title = stripTags(inner.match(/<strong class="title">([\s\S]*?)<\/strong>/i)?.[1] || '');
    const duration = stripTags(inner.match(/<div class="duration">([\s\S]*?)<\/div>/i)?.[1] || '');
    const rating = stripTags(inner.match(/<div class="rating[^"]*">([\s\S]*?)<\/div>/i)?.[1] || '');
    const views = stripTags(inner.match(/<div class="views">([\s\S]*?)<\/div>/i)?.[1] || '');
    const added = stripTags(inner.match(/<div class="added">([\s\S]*?)<\/div>/i)?.[1] || '');

    results.push({ id, slug, title, url, thumbnail, duration, rating, views, added });
  }

  return results;
}

function parseDTComments(html: string) {
  const comments: Array<{ id: string; author: string; date: string; text: string }> = [];
  const blockMatch = html.match(/<div class="list-comments[^"]*">([\s\S]*?)<\/div>\s*(?:<\/div>|<div class="block-new-comment")/i);
  const scope = blockMatch ? blockMatch[1] : html;
  const itemMatches = scope.matchAll(/<div class="item"[^>]*data-comment-id="(\d+)"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi);
  for (const m of itemMatches) {
    const id = m[1];
    const body = m[2];
    const author = stripTags(body.match(/<div class="comment-author">([\s\S]*?)<\/div>/i)?.[1] || 'Anonymous');
    const date = stripTags(body.match(/<div class="comment-date">([\s\S]*?)<\/div>/i)?.[1] || '');
    const text = stripTags(body.match(/<div class="comment-text">([\s\S]*?)<\/div>/i)?.[1] || '');
    if (text) comments.push({ id, author, date, text });
  }
  return comments;
}

function parseDurationSeconds(dur: string): number {
  const parts = dur.split(':').map((n) => Number.parseInt(n, 10)).filter((n) => Number.isFinite(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function resolveVideoUrl(rawId: string): string {
  const trimmed = rawId.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.replace(/^\/+|\/+$/g, '').replace(/^videos\//i, '');
  return `${DT_VIDEOS_BASE}/${clean}/`;
}

async function fetchDTVideoDetails(rawId: string) {
  const targetUrl = resolveVideoUrl(rawId);
  const res = await fetchDT(targetUrl);
  if (!res.ok) {
    return { ok: false as const, status: res.status === 404 ? 404 : 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();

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

  const thumbIds = thumbnail.match(/\/videos_screenshots\/(\d+)\/(\d+)\//i);
  const favId = html.match(/data-fav-video-id="(\d+)"/i)?.[1] || '';
  const id = thumbIds?.[2] || favId || '';
  const slug = targetUrl.replace(`${DT_VIDEOS_BASE}/`, '').replace(/\/+$/, '');

  let cdnUrl = '';
  if (thumbIds) {
    cdnUrl = `https://cdn.desitales2.com/${thumbIds[1]}/${thumbIds[2]}/${thumbIds[2]}.mp4`;
  } else if (/^\d+$/.test(id)) {
    const bucket = String(Math.floor(Number(id) / 1000) * 1000);
    cdnUrl = `https://cdn.desitales2.com/${bucket}/${id}/${id}.mp4`;
  }

  const sources: Array<{ quality: string; url: string; type: string }> = [];
  if (cdnUrl) {
    sources.push({ quality: 'hd', url: cdnUrl, type: 'mp4' });
  } else {
    const seen = new Set<string>();
    for (const m of html.matchAll(/https:\/\/www\.desitales2\.com\/videos\/get_file\/[^"'\s]+\.mp4(?:\?[^"'\s]*)?/gi)) {
      const u = m[0];
      if (!seen.has(u)) {
        seen.add(u);
        sources.push({ quality: 'hd', url: u, type: 'mp4' });
      }
    }
  }

  return {
    ok: true as const,
    id: id || slug,
    slug,
    title,
    description,
    url: sources[0]?.url || '',
    pageUrl: targetUrl,
    thumbnail,
    sources,
    comments: parseDTComments(html),
    related: parseDTVideoCards(html).filter((v) => v.slug !== slug).slice(0, 12),
  };
}

// ---- Stories & Audio Handlers ----

export async function handleDTStoriesSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const targetUrl = page > 1 ? `${DT_BASE}/page/${page}/?s=${encodeURIComponent(q)}` : `${DT_BASE}/?s=${encodeURIComponent(q)}`;

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const stories = parseDTStoryCards(await res.text());
    return c.json({ ok: true, query: q, page, count: stories.length, stories });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTStoriesBrowse(c: Context<{ Bindings: Env }>) {
  const category = (c.req.query('category') ?? 'all').trim().replace(/^\/+|\/+$/g, '');
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let targetUrl = DT_BASE + '/';
  if (category && category !== 'all') {
    targetUrl = page > 1 ? `${DT_BASE}/category/${category}/page/${page}/` : `${DT_BASE}/category/${category}/`;
  } else if (page > 1) {
    targetUrl = `${DT_BASE}/page/${page}/`;
  }

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const stories = parseDTStoryCards(await res.text());
    return c.json({ ok: true, category: category || 'all', page, count: stories.length, stories });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTAudioStories(c: Context<{ Bindings: Env }>) {
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const targetUrl = page > 1 ? `${DT_BASE}/category/audio-sex-stories/page/${page}/` : `${DT_BASE}/category/audio-sex-stories/`;

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const stories = parseDTStoryCards(await res.text());
    return c.json({ ok: true, category: 'audio-sex-stories', page, count: stories.length, stories });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTStoryDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);

  const targetUrl = /^https?:\/\//i.test(rawId)
    ? rawId
    : `${DT_BASE}/${rawId.replace(/^\/+|\/+$/g, '')}/`;

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const html = await res.text();

    const title = stripTags(
      html.match(/<h1[^>]*class="entry-title"[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      ''
    );
    const author = stripTags(html.match(/<span[^>]*class="author-name"[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const date = stripTags(html.match(/<time[^>]*class="entry-date[^"]*"[^>]*>([\s\S]*?)<\/time>/i)?.[1] || '');
    const views = stripTags(html.match(/<span[^>]*class=['"]post-views-eye['"][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');

    const audioUrls: string[] = [];
    const seenAudio = new Set<string>();
    for (const m of html.matchAll(/https?:\/\/[^"'\s<>]+\.(?:mp3|m4a|ogg|wav)(?:\?[^"'\s<>]*)?/gi)) {
      const u = m[0];
      if (!seenAudio.has(u)) {
        seenAudio.add(u);
        audioUrls.push(u);
      }
    }

    const contentBlock = html.match(/<div class="entry-content"[^>]*>([\s\S]*?)<\/div><!-- \.entry-content -->/i)?.[1]
      || html.match(/<div class="entry-content"[^>]*>([\s\S]*?)<footer/i)?.[1]
      || '';
    const paragraphs: string[] = [];
    for (const pm of contentBlock.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
      const pText = stripTags(pm[1]);
      if (pText) paragraphs.push(pText);
    }

    const slug = targetUrl.replace(`${DT_BASE}/`, '').replace(/\/+$/, '');
    return c.json({
      ok: true,
      id: slug,
      url: targetUrl,
      title,
      author,
      date,
      views,
      hasAudio: audioUrls.length > 0,
      audioUrl: audioUrls[0] || null,
      audioUrls,
      paragraphs,
      content: paragraphs.join('\n\n'),
    });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

// ---- Videos & Tube Handlers ----

export async function handleDTVideosSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const slug = encodeURIComponent(q).replace(/%20/g, '-');
  const targetUrl = page > 1
    ? `${DT_VIDEOS_BASE}/search/${slug}/?from_videos=${page}`
    : `${DT_VIDEOS_BASE}/search/${slug}/`;

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const videos = parseDTVideoCards(await res.text());
    return c.json({ ok: true, query: q, page, count: videos.length, videos });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com/videos', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTVideosBrowse(c: Context<{ Bindings: Env }>) {
  const sort = (c.req.query('sort') ?? 'latest-updates').trim();
  const tag = (c.req.query('tag') ?? '').trim();
  const category = (c.req.query('category') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let base = `${DT_VIDEOS_BASE}/latest-updates/`;
  if (tag) base = `${DT_VIDEOS_BASE}/tags/${encodeURIComponent(tag)}/`;
  else if (category) base = `${DT_VIDEOS_BASE}/categories/${encodeURIComponent(category)}/`;
  else if (sort === 'top-rated') base = `${DT_VIDEOS_BASE}/top-rated/`;
  else if (sort === 'most-popular') base = `${DT_VIDEOS_BASE}/most-popular/`;

  const targetUrl = page > 1 ? `${base}${page}/` : base;

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const videos = parseDTVideoCards(await res.text());
    return c.json({ ok: true, sort, tag: tag || null, category: category || null, page, count: videos.length, videos });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com/videos', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  try {
    const details = await fetchDTVideoDetails(rawId);
    if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
    return c.json(details);
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2 video page', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTLike(c: Context<{ Bindings: Env }>) {
  let id = (c.req.query('id') ?? '').trim();
  let action = (c.req.query('action') ?? c.req.query('type') ?? 'like').trim().toLowerCase();
  if ((!id || c.req.method === 'POST') && c.req.method === 'POST') {
    const body = await c.req.json<{ id?: string; action?: string }>().catch(() => ({} as { id?: string; action?: string }));
    id = id || String(body.id || '').trim();
    action = String(body.action || action).trim().toLowerCase();
  }
  if (!id) return c.json({ ok: false, error: 'Missing required parameter: id' }, 400);

  const vote = action === 'dislike' ? '0' : '5';
  const numId = id.match(/\d+/)?.[0] || id;
  const targetUrl = `${DT_VIDEOS_BASE}/?mode=async&format=json&action=rate&video_id=${encodeURIComponent(numId)}&album_id=&playlist_id=&model_id=&cs_id=&post_id=&dvd_id=&vote=${vote}`;

  try {
    const res = await fetchDT(targetUrl);
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* keep raw */ }
    return c.json({ ok: res.ok, id: numId, action: vote === '0' ? 'dislike' : 'like', vote: Number(vote), upstream: parsed });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to submit rating', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTComments(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id' }, 400);
  try {
    const targetUrl = resolveVideoUrl(rawId);
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const comments = parseDTComments(await res.text());
    return c.json({ ok: true, id: rawId, count: comments.length, comments });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to fetch comments', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTAddComment(c: Context<{ Bindings: Env }>) {
  const body = await c.req.json<{ id?: string; comment?: string; text?: string }>().catch(() => ({} as { id?: string; comment?: string; text?: string }));
  const id = String(body.id || c.req.query('id') || '').trim();
  const comment = String(body.comment || body.text || c.req.query('comment') || '').trim();
  if (!id || !comment) return c.json({ ok: false, error: 'Missing required parameters: id and comment' }, 400);

  const numId = id.match(/\d+/)?.[0] || id;
  const form = new URLSearchParams({
    action: 'add_comment',
    format: 'json',
    mode: 'async',
    video_id: numId,
    comment,
  });

  try {
    const res = await fetchDT(`${DT_VIDEOS_BASE}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* keep raw */ }
    return c.json({ ok: res.ok, id: numId, upstream: parsed });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to post comment', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTTube(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  const sort = (c.req.query('sort') ?? 'latest-updates').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let targetUrl = `${DT_VIDEOS_BASE}/latest-updates/`;
  if (q) {
    const slug = encodeURIComponent(q).replace(/%20/g, '-');
    targetUrl = page > 1 ? `${DT_VIDEOS_BASE}/search/${slug}/?from_videos=${page}` : `${DT_VIDEOS_BASE}/search/${slug}/`;
  } else {
    const base = sort === 'top-rated' ? `${DT_VIDEOS_BASE}/top-rated/` : sort === 'most-popular' ? `${DT_VIDEOS_BASE}/most-popular/` : `${DT_VIDEOS_BASE}/latest-updates/`;
    targetUrl = page > 1 ? `${base}${page}/` : base;
  }

  try {
    const res = await fetchDT(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const videos = parseDTVideoCards(await res.text());
    return c.json(
      videos.map((v) => {
        const secs = parseDurationSeconds(v.duration);
        return {
          id: v.slug,
          postId: v.id,
          title: v.title,
          type: secs > 0 && secs < 60 ? 'shortz' : 'video',
          thumbnail: v.thumbnail,
          duration: v.duration,
        };
      })
    );
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2.com/videos', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleDTTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  try {
    const details = await fetchDTVideoDetails(rawId);
    if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
    return c.json({
      id: details.id,
      title: details.title,
      url: details.url,
      sources: details.sources,
      thumbnail: details.thumbnail,
      video_need_proxy: true,
      views: null,
      likes: null,
      dislikes: null,
      user: 'DesiTales2',
      avatar: '',
      description: details.description,
    });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach desitales2 video page', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export function createDesiTales2Routes() {
  const r = new Hono<{ Bindings: Env }>();
  // Stories & Audio
  r.get('/v1/stories/search', handleDTStoriesSearch);
  r.get('/v1/stories/browse', handleDTStoriesBrowse);
  r.get('/v1/stories/audio', handleDTAudioStories);
  r.get('/v1/stories/story', handleDTStoryDetail);
  // Videos & Tube
  r.get('/v1/videos/search', handleDTVideosSearch);
  r.get('/v1/videos/browse', handleDTVideosBrowse);
  r.get('/v1/videos/video', handleDTVideo);
  r.get('/v1/videos/like', handleDTLike);
  r.post('/v1/videos/like', handleDTLike);
  r.get('/v1/videos/comments', handleDTComments);
  r.post('/v1/videos/comment', handleDTAddComment);
  r.get('/v1/tube', handleDTTube);
  r.get('/v1/tube-detail', handleDTTubeDetail);
  return r;
}
