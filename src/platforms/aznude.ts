import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

interface AZSiteConfig {
  platform: 'aznude' | 'azmen';
  baseUrl: string;
  userLabel: string;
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

async function fetchAZHtml(targetUrl: string, baseUrl: string): Promise<Response> {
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
      const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(8500) });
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

function absolutize(url: string, baseUrl: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('//')) return `https:${url}`;
  return `${baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
}

function parseAZVideos(html: string, baseUrl: string) {
  const items: Array<{
    id: string;
    title: string;
    url: string;
    thumbnail: string;
    duration: string | null;
    celeb: string | null;
    celebUrl: string | null;
  }> = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="media-list-item video-list-item"');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 2200);
    const linkMatch = chunk.match(/href="([^"]*\/az[a-z]*cdn\/[^"]+\.html)"/i);
    if (!linkMatch) continue;
    const url = absolutize(linkMatch[1], baseUrl);
    if (seen.has(url)) continue;
    seen.add(url);

    let id = url;
    try {
      id = new URL(url).pathname.replace(/^\/+/, '');
    } catch {
      // ignore
    }

    const imgMatch =
      chunk.match(/data-thumb="([^"]+)"/i) ||
      chunk.match(/<img[^>]+(?:data-src|src)="([^"]+)"/i);
    const durMatch = chunk.match(/<span class="video-timestamp">([^<]+)<\/span>/i);
    const titleMatch =
      chunk.match(/class="video-title"[^>]*>([\s\S]*?)<\/a>/i) ||
      chunk.match(/<img[^>]+alt="([^"]+)"/i);
    const celebMatch = chunk.match(/class="video-celebs"[^>]*>[\s\S]*?<a\s+href="([^"]+)"[^>]*>([^<]+)<\/a>/i);

    items.push({
      id,
      title: decodeHtmlEntities((titleMatch?.[1] || id).replace(/<[^>]+>/g, '')).trim(),
      url,
      thumbnail: imgMatch?.[1] ? absolutize(imgMatch[1], baseUrl) : '',
      duration: durMatch?.[1]?.trim() || null,
      celeb: celebMatch?.[2] ? decodeHtmlEntities(celebMatch[2]).trim() : null,
      celebUrl: celebMatch?.[1] ? absolutize(celebMatch[1], baseUrl) : null,
    });
  }

  return items;
}

function parseAZGenericItems(html: string, baseUrl: string) {
  const items: Array<{ title: string; url: string; thumbnail: string; kind: string }> = [];
  const seen = new Set<string>();
  const matches = html.matchAll(/<a[^>]+href="([^"]*\/(?:view\/(?:celeb|movie|story|playlist)|tags\/vids|az[a-z]*cdn)\/[^"]+\.html)"[^>]*>([\s\S]{0,400}?)<\/a>/gi);

  for (const m of matches) {
    const url = absolutize(m[1], baseUrl);
    if (seen.has(url)) continue;
    seen.add(url);

    const inner = m[2];
    const imgMatch = inner.match(/<img[^>]+(?:data-src|src)="([^"]+)"/i);
    const titleAttr = m[0].match(/title="([^"]+)"/i)?.[1];
    const textTitle = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const title = decodeHtmlEntities(titleAttr || textTitle || url).trim();
    if (!title && !imgMatch) continue;

    let kind = 'item';
    if (url.includes('/view/celeb/')) kind = 'celeb';
    else if (url.includes('/view/movie/')) kind = 'movie';
    else if (url.includes('/view/story/')) kind = 'story';
    else if (url.includes('/view/playlist/')) kind = 'playlist';
    else if (url.includes('/tags/vids/')) kind = 'tag';
    else if (/\/az[a-z]*cdn\//i.test(url)) kind = 'video';

    items.push({
      title,
      url,
      thumbnail: imgMatch?.[1] ? absolutize(imgMatch[1], baseUrl) : '',
      kind,
    });
  }

  return items;
}

async function fetchAZVideoDetails(rawId: string, baseUrl: string) {
  const trimmed = rawId.trim();
  const targetUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${baseUrl}/${trimmed.replace(/^\/+/, '')}`;

  const res = await fetchAZHtml(targetUrl, baseUrl);
  if (!res.ok) {
    return { ok: false as const, status: res.status === 404 ? 404 : 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();

  const sources: Array<{ quality: string; url: string; type: string }> = [];
  const seen = new Set<string>();
  const addSource = (quality: string, url: string, type: string) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    sources.push({ quality, url, type });
  };

  for (const m of html.matchAll(/https?:\/\/[^"'\s]+\.m3u8(?:\?[^"'\s]*)?/gi)) {
    addSource('auto', m[0], 'hls');
  }
  for (const m of html.matchAll(/https?:\/\/[^"'\s]+\.mp4(?:\?[^"'\s]*)?/gi)) {
    const u = m[0];
    const qMatch = u.match(/_(hd|hi|lo|\d{3,4}p)\.mp4/i);
    const quality = qMatch ? qMatch[1].toLowerCase() : 'mp4';
    addSource(quality, u, 'mp4');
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

  let id = trimmed;
  try {
    id = new URL(targetUrl).pathname.replace(/^\/+/, '');
  } catch {
    // ignore
  }

  return {
    ok: true as const,
    id,
    title,
    description,
    url: sources.find((s) => s.type === 'hls')?.url || sources[0]?.url || '',
    pageUrl: targetUrl,
    thumbnail,
    sources,
    related: parseAZVideos(html, baseUrl).filter((v) => v.id !== id).slice(0, 12),
  };
}

function createAZSiteRoutes(cfg: AZSiteConfig) {
  const r = new Hono<{ Bindings: Env }>();

  r.get('/v1/search', async (c) => {
    const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
    if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);

    const type = (c.req.query('type') ?? 'all').trim().toLowerCase();
    const sort = (c.req.query('sort') ?? '').trim().toLowerCase();
    const page = (c.req.query('page') ?? '1').trim();

    const qs = new URLSearchParams({ q });
    if (sort) qs.set('sort', sort);
    if (Number(page) > 1) qs.set('page', page);

    const targetUrl = `${cfg.baseUrl}/search.html?${qs.toString()}`;
    try {
      const res = await fetchAZHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const html = await res.text();
      const videos = parseAZVideos(html, cfg.baseUrl);
      const items = parseAZGenericItems(html, cfg.baseUrl);
      const filteredItems =
        type === 'celeb' || type === 'celebs'
          ? items.filter((i) => i.kind === 'celeb')
          : type === 'story' || type === 'stories'
            ? items.filter((i) => i.kind === 'story')
            : type === 'movie' || type === 'movies'
              ? items.filter((i) => i.kind === 'movie')
              : items;

      return c.json({
        ok: true,
        platform: cfg.platform,
        query: q,
        type,
        sort: sort || null,
        page: Number(page) || 1,
        videosCount: videos.length,
        itemsCount: filteredItems.length,
        videos,
        items: filteredItems,
      });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.baseUrl}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/browse', async (c) => {
    const section = (c.req.query('section') ?? 'videos').trim().toLowerCase();
    const sort = (c.req.query('sort') ?? (section === 'images' || section === 'playlists' ? 'recent' : 'trending')).trim().toLowerCase();
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const targetUrl = `${cfg.baseUrl}/browse/${encodeURIComponent(section)}/${encodeURIComponent(sort)}/${page}.html`;
    try {
      const res = await fetchAZHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
      const html = await res.text();
      const videos = parseAZVideos(html, cfg.baseUrl);
      const items = parseAZGenericItems(html, cfg.baseUrl);
      return c.json({
        ok: true,
        platform: cfg.platform,
        section,
        sort,
        page,
        videosCount: videos.length,
        itemsCount: items.length,
        videos,
        items,
      });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.baseUrl}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/tags', async (c) => {
    const tag = (c.req.query('tag') ?? '').trim();
    const letter = (c.req.query('letter') ?? 'a').trim().toLowerCase();
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const targetUrl = tag
      ? `${cfg.baseUrl}/tags/vids/${encodeURIComponent(tag)}/${page}.html`
      : `${cfg.baseUrl}/browse/tags/${encodeURIComponent(letter)}/${page}.html`;

    try {
      const res = await fetchAZHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
      const html = await res.text();
      const videos = parseAZVideos(html, cfg.baseUrl);
      const items = parseAZGenericItems(html, cfg.baseUrl);
      return c.json({
        ok: true,
        platform: cfg.platform,
        tag: tag || null,
        letter: tag ? null : letter,
        page,
        videosCount: videos.length,
        itemsCount: items.length,
        videos,
        items,
      });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.baseUrl}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/video', async (c) => {
    const rawId = (c.req.query('url') ?? c.req.query('id') ?? c.req.query('slug') ?? '').trim();
    if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: url (or id, slug)' }, 400);
    try {
      const details = await fetchAZVideoDetails(rawId, cfg.baseUrl);
      if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
      const { ok: _ok, ...rest } = details;
      return c.json({ ok: true, platform: cfg.platform, ...rest });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.baseUrl} video page`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

function durationToSeconds(dur: string | null): number | null {
  if (!dur) return null;
  const parts = dur.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

  r.get('/v1/tube', async (c) => {
    const q = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
    const sort = (c.req.query('sort') ?? 'trending').trim().toLowerCase();
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const targetUrl = q
      ? `${cfg.baseUrl}/search.html?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`
      : `${cfg.baseUrl}/browse/videos/${encodeURIComponent(sort)}/${page}.html`;

    try {
      const res = await fetchAZHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const videos = parseAZVideos(await res.text(), cfg.baseUrl);
      return c.json(
        videos.map((v) => {
          const secs = durationToSeconds(v.duration);
          return {
            id: v.id,
            title: v.title,
            type: secs !== null && secs < 60 ? 'shortz' : 'video',
            thumbnail: v.thumbnail,
            duration: v.duration,
            user: v.celeb || cfg.userLabel,
          };
        })
      );
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.baseUrl}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/tube-detail', async (c) => {
    const rawId = (c.req.query('id') ?? c.req.query('url') ?? c.req.query('slug') ?? '').trim();
    if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or url, slug)' }, 400);
    try {
      const details = await fetchAZVideoDetails(rawId, cfg.baseUrl);
      if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
      return c.json({
        id: details.id,
        title: details.title,
        url: details.url,
        sources: details.sources,
        thumbnail: details.thumbnail,
        views: null,
        likes: null,
        dislikes: null,
        user: cfg.userLabel,
        avatar: '',
        description: details.description,
      });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.baseUrl} video page`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  return r;
}

export function createAZNudeRoutes() {
  return createAZSiteRoutes({
    platform: 'aznude',
    baseUrl: 'https://www.aznude.com',
    userLabel: 'AZNude',
  });
}

export function createAZMenRoutes() {
  return createAZSiteRoutes({
    platform: 'azmen',
    baseUrl: 'https://www.azmen.com',
    userLabel: 'AZMen',
  });
}
