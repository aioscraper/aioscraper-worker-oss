import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const XHAMSTER_BASE = 'https://xhamster.com';
const KNOWN_MIRRORS = [
  'xhamster.com',
  'xhamster19.com',
  'xhamster.desi',
  'xhamster1.desi',
  'xhtotal.com',
  'xhopen.com',
  'xhamster3.com',
  'xhamster2.com',
  'xhaccess.com',
];
const KNOWN_MIRRORS_SET = new Set(KNOWN_MIRRORS);
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

const ORIENTATIONS = new Set(['straight', 'gay', 'shemale']);
const SECTIONS = new Set(['all', 'hd', '4k', 'full-length', 'vr', 'shorts', 'all-time-history']);
const SORTS = new Set(['newest', 'best']);
const PERIODS = new Set(['daily', 'weekly', 'monthly', 'yearly', 'all-time']);

const COUNTRY_SUBDOMAINS = new Set([
  'de', 'fr', 'es', 'it', 'pt', 'pl', 'nl', 'ru', 'jp', 'tr', 'cs', 'sv', 'no', 'da', 'fi', 'hu', 'ro', 'el', 'bg', 'uk', 'ko', 'zh', 'vi', 'th', 'id', 'hi', 'ar',
]);

function resolveBaseUrl(
  rawDomain: string | undefined,
  rawCountry: string | undefined
): { baseUrl: string; domain: string; isCustomDomain: boolean; country: string | null; domainError?: string } {
  const c = (rawCountry || '').trim().toLowerCase();
  const country = c || null;

  const d = (rawDomain || '').trim().toLowerCase();
  if (d) {
    const cleaned = d.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].trim();
    if (!cleaned || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleaned)) {
      return {
        baseUrl: XHAMSTER_BASE,
        domain: cleaned || d,
        isCustomDomain: true,
        country,
        domainError: 'Chosen domain is not a valid xHamster site',
      };
    }
    return {
      baseUrl: `https://${cleaned}`,
      domain: cleaned,
      isCustomDomain: true,
      country,
    };
  }

  if (!c || c === 'all' || c === 'global' || c === 'us' || c === 'en') {
    return { baseUrl: XHAMSTER_BASE, domain: 'xhamster.com', isCustomDomain: false, country };
  }
  if (COUNTRY_SUBDOMAINS.has(c)) {
    return { baseUrl: `https://${c}.xhamster.com`, domain: `${c}.xhamster.com`, isCustomDomain: false, country };
  }
  return { baseUrl: XHAMSTER_BASE, domain: 'xhamster.com', isCustomDomain: false, country };
}

function isXHamsterHtml(html: string): boolean {
  if (!html.includes('window.initials')) return false;
  return (
    html.includes('xhmediacdn.com') ||
    html.includes('xhcdn.com') ||
    html.includes('xhamster') ||
    html.includes('xplayerSettings')
  );
}

function isChallengeHtml(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('<title>just a moment...</title>') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('challenge-platform') ||
    lower.includes('attention required! | cloudflare')
  );
}

type FetchPageResult =
  | { ok: true; html: string; usedDomain: string; targetUrl: string }
  | { ok: false; status: number; error: string; domain?: string };

async function fetchXHamsterPage(
  pathAndQuery: string,
  preferredDomain: string,
  isCustomDomain: boolean,
  country: string | null
): Promise<FetchPageResult> {
  const tryMirror = async (mirror: string): Promise<FetchPageResult> => {
    const mirrorBase = `https://${mirror}`;
    const targetUrl = `${mirrorBase}${pathAndQuery}`;
    const headers: Record<string, string> = {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': country ? `${country},en-US;q=0.9,en;q=0.8` : 'en-US,en;q=0.9',
      Referer: `${mirrorBase}/`,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };

    const candidates = [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))];
    let mStatus = 502;
    let mError = `${targetUrl} failed`;
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(5500),
        });
        const text = await res.text();

        if (res.ok && isXHamsterHtml(text)) {
          return { ok: true, html: text, usedDomain: mirror, targetUrl };
        }

        if (
          mirror === preferredDomain &&
          isCustomDomain &&
          !KNOWN_MIRRORS_SET.has(mirror) &&
          res.ok &&
          !isChallengeHtml(text) &&
          text.length > 200
        ) {
          return {
            ok: false,
            status: 400,
            error: 'Chosen domain is not a valid xHamster site',
            domain: preferredDomain,
          };
        }

        if (res.status === 404) {
          return { ok: false, status: 404, error: `${targetUrl} returned HTTP 404` };
        }

        mStatus = res.status === 200 ? 502 : res.status;
        mError = `${targetUrl} returned HTTP ${res.status}`;
      } catch (err) {
        mStatus = 502;
        mError = err instanceof Error ? err.message : String(err);
      }
    }
    return { ok: false, status: mStatus, error: mError };
  };

  let firstFailure: { status: number; error: string } | null = null;

  if (isCustomDomain) {
    const customRes = await tryMirror(preferredDomain);
    if (customRes.ok) return customRes;
    if (customRes.status === 400 && customRes.domain) return customRes;
    firstFailure = { status: customRes.status, error: customRes.error };
  }

  const fallbackMirrors = isCustomDomain
    ? KNOWN_MIRRORS.filter((m) => m !== preferredDomain)
    : [preferredDomain, ...KNOWN_MIRRORS.filter((m) => m !== preferredDomain)];

  for (let i = 0; i < fallbackMirrors.length; i += 3) {
    const batch = fallbackMirrors.slice(i, i + 3);
    const results = await Promise.all(batch.map((mirror) => tryMirror(mirror)));

    const winner = results.find((r) => r.ok);
    if (winner) return winner;
    const customInvalid = results.find((r) => !r.ok && r.status === 400 && r.domain);
    if (customInvalid) return customInvalid;
    if (!firstFailure) {
      const firstErr = results.find((r) => !r.ok);
      if (firstErr && !firstErr.ok) {
        firstFailure = { status: firstErr.status, error: firstErr.error };
      }
    }
  }

  return {
    ok: false,
    status: firstFailure?.status ?? 502,
    error: firstFailure?.error ?? 'All xHamster mirrors failed',
  };
}

