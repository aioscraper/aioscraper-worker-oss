import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const JAVGURU_BASE = 'https://jav.guru';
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

async function fetchJavGuru(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${JAVGURU_BASE}/`,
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

interface JavGuruCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  date: string | null;
}

function parseJavGuruCards(html: string): { items: JavGuruCard[]; hasNextPage: boolean } {
  const items: JavGuruCard[] = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="grid1">');

  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1].slice(-900);
    const curr = parts[i].slice(0, 1400);

    const linkMatch = curr.match(/<a\s+href="(https?:\/\/jav\.guru\/(\d+)\/([^"/?#]+)\/?)"[^>]*title="([^"]*)"/i)
      || curr.match(/<a\s+href="(https?:\/\/jav\.guru\/(\d+)\/([^"/?#]+)\/?)"/i);
    if (!linkMatch) continue;

    const url = linkMatch[1];
    const id = linkMatch[2];
    const slug = linkMatch[3];
    if (seen.has(id)) continue;
    seen.add(id);

    const titleRaw = linkMatch[4] || curr.match(/<a[^>]*>([\s\S]*?)<\/a>/i)?.[1] || slug;
    const title = stripTags(titleRaw);

    const imgMatch = prev.match(/<img[^>]+src="([^"]+)"/i);
    const dateMatch = curr.match(/class="date"[^>]*>([^<]+)</i);

    items.push({
      id,
      slug,
      title,
      url,
      thumbnail: imgMatch?.[1] || '',
      date: dateMatch?.[1]?.trim() || null,
    });
  }

  const hasNextPage = /class="next page-numbers"|rel="next"/i.test(html);
  return { items, hasNextPage };
}

function decodeBase64Utf8(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

async function fetchJavGuruVideoDetails(rawId: string) {
  let targetUrl = rawId;
  let id = rawId;
  if (rawId.startsWith('http://') || rawId.startsWith('https://')) {
    const m = rawId.match(/jav\.guru\/(\d+)/);
    id = m?.[1] || rawId;
  } else {
    const clean = rawId.replace(/^\/+|\/+$/g, '');
    id = clean.split('/')[0];
    targetUrl = `${JAVGURU_BASE}/${clean}/`;
  }

  const res = await fetchJavGuru(targetUrl);
  if (!res.ok) {
    return {
      ok: false as const,
      status: res.status === 404 ? 404 : 502,
      error: `${targetUrl} returned HTTP ${res.status}`,
    };
  }
  const html = await res.text();

  const h1Match = html.match(/<h1[^>]*class="[^"]*titl[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
    || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = h1Match ? stripTags(h1Match[1]) : id;
  const posterMatch = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
  const viewsMatch = html.match(/class="javstats"[^>]*>[\s\S]*?([\d,]+)\s*views/i);
  const dateMatch = html.match(/Posted:\s*([^<\n]+)/i);
  const nonceMatch = html.match(/data-ulike-nonce="([^"]+)"/i);
  const upCountMatch = html.match(/wp_ulike_up[^>]*>[\s\S]*?data-ulike-counter[^>]*>(\d+)</i)
    || html.match(/wpulike-up-count[^>]*>(\d+)</i);
  const downCountMatch = html.match(/wp_ulike_down[^>]*>[\s\S]*?data-ulike-counter[^>]*>(\d+)</i)
    || html.match(/wpulike-down-count[^>]*>(\d+)</i);

  const embeds: Array<{ label: string; url: string }> = [];
  const seenEmbed = new Set<string>();
  const iframeRegex = /"iframe_url"\s*:\s*"([A-Za-z0-9+/=]+)"/g;
  let im: RegExpExecArray | null;
  while ((im = iframeRegex.exec(html)) !== null) {
    const decoded = decodeBase64Utf8(im[1]);
    if (decoded && decoded.startsWith('http') && !seenEmbed.has(decoded)) {
      seenEmbed.add(decoded);
      embeds.push({ label: `Server ${embeds.length + 1}`, url: decoded });
    }
  }

  const extractLinks = (pattern: RegExp) => {
    const out: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(html)) !== null) {
      const txt = stripTags(m[1]);
      if (txt && !out.includes(txt)) out.push(txt);
    }
    return out;
  };

  const tags = extractLinks(/<a[^>]+href="https?:\/\/jav\.guru\/tag\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi);
  const actors = extractLinks(/<a[^>]+href="https?:\/\/jav\.guru\/actor\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi);
  const studios = extractLinks(/<a[^>]+href="https?:\/\/jav\.guru\/studio\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi);
  const series = extractLinks(/<a[^>]+href="https?:\/\/jav\.guru\/series\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi);
  const makers = extractLinks(/<a[^>]+href="https?:\/\/jav\.guru\/maker\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi);
  const categories = extractLinks(/<a[^>]+href="https?:\/\/jav\.guru\/category\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi);

  return {
    ok: true as const,
    id,
    url: targetUrl,
    title,
    thumbnail: posterMatch?.[1] || '',
    views: viewsMatch?.[1] ? Number(viewsMatch[1].replace(/,/g, '')) : null,
    date: dateMatch?.[1]?.trim() || null,
    likes: upCountMatch?.[1] ? Number(upCountMatch[1]) : null,
    dislikes: downCountMatch?.[1] ? Number(downCountMatch[1]) : null,
    ulikeNonce: nonceMatch?.[1] || null,
    embeds,
    tags,
    actors,
    studios,
    series,
    makers,
    categories,
  };
}

export async function handleJavGuruSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q (or s)' }, 400);
  }
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const pagePrefix = page > 1 ? `/page/${page}/` : '/';

  try {
    const res = await fetchJavGuru(`${JAVGURU_BASE}${pagePrefix}?s=${encodeURIComponent(q)}`);
    if (!res.ok) return c.json({ ok: false, error: `jav.guru search returned HTTP ${res.status}` }, 502);
    const { items, hasNextPage } = parseJavGuruCards(await res.text());
    return c.json({
      ok: true,
      platform: 'javguru',
      query: q,
      page,
      hasNextPage,
      count: items.length,
      results: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach jav.guru search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJavGuruBrowse(c: Context<{ Bindings: Env }>) {
  const rawType = (c.req.query('type') ?? 'latest').trim().toLowerCase();
  const slug = (c.req.query('slug') ?? '').trim().replace(/^\/+|\/+$/g, '');
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const allowedTax = new Set(['tag', 'series', 'actor', 'studio', 'maker', 'category']);

  let targetUrl: string;
  if (rawType !== 'latest' && allowedTax.has(rawType)) {
    if (!slug) {
      return c.json({ ok: false, error: `Missing required query parameter: slug for type=${rawType}` }, 400);
    }
    const pagePart = page > 1 ? `page/${page}/` : '';
    targetUrl = `${JAVGURU_BASE}/${rawType}/${slug}/${pagePart}`;
  } else {
    targetUrl = page > 1 ? `${JAVGURU_BASE}/page/${page}/` : `${JAVGURU_BASE}/`;
  }

  try {
    const res = await fetchJavGuru(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
    }
    const { items, hasNextPage } = parseJavGuruCards(await res.text());
    return c.json({
      ok: true,
      platform: 'javguru',
      type: allowedTax.has(rawType) ? rawType : 'latest',
      slug: slug || null,
      page,
      hasNextPage,
      count: items.length,
      results: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach jav.guru', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJavGuruVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('slug') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or slug, url)' }, 400);
  }
  try {
    const details = await fetchJavGuruVideoDetails(rawId);
    if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
    return c.json({ platform: 'javguru', ...details });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach jav.guru video', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJavGuruRating(c: Context<{ Bindings: Env }>) {
  let body: Record<string, unknown> = {};
  if (c.req.method === 'POST') {
    body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  }
  const id = String(c.req.query('id') ?? body?.id ?? '').trim();
  if (!id) {
    return c.json({ ok: false, error: 'Missing required parameter: id' }, 400);
  }

  const rawAction = String(c.req.query('action') ?? c.req.query('type') ?? body?.action ?? body?.type ?? 'like')
    .trim()
    .toLowerCase();
  const isDown = rawAction === 'dislike' || rawAction === 'undislike' || rawAction === 'remove-dislike' || rawAction === 'down';
  const factor = isDown ? 'down' : 'up';

  let nonce = String(c.req.query('nonce') ?? body?.nonce ?? '').trim();
  if (!nonce) {
    const details = await fetchJavGuruVideoDetails(id).catch(() => null);
    if (details && details.ok && details.ulikeNonce) {
      nonce = details.ulikeNonce;
    }
  }
  if (!nonce) {
    return c.json({ ok: false, error: 'Could not resolve wp_ulike nonce for this post' }, 400);
  }

  const form = new FormData();
  form.set('action', 'wp_ulike_process');
  form.set('id', id);
  form.set('nonce', nonce);
  form.set('factor', factor);
  form.set('type', 'post');
  form.set('template', 'wp-ulike-pro-default');
  form.set('displayLikers', 'false');
  form.set('likersTemplate', 'popover');

  try {
    const res = await fetch(`${JAVGURU_BASE}/wp-admin/admin-ajax.php`, {
      method: 'POST',
      headers: {
        Origin: JAVGURU_BASE,
        Referer: `${JAVGURU_BASE}/`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: form,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return c.json({ ok: false, error: `admin-ajax.php returned HTTP ${res.status}`, details: data }, 502);
    }
    return c.json({ ok: true, platform: 'javguru', id, action: rawAction, factor, result: data });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach jav.guru admin-ajax.php', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJavGuruTube(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  const rawType = (c.req.query('type') ?? 'latest').trim().toLowerCase();
  const slug = (c.req.query('slug') ?? '').trim().replace(/^\/+|\/+$/g, '');
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const allowedTax = new Set(['tag', 'series', 'actor', 'studio', 'maker', 'category']);

  let targetUrl: string;
  if (q) {
    const pagePrefix = page > 1 ? `/page/${page}/` : '/';
    targetUrl = `${JAVGURU_BASE}${pagePrefix}?s=${encodeURIComponent(q)}`;
  } else if (rawType !== 'latest' && allowedTax.has(rawType) && slug) {
    const pagePart = page > 1 ? `page/${page}/` : '';
    targetUrl = `${JAVGURU_BASE}/${rawType}/${slug}/${pagePart}`;
  } else {
    targetUrl = page > 1 ? `${JAVGURU_BASE}/page/${page}/` : `${JAVGURU_BASE}/`;
  }

  try {
    const res = await fetchJavGuru(targetUrl);
    if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
    const { items } = parseJavGuruCards(await res.text());
    return c.json(
      items.map((item) => ({
        id: item.id,
        title: item.title,
        type: 'video',
        thumbnail: item.thumbnail,
        date: item.date,
        user: 'JavGuru',
      }))
    );
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach jav.guru', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleJavGuruTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('slug') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id' }, 400);
  }
  try {
    const d = await fetchJavGuruVideoDetails(rawId);
    if (!d.ok) return c.json({ ok: false, error: d.error }, d.status as 404);
    return c.json({
      id: d.id,
      title: d.title,
      type: 'video',
      embed: 1,
      url: d.embeds[0]?.url || '',
      embedUrl: d.embeds[0]?.url || '',
      embeds: d.embeds,
      sources: d.embeds.map((e) => ({ label: e.label, src: e.url, type: 'text/html' })),
      thumbnail: d.thumbnail,
      views: d.views,
      likes: d.likes,
      dislikes: d.dislikes,
      user: d.actors[0] || d.studios[0] || 'JavGuru',
      avatar: '',
      tags: d.tags,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach jav.guru video', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createJavGuruRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/search', handleJavGuruSearch);
  router.get('/v1/browse', handleJavGuruBrowse);
  router.get('/v1/video', handleJavGuruVideo);
  router.get('/v1/rating', handleJavGuruRating);
  router.post('/v1/rating', handleJavGuruRating);
  router.get('/v1/tube', handleJavGuruTube);
  router.get('/v1/tube-detail', handleJavGuruTubeDetail);
  return router;
}
