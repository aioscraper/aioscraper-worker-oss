import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const FYPTT_BASE = 'https://fyptt.to';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

interface FypttCard {
  id: string;
  title: string;
  url: string;
  mainurl: string;
  thumbnail: string;
  categories: string[];
  model: string | null;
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

async function fetchFypttHtml(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${FYPTT_BASE}/`,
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

function parseFypttCards(html: string): { items: FypttCard[]; hasNextPage: boolean } {
  const items: FypttCard[] = [];
  const parts = html.split('fl-post-grid-post');
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 3000);
    const classMatch = chunk.match(/^([^"]*)"/);
    const classStr = classMatch?.[1] ?? '';

    const idMatch = classStr.match(/\bpost-(\d+)\b/);
    const categories = [...classStr.matchAll(/\bcategory-([a-z0-9-]+)/gi)].map((m) => m[1]);
    const girlMatch = classStr.match(/\bgirl-([a-z0-9-]+)/i);

    const linkMatch = chunk.match(/<a[^>]+href="(https:\/\/fyptt\.to\/([^"]+))"[^>]*title="([^"]*)"/i)
      || chunk.match(/<a[^>]+title="([^"]*)"[^>]+href="(https:\/\/fyptt\.to\/([^"]+))"/i);

    let url = '';
    let mainurl = '';
    let title = '';
    if (linkMatch) {
      if (linkMatch[1].startsWith('http')) {
        url = linkMatch[1];
        mainurl = linkMatch[2].replace(/\/+$/, '');
        title = decodeHtmlEntities(linkMatch[3] || '').trim();
      } else {
        title = decodeHtmlEntities(linkMatch[1] || '').trim();
        url = linkMatch[2];
        mainurl = linkMatch[3].replace(/\/+$/, '');
      }
    }

    const imgMatch = chunk.match(/<img[^>]+src="([^"]+)"/i);
    const thumbnail = imgMatch?.[1] ?? '';
    const id = idMatch?.[1] ?? (mainurl.split('/')[0] || '');

    if (id && url && title) {
      items.push({
        id,
        title,
        url,
        mainurl,
        thumbnail,
        categories,
        model: girlMatch?.[1] && girlMatch[1] !== 'unknown' ? girlMatch[1] : null,
      });
    }
  }

  const hasNextPage = /class="next page-numbers"|rel="next"/i.test(html);
  return { items, hasNextPage };
}

export async function handleFypttSearch(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required query parameter: s (or q)' }, 400);
  }

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const pagePath = page > 1 ? `/page/${page}/` : '/';
  const targetUrl = `${FYPTT_BASE}${pagePath}?s=${encodeURIComponent(query)}`;

  try {
    const res = await fetchFypttHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `fyptt.to search returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const { items, hasNextPage } = parseFypttCards(html);
    return c.json({
      ok: true,
      platform: 'fyptt',
      query,
      page,
      hasNextPage,
      count: items.length,
      results: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach fyptt.to search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFypttCategory(c: Context<{ Bindings: Env }>) {
  const category = (c.req.query('category') ?? c.req.query('slug') ?? c.req.query('c') ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!category) {
    return c.json({ ok: false, error: 'Missing required query parameter: category (e.g. tiktok-boobs)' }, 400);
  }

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const pageSuffix = page > 1 ? `page/${page}/` : '';
  const targetUrl = `${FYPTT_BASE}/${encodeURIComponent(category)}/${pageSuffix}`;

  try {
    const res = await fetchFypttHtml(targetUrl);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `fyptt.to category returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const html = await res.text();
    const { items, hasNextPage } = parseFypttCards(html);
    return c.json({
      ok: true,
      platform: 'fyptt',
      category,
      page,
      hasNextPage,
      count: items.length,
      results: items,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach fyptt.to category', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function resolveFypttStream(opts: {
  fileid?: string;
  mainurl?: string;
  pageUrl?: string;
}): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  fileid?: string;
  mainurl?: string | null;
  canonicalUrl?: string | null;
  url?: string;
  sources?: Array<{ src: string; type: string }>;
}> {
  let fileid = (opts.fileid ?? '').trim();
  let mainurl = (opts.mainurl ?? '').trim().replace(/^\/+|\/+$/g, '');
  const pageUrl = (opts.pageUrl ?? '').trim();

  if (!fileid && (mainurl || pageUrl)) {
    const targetPage = pageUrl || `${FYPTT_BASE}/${mainurl}/`;
    const extractFileId = (html: string) => {
      const strMatch = html.match(/fypttstr\.php\?([^"'\s<>]+)/i);
      if (strMatch?.[1]) {
        const parsedQs = new URLSearchParams(decodeHtmlEntities(strMatch[1]));
        const fid = (parsedQs.get('fileid') || '').trim();
        const mu = (parsedQs.get('mainurl') || mainurl).trim();
        if (fid) return { fid, mu };
      }
      const directFid = html.match(/(?:[?&;]|&#038;|&amp;)fileid=([A-Za-z0-9_-]+)/i) ||
        html.match(/["']fileid["']\s*[:=]\s*["']([A-Za-z0-9_-]+)["']/i);
      if (directFid?.[1]) {
        return { fid: directFid[1].trim(), mu: mainurl };
      }
      return null;
    };

    const pageRes = await fetchFypttHtml(targetPage);
    if (!pageRes.ok) {
      return { ok: false, status: 502, error: `fyptt.to page returned HTTP ${pageRes.status}` };
    }
    const pageHtml = await pageRes.text();
    let extracted = extractFileId(pageHtml);

    if (!extracted) {
      for (const proxyBase of PROXY_BASES) {
        try {
          const pRes = await fetch(proxyBase + encodeURIComponent(targetPage), {
            headers: {
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              Referer: `${FYPTT_BASE}/`,
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            },
          });
          if (pRes.ok) {
            const pHtml = await pRes.text();
            extracted = extractFileId(pHtml);
            if (extracted) break;
          }
        } catch {}
      }
    }

    if (extracted) {
      fileid = extracted.fid;
      mainurl = extracted.mu;
    } else {
      return {
        ok: false,
        status: 502,
        error: `Could not extract stream fileid from fyptt.to page (${targetPage})`,
      };
    }
  }

  if (!fileid) {
    return {
      ok: false,
      status: 400,
      error: 'Missing required parameter: fileid (with optional mainurl) or id/url/mainurl of the video page',
    };
  }

  const qs = new URLSearchParams({ fileid });
  if (mainurl) qs.set('mainurl', mainurl);

  const res = await fetchFypttHtml(`${FYPTT_BASE}/fypttstr.php?${qs.toString()}`);
  if (!res.ok) {
    return { ok: false, status: 502, error: `fypttstr.php returned HTTP ${res.status}` };
  }
  const html = await res.text();
  const srcMatch = html.match(/<source[^>]+src="([^"]+)"/i);
  const streamUrl = srcMatch?.[1] ? decodeHtmlEntities(srcMatch[1]) : '';
  const canonicalMatch = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);

  if (!streamUrl) {
    return { ok: false, status: 404, error: 'Could not extract video stream URL from fypttstr.php' };
  }

  return {
    ok: true,
    status: 200,
    fileid,
    mainurl: mainurl || null,
    canonicalUrl: canonicalMatch?.[1] ?? null,
    url: streamUrl,
    sources: [{ src: streamUrl, type: 'video/mp4' }],
  };
}

export async function handleFypttVideo(c: Context<{ Bindings: Env }>) {
  const fileid = (c.req.query('fileid') ?? '').trim();
  const idOrMain = (c.req.query('mainurl') ?? c.req.query('id') ?? '').trim();
  const pageUrl = (c.req.query('url') ?? '').trim();

  try {
    const resolved = await resolveFypttStream({ fileid, mainurl: idOrMain, pageUrl });
    if (!resolved.ok) {
      return c.json({ ok: false, error: resolved.error }, resolved.status as 400);
    }
    return c.json({
      ok: true,
      platform: 'fyptt',
      fileid: resolved.fileid,
      mainurl: resolved.mainurl,
      canonicalUrl: resolved.canonicalUrl,
      url: resolved.url,
      sources: resolved.sources,
      video_need_proxy: true,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to resolve fyptt.to video stream', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFypttTube(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  const category = (c.req.query('category') ?? c.req.query('slug') ?? c.req.query('c') ?? '').trim().replace(/^\/+|\/+$/g, '');
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const resolveStreams = c.req.query('resolve') === '1' || c.req.query('resolve') === 'true';
  const rawLimit = Number.parseInt(c.req.query('limit') || (resolveStreams ? '10' : '24'), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, resolveStreams ? 12 : 30) : 24;

  let targetUrl: string;
  if (query) {
    const pagePath = page > 1 ? `/page/${page}/` : '/';
    targetUrl = `${FYPTT_BASE}${pagePath}?s=${encodeURIComponent(query)}`;
  } else if (category) {
    const pageSuffix = page > 1 ? `page/${page}/` : '';
    targetUrl = `${FYPTT_BASE}/${encodeURIComponent(category)}/${pageSuffix}`;
  } else {
    targetUrl = page > 1 ? `${FYPTT_BASE}/page/${page}/` : `${FYPTT_BASE}/`;
  }

  try {
    const res = await fetchFypttHtml(targetUrl);
    if (!res.ok) {
      return c.json({ ok: false, error: `fyptt.to returned HTTP ${res.status}` }, 502);
    }
    const html = await res.text();
    const { items } = parseFypttCards(html);
    const sliced = items.slice(0, limit);

    if (!resolveStreams) {
      return c.json(
        sliced.map((item) => ({
          id: item.mainurl,
          postId: item.id,
          title: item.title,
          type: 'shortz',
          thumbnail: item.thumbnail,
          user: item.model || 'FYPTT',
          categories: item.categories,
        }))
      );
    }

    const resolvedItems = await Promise.all(
      sliced.map(async (item) => {
        try {
          const r = await resolveFypttStream({ mainurl: item.mainurl });
          return {
            id: item.mainurl,
            postId: item.id,
            title: item.title,
            type: 'shortz',
            thumbnail: item.thumbnail,
            url: r.ok ? r.url : '',
            sources: r.ok ? r.sources : [],
            video_need_proxy: true,
            user: item.model || 'FYPTT',
            categories: item.categories,
          };
        } catch {
          return {
            id: item.mainurl,
            postId: item.id,
            title: item.title,
            type: 'shortz',
            thumbnail: item.thumbnail,
            url: '',
            sources: [],
            user: item.model || 'FYPTT',
            categories: item.categories,
          };
        }
      })
    );

    return c.json(resolvedItems);
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach fyptt.to', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleFypttTubeDetail(c: Context<{ Bindings: Env }>) {
  const fileid = (c.req.query('fileid') ?? '').trim();
  const idOrMain = (c.req.query('id') ?? c.req.query('mainurl') ?? '').trim();
  const pageUrl = (c.req.query('url') ?? '').trim();

  try {
    const resolved = await resolveFypttStream({ fileid, mainurl: idOrMain, pageUrl });
    if (!resolved.ok) {
      return c.json({ ok: false, error: resolved.error }, resolved.status as 400);
    }
    return c.json({
      id: resolved.mainurl || resolved.fileid,
      type: 'shortz',
      url: resolved.url,
      sources: resolved.sources,
      video_need_proxy: true,
      user: 'FYPTT',
      avatar: '',
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to resolve fyptt.to video stream', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createFypttRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/search', handleFypttSearch);
  router.get('/v1/category', handleFypttCategory);
  router.get('/v1/video', handleFypttVideo);
  router.get('/v1/tube', handleFypttTube);
  router.get('/v1/tube-detail', handleFypttTubeDetail);
  return router;
}
