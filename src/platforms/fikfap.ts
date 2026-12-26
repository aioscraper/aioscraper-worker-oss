import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const FIKFAP_API_BASE = 'https://api.fikfap.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

type FikFapSearchType = 'all' | 'posts' | 'users' | 'hashtags' | 'collections';

function normalizeSearchType(raw: string | undefined): FikFapSearchType {
  const v = (raw || 'all').trim().toLowerCase();
  if (v === 'posts' || v === 'post' || v === 'video' || v === 'videos') return 'posts';
  if (v === 'users' || v === 'user' || v === 'creator' || v === 'creators') return 'users';
  if (v === 'hashtags' || v === 'hashtag' || v === 'tag' || v === 'tags') return 'hashtags';
  if (v === 'collections' || v === 'collection') return 'collections';
  return 'all';
}

async function fetchFikFap(pathWithQuery: string): Promise<Response> {
  const targetUrl = `${FIKFAP_API_BASE}${pathWithQuery}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: 'https://fikfap.com',
    Referer: 'https://fikfap.com/',
    'Authorization-Anonymous': crypto.randomUUID(),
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
      if (res.status === 404 || res.status === 400) return res;
    } catch (err) {
      lastErr = err;
    }
  }

  if (lastRes) return lastRes;
  throw lastErr instanceof Error ? lastErr : new Error('All fetch attempts failed');
}

export async function handleFikFapSearch(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required query parameter: q (or s)' }, 400);
  }

  const searchType = normalizeSearchType(c.req.query('type'));

  try {
    const res = await fetchFikFap(`/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) {
      return c.json({ ok: false, error: `api.fikfap.com/search returned HTTP ${res.status}` }, 502);
    }

    const data = (await res.json()) as {
      posts?: unknown[];
      users?: unknown[];
      hashtags?: unknown[];
      collections?: unknown[];
    };

    const posts = Array.isArray(data?.posts) ? data.posts : [];
    const users = Array.isArray(data?.users) ? data.users : [];
    const hashtags = Array.isArray(data?.hashtags) ? data.hashtags : [];
    const collections = Array.isArray(data?.collections) ? data.collections : [];

    if (searchType === 'all') {
      return c.json({
        ok: true,
        platform: 'fikfap',
        query,
        type: 'all',
        posts,
        users,
        hashtags,
        collections,
      });
    }

    const map: Record<Exclude<FikFapSearchType, 'all'>, unknown[]> = {
      posts,
      users,
      hashtags,
      collections,
    };
    const results = map[searchType];

    return c.json({
      ok: true,
      platform: 'fikfap',
      query,
      type: searchType,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach api.fikfap.com/search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFikFapUser(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? '').trim();
  if (!username) {
    return c.json({ ok: false, error: 'Missing required query parameter: username' }, 400);
  }

  try {
    const res = await fetchFikFap(`/profile/username/${encodeURIComponent(username)}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `api.fikfap.com profile returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const user = await res.json();
    return c.json({
      ok: true,
      platform: 'fikfap',
      username,
      user,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach api.fikfap.com profile', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFikFapUserPosts(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? '').trim();
  if (!username) {
    return c.json({ ok: false, error: 'Missing required query parameter: username' }, 400);
  }

  const amount = (c.req.query('amount') ?? '21').trim();
  const startId = (c.req.query('startId') ?? '').trim();
  const qs = new URLSearchParams({ amount });
  if (startId) qs.set('startId', startId);

  try {
    const res = await fetchFikFap(`/profile/username/${encodeURIComponent(username)}/posts?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `api.fikfap.com user posts returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const posts = (await res.json()) as unknown[];
    const results = Array.isArray(posts) ? posts : [];
    return c.json({
      ok: true,
      platform: 'fikfap',
      username,
      amount: Number(amount),
      startId: startId || null,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach api.fikfap.com user posts', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFikFapCollectionPosts(c: Context<{ Bindings: Env }>) {
  const collectionId = (c.req.query('collectionId') ?? c.req.query('id') ?? '').trim();
  if (!collectionId) {
    return c.json({ ok: false, error: 'Missing required query parameter: collectionId (or id)' }, 400);
  }

  const amount = (c.req.query('amount') ?? '21').trim();
  const startId = (c.req.query('startId') ?? '').trim();
  const qs = new URLSearchParams({ amount });
  if (startId) qs.set('startId', startId);

  try {
    const res = await fetchFikFap(`/collections/${encodeURIComponent(collectionId)}/posts?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `api.fikfap.com collection posts returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const posts = (await res.json()) as unknown[];
    const results = Array.isArray(posts) ? posts : [];
    return c.json({
      ok: true,
      platform: 'fikfap',
      collectionId,
      amount: Number(amount),
      startId: startId || null,
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach api.fikfap.com collection posts', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFikFapPost(c: Context<{ Bindings: Env }>) {
  const postId = (c.req.query('postId') ?? c.req.query('id') ?? '').trim();
  if (!postId) {
    return c.json({ ok: false, error: 'Missing required query parameter: postId (or id)' }, 400);
  }

  try {
    const res = await fetchFikFap(`/posts/${encodeURIComponent(postId)}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `api.fikfap.com post returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const post = await res.json();
    return c.json({
      ok: true,
      platform: 'fikfap',
      postId,
      post,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach api.fikfap.com post', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFikFapTube(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  const amount = (c.req.query('amount') ?? c.req.query('limit') ?? '21').trim();

  try {
    let rawPosts: Array<Record<string, unknown>> = [];
    if (query) {
      const res = await fetchFikFap(`/search?q=${encodeURIComponent(query)}`);
      if (!res.ok) {
        return c.json({ ok: false, error: `api.fikfap.com/search returned HTTP ${res.status}` }, 502);
      }
      const data = (await res.json()) as { posts?: Array<Record<string, unknown>> };
      rawPosts = Array.isArray(data?.posts) ? data.posts : [];
    } else {
      const res = await fetchFikFap(`/posts?amount=${encodeURIComponent(amount)}`);
      if (!res.ok) {
        return c.json({ ok: false, error: `api.fikfap.com/posts returned HTTP ${res.status}` }, 502);
      }
      const data = (await res.json()) as Array<Record<string, unknown>>;
      rawPosts = Array.isArray(data) ? data : [];
    }

    const formatted = rawPosts.map((p) => {
      const author = p.author as { username?: string; thumbnailUrl?: string } | undefined;
      return {
        id: p.postId,
        title: String(p.label ?? '').trim(),
        type: 'shortz',
        url: String(p.videoStreamUrl ?? '').trim(),
        thumbnail: String(p.thumbnailStreamUrl ?? '').trim(),
        duration: p.duration ?? null,
        likes: p.likesCount ?? null,
        views: p.viewsCount ?? null,
        user: author?.username ?? '',
        avatar: author?.thumbnailUrl ?? '',
      };
    });

    return c.json(formatted);
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach api.fikfap.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFikFapRating(c: Context<{ Bindings: Env }>) {
  let body: Record<string, unknown> = {};
  if (c.req.method === 'POST') {
    body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  }

  const rawId = String(c.req.query('postId') ?? c.req.query('id') ?? body?.postId ?? body?.id ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required parameter: postId (or id)' }, 400);
  }
  const numericId = Number(rawId);
  const postIdPayload = Number.isFinite(numericId) ? numericId : rawId;

  const rawAction = String(
    c.req.query('action') ?? c.req.query('type') ?? body?.action ?? body?.type ?? 'like'
  )
    .trim()
    .toLowerCase();

  let action: 'like' | 'like_removal' | 'dislike' = 'like';
  let upstreamPath = '/likes';
  let method: 'POST' | 'DELETE' = 'POST';

  if (rawAction === 'dislike') {
    action = 'dislike';
    upstreamPath = '/dislikes';
    method = 'POST';
  } else if (
    rawAction === 'unlike' ||
    rawAction === 'remove' ||
    rawAction === 'remove-like' ||
    rawAction === 'like-removal' ||
    rawAction === 'like_removal'
  ) {
    action = 'like_removal';
    upstreamPath = `/likes/${encodeURIComponent(rawId)}`;
    method = 'DELETE';
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: 'https://fikfap.com',
    Referer: 'https://fikfap.com/',
    'Authorization-Anonymous': crypto.randomUUID(),
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const res = await fetch(`${FIKFAP_API_BASE}${upstreamPath}`, {
      method,
      headers,
      ...(method === 'POST' ? { body: JSON.stringify({ postId: postIdPayload }) } : {}),
    });

    const text = await res.text().catch(() => '');
    let data: unknown = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }

    if (!res.ok) {
      return c.json(
        { ok: false, error: `api.fikfap.com${upstreamPath} returned HTTP ${res.status}`, details: data },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }

    return c.json({
      ok: true,
      platform: 'fikfap',
      action,
      postId: postIdPayload,
      result: data,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: `Failed to reach api.fikfap.com${upstreamPath}`, details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createFikFapRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/search', handleFikFapSearch);
  router.get('/v1/user', handleFikFapUser);
  router.get('/v1/user-posts', handleFikFapUserPosts);
  router.get('/v1/collection-posts', handleFikFapCollectionPosts);
  router.get('/v1/post', handleFikFapPost);
  router.get('/v1/tube', handleFikFapTube);
  router.get('/v1/rating', handleFikFapRating);
  router.post('/v1/rating', handleFikFapRating);
  return router;
}
