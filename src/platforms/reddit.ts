import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const REDDIT_BASE = 'https://www.reddit.com';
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

function isRedditChallenge(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('prove your humanity') ||
    lower.includes('you have been blocked by network security') ||
    lower.includes('<title>just a moment...</title>')
  );
}

async function fetchViaProxy(
  targetUrl: string,
  accept = 'application/json, text/html;q=0.9, */*;q=0.8'
): Promise<{ ok: true; status: number; text: string; contentType: string } | { ok: false; status: number; error: string }> {
  const headers: Record<string, string> = {
    Accept: accept,
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  let lastStatus = 502;
  let lastError = `Failed to reach ${targetUrl}`;

  for (const proxy of PROXY_BASES) {
    const proxiedUrl = proxy + encodeURIComponent(targetUrl);
    try {
      const res = await fetch(proxiedUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(9000),
      });
      const text = await res.text();
      if (res.ok && !isRedditChallenge(text)) {
        return {
          ok: true,
          status: res.status,
          text,
          contentType: res.headers.get('content-type') || '',
        };
      }
      if (res.status === 404) {
        return { ok: false, status: 404, error: `${targetUrl} returned HTTP 404` };
      }
      lastStatus = isRedditChallenge(text) ? 403 : res.status || 502;
      lastError = isRedditChallenge(text)
        ? `Reddit returned anti-bot challenge for ${targetUrl}`
        : `${targetUrl} returned HTTP ${res.status}`;
    } catch (err) {
      lastStatus = 502;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}

function mapJsonPost(d: any) {
  const previewImg = d?.preview?.images?.[0]?.source?.url || null;
  const mediaUrl =
    d?.secure_media?.reddit_video?.fallback_url ||
    d?.media?.reddit_video?.fallback_url ||
    d?.url_overridden_by_dest ||
    d?.url ||
    null;

  return {
    id: d?.id || '',
    fullname: d?.name || '',
    title: d?.title || '',
    author: d?.author || '',
    subreddit: d?.subreddit || '',
    subredditPrefixed: d?.subreddit_name_prefixed || (d?.subreddit ? `r/${d.subreddit}` : ''),
    score: typeof d?.score === 'number' ? d.score : 0,
    upvoteRatio: typeof d?.upvote_ratio === 'number' ? d.upvote_ratio : null,
    numComments: typeof d?.num_comments === 'number' ? d.num_comments : 0,
    createdUtc: typeof d?.created_utc === 'number' ? d.created_utc : null,
    nsfw: Boolean(d?.over_18),
    spoiler: Boolean(d?.spoiler),
    stickied: Boolean(d?.stickied),
    isSelf: Boolean(d?.is_self),
    isVideo: Boolean(d?.is_video),
    domain: d?.domain || '',
    permalink: d?.permalink ? `${REDDIT_BASE}${d.permalink}` : '',
    url: mediaUrl,
    thumbnail:
      d?.thumbnail && /^https?:\/\//i.test(d.thumbnail)
        ? d.thumbnail
        : previewImg,
    previewImage: previewImg,
    selftext: d?.selftext || '',
    flair: d?.link_flair_text || null,
  };
}

function getAttr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return m ? decodeHtmlEntities(m[1]) : '';
}

function parseShredditPosts(html: string) {
  const posts: ReturnType<typeof mapJsonPost>[] = [];
  const seen = new Set<string>();
  const matches = html.matchAll(/<shreddit-post\b([^>]*)>([\s\S]*?)<\/shreddit-post>/gi);

  for (const m of matches) {
    const attrs = m[1] || '';
    const inner = m[2] || '';
    const fullname = getAttr(attrs, 'id');
    const id = fullname.replace(/^t3_/, '') || fullname;
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const permalinkPath = getAttr(attrs, 'permalink');
    const contentHref = getAttr(attrs, 'content-href');
    const postType = getAttr(attrs, 'post-type');
    const imgMatch = inner.match(/<img[^>]+src="(https:\/\/(?:preview|i)\.redd\.it\/[^"]+)"/i);
    const thumb = imgMatch?.[1] ? decodeHtmlEntities(imgMatch[1]) : null;
    const score = Number.parseInt(getAttr(attrs, 'score') || '0', 10) || 0;
    const numComments = Number.parseInt(getAttr(attrs, 'comment-count') || '0', 10) || 0;
    const upvoteRatio = Number.parseFloat(getAttr(attrs, 'upvote-ratio') || '');

    posts.push({
      id,
      fullname,
      title: getAttr(attrs, 'post-title'),
      author: getAttr(attrs, 'author'),
      subreddit: getAttr(attrs, 'subreddit-name'),
      subredditPrefixed: getAttr(attrs, 'subreddit-prefixed-name'),
      score,
      upvoteRatio: Number.isFinite(upvoteRatio) ? upvoteRatio : null,
      numComments,
      createdUtc: null,
      nsfw: /\bnsfw\b/i.test(attrs),
      spoiler: /\bspoiler\b/i.test(attrs),
      stickied: false,
      isSelf: postType === 'text',
      isVideo: postType === 'video',
      domain: getAttr(attrs, 'domain'),
      permalink: permalinkPath ? `${REDDIT_BASE}${permalinkPath}` : '',
      url: contentHref || (permalinkPath ? `${REDDIT_BASE}${permalinkPath}` : ''),
      thumbnail: thumb,
      previewImage: thumb,
      selftext: '',
      flair: null,
    });
  }

  return posts;
}

