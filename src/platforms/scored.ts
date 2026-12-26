import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const SCORED_BASE = 'https://scored.co/api/v2';

const POST_SORT_ENDPOINTS: Record<string, string> = {
  hot: 'hotv2.json',
  active: 'activev2.json',
  new: 'newv2.json',
  rising: 'risingv2.json',
  top: 'topv2.json',
};

export const SCORED_FEEDS = [
  { id: 1, name: 'Recommended' },
  { id: 6, name: 'News' },
  { id: 14, name: 'Crypto' },
  { id: 2, name: 'All' },
  { id: 4, name: 'Memes' },
  { id: 43, name: 'COVID' },
  { id: 5, name: 'Discussion' },
  { id: 7, name: 'Hobbies' },
  { id: 8, name: 'Gaming' },
  { id: 17, name: 'Technology' },
  { id: 9, name: 'Animals' },
  { id: 19, name: 'Videos' },
  { id: 10, name: 'Finance' },
  { id: 11, name: 'Conspiracies' },
  { id: 20, name: 'Sports' },
  { id: 12, name: 'Entertainment' },
  { id: 13, name: 'Politics' },
  { id: 15, name: 'Censorship' },
  { id: 18, name: 'Privacy' },
  { id: 16, name: 'Streaming' },
];

export const SCORED_COMMUNITY_TOPICS = [
  'recommended',
  'Politics',
  'NSFW',
  'Memes',
  'Culture',
  'Sports',
  'Gaming',
  'Guns',
  'Hobbies',
  'Cars',
  'Videos',
  'Stories',
  'Technology',
  'Streaming',
  'Discussion',
  'Entertainment',
  'Music',
  'Movies',
  'TV',
  'Humor',
  'GIFs',
  'Lifestyle',
  'News',
  'Places',
  'Finance',
];

