import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const KK_BASE = 'https://kkstories.com';
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

const VALID_SORTS = new Set(['latest', 'views', 'likes', 'comments']);

function decodeHtml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function stripTags(html: string): string {
  return decodeHtml(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}

function toAbsUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return '';
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) return pathOrUrl;
  return `${KK_BASE}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

async function fetchKkHtml(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9,ml;q=0.8',
    Referer: `${KK_BASE}/`,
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

function parseStoryRows(html: string) {
  const items: Array<{
    slug: string;
    title: string;
    url: string;
    author: string | null;
    date: string | null;
  }> = [];
  const seen = new Set<string>();
  const parts = html.split('<article class="story-row');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const hrefMatch = chunk.match(/<a[^>]+href="([^"]*\/story\/([^"/?#]+)\/?)"/i);
    if (!hrefMatch) continue;
    const url = toAbsUrl(hrefMatch[1]);
    const slug = hrefMatch[2];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const titleMatch = chunk.match(/class="story-row__title"[^>]*>([\s\S]*?)<\/span>/i);
    const title = titleMatch ? stripTags(titleMatch[1]) : slug;

    const metaMatch = chunk.match(/class="story-row__meta"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/i)
      || chunk.match(/class="story-row__meta"[^>]*>([\s\S]*?)<\/a>/i);
    const metaSpans = metaMatch
      ? [...metaMatch[1].matchAll(/<span(?![^>]*aria-hidden)[^>]*>([\s\S]*?)<\/span>/gi)].map((m) => stripTags(m[1])).filter(Boolean)
      : [];

    items.push({
      slug,
      title,
      url,
      author: metaSpans[0] || null,
      date: metaSpans[1] || null,
    });
  }

  return items;
}

function parseBookCards(html: string) {
  const items: Array<{
    slug: string;
    type: 'cartoon' | 'pdf';
    title: string;
    url: string;
    thumbnail: string;
  }> = [];
  const seen = new Set<string>();
  const parts = html.split('<article class="pdf-book-card');

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 1800);
    const linkMatch = chunk.match(/href="([^"]*\/(kambi-cartoon|pdf-novels)\/([^"/?#]+)\/?)"/i);
    if (!linkMatch) continue;
    const url = toAbsUrl(linkMatch[1]);
    const type = linkMatch[2] === 'kambi-cartoon' ? 'cartoon' : 'pdf';
    const slug = linkMatch[3];
    if (seen.has(slug)) continue;
    seen.add(slug);

    const titleMatch = chunk.match(/aria-label="([^"]+)"/i)
      || chunk.match(/<strong>\s*<a[^>]*>([\s\S]*?)<\/a>\s*<\/strong>/i);
    const imgMatch = chunk.match(/<img[^>]+src="([^"]+)"/i);

    items.push({
      slug,
      type,
      title: titleMatch ? decodeHtml(stripTags(titleMatch[1])) : slug,
      url,
      thumbnail: imgMatch?.[1] ? toAbsUrl(imgMatch[1]) : '',
    });
  }

  return items;
}

function hasNextPage(html: string): boolean {
  return /rel="next"|>\s*Next\s*<|page=\d+/i.test(html);
}

export async function handleKkHome(c: Context<{ Bindings: Env }>) {
  try {
    const res = await fetchKkHtml(`${KK_BASE}/`);
    if (!res.ok) return c.json({ ok: false, error: `kkstories.com returned HTTP ${res.status}` }, 502);
    const html = await res.text();

    const stories = parseStoryRows(html);
    const picks: Array<{ rank: number; slug: string; title: string; url: string; views: string | null }> = [];
    const rankRegex = /<a\s+class="rank-row"\s+href="([^"]*\/story\/([^"/?#]+)\/?)"[^>]*>[\s\S]*?class="rank-number"[^>]*>(\d+)<\/span>[\s\S]*?<strong>([\s\S]*?)<\/strong>(?:[\s\S]*?class="rank-views"[\s\S]*?<span>([^<]+)<\/span>)?/gi;
    let rm: RegExpExecArray | null;
    while ((rm = rankRegex.exec(html)) !== null) {
      picks.push({
        rank: Number(rm[3]),
        slug: rm[2],
        title: stripTags(rm[4]),
        url: toAbsUrl(rm[1]),
        views: rm[5]?.trim() || null,
      });
    }

    return c.json({
      ok: true,
      platform: 'kkstories',
      storiesCount: stories.length,
      stories,
      readersPicks: picks,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach kkstories.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleKkLibrary(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  const rawSort = (c.req.query('sort') ?? 'latest').trim().toLowerCase();
  const sort = VALID_SORTS.has(rawSort) ? rawSort : 'latest';
  const category = (c.req.query('category') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const qs = new URLSearchParams();
  if (q) qs.set('q', q);
  qs.set('sort', sort);
  if (category) qs.set('category', category);
  if (page > 1) qs.set('page', String(page));

  try {
    const res = await fetchKkHtml(`${KK_BASE}/library/?${qs.toString()}`);
    if (!res.ok) return c.json({ ok: false, error: `kkstories.com/library returned HTTP ${res.status}` }, 502);
    const html = await res.text();
    const results = parseStoryRows(html);

    return c.json({
      ok: true,
      platform: 'kkstories',
      query: q || null,
      sort,
      category: category || null,
      page,
      hasNextPage: hasNextPage(html),
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach kkstories.com/library', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function handleKkBookList(c: Context<{ Bindings: Env }>, section: 'kambi-cartoon' | 'pdf-novels') {
  const q = (c.req.query('q') ?? c.req.query('s') ?? '').trim();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const qs = new URLSearchParams();
  if (q) qs.set('q', q);
  if (page > 1) qs.set('page', String(page));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  try {
    const res = await fetchKkHtml(`${KK_BASE}/${section}/${suffix}`);
    if (!res.ok) return c.json({ ok: false, error: `kkstories.com/${section} returned HTTP ${res.status}` }, 502);
    const html = await res.text();
    const results = parseBookCards(html);
    return c.json({
      ok: true,
      platform: 'kkstories',
      section,
      query: q || null,
      page,
      hasNextPage: hasNextPage(html),
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: `Failed to reach kkstories.com/${section}`, details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleKkAuthors(c: Context<{ Bindings: Env }>) {
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const suffix = page > 1 ? `?page=${page}` : '';

  try {
    const res = await fetchKkHtml(`${KK_BASE}/authors/${suffix}`);
    if (!res.ok) return c.json({ ok: false, error: `kkstories.com/authors returned HTTP ${res.status}` }, 502);
    const html = await res.text();
    const authors: Array<{ slug: string; name: string; url: string; stats: string[] }> = [];
    const seen = new Set<string>();
    const parts = html.split('<article class="author-card');

    for (let i = 1; i < parts.length; i++) {
      const chunk = parts[i].slice(0, 1600);
      const hrefMatch = chunk.match(/<a[^>]+href="([^"]*\/author\/([^"/?#]+)\/?)"/i);
      if (!hrefMatch) continue;
      const url = toAbsUrl(hrefMatch[1]);
      const slug = hrefMatch[2];
      if (seen.has(slug)) continue;
      seen.add(slug);

      const nameMatch = chunk.match(/<strong>([\s\S]*?)<\/strong>/i);
      const statsBlock = chunk.match(/class="author-card-stats"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/i);
      const stats = statsBlock
        ? [...statsBlock[1].matchAll(/<span>(?:<svg[\s\S]*?<\/svg>)?([^<]+)<\/span>/gi)].map((m) => stripTags(m[1])).filter(Boolean)
        : [];

      authors.push({
        slug,
        name: nameMatch ? stripTags(nameMatch[1]) : slug,
        url,
        stats,
      });
    }

    return c.json({
      ok: true,
      platform: 'kkstories',
      page,
      hasNextPage: hasNextPage(html),
      count: authors.length,
      results: authors,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach kkstories.com/authors', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleKkAuthorDetail(c: Context<{ Bindings: Env }>) {
  const slug = (c.req.query('slug') ?? c.req.query('author') ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!slug) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or author)' }, 400);
  }
  const content = (c.req.query('content') ?? 'stories').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const qs = new URLSearchParams();
  if (content === 'pdfs') qs.set('content', 'pdfs');
  if (page > 1) qs.set('page', String(page));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  try {
    const res = await fetchKkHtml(`${KK_BASE}/author/${encodeURIComponent(slug)}/${suffix}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `kkstories.com/author/${slug} returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const html = await res.text();
    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const results = content === 'pdfs' ? parseBookCards(html) : parseStoryRows(html);

    return c.json({
      ok: true,
      platform: 'kkstories',
      slug,
      name: h1Match ? stripTags(h1Match[1]) : slug,
      content: content === 'pdfs' ? 'pdfs' : 'stories',
      page,
      hasNextPage: hasNextPage(html),
      count: results.length,
      results,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach kkstories.com author page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleKkStoryDetail(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('slug') ?? c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!raw) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or id, url)' }, 400);
  }

  let targetUrl = raw;
  let slug = raw;
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    const m = raw.match(/\/story\/([^/?#]+)/);
    slug = m?.[1] || raw;
  } else {
    slug = raw.replace(/^\/?story\//, '').replace(/^\/+|\/+$/g, '');
    targetUrl = `${KK_BASE}/story/${encodeURIComponent(slug)}/`;
  }

  try {
    const res = await fetchKkHtml(targetUrl);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `${targetUrl} returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const html = await res.text();
    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const authorMatch = html.match(/class="story-author-name"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const statusMatch = html.match(/class="story-status"[^>]*>([\s\S]*?)<\/p>/i);
    const statsBlock = html.match(/class="inline-stats story-stats"[^>]*>([\s\S]*?)<\/p>/i);
    const stats = statsBlock
      ? [...statsBlock[1].matchAll(/<span>([\s\S]*?)<\/span>/gi)].map((m) => stripTags(m[1]))
      : [];
    const catsBlock = html.match(/class="story-category-links"[^>]*>([\s\S]*?)<\/nav>/i);
    const categories = catsBlock
      ? [...catsBlock[1].matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => stripTags(m[1]))
      : [];

    const descMatch = html.match(/<div class="story-description">([\s\S]*?)<\/div>\s*(?:<div|<section|<footer|<nav|<script)/i)
      || html.match(/<div class="story-description">([\s\S]*?)<\/div>/i);
    const paragraphs = descMatch
      ? [...descMatch[1].matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => stripTags(m[1])).filter(Boolean)
      : [];

    return c.json({
      ok: true,
      platform: 'kkstories',
      slug,
      url: targetUrl,
      title: h1Match ? stripTags(h1Match[1]) : slug,
      author: authorMatch ? stripTags(authorMatch[2]) : null,
      authorUrl: authorMatch ? toAbsUrl(authorMatch[1]) : null,
      status: statusMatch ? stripTags(statusMatch[1]) : null,
      stats,
      categories,
      paragraphs,
      content: paragraphs.join('\n\n'),
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach kkstories story page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleKkBookDetail(c: Context<{ Bindings: Env }>) {
  const raw = (c.req.query('slug') ?? c.req.query('id') ?? c.req.query('url') ?? '').trim();
  if (!raw) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug (or id, url)' }, 400);
  }

  let section = (c.req.query('type') ?? c.req.query('section') ?? 'pdf-novels').trim().toLowerCase();
  if (section === 'cartoon' || section === 'kambi-cartoon') section = 'kambi-cartoon';
  else section = 'pdf-novels';

  let targetUrl = raw;
  let slug = raw;
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    const m = raw.match(/\/(kambi-cartoon|pdf-novels)\/([^/?#]+)/);
    if (m) {
      section = m[1];
      slug = m[2];
    }
  } else {
    slug = raw.replace(/^\/?(?:kambi-cartoon|pdf-novels)\//, '').replace(/^\/+|\/+$/g, '');
    targetUrl = `${KK_BASE}/${section}/${encodeURIComponent(slug)}/`;
  }

  try {
    const res = await fetchKkHtml(targetUrl);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `${targetUrl} returned HTTP ${res.status}` },
        res.status === 404 ? 404 : 502
      );
    }
    const html = await res.text();
    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const authorMatch = html.match(/class="pdf-author-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const statsBlock = html.match(/class="inline-stats story-stats"[^>]*>([\s\S]*?)<\/p>/i);
    const stats = statsBlock
      ? [...statsBlock[1].matchAll(/<span>([\s\S]*?)<\/span>/gi)].map((m) => stripTags(m[1]))
      : [];
    const summaryMatch = html.match(/class="story-description pdf-detail-summary"[^>]*>([\s\S]*?)<\/div>/i);
    const tagsBlock = html.match(/class="tag-list"[^>]*>([\s\S]*?)<\/div>/i);
    const tags = tagsBlock
      ? [...tagsBlock[1].matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => stripTags(m[1]))
      : [];
    const pdfUrlMatch = html.match(/data-pdf-url="([^"]+)"/i);
    const coverMatch = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);

    return c.json({
      ok: true,
      platform: 'kkstories',
      section,
      slug,
      url: targetUrl,
      title: h1Match ? stripTags(h1Match[1]) : slug,
      author: authorMatch ? stripTags(authorMatch[2]) : null,
      authorUrl: authorMatch ? toAbsUrl(authorMatch[1]) : null,
      stats,
      summary: summaryMatch ? stripTags(summaryMatch[1]) : '',
      tags,
      thumbnail: coverMatch?.[1] ? toAbsUrl(coverMatch[1]) : '',
      pdfUrl: pdfUrlMatch?.[1] ? toAbsUrl(pdfUrlMatch[1]) : null,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach kkstories book detail page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createKkStoriesRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/home', handleKkHome);
  router.get('/v1/library', handleKkLibrary);
  router.get('/v1/cartoons', (c) => handleKkBookList(c, 'kambi-cartoon'));
  router.get('/v1/pdfs', (c) => handleKkBookList(c, 'pdf-novels'));
  router.get('/v1/authors', handleKkAuthors);
  router.get('/v1/author', handleKkAuthorDetail);
  router.get('/v1/story', handleKkStoryDetail);
  router.get('/v1/book', handleKkBookDetail);
  return router;
}