function mapJsonComment(node: any): any {
  const d = node?.data;
  if (!d || node?.kind !== 't1') return null;
  const repliesRaw = d?.replies?.data?.children;
  const replies = Array.isArray(repliesRaw) ? repliesRaw.map(mapJsonComment).filter(Boolean) : [];
  return {
    id: d.id || '',
    author: d.author || '',
    body: d.body || '',
    score: typeof d.score === 'number' ? d.score : 0,
    createdUtc: typeof d.created_utc === 'number' ? d.created_utc : null,
    replies,
  };
}

export async function handleRedditPosts(c: Context<{ Bindings: Env }>) {
  const sub = (c.req.query('sub') ?? c.req.query('subreddit') ?? 'popular').trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
  const sort = (c.req.query('sort') ?? 'hot').trim().toLowerCase();
  const allowedSorts = new Set(['hot', 'new', 'top', 'rising']);
  const cleanSort = allowedSorts.has(sort) ? sort : 'hot';
  const t = (c.req.query('t') ?? 'day').trim().toLowerCase();
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25;
  const after = (c.req.query('after') ?? '').trim();

  const qs = new URLSearchParams({ raw_json: '1', limit: String(limit) });
  if (cleanSort === 'top' && t) qs.set('t', t);
  if (after) qs.set('after', after);

  const jsonUrl = `${REDDIT_BASE}/r/${encodeURIComponent(sub)}/${cleanSort}.json?${qs.toString()}`;
  const jsonRes = await fetchViaProxy(jsonUrl, 'application/json');
  if (jsonRes.ok) {
    try {
      const parsed = JSON.parse(jsonRes.text);
      const children = parsed?.data?.children;
      if (Array.isArray(children)) {
        const posts = children.map((ch: any) => mapJsonPost(ch?.data));
        return c.json({
          ok: true,
          source: 'json',
          subreddit: sub,
          sort: cleanSort,
          after: parsed?.data?.after || null,
          before: parsed?.data?.before || null,
          count: posts.length,
          posts,
        });
      }
    } catch {
      // fall through to HTML fallback
    }
  }

  const htmlUrl = `${REDDIT_BASE}/r/${encodeURIComponent(sub)}/`;
  const htmlRes = await fetchViaProxy(htmlUrl, 'text/html');
  if (!htmlRes.ok) {
    return c.json({ ok: false, error: jsonRes.ok ? htmlRes.error : jsonRes.error }, (jsonRes.ok ? htmlRes.status : jsonRes.status) as 502);
  }

  const posts = parseShredditPosts(htmlRes.text);
  return c.json({
    ok: true,
    source: 'html',
    subreddit: sub,
    sort: cleanSort,
    after: null,
    before: null,
    count: posts.length,
    posts,
  });
}

