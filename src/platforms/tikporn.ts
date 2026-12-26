import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const TIKPORN_ENDPOINT = 'https://apiv2.tik.porn/getnextvideos';
const TIKPORN_BASE = 'https://tik.porn';
const DEFAULT_BUILD_ID = '9gy8UzstjL9G51otRd4EC';
const BUILD_ID_TTL_MS = 60 * 60 * 1000;
const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

let cachedBuildId: { id: string; expiresAt: number } | null = null;

type TikPornSearchType = 'all' | 'video' | 'models' | 'studio' | 'actions' | 'tag';

function normalizeSearchType(raw: string | undefined): TikPornSearchType {
  const v = (raw || 'all').trim().toLowerCase();
  if (v === 'video' || v === 'videos') return 'video';
  if (v === 'models' || v === 'model' || v === 'creator' || v === 'creators' || v === 'pornstar' || v === 'pornstars') {
    return 'models';
  }
  if (v === 'studio' || v === 'studios' || v === 'producer' || v === 'producers') {
    return 'studio';
  }
  if (v === 'actions' || v === 'action') return 'actions';
  if (v === 'tag' || v === 'tags') return 'tag';
  return 'all';
}

async function fetchTikPornGet(targetUrl: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/html, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://tik.porn/',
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

async function resolveBuildId(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedBuildId && Date.now() < cachedBuildId.expiresAt) {
    return cachedBuildId.id;
  }
  try {
    const res = await fetchTikPornGet(`${TIKPORN_BASE}/`);
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/"buildId"\s*:\s*"([^"]+)"/);
      if (match?.[1]) {
        cachedBuildId = { id: match[1], expiresAt: Date.now() + BUILD_ID_TTL_MS };
        return match[1];
      }
    }
  } catch {
    // Fallback to known buildId
  }
  return cachedBuildId?.id || DEFAULT_BUILD_ID;
}

function extractNextDataFromHtml(html: string): { buildId?: string; pageProps?: Record<string, unknown> } | null {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as { buildId?: string; props?: { pageProps?: Record<string, unknown> } };
    return { buildId: parsed.buildId, pageProps: parsed.props?.pageProps };
  } catch {
    return null;
  }
}

interface TikPornSearchFetchResult {
  buildId: string;
  pageProps: Record<string, unknown> | null;
  lastStatus: number;
}

async function fetchTikPornSearchPageProps(query: string, page: number): Promise<TikPornSearchFetchResult> {
  const qs = new URLSearchParams({ s: query });
  if (page > 1) qs.set('page', String(page));

  let buildId = await resolveBuildId(false);
  let pageProps: Record<string, unknown> | null = null;
  let lastStatus = 502;

  const jsonUrl = `${TIKPORN_BASE}/_next/data/${encodeURIComponent(buildId)}/search.json?${qs.toString()}`;
  let res = await fetchTikPornGet(jsonUrl);

  if (res.status === 404) {
    buildId = await resolveBuildId(true);
    const retryUrl = `${TIKPORN_BASE}/_next/data/${encodeURIComponent(buildId)}/search.json?${qs.toString()}`;
    res = await fetchTikPornGet(retryUrl);
  }

  if (res.ok) {
    const data = (await res.json()) as { pageProps?: Record<string, unknown> };
    pageProps = data.pageProps ?? null;
  } else {
    lastStatus = res.status;
    const htmlRes = await fetchTikPornGet(`${TIKPORN_BASE}/search?${qs.toString()}`);
    if (htmlRes.ok) {
      const extracted = extractNextDataFromHtml(await htmlRes.text());
      if (extracted?.buildId) {
        buildId = extracted.buildId;
        cachedBuildId = { id: buildId, expiresAt: Date.now() + BUILD_ID_TTL_MS };
      }
      pageProps = extracted?.pageProps ?? null;
    } else {
      lastStatus = htmlRes.status;
    }
  }

  return { buildId, pageProps, lastStatus };
}