function extractInitials(html: string): Record<string, any> | null {
  const match = html.match(/window\.initials\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function isPaidVideo(v: any): boolean {
  if (!v || typeof v !== 'object') return true;
  if (v.isPaid || v.price || v.videoType === 'paid' || v.isPremium) return true;
  if (v.landing?.type === 'faphouse') return true;
  if (typeof v.pageURL === 'string' && v.pageURL.includes('faphouse')) return true;
  return false;
}

function formatDuration(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function mapVideoItem(v: any) {
  const pageUrl: string = v.pageURL || '';
  const isShort = v.videoType === 'short' || pageUrl.includes('/shorts/');
  const slugMatch = pageUrl.match(/\/(?:videos|shorts)\/([^/?#]+)/);
  const slug = slugMatch?.[1] || String(v.id || '');
  return {
    id: String(v.id ?? slug),
    slug,
    title: v.title || '',
    type: isShort ? 'short' : 'video',
    url: pageUrl,
    thumbnail: v.thumbURL || v.imageURL || v.posterUrl || v.posterURL || v.poster || v.thumbUrl || v.thumbnail || v.previewThumbURL || '',
    image: v.imageURL || v.posterUrl || v.posterURL || v.thumbURL || v.thumbUrl || v.thumbnail || '',
    duration: formatDuration(v.duration),
    durationSeconds: typeof v.duration === 'number' ? v.duration : null,
    views: typeof v.views === 'number' ? v.views : null,
    isVR: Boolean(v.isVR),
    trailerUrl: v.trailerFallbackUrl || v.trailerURL || null,
    channel: v.landing?.name || v.author?.name || null,
    channelUrl: v.landing?.link || v.author?.pageURL || null,
    channelAvatar: v.landing?.logo || null,
    created: typeof v.created === 'number' ? v.created : null,
  };
}

function mapPhotoItem(p: any) {
  const pageUrl: string = p.pageURL || '';
  const slugMatch = pageUrl.match(/\/photos\/gallery\/([^/?#]+)/);
  return {
    id: String(p.id ?? slugMatch?.[1] ?? ''),
    slug: slugMatch?.[1] || String(p.id ?? ''),
    title: p.titleLocalized || p.title || '',
    type: 'photo',
    url: pageUrl,
    thumbnail: p.thumbURL || p.imageURL || '',
    image: p.imageURL || p.thumbURL || '',
    imgCount: typeof p.imgCount === 'number' ? p.imgCount : null,
    views: typeof p.views === 'number' ? p.views : null,
    author: p.author?.name || null,
    authorUrl: p.author?.link || null,
    authorAvatar: p.author?.img || null,
  };
}

function extractVideoSlugFromUrl(raw: string): { path: string; isShort: boolean } {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const isShort = u.pathname.startsWith('/shorts/');
      return { path: u.pathname, isShort };
    } catch {
      // fall through
    }
  }
  if (trimmed.startsWith('/videos/') || trimmed.startsWith('/shorts/')) {
    return { path: trimmed, isShort: trimmed.startsWith('/shorts/') };
  }
  if (/^\d+$/.test(trimmed)) {
    return { path: `/videos/${trimmed}`, isShort: false };
  }
  return { path: `/videos/${encodeURIComponent(trimmed)}`, isShort: false };
}

function extractPlainSources(html: string, initials: Record<string, any>): Array<{ quality: string; url: string; type: string }> {
  const sources: Array<{ quality: string; url: string; type: string }> = [];
  const seen = new Set<string>();
  const addSource = (quality: string, url: string, type: string) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    sources.push({ quality, url, type });
  };

  // 1. Plain URLs directly inside xplayerSettings.sources (e.g. shorts)
  const xpSources = initials.xplayerSettings?.sources;
  if (xpSources && typeof xpSources === 'object') {
    const std = xpSources.standard;
    if (std && typeof std === 'object') {
      for (const codec of Object.keys(std)) {
        const list = std[codec];
        if (Array.isArray(list)) {
          for (const item of list) {
            if (typeof item?.url === 'string' && item.url.startsWith('http')) {
              const isHls = item.url.includes('.m3u8');
              addSource(item.quality || item.label || 'auto', item.url, isHls ? 'hls' : `mp4-${codec}`);
            }
            if (typeof item?.fallback === 'string' && item.fallback.startsWith('http')) {
              const isHls = item.fallback.includes('.m3u8');
              addSource(`${item.quality || item.label || 'auto'}-fallback`, item.fallback, isHls ? 'hls' : `mp4-${codec}`);
            }
          }
        }
      }
    }
    const hls = xpSources.hls;
    if (hls && typeof hls === 'object') {
      for (const codec of Object.keys(hls)) {
        const entry = hls[codec];
        if (typeof entry?.url === 'string' && entry.url.startsWith('http')) {
          addSource(`hls-${codec}`, entry.url, 'hls');
        }
      }
    }
  }

  // 2. <link rel="preload" href="...m3u8"> (standard video pages)
  const preloadMatches = html.matchAll(/<link[^>]+rel=["']preload["'][^>]+href=["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/gi);
  for (const m of preloadMatches) {
    addSource('auto', m[1], 'hls');
  }

  // 3. Plain video CDN MP4/M3U8 URLs embedded in page JSON (e.g. VR download links)
  const cdnMatches = html.matchAll(/https:\/\/video[^"'\s\\]+\.(?:mp4|m3u8)(?:[^"'\s\\]*)/gi);
  for (const m of cdnMatches) {
    const u = m[0];
    if (u.includes('download2=')) continue;
    const qMatch = u.match(/\/(\d{3,4}p)\./i);
    const quality = qMatch ? qMatch[1] : u.includes('.m3u8') ? 'auto' : 'mp4';
    addSource(quality, u, u.includes('.m3u8') ? 'hls' : 'mp4');
  }

  return sources;
}

function extractSubtitles(html: string, initials: Record<string, any>): Array<{ label: string; lang: string; url: string }> {
  const subs: Array<{ label: string; lang: string; url: string }> = [];
  const seen = new Set<string>();
  const addSub = (label: string, lang: string, url: string) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    subs.push({ label: label || lang || 'Subtitles', lang: lang || 'en', url });
  };

  const candidates = [
    initials.xplayerSettings?.subtitles,
    initials.xplayerSettings?.tracks,
    initials.xplayerSettings?.captions,
    initials.xplayerPluginSettings?.subtitles,
    initials.videoCaptionsTranscription?.subtitles,
    initials.videoCaptionsTranscription?.captions,
    initials.videoCaptionsTranscription?.tracks,
  ];

  for (const block of candidates) {
    if (!block) continue;
    if (Array.isArray(block)) {
      for (const item of block) {
        if (item && typeof item === 'object') {
          const u = item.url || item.src || item.file || '';
          addSub(item.label || item.name || item.lang || '', item.lang || item.language || item.srclang || 'en', u);
        }
      }
    } else if (typeof block === 'object') {
      for (const [k, v] of Object.entries(block)) {
        if (typeof v === 'string') {
          addSub(k, k, v);
        } else if (v && typeof v === 'object') {
          const obj = v as Record<string, any>;
          const u = obj.url || obj.src || obj.file || '';
          addSub(obj.label || obj.name || k, obj.lang || obj.language || k, u);
        }
      }
    }
  }

  const vttMatches = html.matchAll(/https?:\/\/[^"'\s\\]+\.(?:vtt|srt)(?:\?[^"'\s\\]*)?/gi);
  for (const m of vttMatches) {
    addSub('Subtitles', 'en', m[0]);
  }

  return subs;
}

function buildListingUrl(c: Context<{ Bindings: Env }>) {
  const rawDomain = c.req.query('domain') ?? c.req.query('site');
  const rawCountry = c.req.query('country') ?? c.req.query('geo');
  const { baseUrl, domain, isCustomDomain, country, domainError } = resolveBaseUrl(rawDomain, rawCountry);

  const rawOrientation = (c.req.query('orientation') ?? 'straight').trim().toLowerCase();
  const orientation = ORIENTATIONS.has(rawOrientation) ? rawOrientation : 'straight';

  const rawSection = (c.req.query('section') ?? c.req.query('category') ?? 'all').trim().toLowerCase();
  const section = SECTIONS.has(rawSection) ? rawSection : 'all';

  const rawSort = (c.req.query('sort') ?? 'newest').trim().toLowerCase();
  const sort = SORTS.has(rawSort) ? rawSort : 'newest';

  const rawPeriod = (c.req.query('period') ?? '').trim().toLowerCase();
  const period = PERIODS.has(rawPeriod) ? rawPeriod : '';

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const segments: string[] = [];
  if (orientation !== 'straight') segments.push(orientation);

  if (section === 'all-time-history') {
    segments.push('all-time-history');
  } else {
    if (section !== 'all') segments.push(section);
    segments.push(sort);
    if (sort === 'best' && section === 'all' && period) {
      segments.push(period);
    }
    if (page > 1) segments.push(String(page));
  }

  const qs = new URLSearchParams();
  const quality = (c.req.query('quality') ?? '').trim();
  const fps = (c.req.query('fps') ?? '').trim();
  const minDur = (c.req.query('min_duration') ?? c.req.query('min-duration') ?? '').trim();
  const maxDur = (c.req.query('max_duration') ?? c.req.query('max-duration') ?? '').trim();
  const angle = (c.req.query('angle') ?? '').trim();
  const dimension = (c.req.query('dimension') ?? '').trim();

  if (quality) qs.set('quality', quality);
  if (fps) qs.set('fps', fps);
  if (minDur) qs.set('min-duration', minDur);
  if (maxDur) qs.set('max-duration', maxDur);
  if (angle) qs.set('angle', angle);
  if (dimension) qs.set('dimension', dimension);

  const queryStr = qs.toString();
  const pathAndQuery = `/${segments.join('/')}${queryStr ? `?${queryStr}` : ''}`;

  return { pathAndQuery, domain, isCustomDomain, domainError, country, orientation, section, sort, period: period || null, page };
}

export async function handleXHamsterVideos(c: Context<{ Bindings: Env }>) {
  const { pathAndQuery, domain, isCustomDomain, domainError, country, orientation, section, sort, period, page } =
    buildListingUrl(c);
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  try {
    const pageRes = await fetchXHamsterPage(pathAndQuery, domain, isCustomDomain, country);
    if (!pageRes.ok) {
      return c.json(
        { ok: false, error: pageRes.error, ...(pageRes.domain ? { domain: pageRes.domain } : {}) },
        pageRes.status as 400
      );
    }
    const initials = extractInitials(pageRes.html);
    if (!initials) {
      return c.json({ ok: false, error: 'Failed to parse xHamster window.initials' }, 502);
    }

    const rawVideos: any[] = initials.layoutPage?.videoListProps?.videoThumbProps || [];
    const videos = rawVideos.filter((v) => !isPaidVideo(v)).map(mapVideoItem);
    const pagination = initials.layoutPage?.paginationProps || null;

    return c.json({
      ok: true,
      platform: 'xhamster',
      domain: pageRes.usedDomain,
      section,
      sort,
      period,
      orientation,
      country: initials.geo || country,
      page,
      totalPages: pagination?.lastPageNumber ?? null,
      count: videos.length,
      sourceUrl: pageRes.targetUrl,
      videos,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xhamster.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleXHamsterSearch(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('q') ?? c.req.query('s') ?? c.req.query('query') ?? '').trim();
  if (!q) {
    return c.json({ ok: false, error: 'Missing required query parameter: q' }, 400);
  }

  const rawDomain = c.req.query('domain') ?? c.req.query('site');
  const rawCountry = c.req.query('country') ?? c.req.query('geo');
  const { baseUrl, domain, isCustomDomain, country, domainError } = resolveBaseUrl(rawDomain, rawCountry);
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const rawType = (c.req.query('type') ?? 'videos').trim().toLowerCase();
  const searchType = rawType === 'shorts' || rawType === 'photos' ? rawType : 'videos';

  const rawOrientation = (c.req.query('orientation') ?? 'straight').trim().toLowerCase();
  const orientation = ORIENTATIONS.has(rawOrientation) ? rawOrientation : 'straight';

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const segments: string[] = [];
  if (orientation !== 'straight' && searchType === 'videos') {
    segments.push(orientation);
  }
  if (searchType === 'shorts') segments.push('shorts');
  if (searchType === 'photos') segments.push('photos');
  segments.push('search', encodeURIComponent(q));

  const qs = new URLSearchParams();
  if (page > 1) qs.set('page', String(page));
  if (orientation !== 'straight' && searchType !== 'videos') qs.set('orientations', orientation);

  const sort = (c.req.query('sort') ?? '').trim();
  const date = (c.req.query('date') ?? '').trim();
  const quality = (c.req.query('quality') ?? '').trim();
  const fps = (c.req.query('fps') ?? '').trim();
  const minDur = (c.req.query('min_duration') ?? c.req.query('min-duration') ?? '').trim();
  const maxDur = (c.req.query('max_duration') ?? c.req.query('max-duration') ?? '').trim();
  const full = (c.req.query('full') ?? '').trim();
  const vr = (c.req.query('vr') ?? '').trim();
  const angle = (c.req.query('angle') ?? '').trim();
  const dimension = (c.req.query('dimension') ?? '').trim();

  if (sort) qs.set('sort', sort);
  if (date) qs.set('date', date);
  if (quality) qs.set('quality', quality);
  if (fps) qs.set('fps', fps);
  if (minDur) qs.set('min-duration', minDur);
  if (maxDur) qs.set('max-duration', maxDur);
  if (full === '1' || full === 'true') qs.set('full-length', '1');
  if (vr === '1' || vr === 'true') qs.set('vr', '1');
  if (angle) qs.set('angle', angle);
  if (dimension) qs.set('dimension', dimension);

  const queryStr = qs.toString();
  const pathAndQuery = `/${segments.join('/')}${queryStr ? `?${queryStr}` : ''}`;

  try {
    const pageRes = await fetchXHamsterPage(pathAndQuery, domain, isCustomDomain, country);
    if (!pageRes.ok) {
      return c.json(
        { ok: false, error: pageRes.error, ...(pageRes.domain ? { domain: pageRes.domain } : {}) },
        pageRes.status as 400
      );
    }
    const initials = extractInitials(pageRes.html);
    if (!initials) {
      return c.json({ ok: false, error: 'Failed to parse xHamster window.initials' }, 502);
    }

    if (searchType === 'photos') {
      const rawPhotos: any[] = initials.searchResultsPhotoComponent?.list || [];
      const photos = rawPhotos.filter((p) => !p?.isDeleted && !p?.isGeoBlocked).map(mapPhotoItem);
      return c.json({
        ok: true,
        platform: 'xhamster',
        domain: pageRes.usedDomain,
        query: q,
        type: 'photos',
        orientation,
        country: initials.geo || country,
        page,
        count: photos.length,
        sourceUrl: pageRes.targetUrl,
        photos,
      });
    }

    const rawVideos: any[] =
      initials.searchResult?.videoThumbProps ||
      initials.layoutPage?.videoListProps?.videoThumbProps ||
      initials.trendingVideoListProps?.videoThumbProps ||
      initials.videoListProps?.videoThumbProps ||
      [];
    const videos = rawVideos.filter((v) => !isPaidVideo(v)).map(mapVideoItem);

    return c.json({
      ok: true,
      platform: 'xhamster',
      domain: pageRes.usedDomain,
      query: q,
      type: searchType,
      orientation,
      country: initials.geo || country,
      page,
      totalPages: initials.pagination?.maxPages ?? initials.pagination?.lastPageNumber ?? null,
      count: videos.length,
      sourceUrl: pageRes.targetUrl,
      videos,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xhamster.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function fetchXHamsterVideoDetails(
  rawId: string,
  country: string | null,
  domain: string,
  isCustomDomain: boolean
) {
  const { path } = extractVideoSlugFromUrl(rawId);
  const pageRes = await fetchXHamsterPage(path, domain, isCustomDomain, country);
  if (!pageRes.ok) {
    return {
      ok: false as const,
      status: pageRes.status,
      error: pageRes.error,
      ...(pageRes.domain ? { domain: pageRes.domain } : {}),
    };
  }

  const html = pageRes.html;
  const initials = extractInitials(html);
  if (!initials) {
    return { ok: false as const, status: 502, error: 'Failed to parse xHamster window.initials' };
  }

  const vm = initials.videoModel || initials.videoEntity || {};
  const xp = initials.xplayerSettings || {};
  const sources = extractPlainSources(html, initials);
  const subtitles = extractSubtitles(html, initials);
  const primaryUrl = sources.find((s) => s.type === 'hls')?.url || sources[0]?.url || '';
  const relatedRaw: any[] = initials.relatedVideosComponent?.videoThumbProps || [];
  const related = relatedRaw.filter((v) => !isPaidVideo(v)).slice(0, 12).map(mapVideoItem);

  const tags: string[] = [];
  const rawTags = initials.videoTagsComponent?.tags || [];
  if (Array.isArray(rawTags)) {
    for (const t of rawTags) {
      if (t?.name) tags.push(t.name);
    }
  }

  return {
    ok: true as const,
    usedDomain: pageRes.usedDomain,
    id: String(vm.id ?? xp.videoId ?? rawId),
    slug: vm.idHashSlug || path.split('/').pop() || rawId,
    title: vm.title || initials.videoTitle || '',
    description: vm.description || '',
    url: primaryUrl,
    pageUrl: vm.pageURL || pageRes.targetUrl,
    thumbnail: vm.thumbURL || vm.imageURL || vm.posterUrl || vm.posterURL || xp.poster || vm.thumbUrl || '',
    duration: formatDuration(vm.duration ?? xp.duration),
    durationSeconds: typeof (vm.duration ?? xp.duration) === 'number' ? (vm.duration ?? xp.duration) : null,
    views: typeof vm.views === 'number' ? vm.views : null,
    rating: typeof vm.rating?.value === 'number' ? vm.rating.value : null,
    commentsCount: typeof vm.comments === 'number' ? vm.comments : vm.commentsCount ?? null,
    orientation: vm.orientation || initials.orientation || 'straight',
    isVR: Boolean(vm.isVR ?? vm.isVr),
    user: vm.landing?.name || vm.author?.name || 'xHamster',
    userUrl: vm.landing?.link || vm.author?.pageURL || '',
    avatar: vm.landing?.logo || '',
    tags,
    sources,
    subtitles,
    related,
  };
}

export async function handleXHamsterVideo(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('url') ?? c.req.query('id') ?? c.req.query('slug') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: url (or id, slug)' }, 400);
  }
  const { domain, isCustomDomain, country, domainError } = resolveBaseUrl(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('country') ?? c.req.query('geo')
  );
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  try {
    const details = await fetchXHamsterVideoDetails(rawId, country, domain, isCustomDomain);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error, ...(details.domain ? { domain: details.domain } : {}) }, details.status as 404);
    }
    const { ok: _ok, usedDomain, ...rest } = details;
    return c.json({
      ok: true,
      platform: 'xhamster',
      domain: usedDomain,
      ...rest,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xhamster video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleXHamsterTube(c: Context<{ Bindings: Env }>) {
  const q = (c.req.query('s') ?? c.req.query('q') ?? c.req.query('query') ?? '').trim();
  const { domain, isCustomDomain, country, domainError } = resolveBaseUrl(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('country') ?? c.req.query('geo')
  );
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  let pathAndQuery: string;
  if (q) {
    const rawType = (c.req.query('type') ?? 'videos').trim().toLowerCase();
    const rawOrientation = (c.req.query('orientation') ?? 'straight').trim().toLowerCase();
    const orientation = ORIENTATIONS.has(rawOrientation) ? rawOrientation : 'straight';
    const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const segments: string[] = [];
    if (orientation !== 'straight' && rawType !== 'shorts') segments.push(orientation);
    if (rawType === 'shorts') segments.push('shorts');
    segments.push('search', encodeURIComponent(q));

    const qs = new URLSearchParams();
    if (page > 1) qs.set('page', String(page));
    const queryStr = qs.toString();
    pathAndQuery = `/${segments.join('/')}${queryStr ? `?${queryStr}` : ''}`;
  } else {
    pathAndQuery = buildListingUrl(c).pathAndQuery;
  }

  try {
    const pageRes = await fetchXHamsterPage(pathAndQuery, domain, isCustomDomain, country);
    if (!pageRes.ok) {
      return c.json(
        { ok: false, error: pageRes.error, ...(pageRes.domain ? { domain: pageRes.domain } : {}) },
        pageRes.status as 400
      );
    }
    const initials = extractInitials(pageRes.html);
    if (!initials) {
      return c.json({ ok: false, error: 'Failed to parse xHamster window.initials' }, 502);
    }

    const rawVideos: any[] =
      initials.searchResult?.videoThumbProps ||
      initials.layoutPage?.videoListProps?.videoThumbProps ||
      initials.trendingVideoListProps?.videoThumbProps ||
      initials.videoListProps?.videoThumbProps ||
      [];

    const items = rawVideos
      .filter((v) => !isPaidVideo(v))
      .map((v) => {
        const mapped = mapVideoItem(v);
        return {
          id: mapped.slug,
          postId: mapped.id,
          title: mapped.title,
          type: mapped.type === 'short' ? 'shortz' : 'video',
          thumbnail: mapped.thumbnail,
          duration: mapped.duration,
          views: mapped.views,
          user: mapped.channel,
          avatar: mapped.channelAvatar,
        };
      });

    return c.json(items);
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xhamster.com', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleXHamsterTubeDetail(c: Context<{ Bindings: Env }>) {
  const rawId = (c.req.query('id') ?? c.req.query('slug') ?? c.req.query('url') ?? '').trim();
  if (!rawId) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or slug, url)' }, 400);
  }
  const { domain, isCustomDomain, country, domainError } = resolveBaseUrl(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('country') ?? c.req.query('geo')
  );
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  try {
    const details = await fetchXHamsterVideoDetails(rawId, country, domain, isCustomDomain);
    if (!details.ok) {
      return c.json({ ok: false, error: details.error, ...(details.domain ? { domain: details.domain } : {}) }, details.status as 404);
    }
    return c.json({
      id: details.slug,
      title: details.title,
      url: details.url,
      sources: details.sources,
      subtitles: details.subtitles,
      thumbnail: details.thumbnail,
      duration: details.duration,
      views: details.views,
      likes: null,
      dislikes: null,
      user: details.user,
      avatar: details.avatar,
      description: details.description,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach xhamster video page', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function fetchXHamsterFrontApi(
  pathAndQuery: string,
  preferredDomain: string,
  options: { method?: 'GET' | 'POST'; body?: BodyInit | null; headers?: Record<string, string>; allowProxy?: boolean } = {}
): Promise<{ ok: true; data: any; usedDomain: string } | { ok: false; status: number; error: string; data?: any }> {
  const method = options.method || 'GET';
  const allowProxy = options.allowProxy !== false && method === 'GET';
  const mirrors = [preferredDomain, ...KNOWN_MIRRORS.filter((m) => m !== preferredDomain)];
  let lastStatus = 502;
  let lastError = 'All xHamster mirrors failed';
  let lastData: any = null;

  for (const mirror of mirrors) {
    const mirrorBase = `https://${mirror}`;
    const targetUrl = `${mirrorBase}${pathAndQuery}`;
    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      Referer: `${mirrorBase}/`,
      Origin: mirrorBase,
      'X-Requested-With': 'XMLHttpRequest',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ...(options.headers || {}),
    };

    const candidates = allowProxy
      ? [targetUrl, ...PROXY_BASES.map((p) => p + encodeURIComponent(targetUrl))]
      : [targetUrl];

    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method,
          headers,
          body: options.body,
          signal: AbortSignal.timeout(6500),
        });
        const text = await res.text();
        let data: any = null;
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
        if (res.ok && data !== null) {
          return { ok: true, data, usedDomain: mirror };
        }
        lastStatus = res.status || 502;
        lastData = data;
        lastError = `${targetUrl} returned HTTP ${res.status}`;
      } catch (err) {
        lastStatus = 502;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  return { ok: false, status: lastStatus, error: lastError, data: lastData };
}

function collectListingVideos(initials: Record<string, any>): any[] {
  const candidates: any[][] = [
    initials.layoutPage?.videoListProps?.videoThumbProps,
    initials.pagesCategoryComponent?.trendingVideoListProps?.videoThumbProps,
    initials.pagesCategoryComponent?.videoListProps?.videoThumbProps,
    initials.trendingVideoSectionComponent?.videoListProps?.videoThumbProps,
    initials.extendedVideoSectionComponent?.videoListProps?.videoThumbProps,
    initials.newestVideoSectionComponent?.videoListProps?.videoThumbProps,
    initials.publisherVideoSectionComponent?.videoListProps?.videoThumbProps,
    initials.recommendedVideoSectionComponent?.videoListProps?.videoThumbProps,
  ];

  const out: any[] = [];
  const seen = new Set<string>();
  for (const list of candidates) {
    if (!Array.isArray(list)) continue;
    for (const v of list) {
      if (isPaidVideo(v)) continue;
      const id = String(v.id ?? v.pageURL ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(v);
    }
  }
  return out;
}

export async function handleXHamsterLike(c: Context<{ Bindings: Env }>) {
  const body = c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, any>) : {};
  const entityIdRaw = body.entityId ?? body.id ?? body.videoId ?? c.req.query('entityId') ?? c.req.query('id') ?? c.req.query('videoId');
  const entityId = Number(entityIdRaw);
  if (!Number.isFinite(entityId) || entityId <= 0) {
    return c.json({ ok: false, error: 'Missing or invalid required parameter: entityId (or id)' }, 400);
  }

  const rawLike = body.isLike ?? c.req.query('isLike') ?? 'true';
  const isLike = rawLike === true || rawLike === 'true' || rawLike === '1' || rawLike === 1;
  const watchId = String(body.watchId ?? c.req.query('watchId') ?? `${Date.now().toString(16)}.${entityId}`);
  const cookie = String(body.cookie ?? c.req.query('cookie') ?? '').trim();

  const { domain, domainError } = resolveBaseUrl(
    String(body.domain ?? c.req.query('domain') ?? c.req.query('site') ?? ''),
    undefined
  );
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const payload = {
    stats: body.stats ?? {
      blockReferrer: null,
      performance: null,
      recContext: null,
      relatedStats: null,
      isLinkingClicked: false,
    },
    watchId,
    entityModel: String(body.entityModel ?? 'videoModel'),
    entityId,
    isLike,
  };

  const extraHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cookie) extraHeaders.Cookie = cookie;

  const res = await fetchXHamsterFrontApi('/api/front/rating/rate', domain, {
    method: 'POST',
    headers: extraHeaders,
    body: JSON.stringify(payload),
    allowProxy: false,
  });

  if (!res.ok) {
    return c.json({ ok: false, error: res.error, data: res.data ?? null }, res.status >= 400 ? (res.status as 400) : 502);
  }
  return c.json({ ok: true, platform: 'xhamster', domain: res.usedDomain, entityId, isLike, result: res.data });
}

export async function handleXHamsterComments(c: Context<{ Bindings: Env }>) {
  const entityId = (c.req.query('entityId') ?? c.req.query('id') ?? c.req.query('videoId') ?? '').trim();
  if (!entityId) {
    return c.json({ ok: false, error: 'Missing required query parameter: entityId (or id)' }, 400);
  }
  const entityModel = (c.req.query('entityModel') ?? 'videoModel').trim();
  const page = (c.req.query('page') ?? '1').trim();
  const spamFolder = (c.req.query('spamFolder') ?? '0').trim();
  const { domain, domainError } = resolveBaseUrl(c.req.query('domain') ?? c.req.query('site'), undefined);
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const qs = new URLSearchParams({ entityModel, entityId, page, spamFolder });
  const res = await fetchXHamsterFrontApi(`/api/front/comment/list?${qs.toString()}`, domain);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, data: res.data ?? null }, res.status >= 400 ? (res.status as 400) : 502);
  }

  const rawComments = Array.isArray(res.data?.comments)
    ? res.data.comments
    : Array.isArray(res.data?.list)
      ? res.data.list
      : Array.isArray(res.data)
        ? res.data
        : [];

  return c.json({
    ok: true,
    platform: 'xhamster',
    domain: res.usedDomain,
    entityId,
    page: Number(page) || 1,
    count: rawComments.length,
    comments: rawComments,
  });
}

async function handleXHamsterEntityListing(
  c: Context<{ Bindings: Env }>,
  kind: 'pornstars' | 'channels' | 'categories' | 'tags'
) {
  const slug = (c.req.query('slug') ?? c.req.query(kind.slice(0, -1)) ?? c.req.query('id') ?? '').trim();
  if (!slug) {
    return c.json({ ok: false, error: `Missing required query parameter: slug` }, 400);
  }

  const { domain, isCustomDomain, country, domainError } = resolveBaseUrl(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('country') ?? c.req.query('geo')
  );
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const rawOrientation = (c.req.query('orientation') ?? 'straight').trim().toLowerCase();
  const orientation = ORIENTATIONS.has(rawOrientation) ? rawOrientation : 'straight';
  const sort = (c.req.query('sort') ?? '').trim().toLowerCase();
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const segments: string[] = [];
  if (orientation !== 'straight') segments.push(orientation);
  segments.push(kind, encodeURIComponent(slug));
  if (sort === 'newest' || sort === 'best') segments.push(sort);
  if (page > 1) segments.push(String(page));

  const pathAndQuery = `/${segments.join('/')}`;
  const pageRes = await fetchXHamsterPage(pathAndQuery, domain, isCustomDomain, country);
  if (!pageRes.ok) {
    return c.json(
      { ok: false, error: pageRes.error, ...(pageRes.domain ? { domain: pageRes.domain } : {}) },
      pageRes.status as 400
    );
  }

  const initials = extractInitials(pageRes.html);
  if (!initials) {
    return c.json({ ok: false, error: 'Failed to parse xHamster window.initials' }, 502);
  }

  const videos = collectListingVideos(initials).map(mapVideoItem);
  const pagination =
    initials.layoutPage?.paginationProps ||
    initials.pagesCategoryComponent?.paginationProps ||
    null;

  return c.json({
    ok: true,
    platform: 'xhamster',
    domain: pageRes.usedDomain,
    kind,
    slug,
    orientation,
    page,
    totalPages: pagination?.lastPageNumber ?? null,
    info: initials.channelInfo || initials.pagesCategoryComponent?.categoryInfoProps || null,
    count: videos.length,
    sourceUrl: pageRes.targetUrl,
    videos,
  });
}

export async function handleXHamsterRelated(c: Context<{ Bindings: Env }>) {
  const videoId = (c.req.query('videoId') ?? c.req.query('id') ?? '').trim();
  if (!videoId) {
    return c.json({ ok: false, error: 'Missing required query parameter: videoId (or id)' }, 400);
  }
  const page = (c.req.query('page') ?? '1').trim();
  const params = (c.req.query('params') ?? JSON.stringify({ tabType: 'video', isDesktop: true })).trim();
  const { domain, domainError } = resolveBaseUrl(c.req.query('domain') ?? c.req.query('site'), undefined);
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const qs = new URLSearchParams({ videoId, page, params });
  const res = await fetchXHamsterFrontApi(`/api/front/video/related?${qs.toString()}`, domain);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, data: res.data ?? null }, res.status >= 400 ? (res.status as 400) : 502);
  }

  const rawVideos: any[] = res.data?.videoThumbProps || [];
  const videos = rawVideos.filter((v) => !isPaidVideo(v)).map(mapVideoItem);

  return c.json({
    ok: true,
    platform: 'xhamster',
    domain: res.usedDomain,
    videoId,
    page: Number(page) || 1,
    maxPages: res.data?.maxPages ?? null,
    count: videos.length,
    videos,
  });
}

export async function handleXHamsterCategoriesSearch(c: Context<{ Bindings: Env }>) {
  const text = (c.req.query('text') ?? c.req.query('q') ?? '').trim();
  if (!text) {
    return c.json({ ok: false, error: 'Missing required query parameter: text (or q)' }, 400);
  }
  const contentType = (c.req.query('contentType') ?? 'video').trim();
  const orientation = (c.req.query('orientation') ?? 'straight').trim();
  const { domain, domainError } = resolveBaseUrl(c.req.query('domain') ?? c.req.query('site'), undefined);
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const qs = new URLSearchParams({ text, contentType, orientation });
  const res = await fetchXHamsterFrontApi(`/api/front/channels/categories-search?${qs.toString()}`, domain);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, data: res.data ?? null }, res.status >= 400 ? (res.status as 400) : 502);
  }

  return c.json({
    ok: true,
    platform: 'xhamster',
    domain: res.usedDomain,
    text,
    contentType,
    orientation,
    results: res.data,
  });
}

export async function handleXHamsterPornstarsSearch(c: Context<{ Bindings: Env }>) {
  const body = c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, any>) : {};
  const text = String(body.text ?? c.req.query('text') ?? c.req.query('q') ?? '').trim();
  if (!text) {
    return c.json({ ok: false, error: 'Missing required parameter: text (or q)' }, 400);
  }
  const format = String(body.format ?? c.req.query('format') ?? 'any').trim();
  const orientation = String(body.orientation ?? c.req.query('orientation') ?? 'straight').trim();
  const isSponsored = String(body.isSponsored ?? c.req.query('isSponsored') ?? 'undefined').trim();

  const { domain, domainError } = resolveBaseUrl(
    String(body.domain ?? c.req.query('domain') ?? c.req.query('site') ?? ''),
    undefined
  );
  if (domainError) {
    return c.json({ ok: false, error: domainError, domain }, 400);
  }

  const form = new FormData();
  form.append('format', format);
  form.append('orientation', orientation);
  form.append('isSponsored', isSponsored);
  form.append('text', text);

  const res = await fetchXHamsterFrontApi('/api/front/pornstars/search/', domain, {
    method: 'POST',
    body: form,
    allowProxy: false,
  });
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, data: res.data ?? null }, res.status >= 400 ? (res.status as 400) : 502);
  }

  return c.json({
    ok: true,
    platform: 'xhamster',
    domain: res.usedDomain,
    text,
    orientation,
    results: res.data,
  });
}

async function fetchXHamsterShortsList(c: Context<{ Bindings: Env }>) {
  const { domain, isCustomDomain, country, domainError } = resolveBaseUrl(
    c.req.query('domain') ?? c.req.query('site'),
    c.req.query('country') ?? c.req.query('geo')
  );
  if (domainError) {
    return { ok: false as const, status: 400, error: domainError, domain };
  }

  const q = (c.req.query('s') ?? c.req.query('q') ?? c.req.query('query') ?? '').trim();
  const sort = (c.req.query('sort') ?? 'newest').trim().toLowerCase() === 'best' ? 'best' : 'newest';
  const rawOrientation = (c.req.query('orientation') ?? 'straight').trim().toLowerCase();
  const orientation = ORIENTATIONS.has(rawOrientation) ? rawOrientation : 'straight';
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  // Try /api/v1/moments/ first when chainId or type=index is explicitly requested without search query
  const chainId = (c.req.query('chainId') ?? '').trim();
  if (!q && chainId) {
    const qs = new URLSearchParams({
      type: c.req.query('type') ?? 'index',
      env: c.req.query('env') ?? 'mobile',
      currentChain: c.req.query('currentChain') ?? '',
      page: String(page),
      chainId,
      isWithSettings: c.req.query('isWithSettings') ?? '1',
      pageType: c.req.query('pageType') ?? 'allPornstars',
      checkPrivileges: c.req.query('checkPrivileges') ?? '1',
    });
    const apiRes = await fetchXHamsterFrontApi(`/api/v1/moments/?${qs.toString()}`, domain);
    if (apiRes.ok && apiRes.data) {
      const rawList = Array.isArray(apiRes.data.moments)
        ? apiRes.data.moments
        : Array.isArray(apiRes.data.items)
          ? apiRes.data.items
          : Array.isArray(apiRes.data.videoThumbProps)
            ? apiRes.data.videoThumbProps
            : [];
      if (rawList.length > 0) {
        return {
          ok: true as const,
          usedDomain: apiRes.usedDomain,
          page,
          sort,
          orientation,
          shorts: rawList.filter((v: any) => !isPaidVideo(v)).map(mapVideoItem),
          raw: apiRes.data,
        };
      }
    }
  }

  let pathAndQuery: string;
  if (q) {
    const qs = new URLSearchParams();
    if (page > 1) qs.set('page', String(page));
    if (orientation !== 'straight') qs.set('orientations', orientation);
    const queryStr = qs.toString();
    pathAndQuery = `/shorts/search/${encodeURIComponent(q)}${queryStr ? `?${queryStr}` : ''}`;
  } else {
    const segments: string[] = [];
    if (orientation !== 'straight') segments.push(orientation);
    segments.push('shorts', sort);
    if (page > 1) segments.push(String(page));
    pathAndQuery = `/${segments.join('/')}`;
  }

  const pageRes = await fetchXHamsterPage(pathAndQuery, domain, isCustomDomain, country);
  if (!pageRes.ok) {
    return {
      ok: false as const,
      status: pageRes.status,
      error: pageRes.error,
      ...(pageRes.domain ? { domain: pageRes.domain } : {}),
    };
  }

  const initials = extractInitials(pageRes.html);
  if (!initials) {
    return { ok: false as const, status: 502, error: 'Failed to parse xHamster window.initials' };
  }

  let rawVideos: any[] =
    initials.searchResult?.videoThumbProps ||
    initials.layoutPage?.videoListProps?.videoThumbProps ||
    initials.trendingVideoListProps?.videoThumbProps ||
    [];
  if (rawVideos.length === 0 && initials.layoutPage?.firstMomentProps) {
    rawVideos = [initials.layoutPage.firstMomentProps];
  }

  return {
    ok: true as const,
    usedDomain: pageRes.usedDomain,
    page,
    sort,
    orientation,
    shorts: rawVideos.filter((v) => !isPaidVideo(v)).map(mapVideoItem),
    raw: null,
  };
}

export async function handleXHamsterShorts(c: Context<{ Bindings: Env }>) {
  const res = await fetchXHamsterShortsList(c);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, ...(res.domain ? { domain: res.domain } : {}) }, res.status as 400);
  }
  return c.json({
    ok: true,
    platform: 'xhamster',
    domain: res.usedDomain,
    sort: res.sort,
    orientation: res.orientation,
    page: res.page,
    count: res.shorts.length,
    shorts: res.shorts,
  });
}

export async function handleXHamsterTubeShorts(c: Context<{ Bindings: Env }>) {
  const res = await fetchXHamsterShortsList(c);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, ...(res.domain ? { domain: res.domain } : {}) }, res.status as 400);
  }
  return c.json(
    res.shorts.map((v: ReturnType<typeof mapVideoItem>) => ({
      id: v.slug,
      postId: v.id,
      title: v.title,
      type: 'shortz',
      thumbnail: v.thumbnail,
      duration: v.duration,
      views: v.views,
      user: v.channel,
      avatar: v.channelAvatar,
    }))
  );
}