export async function handleRedditSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('query') ?? '').trim();
  if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);

  const sub = (c.req.query('sub') ?? c.req.query('subreddit') ?? '').trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
  const sort = (c.req.query('sort') ?? 'relevance').trim().toLowerCase();
  const t = (c.req.query('t') ?? 'all').trim().toLowerCase();
  const nsfw = c.req.query('nsfw') ?? c.req.query('include_over_18') ?? '1';
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25;
  const after = (c.req.query('after') ?? '').trim();

  const qs = new URLSearchParams({
    q,
    sort,
    t,
    limit: String(limit),
    raw_json: '1',
    include_over_18: nsfw === '0' || nsfw === 'false' ? 'off' : 'on',
  });
  if (sub) qs.set('restrict_sr', '1');
  if (after) qs.set('after', after);

  const targetUrl = sub
    ? `${REDDIT_BASE}/r/${encodeURIComponent(sub)}/search.json?${qs.toString()}`
    : `${REDDIT_BASE}/search.json?${qs.toString()}`;

  const res = await fetchViaProxy(targetUrl, 'application/json');
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  try {
    const parsed = JSON.parse(res.text);
    const children = Array.isArray(parsed?.data?.children) ? parsed.data.children : [];
    const posts = children.map((ch: any) => mapJsonPost(ch?.data));
    return c.json({
      ok: true,
      query: q,
      subreddit: sub || null,
      sort,
      t,
      after: parsed?.data?.after || null,
      count: posts.length,
      posts,
    });
  } catch {
    return c.json({ ok: false, error: 'Failed to parse Reddit search JSON' }, 502);
  }
}

export async function handleRedditPostDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('permalink') ?? '').trim();
  if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, permalink)' }, 400);

  const sort = (c.req.query('sort') ?? 'confidence').trim().toLowerCase();
  const rawLimit = Number.parseInt(c.req.query('limit') || '50', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;

  let path = rawId;
  if (/^https?:\/\//i.test(rawId)) {
    path = new URL(rawId).pathname;
  } else if (!rawId.startsWith('/')) {
    path = `/comments/${rawId.replace(/^t3_/, '')}/`;
  }
  path = path.replace(/\/+$/, '');

  const jsonUrl = `${REDDIT_BASE}${path}.json?raw_json=1&sort=${encodeURIComponent(sort)}&limit=${limit}`;
  const jsonRes = await fetchViaProxy(jsonUrl, 'application/json');
  if (jsonRes.ok) {
    try {
      const parsed = JSON.parse(jsonRes.text);
      if (Array.isArray(parsed) && parsed[0]?.data?.children?.[0]?.data) {
        const post = mapJsonPost(parsed[0].data.children[0].data);
        const rawComments = Array.isArray(parsed[1]?.data?.children) ? parsed[1].data.children : [];
        const comments = rawComments.map(mapJsonComment).filter(Boolean);
        return c.json({ ok: true, source: 'json', post, commentsCount: comments.length, comments });
      }
    } catch {
      // fall through to HTML fallback
    }
  }

  const htmlRes = await fetchViaProxy(`${REDDIT_BASE}${path}/`, 'text/html');
  if (!htmlRes.ok) {
    return c.json({ ok: false, error: jsonRes.ok ? htmlRes.error : jsonRes.error }, (jsonRes.ok ? htmlRes.status : jsonRes.status) as 502);
  }

  const posts = parseShredditPosts(htmlRes.text);
  return c.json({
    ok: true,
    source: 'html',
    post: posts[0] || null,
    commentsCount: 0,
    comments: [],
  });
}

export async function handleRedditSubreddit(c: Context<{ Bindings: Env }>) {
  const sub = (c.req.query('sub') ?? c.req.query('subreddit') ?? '').trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
  if (!sub) return c.json({ ok: false, error: 'Missing required query parameter: sub' }, 400);

  const res = await fetchViaProxy(`${REDDIT_BASE}/r/${encodeURIComponent(sub)}/about.json?raw_json=1`, 'application/json');
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  try {
    const parsed = JSON.parse(res.text);
    const d = parsed?.data || {};
    return c.json({
      ok: true,
      name: d.display_name || sub,
      title: d.title || '',
      description: d.public_description || '',
      subscribers: typeof d.subscribers === 'number' ? d.subscribers : null,
      activeUsers: typeof d.active_user_count === 'number' ? d.active_user_count : null,
      nsfw: Boolean(d.over18),
      icon: d.community_icon || d.icon_img || null,
      banner: d.banner_background_image || d.banner_img || null,
      url: `${REDDIT_BASE}/r/${d.display_name || sub}/`,
    });
  } catch {
    return c.json({ ok: false, error: 'Failed to parse subreddit JSON' }, 502);
  }
}

