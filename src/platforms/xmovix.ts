import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

type XmovixLang = 'en' | 'ru' | 'de';

function resolveXmovixBase(
  rawDomain: string | undefined,
  rawLang: string | undefined
): { baseUrl: string; host: string; lang: XmovixLang } {
  const d = (rawDomain || 'hd').trim().toLowerCase();
  const host = d === 'main' || d === 'xmovix.net' || d === 'nohd' ? 'xmovix.net' : 'hd.xmovix.net';

  const l = (rawLang || 'en').trim().toLowerCase();
  const lang: XmovixLang = l === 'ru' || l === 'russian' ? 'ru' : l === 'de' || l === 'deutsch' ? 'de' : 'en';

  return { baseUrl: `https://${host}`, host, lang };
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

async function fetchXmovix(targetUrl: string, baseUrl: string, init?: RequestInit): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${baseUrl}/`,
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
      const res = await fetch(url, { ...init, method, headers, signal: AbortSignal.timeout(8000) });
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

interface XmovixCard {
  id: string;
  slug: string;
  title: string;
  url: string;
  thumbnail: string;
}

function parseXmovixCards(html: string, baseUrl: string): XmovixCard[] {
  const items: XmovixCard[] = [];
  const seen = new Set<string>();
  const parts = html.split('<div class="short ');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const linkMatch = chunk.match(/href="(https?:\/\/[^"]+\/\d+-[^"]+\.html|\/[^"]+\/\d+-[^"]+\.html)"/i);
    if (!linkMatch) continue;

    const rawUrl = linkMatch[1];
    const url = rawUrl.startsWith('http') ? rawUrl : `${baseUrl}${rawUrl}`;
    if (seen.has(url)) continue;
    seen.add(url);

    let slug = url;
    try {
      const u = new URL(url);
      slug = u.pathname.replace(/^\/(?:en|ru|de)\//i, '').replace(/^\/+/, '');
    } catch {
      // keep url
    }
    const idMatch = slug.match(/(\d+)-[^/]+\.html$/i);
    const id = idMatch?.[1] || slug;

    const imgMatch = chunk.match(/<img[^>]+(?:data-src|src)="([^"]+)"/i);
    let thumbnail = imgMatch?.[1] || '';
    if (thumbnail.startsWith('/')) thumbnail = `${baseUrl}${thumbnail}`;

    const titleMatch =
      chunk.match(/class="th-title"[^>]*>([^<]+)</i) ||
      chunk.match(/alt="([^"]+)"/i);
    const title = decodeHtmlEntities(titleMatch?.[1] || slug).trim();

    items.push({ id, slug, title, url, thumbnail });
  }

  return items;
}

function resolveDetailUrl(rawId: string, baseUrl: string, lang: XmovixLang): string {
  const trimmed = rawId.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.replace(/^\/+/, '');
  if (/^(?:en|ru|de)\//i.test(clean)) return `${baseUrl}/${clean}`;
  return `${baseUrl}/${lang}/${clean}`;
}

async function fetchXmovixVideoDetails(rawId: string, baseUrl: string, lang: XmovixLang) {
  const targetUrl = resolveDetailUrl(rawId, baseUrl, lang);
  const res = await fetchXmovix(targetUrl, baseUrl);
  if (!res.ok) {
    return { ok: false as const, status: res.status === 404 ? 404 : 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();

  const titleRaw =
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
    html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1] ||
    '';
  const title = decodeHtmlEntities(titleRaw.replace(/<small>[\s\S]*?<\/small>/gi, '').replace(/<[^>]+>/g, '')).trim();

  const thumbnail =
    html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] || '';
  const description = decodeHtmlEntities(
    html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1] || ''
  ).trim();

  const embeds: Array<{ label: string; url: string; type: string }> = [];
  const seen = new Set<string>();
  const addEmbed = (url: string) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    let hostLabel = 'embed';
    try {
      hostLabel = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      // ignore
    }
    embeds.push({ label: hostLabel, url, type: 'embed' });
  };

  for (const m of html.matchAll(/(?:s\d*|iframe)\.src\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
    addEmbed(m[1]);
  }
  for (const m of html.matchAll(/<iframe[^>]+src=["'](https?:\/\/[^"']+)["']/gi)) {
    addEmbed(m[1]);
  }

  let slug = rawId;
  try {
    slug = new URL(targetUrl).pathname.replace(/^\/(?:en|ru|de)\//i, '').replace(/^\/+/, '');
  } catch {
    // ignore
  }

  return {
    ok: true as const,
    slug,
    title,
    thumbnail,
    description,
    url: embeds[0]?.url || '',
    pageUrl: targetUrl,
    embed: 1,
    sources: embeds,
  };
}

async function runXmovixSearch(
  query: string,
  baseUrl: string,
  lang: XmovixLang,
  page: number
) {
  const form = new FormData();
  form.append('do', 'search');
  form.append('subaction', 'search');
  form.append('story', query);
  if (page > 1) {
    form.append('search_start', String(page));
    form.append('full_search', '0');
    form.append('result_from', String((page - 1) * 24 + 1));
  }

  const targetUrl = `${baseUrl}/index.php?do=search&lang=${lang}`;
  const res = await fetchXmovix(targetUrl, baseUrl, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    return { ok: false as const, status: 502, error: `${targetUrl} returned HTTP ${res.status}` };
  }
  const html = await res.text();
  const items = parseXmovixCards(html, baseUrl);
  return { ok: true as const, items, targetUrl };
}

export async function handleXmovixSearch(c: Context<{ Bindings: Env }>) {
  const body = c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, any>) : {};
  const query = String(body.q ?? body.story ?? body.s ?? c.req.query('q') ?? c.req.query('story') ?? c.req.query('s') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required parameter: q (or story)' }, 400);
  }

  const { baseUrl, host, lang } = resolveXmovixBase(
    String(body.domain ?? c.req.query('domain') ?? c.req.query('site') ?? 'hd'),
    String(body.lang ?? c.req.query('lang') ?? 'en')
  );
  const rawPage = Number.parseInt(String(body.page ?? c.req.query('page') ?? '1'), 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  try {
    const res = await runXmovixSearch(query, baseUrl, lang, page);
    if (!res.ok) {
      return c.json({ ok: false, error: res.error }, 502);
    }
    return c.json({
      ok: true,
      platform: 'xmovix',
      domain: host,
      lang,
      query,
      page,
      count: res.items.length,
      results: res.items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xmovix', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleXmovixVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('url') ?? c.req.query('id') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: url (or id, slug)' }, 400);
  }
  const { baseUrl, host, lang } = resolveXmovixBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );

  try {
    const details = await fetchXmovixVideoDetails(rawId, baseUrl, lang);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    const { ok: _ok, ...rest } = details;
    return c.json({
      ok: true,
      platform: 'xmovix',
      domain: host,
      lang,
      ...rest,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xmovix video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleXmovixTube(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('s') ?? c.req.query('q') ?? c.req.query('story') ?? '').trim();
  const { baseUrl, lang } = resolveXmovixBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  try {
    let items: XmovixCard[];
    if (query) {
      const res = await runXmovixSearch(query, baseUrl, lang, page);
      if (!res.ok) return c.json({ ok: false, error: res.error }, 502);
      items = res.items;
    } else {
      const listingUrl = page > 1 ? `${baseUrl}/${lang}/page/${page}/` : `${baseUrl}/${lang}/`;
      const res = await fetchXmovix(listingUrl, baseUrl);
      if (!res.ok) return c.json({ ok: false, error: `${listingUrl} returned HTTP ${res.status}` }, 502);
      items = parseXmovixCards(await res.text(), baseUrl);
    }

    return c.json(
      items.map((v) => ({
        id: v.slug,
        postId: v.id,
        title: v.title,
        type: 'video',
        thumbnail: v.thumbnail,
      }))
    );
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xmovix', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleXmovixTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('slug') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or slug, url)' }, 400);
  }
  const { baseUrl, lang } = resolveXmovixBase(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('lang')
  );

  try {
    const details = await fetchXmovixVideoDetails(rawId, baseUrl, lang);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error }, details.status as 404);
    }
    return c.json({
      id: details.slug,
      title: details.title,
      url: details.url,
      embed: 1,
      sources: details.sources,
      thumbnail: details.thumbnail,
      views: null,
      likes: null,
      dislikes: null,
      user: 'Xmovix',
      avatar: '',
      description: details.description,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xmovix video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createXmovixRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/search', handleXmovixSearch);
  r.post('/v1/search', handleXmovixSearch);
  r.get('/v1/video', handleXmovixVideo);
  r.get('/v1/tube', handleXmovixTube);
  r.get('/v1/tube-detail', handleXmovixTubeDetail);
  return r;
}