export function createXHamsterRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/videos', handleXHamsterVideos);
  r.get('/v1/search', handleXHamsterSearch);
  r.get('/v1/video', handleXHamsterVideo);
  r.get('/v1/tube', handleXHamsterTube);
  r.get('/v1/tube-detail', handleXHamsterTubeDetail);
  r.get('/v1/shorts', handleXHamsterShorts);
  r.get('/v1/tube-shorts', handleXHamsterTubeShorts);
  r.post('/v1/like', handleXHamsterLike);
  r.get('/v1/like', handleXHamsterLike);
  r.get('/v1/comments', handleXHamsterComments);
  r.get('/v1/pornstar', (c) => handleXHamsterEntityListing(c, 'pornstars'));
  r.get('/v1/channel', (c) => handleXHamsterEntityListing(c, 'channels'));
  r.get('/v1/category', (c) => handleXHamsterEntityListing(c, 'categories'));
  r.get('/v1/tag', (c) => handleXHamsterEntityListing(c, 'tags'));
  r.get('/v1/related', handleXHamsterRelated);
  r.get('/v1/categories-search', handleXHamsterCategoriesSearch);
  r.get('/v1/pornstars-search', handleXHamsterPornstarsSearch);
  r.post('/v1/pornstars-search', handleXHamsterPornstarsSearch);
  return r;
}