export async function handleTikPornSearch(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required query parameter: s (or q)' }, 400);
  }

  const searchType = normalizeSearchType(c.req.query('type'));
  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let fetched: TikPornSearchFetchResult;
  try {
    fetched = await fetchTikPornSearchPageProps(query, page);
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach tik.porn search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }

  const { buildId, pageProps, lastStatus } = fetched;
  if (!pageProps) {
    return c.json(
      { ok: false, error: `tik.porn search returned HTTP ${lastStatus}` },
      lastStatus >= 400 && lastStatus < 600 ? (lastStatus as 400) : 502
    );
  }

  const searchTerm = (pageProps.searchTerm as Record<string, unknown> | undefined) ?? null;
  const initialResultsObj = (pageProps.initialResults as { data?: Array<Record<string, unknown>> } | undefined) ?? {};
  const initialVideosObj =
    (pageProps.initialVideoResults as { data?: Array<Record<string, unknown>>; pagination?: Record<string, unknown> } | undefined) ??
    {};
  const initialRelatedObj =
    (pageProps.initialRelatedSearches as { data?: Array<Record<string, unknown>> } | undefined) ?? {};

  const entityItems = Array.isArray(initialResultsObj.data) ? initialResultsObj.data : [];
  const videos = Array.isArray(initialVideosObj.data) ? initialVideosObj.data : [];
  const models = entityItems.filter((item) => item.type === 'PORNSTAR' || item.type === 'CREATOR');
  const studios = entityItems.filter((item) => item.type === 'PRODUCER');
  const actions = entityItems.filter((item) => item.type === 'ACTION');
  const tags = entityItems.filter((item) => item.type === 'TAG');

  let results: Array<Record<string, unknown>>;
  if (searchType === 'video') {
    results = videos;
  } else if (searchType === 'models') {
    results = models;
  } else if (searchType === 'studio') {
    results = studios;
  } else if (searchType === 'actions') {
    results = actions;
  } else if (searchType === 'tag') {
    results = tags;
  } else {
    results = [...entityItems, ...videos];
  }

  const basePayload: Record<string, unknown> = {
    ok: true,
    platform: 'tikporn',
    query,
    type: searchType,
    page,
    buildId,
    aggregations: searchTerm?.aggregations ?? null,
    pagination: initialVideosObj.pagination ?? null,
    relatedSearches: Array.isArray(initialRelatedObj.data) ? initialRelatedObj.data : [],
    count: results.length,
    results,
  };

  if (searchType === 'all') {
    basePayload.videos = videos;
    basePayload.models = models;
    basePayload.studios = studios;
    basePayload.actions = actions;
    basePayload.tags = tags;
  }

  return c.json(basePayload);
}

function parseBool(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  return fallback;
}

function parseFilter(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    const s = val.trim();
    if (s.startsWith('[')) {
      try {
        const arr = JSON.parse(s);
        if (Array.isArray(arr)) return arr.map((x) => String(x || '').trim()).filter(Boolean);
      } catch {}
    }
    return s.split(',').map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

async function fetchTikPorn(payload: Record<string, any>) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://tik.porn',
    Referer: 'https://tik.porn/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
  const body = JSON.stringify(payload);

  const attempts = [
    TIKPORN_ENDPOINT,
    ...PROXY_BASES.map((b) => `${b}${encodeURIComponent(TIKPORN_ENDPOINT)}`),
  ];

  let lastStatus = 502;
  for (const url of attempts) {
    try {
      const res = await fetch(url, { method: 'POST', headers, body });
      lastStatus = res.status;
      if (!res.ok) continue;
      const data: any = await res.json().catch(() => null);
      if (data !== null) return { ok: true as const, status: res.status, data };
    } catch {}
  }

  return { ok: false as const, status: lastStatus, error: `TikPorn upstream returned ${lastStatus}` };
}

async function handleTikPornVideos(c: Context<{ Bindings: Env }>) {
  let body: any = {};
  if (c.req.method === 'POST') {
    body = await c.req.json().catch(() => ({}));
  }

  const rawAmount = body?.amount ?? c.req.query('amount');
  const parsedAmount = parseInt(String(rawAmount ?? '7'), 10);
  const amount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.min(50, parsedAmount) : 7;

  const rawSfw = body?.sfw_mode ?? c.req.query('sfw_mode');
  const parsedSfw = parseInt(String(rawSfw ?? '0'), 10);
  const sfw_mode = Number.isFinite(parsedSfw) ? parsedSfw : 0;

  const payload = {
    amount,
    filter: parseFilter(body?.filter ?? c.req.query('filter')),
    sfw_mode,
    forcerand: parseBool(body?.forcerand ?? c.req.query('forcerand'), false),
    first_chunk: parseBool(body?.first_chunk ?? c.req.query('first_chunk'), false),
  };

  const res = await fetchTikPorn(payload);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error }, (res.status >= 400 && res.status < 600 ? res.status : 502) as any);
  }

  const results = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data?.videos)
      ? res.data.videos
      : Array.isArray(res.data?.results)
        ? res.data.results
        : res.data;

  return c.json({
    ok: true,
    platform: 'tikporn',
    params: payload,
    count: Array.isArray(results) ? results.length : undefined,
    results,
  });
}