function getReadHeaders(): Record<string, string> {
  return {
    Accept: 'application/json',
    Referer: 'https://scored.co/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
}

function normalizeJsonArrayParam(raw: string | undefined, fallback = '[]'): string {
  const val = (raw || '').trim();
  if (!val) return fallback;
  if (val.startsWith('[')) return val;
  const items = val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return JSON.stringify(items);
}

async function fetchScoredJson(url: string) {
  const res = await fetch(url, { method: 'GET', headers: getReadHeaders() });
  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  return { ok: res.ok, status: res.status, data };
}

function extractWriteAuth(body: Record<string, any>, c: Context) {
  const apiKey = String(
    body.apiKey ?? body.api_key ?? c.req.query('apiKey') ?? c.req.query('api_key') ?? ''
  ).trim();
  const apiSecret = String(
    body.apiSecret ?? body.api_secret ?? c.req.query('apiSecret') ?? c.req.query('api_secret') ?? ''
  ).trim();
  const xsrfToken = String(
    body.xsrfToken ?? body.xsrf_token ?? c.req.query('xsrfToken') ?? c.req.query('xsrf_token') ?? ''
  ).trim();
  return { apiKey, apiSecret, xsrfToken };
}

async function postScoredAction(
  endpointPath: string,
  payload: Record<string, any>,
  auth: { apiKey: string; apiSecret: string; xsrfToken: string }
) {
  const res = await fetch(`${SCORED_BASE}${endpointPath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Referer: 'https://scored.co/',
      Origin: 'https://scored.co',
      'X-Api-Platform': 'Scored-Desktop',
      'X-Api-Key': auth.apiKey,
      'X-Api-Secret': auth.apiSecret,
      'X-Xsrf-Token': auth.xsrfToken,
      Cookie: `XSRF-TOKEN=${auth.xsrfToken}`,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  return { ok: res.ok, status: res.status, data };
}

export async function handleScoredPosts(c: Context<{ Bindings: Env }>) {
  const rawSort = (c.req.query('sort') ?? 'hot').trim().toLowerCase();
  const endpointFile = POST_SORT_ENDPOINTS[rawSort] || 'hotv2.json';
  const community = (c.req.query('community') ?? 'win').trim();
  const isTrendingTopics = (c.req.query('isTrendingTopics') ?? 'true').trim();
  const trendingTopics = normalizeJsonArrayParam(c.req.query('trendingTopics'), '[]');
  const blockedCommunities = normalizeJsonArrayParam(c.req.query('blockedCommunities'), '[]');
  const topPeriod = (c.req.query('period') ?? c.req.query('topSort') ?? 'week').trim();

  const qs = new URLSearchParams({
    community,
    isTrendingTopics,
    trendingTopics,
    blockedCommunities,
  });
  if (rawSort === 'top') {
    qs.set('sort', topPeriod);
  }
  const page = (c.req.query('page') ?? '').trim();
  const from = (c.req.query('from') ?? '').trim();
  if (page) qs.set('page', page);
  if (from) qs.set('from', from);

  const targetUrl = `${SCORED_BASE}/post/${endpointFile}?${qs.toString()}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      sort: rawSort,
      community,
      hasMore: Boolean(data.has_more_entries),
      count: Array.isArray(data.posts) ? data.posts.length : 0,
      posts: data.posts ?? [],
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredFeed(c: Context<{ Bindings: Env }>) {
  const id = (c.req.query('id') ?? '1').trim();
  const targetUrl = `${SCORED_BASE}/feeds/feed.json?id=${encodeURIComponent(id)}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      id: Number(id) || id,
      feeds: data.feeds ?? [],
      availableFeeds: SCORED_FEEDS,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredCommunities(c: Context<{ Bindings: Env }>) {
  const sort = (c.req.query('sort') ?? 'activity').trim();
  const topic = (c.req.query('topic') ?? 'recommended').trim();
  const page = (c.req.query('page') ?? '1').trim();
  const showPolitics = (c.req.query('showPolitics') ?? 'true').trim();

  const qs = new URLSearchParams({ sort, topic, page, showPolitics });
  const targetUrl = `${SCORED_BASE}/community/communities.json?${qs.toString()}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      sort,
      topic,
      page: Number(page) || 1,
      hasMore: Boolean(data.has_more_entries),
      count: Array.isArray(data.communities) ? data.communities.length : 0,
      communities: data.communities ?? [],
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredCommunity(c: Context<{ Bindings: Env }>) {
  const communities = (c.req.query('communities') ?? c.req.query('community') ?? 'trending').trim();
  const targetUrl = `${SCORED_BASE}/community/community.json?communities=${encodeURIComponent(communities)}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      communities: data.communities ?? [],
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredCommunityStyle(c: Context<{ Bindings: Env }>) {
  const community = (c.req.query('community') ?? '').trim();
  if (!community) {
    return c.json({ ok: false, error: 'Missing required query parameter: community' }, 400);
  }
  const targetUrl = `${SCORED_BASE}/community/style.json?community=${encodeURIComponent(community)}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      community,
      ...data,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredSearch(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('query') ?? c.req.query('q') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required query parameter: query (or q)' }, 400);
  }
  const community = (c.req.query('community') ?? 'Win').trim();
  const sort = (c.req.query('sort') ?? 'new').trim();
  const page = (c.req.query('page') ?? '1').trim();

  const qs = new URLSearchParams({ query, community, sort, page });
  const targetUrl = `${SCORED_BASE}/post/search.json?${qs.toString()}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      query,
      community,
      sort,
      page: Number(page) || 1,
      hasMore: Boolean(data.has_more_entries),
      count: Array.isArray(data.posts) ? data.posts.length : 0,
      posts: data.posts ?? [],
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredPost(c: Context<{ Bindings: Env }>) {
  const id = (c.req.query('id') ?? '').trim();
  if (!id) {
    return c.json({ ok: false, error: 'Missing required query parameter: id' }, 400);
  }
  const comments = (c.req.query('comments') ?? 'true').trim();
  const targetUrl = `${SCORED_BASE}/post/post.json?id=${encodeURIComponent(id)}&comments=${encodeURIComponent(comments)}`;
  try {
    const { ok, status, data } = await fetchScoredJson(targetUrl);
    if (!ok || !data) {
      return c.json({ ok: false, error: `scored.co returned HTTP ${status}`, data }, 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      id,
      post: Array.isArray(data.posts) ? data.posts[0] ?? null : null,
      comments: data.comments ?? [],
      topLevelComments: data.top_level_comments ?? 0,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredCreatePost(c: Context<{ Bindings: Env }>) {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const auth = extractWriteAuth(body, c);
  if (!auth.apiKey || !auth.apiSecret || !auth.xsrfToken) {
    return c.json(
      {
        ok: false,
        error: 'Missing required Scored auth params: apiKey, apiSecret, xsrfToken (from scored.co DevTools LocalStorage & Cookies)',
      },
      400
    );
  }

  const community = String(body.community ?? '').trim();
  const title = String(body.title ?? '').trim();
  if (!community || !title) {
    return c.json({ ok: false, error: 'Missing required fields: community, title' }, 400);
  }

  const payload: Record<string, any> = {
    community,
    title,
    type: body.type || (body.link ? 'link' : 'text'),
  };
  if (body.content !== undefined) payload.content = body.content;
  if (body.link !== undefined) payload.link = body.link;
  if (body.isNsfw !== undefined || body.nsfw !== undefined) {
    payload.isNsfw = Boolean(body.isNsfw ?? body.nsfw);
  }

  try {
    const { ok, status, data } = await postScoredAction('/action/create_post', payload, auth);
    if (!ok || data?.status === false) {
      return c.json({ ok: false, error: data?.error || `scored.co returned HTTP ${status}`, data }, status >= 400 ? status as 400 : 502);
    }
    return c.json({ ok: true, platform: 'scored', ...data });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to create post on scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredComment(c: Context<{ Bindings: Env }>) {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const auth = extractWriteAuth(body, c);
  if (!auth.apiKey || !auth.apiSecret || !auth.xsrfToken) {
    return c.json(
      {
        ok: false,
        error: 'Missing required Scored auth params: apiKey, apiSecret, xsrfToken (from scored.co DevTools LocalStorage & Cookies)',
      },
      400
    );
  }

  const community = String(body.community ?? '').trim();
  const parentId = body.parentId ?? body.postId ?? body.id;
  const content = String(body.content ?? body.text ?? '').trim();
  const commentParentId = body.commentParentId ?? body.replyToId ?? 0;

  if (!community || !parentId || !content) {
    return c.json({ ok: false, error: 'Missing required fields: community, parentId (post ID), content' }, 400);
  }

  try {
    const { ok, status, data } = await postScoredAction(
      '/action/create_comment',
      { community, parentId, commentParentId, content },
      auth
    );
    if (!ok || data?.status === false) {
      return c.json({ ok: false, error: data?.error || `scored.co returned HTTP ${status}`, data }, status >= 400 ? status as 400 : 502);
    }
    return c.json({
      ok: true,
      platform: 'scored',
      isReply: Boolean(commentParentId && Number(commentParentId) !== 0),
      ...data,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to post comment on scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleScoredCreateCommunity(c: Context<{ Bindings: Env }>) {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const auth = extractWriteAuth(body, c);
  if (!auth.apiKey || !auth.apiSecret || !auth.xsrfToken) {
    return c.json(
      {
        ok: false,
        error: 'Missing required Scored auth params: apiKey, apiSecret, xsrfToken (from scored.co DevTools LocalStorage & Cookies)',
      },
      400
    );
  }

  const name = String(body.name ?? '').trim();
  const displayName = String(body.displayName ?? name).trim();
  const description = String(body.description ?? '').trim();
  if (!name || !description) {
    return c.json({ ok: false, error: 'Missing required fields: name, description' }, 400);
  }

  try {
    const { ok, status, data } = await postScoredAction(
      '/action/create_community.json',
      {
        name,
        displayName,
        description,
        politics: Boolean(body.politics ?? false),
        nsfw: Boolean(body.nsfw ?? false),
      },
      auth
    );
    if (!ok || data?.status === false) {
      return c.json({ ok: false, error: data?.error || `scored.co returned HTTP ${status}`, data }, status >= 400 ? status as 400 : 502);
    }
    return c.json({ ok: true, platform: 'scored', ...data });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to create community on scored.co', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createScoredRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/posts', handleScoredPosts);
  r.get('/v1/feed', handleScoredFeed);
  r.get('/v1/communities', handleScoredCommunities);
  r.get('/v1/community', handleScoredCommunity);
  r.get('/v1/community-style', handleScoredCommunityStyle);
  r.get('/v1/search', handleScoredSearch);
  r.get('/v1/post', handleScoredPost);
  r.post('/v1/create-post', handleScoredCreatePost);
  r.post('/v1/comment', handleScoredComment);
  r.post('/v1/create-community', handleScoredCreateCommunity);
  return r;
}