export async function handleRedditSubreddits(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? '').trim();
  const nsfw = c.req.query('nsfw') ?? c.req.query('include_over_18') ?? '1';
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25;
  const after = (c.req.query('after') ?? '').trim();

  const qs = new URLSearchParams({
    raw_json: '1',
    limit: String(limit),
    include_over_18: nsfw === '0' || nsfw === 'false' ? 'off' : 'on',
  });
  if (q) qs.set('q', q);
  if (after) qs.set('after', after);

  const targetUrl = q
    ? `${REDDIT_BASE}/subreddits/search.json?${qs.toString()}`
    : `${REDDIT_BASE}/subreddits/popular.json?${qs.toString()}`;

  const res = await fetchViaProxy(targetUrl, 'application/json');
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  try {
    const parsed = JSON.parse(res.text);
    const children = Array.isArray(parsed?.data?.children) ? parsed.data.children : [];
    const subreddits = children.map((ch: any) => {
      const d = ch?.data || {};
      return {
        name: d.display_name || '',
        title: d.title || '',
        description: d.public_description || '',
        subscribers: typeof d.subscribers === 'number' ? d.subscribers : null,
        nsfw: Boolean(d.over18),
        icon: d.community_icon || d.icon_img || null,
        url: d.url ? `${REDDIT_BASE}${d.url}` : '',
      };
    });
    return c.json({
      ok: true,
      query: q || null,
      after: parsed?.data?.after || null,
      count: subreddits.length,
      subreddits,
    });
  } catch {
    return c.json({ ok: false, error: 'Failed to parse subreddits JSON' }, 502);
  }
}

export async function handleRedditUser(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? c.req.query('u') ?? '').trim().replace(/^\/?u\//i, '').replace(/\/+$/, '');
  if (!username) return c.json({ ok: false, error: 'Missing required query parameter: username' }, 400);

  const res = await fetchViaProxy(`${REDDIT_BASE}/user/${encodeURIComponent(username)}/about.json?raw_json=1`, 'application/json');
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  try {
    const parsed = JSON.parse(res.text);
    const d = parsed?.data || {};
    return c.json({
      ok: true,
      username: d.name || username,
      totalKarma: typeof d.total_karma === 'number' ? d.total_karma : null,
      linkKarma: typeof d.link_karma === 'number' ? d.link_karma : null,
      commentKarma: typeof d.comment_karma === 'number' ? d.comment_karma : null,
      createdUtc: typeof d.created_utc === 'number' ? d.created_utc : null,
      avatar: d.icon_img || d.snoovatar_img || null,
      url: `${REDDIT_BASE}/user/${d.name || username}/`,
    });
  } catch {
    return c.json({ ok: false, error: 'Failed to parse user JSON' }, 502);
  }
}

export async function handleRedditUserPosts(c: Context<{ Bindings: Env }>) {
  const username = (c.req.query('username') ?? c.req.query('u') ?? '').trim().replace(/^\/?u\//i, '').replace(/\/+$/, '');
  if (!username) return c.json({ ok: false, error: 'Missing required query parameter: username' }, 400);

  const type = (c.req.query('type') ?? 'submitted').trim().toLowerCase();
  const sort = (c.req.query('sort') ?? 'new').trim().toLowerCase();
  const t = (c.req.query('t') ?? 'all').trim().toLowerCase();
  const rawLimit = Number.parseInt(c.req.query('limit') || '25', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25;
  const after = (c.req.query('after') ?? '').trim();

  const qs = new URLSearchParams({ raw_json: '1', sort, t, limit: String(limit) });
  if (after) qs.set('after', after);

  const cleanType = type === 'comments' || type === 'overview' ? type : 'submitted';
  const targetUrl = `${REDDIT_BASE}/user/${encodeURIComponent(username)}/${cleanType}.json?${qs.toString()}`;
  const res = await fetchViaProxy(targetUrl, 'application/json');
  if (!res.ok) return c.json({ ok: false, error: res.error }, res.status as 502);

  try {
    const parsed = JSON.parse(res.text);
    const children = Array.isArray(parsed?.data?.children) ? parsed.data.children : [];
    const items = children.map((ch: any) =>
      ch?.kind === 't1' ? mapJsonComment(ch) : mapJsonPost(ch?.data)
    );
    return c.json({
      ok: true,
      username,
      type: cleanType,
      after: parsed?.data?.after || null,
      count: items.length,
      items,
    });
  } catch {
    return c.json({ ok: false, error: 'Failed to parse user posts JSON' }, 502);
  }
}

export function createRedditRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/posts', handleRedditPosts);
  r.get('/v1/search', handleRedditSearch);
  r.get('/v1/post', handleRedditPostDetail);
  r.get('/v1/subreddit', handleRedditSubreddit);
  r.get('/v1/subreddits', handleRedditSubreddits);
  r.get('/v1/user', handleRedditUser);
  r.get('/v1/user-posts', handleRedditUserPosts);
  return r;
}
