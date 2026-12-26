import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const MILFNUT_BASE = 'https://milfnut.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#8211;/g, (m) => (m === '&#8211;' ? '–' : "'"))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

interface SiteConfig {
  platform: string;
  baseUrl: string;
  host: string;
  userLabel: string;
}

async function fetchSiteHtml(targetUrl: string, baseUrl: string): Promise<Response> {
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

interface MilfNutVideo {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
  duration: string | null;
  isHD: boolean;
}

function parseMilfNutVideos(html: string, host = 'milfnut.com'): MilfNutVideo[] {
  const items: MilfNutVideo[] = [];
  const seen = new Set<string>();
  const parts = html.split('<article ');
  const escapedHost = host.replace(/\./g, '\\.');
  const linkRe = new RegExp(`<a\\s+href="(https?:\\/\\/${escapedHost}\\/([^"/?#]+)\\/?)"`, 'i');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 2200);
    if (!chunk.includes('thumb-block')) continue;
    const linkMatch = chunk.match(linkRe);
    if (!linkMatch) continue;

    const url = linkMatch[1];
    const slug = linkMatch[2];
    if (slug === 'category' || slug === 'actor' || slug === 'tag' || seen.has(slug)) continue;
    seen.add(slug);

    const postIdMatch = chunk.match(/data-(?:rtsc-)?post-id="(\d+)"/i) || chunk.match(/id="post-(\d+)"/i);
    const thumbMatch =
      chunk.match(/data-main-thumb="([^"]+)"/i) ||
      chunk.match(/data-lazy-src="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="(https?:\/\/[^"]+)"/i);
    const titleMatch =
      chunk.match(/<header class="entry-header"[^>]*>[\s\S]*?<span>([\s\S]*?)<\/span>/i) ||
      chunk.match(/title="([^"]+)"/i);
    const durMatch = chunk.match(/<span class="duration"[^>]*>[\s\S]*?<\/i>\s*([^<]+)/i);

    items.push({
      id: postIdMatch?.[1] || slug,
      slug,
      title: decodeHtmlEntities((titleMatch?.[1] || slug).replace(/<[^>]+>/g, '')).trim(),
      url,
      thumbnail: thumbMatch?.[1] || '',
      duration: durMatch?.[1]?.trim() || null,
      isHD: chunk.includes('hd-video'),
    });
  }

  return items;
}

function parseMilfNutEntities(html: string, kind: 'category' | 'actor', host = 'milfnut.com') {
  const items: Array<{ slug: string; name: string; url: string; thumbnail: string }> = [];
  const seen = new Set<string>();
  const parts = html.split('<article ');
  const escapedHost = host.replace(/\./g, '\\.');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const re = new RegExp(`<a\\s+href="(https?:\\/\\/${escapedHost}\\/${kind}\\/([^"/?#]+)\\/?)"[^>]*title="([^"]*)"`, 'i');
    const m = chunk.match(re);
    if (!m) continue;

    const url = m[1];
    const slug = m[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const imgMatch =
      chunk.match(/data-lazy-srcset="([^"\s,]+)/i) ||
      chunk.match(/data-lazy-src="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="(https?:\/\/[^"]+)"/i);

    items.push({
      slug,
      name: decodeHtmlEntities(m[3] || slug).trim(),
      url,
      thumbnail: imgMatch?.[1] || '',
    });
  }

  return items;
}

