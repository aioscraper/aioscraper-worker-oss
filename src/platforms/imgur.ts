import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const IMGUR_API = 'https://api.imgur.com';
const CLIENT_IDS = ['546c25a59c58ad7', 'd70305e7c3ac5c6'];

async function fetchImgurJson(pathAndQuery: string): Promise<{ ok: true; data: any } | { ok: false; status: number; error: string }> {
  let lastStatus = 502;
  let lastError = 'Failed to reach Imgur API';

  for (const cid of CLIENT_IDS) {
    try {
      const res = await fetch(`${IMGUR_API}${pathAndQuery}`, {
        method: 'GET',
        headers: {
          Authorization: `Client-ID ${cid}`,
          Accept: 'application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(8500),
      });
      const json = (await res.json().catch(() => null)) as any;
      if (res.ok && json) {
        return { ok: true, data: json };
      }
      if (res.status === 404) {
        return { ok: false, status: 404, error: `Imgur resource not found (HTTP 404)` };
      }
      lastStatus = res.status || 502;
      lastError = json?.data?.error || json?.errors?.[0]?.detail || `Imgur API returned HTTP ${res.status}`;
    } catch (err) {
      lastStatus = 502;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}

function mapMediaItem(m: any) {
  return {
    id: m?.id || '',
    title: m?.title || null,
    description: m?.description || null,
    type: m?.type || '',
    animated: Boolean(m?.animated),
    width: typeof m?.width === 'number' ? m.width : null,
    height: typeof m?.height === 'number' ? m.height : null,
    size: typeof m?.size === 'number' ? m.size : null,
    views: typeof m?.views === 'number' ? m.views : null,
    url: m?.link || m?.url || '',
    mp4: m?.mp4 || null,
    gifv: m?.gifv || null,
  };
}

function mapGalleryItem(item: any) {
  const images = Array.isArray(item?.images) ? item.images.map(mapMediaItem) : [];
  const coverUrl = item?.cover
    ? `https://i.imgur.com/${item.cover}.jpg`
    : images[0]?.url || item?.link || '';
  return {
    id: item?.id || '',
    title: item?.title || '',
    description: item?.description || null,
    url: item?.link || (item?.id ? `https://imgur.com/gallery/${item.id}` : ''),
    coverUrl,
    isAlbum: Boolean(item?.is_album),
    imagesCount: typeof item?.images_count === 'number' ? item.images_count : images.length,
    views: typeof item?.views === 'number' ? item.views : null,
    ups: typeof item?.ups === 'number' ? item.ups : null,
    downs: typeof item?.downs === 'number' ? item.downs : null,
    points: typeof item?.points === 'number' ? item.points : null,
    score: typeof item?.score === 'number' ? item.score : null,
    commentCount: typeof item?.comment_count === 'number' ? item.comment_count : null,
    favoriteCount: typeof item?.favorite_count === 'number' ? item.favorite_count : null,
    nsfw: Boolean(item?.nsfw),
    section: item?.section || null,
    topic: item?.topic || null,
    author: item?.account_url || null,
    datetime: typeof item?.datetime === 'number' ? item.datetime : null,
    tags: Array.isArray(item?.tags) ? item.tags.map((t: any) => t?.name || t).filter(Boolean) : [],
    media: images.length > 0 ? images : item?.link ? [mapMediaItem(item)] : [],
  };
}

function extractImgurId(raw: string): string {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^\/+|\/+$/g, '');
  try {
    const u = new URL(trimmed);
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    return last.split('.')[0];
  } catch {
    return trimmed;
  }
}

export async function handleImgurGallery(c: Context<{ Bindings: Env }>) {
  const section = (c.req.query('section') ?? 'hot').trim().toLowerCase();
  const sort = (c.req.query('sort') ?? 'viral').trim().toLowerCase();
  const windowParam = (c.req.query('window') ?? 'day').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const mature = c.req.query('mature') === 'true' || c.req.query('nsfw') === '1' ? 'true' : 'false';

  const validSections = new Set(['hot', 'top', 'user']);
  const validSorts = new Set(['viral', 'top', 'time', 'rising']);
  const validWindows = new Set(['day', 'week', 'month', 'year', 'all']);

  const sec = validSections.has(section) ? section : 'hot';
  const srt = validSorts.has(sort) ? sort : 'viral';
  const win = validWindows.has(windowParam) ? windowParam : 'day';

  const res = await fetchImgurJson(
    `/3/gallery/${sec}/${srt}/${win}/${page - 1}?showViral=true&mature=${mature}&album_previews=true`
  );
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const items = Array.isArray(res.data?.data) ? res.data.data.map(mapGalleryItem) : [];
  return c.json({ ok: true, section: sec, sort: srt, window: win, page, count: items.length, items });
}

export async function handleImgurSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('query') ?? '').trim();
  if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);

  const sort = (c.req.query('sort') ?? 'viral').trim().toLowerCase();
  const windowParam = (c.req.query('window') ?? 'all').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const validSorts = new Set(['time', 'viral', 'top']);
  const validWindows = new Set(['all', 'day', 'week', 'month', 'year']);
  const srt = validSorts.has(sort) ? sort : 'viral';
  const win = validWindows.has(windowParam) ? windowParam : 'all';

  const res = await fetchImgurJson(
    `/3/gallery/search/${srt}/${win}/${page - 1}?q=${encodeURIComponent(q)}`
  );
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const items = Array.isArray(res.data?.data) ? res.data.data.map(mapGalleryItem) : [];
  return c.json({ ok: true, query: q, sort: srt, window: win, page, count: items.length, items });
}