export async function handleTikPornTube(c: Context<{ Bindings: Env }>) {
  const query = (c.req.query('s') ?? c.req.query('q') ?? '').trim();
  if (!query) {
    return c.json({ ok: false, error: 'Missing required query parameter: s (or q)' }, 400);
  }

  const rawPage = Number.parseInt(c.req.query('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  let fetched: TikPornSearchFetchResult;
  try {
    fetched = await fetchTikPornSearchPageProps(query, page);
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach tik.porn search', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }

  const { pageProps, lastStatus } = fetched;
  if (!pageProps) {
    return c.json(
      { ok: false, error: `tik.porn search returned HTTP ${lastStatus}` },
      lastStatus >= 400 && lastStatus < 600 ? (lastStatus as 400) : 502
    );
  }

  const initialVideosObj =
    (pageProps.initialVideoResults as { data?: Array<Record<string, unknown>> } | undefined) ?? {};
  const videos = Array.isArray(initialVideosObj.data) ? initialVideosObj.data : [];

  const formatted = videos.map((v) => {
    const texts = v.texts as { video?: { parsed_text?: string; text?: string } } | undefined;
    const metadata = v.metadata as { title?: string } | undefined;
    const title = String(texts?.video?.parsed_text ?? texts?.video?.text ?? metadata?.title ?? '').trim();

    const sourceObj = v.source as { src?: string } | undefined;
    const sourcesArr = Array.isArray(v.sources) ? (v.sources as Array<{ src?: string; type?: string }>) : [];
    const primaryUrl = String(sourceObj?.src ?? sourcesArr[0]?.src ?? '').trim();

    const thumbnails = v.thumbnails as { md?: string; sm?: string } | undefined;
    const thumbnail = String(v.poster ?? thumbnails?.md ?? thumbnails?.sm ?? '').trim();

    const userObj = v.user as { name?: string; image?: string } | undefined;

    return {
      id: v.id,
      title,
      type: 'shortz',
      url: primaryUrl,
      sources: sourcesArr,
      duration: v.watchTime ?? v.duration ?? null,
      likes: v.likes ?? null,
      views: v.views ?? null,
      thumbnail,
      thumbnail_need_proxy: true,
      video_need_proxy: false,
      user: userObj?.name ?? '',
      avatar: userObj?.image ?? '',
    };
  });

  return c.json(formatted);
}

interface TikPornFeedListConfig {
  upstreamPath: string;
  idParam: 'userid' | 'producerid' | 'tagid' | 'actionid';
}

async function handleTikPornFeedList(c: Context<{ Bindings: Env }>, config: TikPornFeedListConfig) {
  const idValue = (c.req.query(config.idParam) ?? c.req.query('id') ?? '').trim();
  if (!idValue) {
    return c.json({ ok: false, error: `Missing required query parameter: ${config.idParam}` }, 400);
  }

  const limit = (c.req.query('limit') ?? '12').trim();
  const offset = (c.req.query('offset') ?? '0').trim();
  const sort = (c.req.query('sort') ?? 'recent').trim();
  const sfwMode = (c.req.query('sfw_mode') ?? '0').trim();

  const qs = new URLSearchParams({
    [config.idParam]: idValue,
    limit,
    offset,
    sort,
    sfw_mode: sfwMode,
  });

  const targetUrl = `https://apiv2.tik.porn/${config.upstreamPath}?${qs.toString()}`;
  try {
    const res = await fetchTikPornGet(targetUrl);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `apiv2.tik.porn/${config.upstreamPath} returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }

    const payload = (await res.json()) as {
      data?: { videos?: unknown[] } | unknown[];
    };
    const videos = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.data?.videos)
        ? payload.data.videos
        : [];

    return c.json({
      ok: true,
      platform: 'tikporn',
      params: {
        [config.idParam]: idValue,
        limit: Number(limit),
        offset: Number(offset),
        sort,
        sfw_mode: Number(sfwMode),
      },
      count: videos.length,
      results: videos,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: `Failed to reach apiv2.tik.porn/${config.upstreamPath}`,
        details: err instanceof Error ? err.message : String(err),
      },
      502
    );
  }
}

export async function handleTikPornUserBySlug(c: Context<{ Bindings: Env }>) {
  const slug = (c.req.query('slug') ?? '').trim();
  if (!slug) {
    return c.json({ ok: false, error: 'Missing required query parameter: slug' }, 400);
  }

  const includeVideos = (c.req.query('include_videos') ?? '0').trim();
  const includeTotalLikes = (c.req.query('include_total_likes') ?? '1').trim();

  const qs = new URLSearchParams({
    slug,
    include_videos: includeVideos,
    include_total_likes: includeTotalLikes,
  });

  try {
    const res = await fetchTikPornGet(`https://apiv2.tik.porn/getuserbyslug?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `apiv2.tik.porn/getuserbyslug returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }

    const payload = (await res.json()) as { data?: Record<string, unknown> };
    return c.json({
      ok: true,
      platform: 'tikporn',
      params: {
        slug,
        include_videos: Number(includeVideos),
        include_total_likes: Number(includeTotalLikes),
      },
      user: payload?.data ?? payload,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: 'Failed to reach apiv2.tik.porn/getuserbyslug',
        details: err instanceof Error ? err.message : String(err),
      },
      502
    );
  }
}

export async function handleTikPornLiveModels(c: Context<{ Bindings: Env }>) {
  const qs = new URLSearchParams({
    landing: (c.req.query('landing') ?? 'Chat').trim(),
    stripcashR: (c.req.query('stripcashR') ?? '0').trim(),
    forceClient: (c.req.query('forceClient') ?? '1').trim(),
    modelPromotion: (c.req.query('modelPromotion') ?? '0').trim(),
    limit: (c.req.query('limit') ?? '10').trim(),
  });
  const modelsList = (c.req.query('modelsList') ?? '').trim();
  if (modelsList) qs.set('modelsList', modelsList);

  try {
    const res = await fetchTikPornGet(`https://go.tikporn.me/api/models?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `go.tikporn.me/api/models returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }
    const data = (await res.json()) as { count?: number; total?: number; models?: unknown[] };
    const models = Array.isArray(data?.models) ? data.models : [];
    return c.json({
      ok: true,
      platform: 'tikporn',
      count: models.length,
      total: data?.total ?? null,
      models,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach go.tikporn.me/api/models', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleTikPornLivecamIds(c: Context<{ Bindings: Env }>) {
  const multi = [...(c.req.queries('slugs[]') ?? []), ...(c.req.queries('slugs') ?? [])];
  const slugs = multi
    .flatMap((s) => s.split(','))
    .map((s) => s.trim())
    .filter(Boolean);

  if (slugs.length === 0) {
    return c.json({ ok: false, error: 'Missing required query parameter: slugs (comma-separated or slugs[])' }, 400);
  }

  const qs = new URLSearchParams();
  for (const s of slugs) qs.append('slugs[]', s);
  qs.set('in_recombee', (c.req.query('in_recombee') ?? '1').trim());

  try {
    const res = await fetchTikPornGet(`https://apiv2.tik.porn/getlivecamidsbyslug?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `apiv2.tik.porn/getlivecamidsbyslug returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }
    const payload = (await res.json()) as { extradata?: unknown; data?: unknown };
    return c.json({
      ok: true,
      platform: 'tikporn',
      slugs,
      extradata: payload?.extradata ?? payload?.data ?? payload,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach apiv2.tik.porn/getlivecamidsbyslug', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleTikPornModelChat(c: Context<{ Bindings: Env }>) {
  const modelId = (c.req.query('modelId') ?? c.req.query('id') ?? '').trim();
  if (!modelId) {
    return c.json({ ok: false, error: 'Missing required query parameter: modelId (or id)' }, 400);
  }

  try {
    const res = await fetchTikPornGet(`https://tik.red/api/front/v2/models/${encodeURIComponent(modelId)}/chat`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `tik.red model chat returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }
    const payload = (await res.json()) as { messages?: unknown[] };
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    return c.json({
      ok: true,
      platform: 'tikporn',
      modelId,
      count: messages.length,
      messages,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach tik.red model chat', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleTikPornCam(c: Context<{ Bindings: Env }>) {
  const name = (c.req.query('name') ?? '').trim();
  if (!name) {
    return c.json({ ok: false, error: 'Missing required query parameter: name' }, 400);
  }
  const provider = (c.req.query('provider') ?? 'tikred').trim();
  const qs = new URLSearchParams({ name, provider });

  try {
    const res = await fetchTikPornGet(`https://ratecams.tik.porn/feed/getcam?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `ratecams.tik.porn/feed/getcam returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }
    const payload = (await res.json()) as { data?: Record<string, unknown> };
    return c.json({
      ok: true,
      platform: 'tikporn',
      params: { name, provider },
      cam: payload?.data ?? payload,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach ratecams.tik.porn/feed/getcam', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleTikPornTubeLives(c: Context<{ Bindings: Env }>) {
  const qs = new URLSearchParams({
    landing: (c.req.query('landing') ?? 'Chat').trim(),
    stripcashR: (c.req.query('stripcashR') ?? '0').trim(),
    forceClient: (c.req.query('forceClient') ?? '1').trim(),
    modelPromotion: (c.req.query('modelPromotion') ?? '0').trim(),
    limit: (c.req.query('limit') ?? '20').trim(),
  });
  const modelsList = (c.req.query('modelsList') ?? c.req.query('s') ?? c.req.query('q') ?? '').trim();
  if (modelsList) qs.set('modelsList', modelsList);

  try {
    const res = await fetchTikPornGet(`https://go.tikporn.me/api/models?${qs.toString()}`);
    if (!res.ok) {
      return c.json(
        { ok: false, error: `go.tikporn.me/api/models returned HTTP ${res.status}` },
        res.status >= 400 && res.status < 600 ? (res.status as 400) : 502
      );
    }

    const data = (await res.json()) as { models?: Array<Record<string, unknown>> };
    const models = Array.isArray(data?.models) ? data.models : [];

    const formatted = models.map((m) => {
      const streamObj = m.stream as { url?: string; urls?: Record<string, string> } | undefined;
      const urlsMap = streamObj?.urls ?? {};
      const sources: Array<{ label: string; src: string; type: string }> = [];
      const seenSrc = new Set<string>();

      for (const [label, src] of Object.entries(urlsMap)) {
        const clean = String(src || '').trim();
        if (!clean || seenSrc.has(clean)) continue;
        seenSrc.add(clean);
        sources.push({ label, src: clean, type: 'application/x-mpegURL' });
      }
      if (streamObj?.url && !seenSrc.has(streamObj.url)) {
        sources.unshift({ label: 'default', src: streamObj.url, type: 'application/x-mpegURL' });
      }

      const primaryUrl = String(urlsMap.original ?? streamObj?.url ?? sources[0]?.src ?? '').trim();
      const username = String(m.username ?? '').trim();
      const thumbnail = String(
        m.previewUrlThumbBig ?? m.snapshotUrl ?? m.previewUrl ?? m.avatarUrl ?? ''
      ).trim();

      return {
        id: m.id,
        title: username ? `${username} Live` : String(m.id ?? 'Live'),
        type: 'live',
        url: primaryUrl,
        sources,
        duration: null,
        likes: m.favoritedCount ?? null,
        views: m.viewersCount ?? null,
        thumbnail,
        user: username,
        avatar: String(m.avatarUrl ?? '').trim(),
      };
    });

    return c.json(formatted);
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach go.tikporn.me/api/models', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

async function fetchTikPornCommentsRaw(videoid: string, limit: string, offset: string) {
  const qs = new URLSearchParams({ videoid, limit, offset });
  const res = await fetchTikPornGet(`https://apiv2.tik.porn/getvideocomments?${qs.toString()}`);
  if (!res.ok) {
    return {
      ok: false as const,
      status: res.status,
      error: `apiv2.tik.porn/getvideocomments returned HTTP ${res.status}`,
      comments: [] as Array<Record<string, unknown>>,
    };
  }
  const payload = (await res.json()) as {
    data?: { video_comments?: { content?: Array<Record<string, unknown>> } };
  };
  const comments = Array.isArray(payload?.data?.video_comments?.content)
    ? payload.data.video_comments.content
    : [];
  return { ok: true as const, status: 200, comments };
}

export async function handleTikPornLike(c: Context<{ Bindings: Env }>) {
  let body: Record<string, unknown> = {};
  if (c.req.method === 'POST') {
    body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  }
  const videoid = String(c.req.query('videoid') ?? c.req.query('id') ?? body?.videoid ?? body?.id ?? '').trim();
  if (!videoid) {
    return c.json({ ok: false, error: 'Missing required parameter: videoid (or id)' }, 400);
  }

  const form = new FormData();
  form.set('videoid', videoid);
  form.set('rating', '1');

  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: 'https://tik.porn',
    Referer: 'https://tik.porn/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  try {
    let res = await fetch('https://apiv2.tik.porn/updaterating', {
      method: 'POST',
      headers,
      body: form,
    });
    if (!res.ok) {
      for (const base of PROXY_BASES) {
        const pr = await fetch(`${base}${encodeURIComponent('https://apiv2.tik.porn/updaterating')}`, {
          method: 'POST',
          headers,
          body: form,
        }).catch(() => null);
        if (pr && pr.ok) {
          res = pr;
          break;
        }
      }
    }

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return c.json({ ok: false, error: `apiv2.tik.porn/updaterating returned HTTP ${res.status}`, details: data }, 502);
    }
    return c.json({ ok: true, platform: 'tikporn', videoid, rating: 1, result: data });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach apiv2.tik.porn/updaterating', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleTikPornComments(c: Context<{ Bindings: Env }>) {
  const videoid = (c.req.query('videoid') ?? c.req.query('id') ?? '').trim();
  if (!videoid) {
    return c.json({ ok: false, error: 'Missing required query parameter: videoid (or id)' }, 400);
  }
  const limit = (c.req.query('limit') ?? '10').trim();
  const offset = (c.req.query('offset') ?? '0').trim();

  try {
    const out = await fetchTikPornCommentsRaw(videoid, limit, offset);
    if (!out.ok) {
      return c.json({ ok: false, error: out.error }, out.status >= 400 && out.status < 600 ? (out.status as 400) : 502);
    }
    return c.json({
      ok: true,
      platform: 'tikporn',
      videoid,
      limit: Number(limit),
      offset: Number(offset),
      count: out.comments.length,
      results: out.comments,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach apiv2.tik.porn/getvideocomments', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export async function handleTikPornTubeComments(c: Context<{ Bindings: Env }>) {
  const videoid = (c.req.query('id') ?? c.req.query('videoid') ?? '').trim();
  if (!videoid) {
    return c.json({ ok: false, error: 'Missing required query parameter: id (or videoid)' }, 400);
  }
  const limit = (c.req.query('limit') ?? '10').trim();
  const offset = (c.req.query('offset') ?? '0').trim();

  try {
    const out = await fetchTikPornCommentsRaw(videoid, limit, offset);
    if (!out.ok) {
      return c.json({ ok: false, error: out.error }, out.status >= 400 && out.status < 600 ? (out.status as 400) : 502);
    }
    return c.json(
      out.comments.map((cm) => {
        const d = String(cm.creationDate ?? '').trim();
        const t = String(cm.creationTime ?? '').trim();
        return {
          id: cm.id,
          text: String(cm.content ?? ''),
          author: String(cm.username ?? 'User'),
          avatar: cm.avatar ? String(cm.avatar) : '',
          createdAt: d && t ? `${d}T${t}Z` : d,
          likes: cm.like_counter ?? 0,
          replies: cm.reply_counter ?? 0,
        };
      })
    );
  } catch (err) {
    return c.json(
      { ok: false, error: 'Failed to reach apiv2.tik.porn/getvideocomments', details: err instanceof Error ? err.message : String(err) },
      502
    );
  }
}

export function createTikPornRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.get('/v1/videos', handleTikPornVideos);
  router.post('/v1/videos', handleTikPornVideos);
  router.get('/v1/search', handleTikPornSearch);
  router.get('/v1/tube', handleTikPornTube);
  router.get('/v1/user-videos', (c) =>
    handleTikPornFeedList(c, { upstreamPath: 'getuservideos', idParam: 'userid' })
  );
  router.get('/v1/producer-videos', (c) =>
    handleTikPornFeedList(c, { upstreamPath: 'getproducervideos', idParam: 'producerid' })
  );
  router.get('/v1/tag-videos', (c) =>
    handleTikPornFeedList(c, { upstreamPath: 'gettagvideos', idParam: 'tagid' })
  );
  router.get('/v1/action-videos', (c) =>
    handleTikPornFeedList(c, { upstreamPath: 'getactionvideos', idParam: 'actionid' })
  );
  router.get('/v1/user', handleTikPornUserBySlug);
  router.get('/v1/live-models', handleTikPornLiveModels);
  router.get('/v1/livecam-ids', handleTikPornLivecamIds);
  router.get('/v1/model-chat', handleTikPornModelChat);
  router.get('/v1/cam', handleTikPornCam);
  router.get('/v1/tube-lives', handleTikPornTubeLives);
  router.get('/v1/like', handleTikPornLike);
  router.post('/v1/like', handleTikPornLike);
  router.get('/v1/comments', handleTikPornComments);
  router.get('/v1/tube-comments', handleTikPornTubeComments);
  return router;
}
