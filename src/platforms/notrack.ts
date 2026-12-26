import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';
import { decodeHtmlEntities, stripHtml } from '../lib/html';

export const NOTRACK_LANGUAGES = [
  'en', 'ru', 'de', 'fr', 'es', 'ja', 'zh', 'it', 'pt', 'pl', 'nl', 'tr',
  'cs', 'vi', 'uk', 'id', 'sv', 'ko', 'fa', 'ar', 'th', 'bg', 'hi', 'no',
] as const;

export const NOTRACK_INDEXES = ['web', 'sites', 'news'] as const;

const DEFAULT_COOKIE_POOL = ['56ZMlSZg_226FO2', '54Sp7DqB_1dGiTF'];

function getCookiePool(env: Env): string[] {
  const raw = env.NOTRACK_SESSION_POOL || env.SESSION_POOL || '';
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_COOKIE_POOL;
}

export interface NoTrackSearchResult {
  title: string;
  url: string;
  displayUrl: string;
  domain: string;
  date: string | null;
  dateText: string | null;
  snippet: string;
}

export function parseNoTrackSearchHtml(html: string) {
  let totalResults: number | null = null;
  const metaMatch = html.match(/<div class="wsx-meta">[\s\S]*?<b>([\d,]+)<\/b>\s*results?/i);
  if (metaMatch?.[1]) {
    totalResults = parseInt(metaMatch[1].replace(/,/g, ''), 10);
    if (!Number.isFinite(totalResults)) totalResults = null;
  }

  const results: NoTrackSearchResult[] = [];
  const itemRe = /<article class="wsx-item">([\s\S]*?)<\/article>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRe.exec(html)) !== null) {
    const block = match[1];
    const titleLink = block.match(/<h2>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i);
    if (!titleLink) continue;

    const url = decodeHtmlEntities(titleLink[1].trim());
    const title = stripHtml(titleLink[2]);
    if (!url || !title) continue;

    const domMatch = block.match(/<span class="wsx-dname">([\s\S]*?)<\/span>/i);
    let domain = domMatch ? stripHtml(domMatch[1]) : '';
    if (!domain) {
      try {
        domain = new URL(url).hostname;
      } catch {}
    }

    const timeMatch = block.match(/<time[^>]*datetime="([^"]*)"[^>]*>([\s\S]*?)<\/time>/i);
    const date = timeMatch?.[1]?.trim() || null;
    const dateText = timeMatch?.[2] ? stripHtml(timeMatch[2]) : null;

    const dispMatch = block.match(/<a class="wsx-url"[^>]*>([\s\S]*?)<\/a>/i);
    const displayUrl = dispMatch ? stripHtml(dispMatch[1]) : url;

    const snipMatch = block.match(/<div class="wsx-s">([\s\S]*?)<\/div>/i);
    const snippet = snipMatch ? stripHtml(snipMatch[1]) : '';

    results.push({
      title,
      url,
      displayUrl,
      domain,
      date,
      dateText,
      snippet,
    });
  }

  const nextMatch = html.match(/<a class="wsx-pg wsx-pg-nav"[^>]+href="([^"]+)"[^>]*>\s*Next/i);
  let nextFrom: number | null = null;
  if (nextMatch?.[1]) {
    try {
      const nextUrl = new URL(decodeHtmlEntities(nextMatch[1]), 'https://notrack.ai');
      const f = parseInt(nextUrl.searchParams.get('from') || '', 10);
      if (Number.isFinite(f)) nextFrom = f;
    } catch {}
  }

  return {
    totalResults,
    hasNextPage: nextFrom !== null,
    nextFrom,
    results,
  };
}

async function fetchNoTrackSearch(c: Context<{ Bindings: Env }>, targetUrl: string): Promise<Response> {
  const pool = getCookiePool(c.env);
  const startIdx = Math.floor(Math.random() * pool.length);

  let lastRes: Response | null = null;
  for (let attempt = 0; attempt < Math.min(3, pool.length); attempt++) {
    const sid = pool[(startIdx + attempt) % pool.length];
    const res = await fetch(targetUrl, {
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Cookie: `si_usr_id=${sid}; si_ses_id=${sid}`,
        Referer: 'https://notrack.ai/',
      },
    });
    if (res.status !== 401 && res.status !== 403) {
      return res;
    }
    lastRes = res;
  }
  return lastRes!;
}

export function createNoTrackRoutes() {
  const router = new Hono<{ Bindings: Env }>();

  router.get('/v1/search', async (c) => {
    const q = String(c.req.query('q') || '').trim();
    if (!q) {
      return c.json({ ok: false, error: 'Missing required "q" query parameter.' }, 400);
    }

    const rawIndex = String(c.req.query('index') || '').trim().toLowerCase();
    const rawSort = String(c.req.query('sort') || '').trim().toLowerCase();
    const rawLang = String(c.req.query('lang') || '').trim().toLowerCase();
    const rawFrom = parseInt(String(c.req.query('from') || '0'), 10);
    const from = Number.isFinite(rawFrom) && rawFrom > 0 ? rawFrom : 0;

    if (rawLang && !(NOTRACK_LANGUAGES as readonly string[]).includes(rawLang)) {
      return c.json(
        {
          ok: false,
          error: `Unsupported lang "${rawLang}". Supported: ${NOTRACK_LANGUAGES.join(', ')}`,
        },
        400
      );
    }

    const target = new URL('https://notrack.ai/search');
    target.searchParams.set('q', q);
    if (rawIndex) target.searchParams.set('index', rawIndex);
    if (rawSort) target.searchParams.set('sort', rawSort);
    if (rawLang) target.searchParams.set('lang', rawLang);
    if (from > 0) target.searchParams.set('from', String(from));

    try {
      const upstream = await fetchNoTrackSearch(c, target.toString());
      if (!upstream.ok) {
        return c.json(
          { ok: false, error: `NoTrack upstream returned ${upstream.status}` },
          (upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502) as any
        );
      }

      const html = await upstream.text();
      const parsed = parseNoTrackSearchHtml(html);

      return c.json({
        ok: true,
        platform: 'notrack',
        query: q,
        index: rawIndex || 'web',
        sort: rawSort || null,
        lang: rawLang || null,
        from,
        totalResults: parsed.totalResults,
        hasNextPage: parsed.hasNextPage,
        nextFrom: parsed.nextFrom,
        count: parsed.results.length,
        results: parsed.results,
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'Failed to scrape NoTrack' }, 502);
    }
  });

  return router;
}
