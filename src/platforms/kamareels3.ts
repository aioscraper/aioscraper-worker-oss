import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const KR_BASE = 'https://kamareels3.com';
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

async function fetchKR(targetUrl: string, init?: RequestInit): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${KR_BASE}/`,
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

interface KRVideoCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  duration: string | null;
  isHD: boolean;
}

function parseKRCards(html: string): KRVideoCard[] {
  const items: KRVideoCard[] = [];
  const seen = new Set<string>();
  const parts = html.split('<a href="https://kamareels3.com/video/');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const linkMatch = chunk.match(/^(\d+)\/([^"/?#]+)\/?"/);
    if (!linkMatch) continue;
    const id = linkMatch[1];
    const slug = linkMatch[2];
    if (seen.has(id)) continue;
    seen.add(id);

    const titleMatch =
      chunk.match(/title="([^"]+)"/i) ||
      chunk.match(/alt="([^"]+)"/i);
    const imgMatch = chunk.match(/<img[^>]+(?:data-src|src)="(https?:\/\/[^"]+)"/i);
    const timeMatch = chunk.match(/<div class="time">([^<]+)<\/div>/i);

    items.push({
      id,
      slug,
      title: decodeHtmlEntities(titleMatch?.[1] || slug).trim(),
      url: `${KR_BASE}/video/${id}/${slug}/`,
      thumbnail: imgMatch?.[1] || '',
      duration: timeMatch?.[1]?.trim() || null,
      isHD: chunk.includes('>HD<'),
    });
  }

  return items;
}

function parseKRComments(html: string) {
  const comments: Array<{ id: string; author: string; text: string; date: string | null }> = [];
  const parts = html.split('class="comment-item"');
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1200);
    const idMatch = chunk.match(/data-comment-id="(\d+)"/i) || chunk.match(/id="comment-(\d+)"/i);
    const authorMatch = chunk.match(/class="[^"]*(?:author|username|name)[^"]*"[^>]*>([^<]+)</i);
    const textMatch = chunk.match(/class="[^"]*(?:comment-text|text|message)[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const dateMatch = chunk.match(/class="[^"]*(?:date|time|added)[^"]*"[^>]*>([^<]+)</i);
    const text = decodeHtmlEntities((textMatch?.[1] || '').replace(/<[^>]+>/g, '')).trim();
    if (!text) continue;
    comments.push({
      id: idMatch?.[1] || String(i),
      author: decodeHtmlEntities(authorMatch?.[1] || 'Anonymous').trim(),
      text,
      date: dateMatch?.[1]?.trim() || null,
    });
  }
  return comments;
}

function extractKRVideoId(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/\/video\/(\d+)/i);
  if (m) return m[1];
  const m2 = trimmed.match(/^(\d+)/);
  if (m2) return m2[1];
  return trimmed;
}

async function fetchKRVideoDetails(rawId: string) {
  const trimmed = rawId.trim();
  let targetUrl: string;
  if (/^https?:\/\//i.test(trimmed)) {
    targetUrl = trimmed;
  } else if (/^\d+$/.test(trimmed)) {
    targetUrl = `${KR_BASE}/video/${trimmed}/reel/`;
  } else if (trimmed.includes('/')) {
    targetUrl = `${KR_BASE}/video/${trimmed.replace(/^\/+|\/+$/g, '')}/`;
  } else {
    targetUrl = `${KR_BASE}/video/${trimmed}/reel/`;
  }

  const res = await fetchKR(targetUrl);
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
  const id = extractKRVideoId(targetUrl);

  const thumbIds = thumbnail.match(/\/videos_screenshots\/(\d+)\/(\d+)\//i);
  let cdnUrl = '';
  if (thumbIds) {
    cdnUrl = `https://cdn.kamareels3.com/${thumbIds[1]}/${thumbIds[2]}/${thumbIds[2]}.mp4`;
  } else if (/^\d+$/.test(id)) {
    const bucket = String(Math.floor(Number(id) / 1000) * 1000);
    cdnUrl = `https://cdn.kamareels3.com/${bucket}/${id}/${id}.mp4`;
  }

  const sources: Array<{ quality: string; url: string; type: string }> = [];
  if (cdnUrl) {
    sources.push({ quality: 'hd', url: cdnUrl, type: 'mp4' });
  } else {
    const seen = new Set<string>();
    for (const m of html.matchAll(/https:\/\/kamareels3\.com\/get_file\/[^"'\s]+\.mp4(?:\?[^"'\s]*)?/gi)) {
      const u = m[0];
      if (!seen.has(u)) {
        seen.add(u);
        sources.push({ quality: 'hd', url: u, type: 'mp4' });
      }
    }
  }

  return {
    ok: true as const,
    id,
    title,
    description,
    url: sources[0]?.url || '',
    pageUrl: targetUrl,
    thumbnail,
    sources,
    comments: parseKRComments(html),
    related: parseKRCards(html).filter((v) => v.id !== id).slice(0, 12),
  };
}

export async function handleKRSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const targetUrl =
    page > 1
      ? `${KR_BASE}/search/${encodeURIComponent(q)}/${page}/`
      : `${KR_BASE}/search/${encodeURIComponent(q)}/`;

  try {
    const res = await fetchKR(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    const videos = parseKRCards(await res.text());
    return c.json({ ok: true, platform: 'kamareels3', query: q, page, count: videos.length, videos });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach kamareels3.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRBrowse(c: Context<{ Bindings: Env }>) {
  const section = (c.req.query('section') ?? 'latest-updates').trim().toLowerCase();
  const tag = (c.req.query('tag') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let basePath = '/latest-updates/';
  if (tag) basePath = `/tags/${encodeURIComponent(tag)}/`;
  else if (section === 'top-rated') basePath = '/top-rated/';
  else if (section === 'most-popular') basePath = '/most-popular/';

  const targetUrl = page > 1 ? `${KR_BASE}${basePath}${page}/` : `${KR_BASE}${basePath}`;
  try {
    const res = await fetchKR(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    const videos = parseKRCards(await res.text());
    return c.json({ ok: true, platform: 'kamareels3', section: tag ? `tag:${tag}` : section, page, count: videos.length, videos });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach kamareels3.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  try {
    const details = await fetchKRVideoDetails(rawId);
    if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
    const { ok: _ok, ...rest } = details;
    return c.json({ ok: true, platform: 'kamareels3', ...rest });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach kamareels3 video page', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRLike(c: Context<{ Bindings: Env }>) {
  const body = c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, any>) : {};
  const rawId = String(body.id ?? body.video_id ?? c.req.query('id') ?? c.req.query('video_id') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required parameter: id (or video_id)' }, 400);
  const id = extractKRVideoId(rawId);
  const action = String(body.action ?? c.req.query('action') ?? 'like').trim().toLowerCase();
  const vote = action === 'dislike' || body.vote === 0 || c.req.query('vote') === '0' ? '0' : '5';

  const qs = new URLSearchParams({
    mode: 'async',
    format: 'json',
    action: 'rate',
    video_id: id,
    album_id: '',
    playlist_id: '',
    model_id: '',
    cs_id: '',
    post_id: '',
    dvd_id: '',
    vote,
  });
  const targetUrl = `${KR_BASE}/video/${encodeURIComponent(id)}/reel/?${qs.toString()}`;
  try {
    const res = await fetchKR(targetUrl);
    const text = await res.text();
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {
      // ignore
    }
    return c.json({ ok: res.ok, platform: 'kamareels3', id, vote: Number(vote), result: data });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to submit rating', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRComments(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('video_id') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id' }, 400);
  const id = extractKRVideoId(rawId);
  const page = (c.req.query('page') ?? '1').trim();
  const qs = new URLSearchParams({
    mode: 'async',
    function: 'get_block',
    block_id: 'video_comments_video_comments',
    from_comments: page,
  });
  const targetUrl = `${KR_BASE}/video/${encodeURIComponent(id)}/reel/?${qs.toString()}`;
  try {
    const res = await fetchKR(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    const comments = parseKRComments(await res.text());
    return c.json({ ok: true, platform: 'kamareels3', id, page: Number(page) || 1, count: comments.length, comments });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to fetch comments', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRAddComment(c: Context<{ Bindings: Env }>) {
  const body = c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, any>) : {};
  const rawId = String(body.id ?? body.video_id ?? c.req.query('id') ?? c.req.query('video_id') ?? '').trim();
  const comment = String(body.comment ?? body.text ?? c.req.query('comment') ?? c.req.query('text') ?? '').trim();
  if (!rawId || !comment) {
    return c.json({ ok: false, error: 'Missing required parameters: id and comment (or text)' }, 400);
  }
  const id = extractKRVideoId(rawId);

  const form = new FormData();
  form.append('action', 'add_comment');
  form.append('video_id', id);
  form.append('comment', comment);
  form.append('mode', 'async');
  form.append('format', 'json');

  const targetUrl = `${KR_BASE}/video/${encodeURIComponent(id)}/reel/`;
  try {
    const res = await fetchKR(targetUrl, {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Origin: KR_BASE },
      body: form,
    });
    const text = await res.text();
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {
      // ignore
    }
    return c.json({ ok: res.ok, platform: 'kamareels3', id, result: data });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to post comment', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRTube(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  const section = (c.req.query('section') ?? 'latest-updates').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const targetUrl = q
    ? page > 1
      ? `${KR_BASE}/search/${encodeURIComponent(q)}/${page}/`
      : `${KR_BASE}/search/${encodeURIComponent(q)}/`
    : `${KR_BASE}/${section === 'top-rated' ? 'top-rated' : section === 'most-popular' ? 'most-popular' : 'latest-updates'}/${page > 1 ? `${page}/` : ''}`;

  try {
    const res = await fetchKR(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    const videos = parseKRCards(await res.text());
    return c.json(
      videos.map((v) => ({
        id: `${v.id}/${v.slug}`,
        postId: v.id,
        title: v.title,
        type: 'shortz',
        thumbnail: v.thumbnail,
        duration: v.duration,
      }))
    );
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach kamareels3.com', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export async function handleKRTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
  try {
    const details = await fetchKRVideoDetails(rawId);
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
      user: 'KamaReels3',
      avatar: '',
      description: details.description,
    });
  } catch (err) {
    return c.json({ ok: false, error: 'Failed to reach kamareels3 video page', details: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export function createKamaReels3Routes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/search', handleKRSearch);
  r.get('/v1/browse', handleKRBrowse);
  r.get('/v1/video', handleKRVideo);
  r.get('/v1/like', handleKRLike);
  r.post('/v1/like', handleKRLike);
  r.get('/v1/comments', handleKRComments);
  r.post('/v1/comment', handleKRAddComment);
  r.get('/v1/tube', handleKRTube);
  r.get('/v1/tube-detail', handleKRTubeDetail);
  return r;
}