async function fetchMilfNutVideoDetails(rawId: string, cfg: SiteConfig) {
  const trimmed = rawId.trim();
  const targetUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${cfg.baseUrl}/${trimmed.replace(/^\/+|\/+$/g, '')}/`;

  const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
  if (!res.ok) {
    return { ok: false as const, status: res.status === 404 ? 404 : 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();

  const sources: Array<{ quality: string; url: string; type: string }> = [];
  const seen = new Set<string>();
  const addSource = (url: string) => {
    const clean = decodeHtmlEntities(url).replace(/&quot;$/i, '').trim();
    if (!clean || !/^https?:\/\//i.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    const isHls = clean.includes('.m3u8');
    sources.push({ quality: isHls ? 'auto' : 'mp4', url: clean, type: isHls ? 'hls' : 'mp4' });
  };

  for (const m of html.matchAll(/https?:\/\/[^"'\s&]+?\.(?:m3u8|mp4)(?:\?[^"'\s&]*)?/gi)) {
    if (m[0].includes(`${cfg.host}/wp-content`)) continue;
    addSource(m[0]);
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

  let slug = trimmed;
  try {
    slug = new URL(targetUrl).pathname.replace(/^\/+|\/+$/g, '');
  } catch {
    // ignore
  }

  return {
    ok: true as const,
    slug,
    title,
    description,
    url: sources[0]?.url || '',
    pageUrl: targetUrl,
    thumbnail,
    sources,
    related: parseMilfNutVideos(html, cfg.host).filter((v) => v.slug !== slug).slice(0, 12),
  };
}

function createWpNutRoutes(cfg: SiteConfig) {
  const r = new Hono<{ Bindings: Env }>();

  r.get('/v1/search', async (c) => {
    const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
    if (!q) return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const targetUrl =
      page > 1 ? `${cfg.baseUrl}/page/${page}/?s=${encodeURIComponent(q)}` : `${cfg.baseUrl}/?s=${encodeURIComponent(q)}`;

    try {
      const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const videos = parseMilfNutVideos(await res.text(), cfg.host);
      return c.json({ ok: true, platform: cfg.platform, query: q, page, count: videos.length, videos });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/videos', async (c) => {
    const filter = (c.req.query('filter') ?? 'latest').trim().toLowerCase();
    const section = (c.req.query('section') ?? '').trim().toLowerCase();
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const targetUrl =
      section === 'trending'
        ? page > 1
          ? `${cfg.baseUrl}/category/trending/page/${page}/`
          : `${cfg.baseUrl}/category/trending/`
        : page > 1
          ? `${cfg.baseUrl}/page/${page}/?filter=${encodeURIComponent(filter)}`
          : `${cfg.baseUrl}/?filter=${encodeURIComponent(filter)}`;

    try {
      const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const videos = parseMilfNutVideos(await res.text(), cfg.host);
      return c.json({ ok: true, platform: cfg.platform, section: section || filter, page, count: videos.length, videos });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/categories', async (c) => {
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const targetUrl = page > 1 ? `${cfg.baseUrl}/categories/page/${page}/` : `${cfg.baseUrl}/categories/`;
    try {
      const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const categories = parseMilfNutEntities(await res.text(), 'category', cfg.host);
      return c.json({ ok: true, platform: cfg.platform, page, count: categories.length, categories });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/pornstars', async (c) => {
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const targetUrl = page > 1 ? `${cfg.baseUrl}/pornstars/page/${page}/` : `${cfg.baseUrl}/pornstars/`;
    try {
      const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const pornstars = parseMilfNutEntities(await res.text(), 'actor', cfg.host);
      return c.json({ ok: true, platform: cfg.platform, page, count: pornstars.length, pornstars });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  const handleArchive = async (c: Context<{ Bindings: Env }>, kind: 'category' | 'actor') => {
    const slug = (c.req.query('slug') ?? c.req.query(kind) ?? '').trim();
    if (!slug) return c.json({ ok: false, error: 'Missing required query parameter: slug' }, 400);
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const targetUrl =
      page > 1
        ? `${cfg.baseUrl}/${kind}/${encodeURIComponent(slug)}/page/${page}/`
        : `${cfg.baseUrl}/${kind}/${encodeURIComponent(slug)}/`;

    try {
      const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
      const videos = parseMilfNutVideos(await res.text(), cfg.host);
      return c.json({ ok: true, platform: cfg.platform, kind, slug, page, count: videos.length, videos });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  };

  r.get('/v1/category', (c) => handleArchive(c, 'category'));
  r.get('/v1/actor', (c) => handleArchive(c, 'actor'));

  r.get('/v1/video', async (c) => {
    const rawId = (c.req.query('slug') ?? c.req.query('url') ?? c.req.query('id') ?? '').trim();
    if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: slug (or url, id)' }, 400);
    try {
      const details = await fetchMilfNutVideoDetails(rawId, cfg);
      if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
      const { ok: _ok, ...rest } = details;
      return c.json({ ok: true, platform: cfg.platform, ...rest });
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host} video page`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/tube', async (c) => {
    const q = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
    const filter = (c.req.query('filter') ?? 'latest').trim().toLowerCase();
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const targetUrl = q
      ? page > 1
        ? `${cfg.baseUrl}/page/${page}/?s=${encodeURIComponent(q)}`
        : `${cfg.baseUrl}/?s=${encodeURIComponent(q)}`
      : page > 1
        ? `${cfg.baseUrl}/page/${page}/?filter=${encodeURIComponent(filter)}`
        : `${cfg.baseUrl}/?filter=${encodeURIComponent(filter)}`;

    try {
      const res = await fetchSiteHtml(targetUrl, cfg.baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${targetUrl} returned HTTP ${res.status}` }, 502);
      const videos = parseMilfNutVideos(await res.text(), cfg.host);
      return c.json(
        videos.map((v) => ({
          id: v.slug,
          postId: v.id,
          title: v.title,
          type: 'video',
          thumbnail: v.thumbnail,
          duration: v.duration,
        }))
      );
    } catch (err) {
      return c.json({ ok: false, error: `Failed to reach ${cfg.host}`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  r.get('/v1/tube-detail', async (c) => {
    const rawId = (c.req.query('id') ?? c.req.query('slug') ?? c.req.query('url') ?? '').trim();
    if (!rawId) return c.json({ ok: false, error: 'Missing required query parameter: id (or slug, url)' }, 400);
    try {
      const details = await fetchMilfNutVideoDetails(rawId, cfg);
      if (!details.ok) return c.json({ ok: false, error: details.error }, details.status as 404);
      return c.json({
        id: details.slug,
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
      return c.json({ ok: false, error: `Failed to reach ${cfg.host} video page`, details: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  return r;
}

export function createMilfNutRoutes() {
  return createWpNutRoutes({
    platform: 'milfnut',
    baseUrl: MILFNUT_BASE,
    host: 'milfnut.com',
    userLabel: 'MilfNut',
  });
}

export function createFapNutRoutes() {
  return createWpNutRoutes({
    platform: 'fapnut',
    baseUrl: 'https://fapnut.net',
    host: 'fapnut.net',
    userLabel: 'FapNut',
  });
}