export async function handleImgurTags(c: Context<{ Bindings: Env }>) {
  const res = await fetchImgurJson('/3/tags');
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const rawTags = Array.isArray(res.data?.data?.tags) ? res.data.data.tags : [];
  const tags = rawTags.map((t: any) => ({
    name: t?.name || '',
    displayName: t?.display_name || t?.name || '',
    followers: typeof t?.followers === 'number' ? t.followers : null,
    totalItems: typeof t?.total_items === 'number' ? t.total_items : null,
    description: t?.description || '',
    isPromoted: Boolean(t?.is_promoted),
    accent: t?.accent || null,
  }));

  return c.json({
    ok: true,
    featured: res.data?.data?.featured || null,
    count: tags.length,
    tags,
  });
}

export async function handleImgurTag(c: Context<{ Bindings: Env }>) {
  const tag = (c.req.query('tag') ?? c.req.query('name') ?? '').trim();
  if (!tag) return c.json({ ok: false, error: 'Missing required query parameter: tag' }, 400);

  const sort = (c.req.query('sort') ?? 'viral').trim().toLowerCase();
  const windowParam = (c.req.query('window') ?? 'week').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const validSorts = new Set(['viral', 'top', 'time']);
  const validWindows = new Set(['day', 'week', 'month', 'year', 'all']);
  const srt = validSorts.has(sort) ? sort : 'viral';
  const win = validWindows.has(windowParam) ? windowParam : 'week';

  const res = await fetchImgurJson(
    `/3/gallery/t/${encodeURIComponent(tag)}/${srt}/${win}/${page - 1}`
  );
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const data = res.data?.data || {};
  const items = Array.isArray(data.items) ? data.items.map(mapGalleryItem) : [];
  return c.json({
    ok: true,
    tag: data.name || tag,
    displayName: data.display_name || tag,
    followers: typeof data.followers === 'number' ? data.followers : null,
    totalItems: typeof data.total_items === 'number' ? data.total_items : null,
    description: data.description || '',
    page,
    count: items.length,
    items,
  });
}

export async function handleImgurPost(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!raw) return c.json({ ok: false, error: 'Missing required query parameter: id (or url)' }, 400);

  const id = extractImgurId(raw);
  // Try gallery first, then album, then single image
  const galleryRes = await fetchImgurJson(`/3/gallery/${encodeURIComponent(id)}`);
  if (galleryRes.ok && galleryRes.data?.data) {
    return c.json({ ok: true, kind: 'gallery', post: mapGalleryItem(galleryRes.data.data) });
  }

  const albumRes = await fetchImgurJson(`/3/album/${encodeURIComponent(id)}`);
  if (albumRes.ok && albumRes.data?.data) {
    return c.json({ ok: true, kind: 'album', post: mapGalleryItem(albumRes.data.data) });
  }

  const imageRes = await fetchImgurJson(`/3/image/${encodeURIComponent(id)}`);
  if (imageRes.ok && imageRes.data?.data) {
    return c.json({ ok: true, kind: 'image', post: mapGalleryItem(imageRes.data.data) });
  }

  return c.json({ ok: false, error: galleryRes.ok ? 'Post not found' : galleryRes.error }, 404);
}

export async function handleImgurComments(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!raw) return c.json({ ok: false, error: 'Missing required query parameter: id' }, 400);
  const id = extractImgurId(raw);

  const sort = (c.req.query('sort') ?? 'best').trim().toLowerCase();
  const validSorts = new Set(['best', 'top', 'new']);
  const srt = validSorts.has(sort) ? sort : 'best';

  const res = await fetchImgurJson(`/3/gallery/${encodeURIComponent(id)}/comments/${srt}`);
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const mapComment = (cm: any): any => ({
    id: cm?.id ?? null,
    author: cm?.author || '',
    comment: cm?.comment || '',
    points: typeof cm?.points === 'number' ? cm.points : 0,
    ups: typeof cm?.ups === 'number' ? cm.ups : 0,
    downs: typeof cm?.downs === 'number' ? cm.downs : 0,
    datetime: typeof cm?.datetime === 'number' ? cm.datetime : null,
    children: Array.isArray(cm?.children) ? cm.children.map(mapComment) : [],
  });

  const comments = Array.isArray(res.data?.data) ? res.data.data.map(mapComment) : [];
  return c.json({ ok: true, id, sort: srt, count: comments.length, comments });
}

export async function handleImgurUser(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? c.req.query('u') ?? '').trim();
  if (!username) return c.json({ ok: false, error: 'Missing required query parameter: username' }, 400);

  const res = await fetchImgurJson(`/3/account/${encodeURIComponent(username)}`);
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const d = res.data?.data || {};
  return c.json({
    ok: true,
    id: d.id ?? null,
    username: d.url || username,
    bio: d.bio || '',
    reputation: typeof d.reputation === 'number' ? d.reputation : null,
    reputationName: d.reputation_name || null,
    created: typeof d.created === 'number' ? d.created : null,
    avatar: d.avatar || null,
    cover: d.cover || null,
  });
}

export async function handleImgurUserPosts(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? c.req.query('u') ?? '').trim();
  if (!username) return c.json({ ok: false, error: 'Missing required query parameter: username' }, 400);
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const res = await fetchImgurJson(`/3/account/${encodeURIComponent(username)}/submissions/${page - 1}`);
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  const items = Array.isArray(res.data?.data) ? res.data.data.map(mapGalleryItem) : [];
  return c.json({ ok: true, username, page, count: items.length, items });
}

export function createImgurRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/gallery', handleImgurGallery);
  r.get('/v1/search', handleImgurSearch);
  r.get('/v1/tags', handleImgurTags);
  r.get('/v1/tag', handleImgurTag);
  r.get('/v1/post', handleImgurPost);
  r.get('/v1/comments', handleImgurComments);
  r.get('/v1/user', handleImgurUser);
  r.get('/v1/user-posts', handleImgurUserPosts);
  return r;
}
