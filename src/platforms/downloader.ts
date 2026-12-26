import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../lib/types';

const PROXY_BASES = [
  'https://proxy.pixovia2.workers.dev/?url=',
  'https://proxy.pixovia3.workers.dev/?url=',
];

export type DetectedPlatform = 'yt' | 'x' | 'fb' | 'ig' | 'tt' | 'other';
export type MirrorName = 'genspark' | 'turboscribe' | 'snapwc' | 'snapany' | 'vidssave' | 'vidssave-net' | 'x-downloader';

export interface DownloadFormat {
  quality: string;
  ext: string;
  url: string;
  size?: number | null;
}

export interface MirrorResult {
  ok: boolean;
  mirror: MirrorName;
  title?: string;
  thumbnail?: string | null;
  downloadUrl?: string;
  formats?: DownloadFormat[];
  raw?: unknown;
  error?: string;
}

function detectPlatformType(rawUrl: string, explicitType?: string): DetectedPlatform {
  const t = (explicitType || '').trim().toLowerCase();
  if (t === 'yt' || t === 'youtube') return 'yt';
  if (t === 'x' || t === 'twitter') return 'x';
  if (t === 'fb' || t === 'facebook') return 'fb';
  if (t === 'ig' || t === 'instagram') return 'ig';
  if (t === 'tt' || t === 'tiktok') return 'tt';
  if (t && t !== 'auto') return 'other';

  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
      return 'yt';
    }
    if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com' || host === 'fxtwitter.com' || host === 'vxtwitter.com') {
      return 'x';
    }
    if (host.includes('facebook.com') || host === 'fb.watch') return 'fb';
    if (host.includes('instagram.com') || host === 'instagr.am') return 'ig';
    if (host.includes('tiktok.com')) return 'tt';
  } catch {
    // ignore
  }
  return 'other';
}

function normalizeYouTubeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes('youtube.com') && u.searchParams.has('v')) {
      return `https://www.youtube.com/watch?v=${u.searchParams.get('v')}`;
    }
    if (u.hostname === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    }
  } catch {
    // ignore
  }
  return rawUrl;
}

async function fetchWithProxyFallback(url: string, init: RequestInit): Promise<Response> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(9000) });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && !ct.includes('text/html')) return res;
    if (res.status !== 403 && res.status !== 429 && res.status !== 503) {
      const txt = await res.clone().text().catch(() => '');
      if (!txt.includes('<title>Just a moment...</title>')) return res;
    }
  } catch {
    // try proxy
  }

  for (const proxy of PROXY_BASES) {
    try {
      const res = await fetch(proxy + encodeURIComponent(url), { ...init, signal: AbortSignal.timeout(9000) });
      if (res.ok) return res;
    } catch {
      // continue
    }
  }
  return fetch(url, { ...init, signal: AbortSignal.timeout(9000) });
}

async function tryGenspark(url: string): Promise<MirrorResult> {
  try {
    const res = await fetchWithProxyFallback('https://www.genspark.ai/api/public/video-preview/detect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://www.genspark.ai',
        Referer: 'https://www.genspark.ai/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({ url }),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok || !data) {
      return { ok: false, mirror: 'genspark', error: `Genspark returned HTTP ${res.status}` };
    }
    const formats: DownloadFormat[] = [];
    const list = Array.isArray(data.formats) ? data.formats : Array.isArray(data.streams) ? data.streams : [];
    for (const f of list) {
      if (f?.url) {
        formats.push({
          quality: String(f.quality || f.resolution || f.label || 'default'),
          ext: String(f.ext || f.format || 'mp4'),
          url: String(f.url),
          size: typeof f.size === 'number' ? f.size : null,
        });
      }
    }
    const downloadUrl = data.download_url || data.url || data.video_url || formats[0]?.url || '';
    if (!downloadUrl) {
      return { ok: false, mirror: 'genspark', error: 'Genspark returned no downloadable media URLs' };
    }
    return {
      ok: true,
      mirror: 'genspark',
      title: data.title || '',
      thumbnail: data.thumbnail || data.cover || null,
      downloadUrl,
      formats: formats.length ? formats : [{ quality: 'default', ext: 'mp4', url: downloadUrl }],
      raw: data,
    };
  } catch (err) {
    return { ok: false, mirror: 'genspark', error: err instanceof Error ? err.message : String(err) };
  }
}

async function tryTurboscribe(url: string): Promise<MirrorResult> {
  const cleanUrl = normalizeYouTubeUrl(url);
  try {
    const res = await fetchWithProxyFallback('https://turboscribe.ai/_htmx/NCN20gAEkZMBzQPXkQc', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/html, application/json',
        Origin: 'https://turboscribe.ai',
        Referer: 'https://turboscribe.ai/downloader/youtube/video/free',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({ url: cleanUrl }),
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, mirror: 'turboscribe', error: `TurboScribe returned HTTP ${res.status}` };
    }

    const formats: DownloadFormat[] = [];
    const seen = new Set<string>();
    try {
      const json = JSON.parse(text);
      const u = json.url || json.download_url || json.file_url;
      if (u) {
        seen.add(u);
        formats.push({ quality: 'hd', ext: 'mp4', url: u });
      }
    } catch {
      for (const m of text.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
        const u = m[1].replace(/&amp;/g, '&');
        if (!seen.has(u) && /\.(?:mp4|webm|m4a|mp3)|videoplayback|googlevideo|download/i.test(u)) {
          seen.add(u);
          formats.push({ quality: 'default', ext: u.includes('.mp3') ? 'mp3' : 'mp4', url: u });
        }
      }
    }

    if (formats.length === 0) {
      return { ok: false, mirror: 'turboscribe', error: 'TurboScribe returned no download URLs' };
    }
    const title = text.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() || '';
    return {
      ok: true,
      mirror: 'turboscribe',
      title,
      thumbnail: null,
      downloadUrl: formats[0].url,
      formats,
    };
  } catch (err) {
    return { ok: false, mirror: 'turboscribe', error: err instanceof Error ? err.message : String(err) };
  }
}

async function trySnapwc(url: string): Promise<MirrorResult> {
  try {
    const res = await fetchWithProxyFallback('https://api.snapwc.com/api.parser/parse', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://snapwc.com',
        Referer: 'https://snapwc.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({ url: normalizeYouTubeUrl(url) }),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok || !data) {
      return { ok: false, mirror: 'snapwc', error: `SnapWC returned HTTP ${res.status}` };
    }
    const formats: DownloadFormat[] = [];
    const list = Array.isArray(data.items) ? data.items : Array.isArray(data.formats) ? data.formats : [];
    for (const item of list) {
      if (item?.url) {
        formats.push({
          quality: String(item.quality_note || item.quality || 'default'),
          ext: String(item.ext || 'mp4'),
          url: String(item.url),
          size: typeof item.size === 'number' ? item.size : null,
        });
      }
    }
    const downloadUrl = data.url || formats[0]?.url || '';
    if (!downloadUrl) {
      return { ok: false, mirror: 'snapwc', error: data.message || data.error || 'SnapWC returned no download URLs' };
    }
    return {
      ok: true,
      mirror: 'snapwc',
      title: data.title || '',
      thumbnail: data.cover || data.thumbnail || null,
      downloadUrl,
      formats: formats.length ? formats : [{ quality: 'default', ext: 'mp4', url: downloadUrl }],
      raw: data,
    };
  } catch (err) {
    return { ok: false, mirror: 'snapwc', error: err instanceof Error ? err.message : String(err) };
  }
}

async function trySnapany(url: string): Promise<MirrorResult> {
  try {
    const res = await fetchWithProxyFallback('https://api.snapany.com/v1/extract', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://snapany.com',
        Referer: 'https://snapany.com/youtube-video-downloader',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({ link: url }),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok || !data) {
      return { ok: false, mirror: 'snapany', error: `SnapAny returned HTTP ${res.status}` };
    }
    const medias = Array.isArray(data.medias) ? data.medias : [];
    const formats: DownloadFormat[] = medias
      .filter((m: any) => m?.resource_url)
      .map((m: any) => ({
        quality: String(m.quality || m.media_type || 'default'),
        ext: String(m.extension || 'mp4'),
        url: String(m.resource_url),
      }));
    if (formats.length === 0) {
      return { ok: false, mirror: 'snapany', error: data.message || 'SnapAny returned no download URLs' };
    }
    return {
      ok: true,
      mirror: 'snapany',
      title: data.text || '',
      thumbnail: data.cover || null,
      downloadUrl: formats[0].url,
      formats,
      raw: data,
    };
  } catch (err) {
    return { ok: false, mirror: 'snapany', error: err instanceof Error ? err.message : String(err) };
  }
}

async function tryVidssaveCom(url: string): Promise<MirrorResult> {
  try {
    const body = new URLSearchParams({
      auth: '20250901majwlqo',
      domain: 'api-ak.vidssave.com',
      origin: 'source',
      link: url,
    }).toString();

    const res = await fetchWithProxyFallback('https://api.vidssave.com/api/contentsite_api/media/parse', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Origin: 'https://vidssave.com',
        Referer: 'https://vidssave.com/index-5ru',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body,
    });
    const json = (await res.json().catch(() => null)) as any;
    const d = json?.data || json;
    if (!res.ok || !json || json.status === 0) {
      return { ok: false, mirror: 'vidssave', error: json?.msg || json?.status_code || `VidsSave.com returned HTTP ${res.status}` };
    }

    const rawList = Array.isArray(d?.resources) ? d.resources : Array.isArray(d?.medias) ? d.medias : Array.isArray(d?.formats) ? d.formats : [];
    const formats: DownloadFormat[] = rawList
      .filter((r: any) => r?.download_url || r?.url)
      .map((r: any) => ({
        quality: String(r.quality || r.label || r.type || 'default'),
        ext: String(r.format || r.ext || 'mp4'),
        url: String(r.download_url || r.url),
        size: typeof r.size === 'number' ? r.size : null,
      }));
    const downloadUrl = d?.download_url || d?.url || formats[0]?.url || '';
    if (!downloadUrl) {
      return { ok: false, mirror: 'vidssave', error: 'VidsSave.com returned no download URLs' };
    }
    return {
      ok: true,
      mirror: 'vidssave',
      title: d?.title || '',
      thumbnail: d?.thumbnail || d?.cover || null,
      downloadUrl,
      formats: formats.length ? formats : [{ quality: 'default', ext: 'mp4', url: downloadUrl }],
      raw: d,
    };
  } catch (err) {
    return { ok: false, mirror: 'vidssave', error: err instanceof Error ? err.message : String(err) };
  }
}

async function tryVidssaveNet(url: string): Promise<MirrorResult> {
  try {
    const res = await fetchWithProxyFallback('https://cdn1.rdsave.com/api/fetch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://vidssave.net',
        Referer: 'https://vidssave.net/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({ url }),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok || !data || data.status === 'error') {
      return { ok: false, mirror: 'vidssave-net', error: data?.error || `VidsSave.net returned HTTP ${res.status}` };
    }

    const formats: DownloadFormat[] = [];
    const list = Array.isArray(data.formats) ? data.formats : Array.isArray(data.medias) ? data.medias : Array.isArray(data.links) ? data.links : [];
    for (const f of list) {
      if (f?.url) {
        formats.push({
          quality: String(f.quality || f.label || 'default'),
          ext: String(f.ext || 'mp4'),
          url: String(f.url),
          size: typeof f.size === 'number' ? f.size : null,
        });
      }
    }
    const downloadUrl = data.downloadUrl || data.url || data.video || formats[0]?.url || '';
    if (!downloadUrl) {
      return { ok: false, mirror: 'vidssave-net', error: 'VidsSave.net returned no download URLs' };
    }
    return {
      ok: true,
      mirror: 'vidssave-net',
      title: data.title || '',
      thumbnail: data.thumbnail || data.cover || null,
      downloadUrl,
      formats: formats.length ? formats : [{ quality: 'default', ext: 'mp4', url: downloadUrl }],
      raw: data,
    };
  } catch (err) {
    return { ok: false, mirror: 'vidssave-net', error: err instanceof Error ? err.message : String(err) };
  }
}

async function tryXDownloader(url: string, format = '.mp4'): Promise<MirrorResult> {
  const allowedTypes = new Set(['.mp4', '.mp3', 'screenshot', '.png', '.jpg']);
  const reqType = allowedTypes.has(format.toLowerCase()) ? format.toLowerCase() : '.mp4';
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Origin: 'https://x-downloader.com',
    Referer: 'https://x-downloader.com/en/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };

  try {
    const valRes = await fetch('https://api.x-downloader.com/validate', {
      method: 'POST',
      headers,
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(8000),
    });
    const valData = (await valRes.json().catch(() => null)) as any;
    if (!valRes.ok || valData?.status !== 'ok') {
      return { ok: false, mirror: 'x-downloader', error: valData?.error || `x-downloader validate returned HTTP ${valRes.status}` };
    }

    const reqRes = await fetch('https://api.x-downloader.com/request', {
      method: 'POST',
      headers,
      body: JSON.stringify({ url, type: reqType }),
      signal: AbortSignal.timeout(12000),
    });
    const reqData = (await reqRes.json().catch(() => null)) as any;
    if (!reqRes.ok || !reqData?.filename) {
      return { ok: false, mirror: 'x-downloader', error: reqData?.error || `x-downloader request returned HTTP ${reqRes.status}` };
    }

    const host = reqData.host || 'api.x-downloader.com';
    const downloadUrl = `https://${host}/${String(reqData.filename).replace(/^\/+/, '')}`;
    const ext = reqType.replace(/^\./, '') === 'screenshot' ? 'png' : reqType.replace(/^\./, '');

    return {
      ok: true,
      mirror: 'x-downloader',
      title: reqData.title || '',
      thumbnail: null,
      downloadUrl,
      formats: [{ quality: reqType, ext, url: downloadUrl }],
      raw: reqData,
    };
  } catch (err) {
    return { ok: false, mirror: 'x-downloader', error: err instanceof Error ? err.message : String(err) };
  }
}

async function resolveDownload(
  url: string,
  explicitType?: string,
  explicitMirror?: string,
  format = '.mp4'
) {
  const detectedType = detectPlatformType(url, explicitType);
  const requestedMirror = (explicitMirror || 'auto').trim().toLowerCase();

  const mirrorOrder: MirrorName[] =
    requestedMirror !== 'auto'
      ? [requestedMirror as MirrorName]
      : detectedType === 'x'
        ? ['x-downloader', 'vidssave', 'vidssave-net']
        : detectedType === 'yt'
          ? ['genspark', 'turboscribe', 'snapwc', 'snapany', 'vidssave', 'vidssave-net']
          : ['vidssave', 'vidssave-net', 'snapany', 'genspark'];

  const attempts: Array<{ mirror: string; ok: boolean; error?: string }> = [];

  for (const m of mirrorOrder) {
    let res: MirrorResult;
    if (m === 'genspark') res = await tryGenspark(url);
    else if (m === 'turboscribe') res = await tryTurboscribe(url);
    else if (m === 'snapwc') res = await trySnapwc(url);
    else if (m === 'snapany') res = await trySnapany(url);
    else if (m === 'vidssave') res = await tryVidssaveCom(url);
    else if (m === 'vidssave-net') res = await tryVidssaveNet(url);
    else if (m === 'x-downloader') res = await tryXDownloader(url, format);
    else {
      attempts.push({ mirror: m, ok: false, error: `Unknown mirror: ${m}` });
      continue;
    }

    if (res.ok) {
      attempts.push({ mirror: m, ok: true });
      return {
        ok: true as const,
        type: detectedType,
        mirror: res.mirror,
        url,
        title: res.title || '',
        thumbnail: res.thumbnail || null,
        downloadUrl: res.downloadUrl,
        formats: res.formats || [],
        attempts,
      };
    }
    attempts.push({ mirror: m, ok: false, error: res.error });
  }

  return {
    ok: false as const,
    type: detectedType,
    url,
    error: 'All selected mirrors failed to resolve download URL',
    attempts,
  };
}

export async function handleDownload(c: Context<{ Bindings: Env }>) {
  let url = (c.req.query('url') ?? '').trim();
  let type = (c.req.query('type') ?? 'auto').trim();
  let mirror = (c.req.query('mirror') ?? 'auto').trim();
  let format = (c.req.query('format') ?? '.mp4').trim();

  if (c.req.method === 'POST') {
    const body = await c.req.json<{ url?: string; type?: string; mirror?: string; format?: string }>().catch(() => ({} as any));
    url = url || String(body?.url || '').trim();
    type = body?.type ? String(body.type).trim() : type;
    mirror = body?.mirror ? String(body.mirror).trim() : mirror;
    format = body?.format ? String(body.format).trim() : format;
  }

  if (!url) return c.json({ ok: false, error: 'Missing required parameter: url' }, 400);

  const result = await resolveDownload(url, type, mirror, format);
  return c.json(result, result.ok ? 200 : 502);
}

export async function handleBulkDownload(c: Context<{ Bindings: Env }>) {
  const body = await c.req.json<{ urls?: string[]; type?: string; mirror?: string; format?: string }>().catch(() => ({} as any));
  const urls = Array.isArray(body?.urls) ? body.urls.map((u: unknown) => String(u || '').trim()).filter(Boolean).slice(0, 20) : [];
  if (urls.length === 0) {
    return c.json({ ok: false, error: 'Missing required array parameter: urls' }, 400);
  }
  const type = String(body?.type || 'auto').trim();
  const mirror = String(body?.mirror || 'auto').trim();
  const format = String(body?.format || '.mp4').trim();

  const results = await Promise.all(urls.map((u: string) => resolveDownload(u, type, mirror, format)));
  return c.json({ ok: true, count: results.length, results });
}

export async function handleMirrors(c: Context<{ Bindings: Env }>) {
  return c.json({
    ok: true,
    types: ['auto', 'yt', 'x', 'fb', 'ig', 'tt'],
    formats: ['.mp4', '.mp3', 'screenshot', '.png', '.jpg'],
    mirrors: {
      yt: ['genspark', 'turboscribe', 'snapwc', 'snapany', 'vidssave', 'vidssave-net'],
      x: ['x-downloader', 'vidssave', 'vidssave-net'],
      multi: ['vidssave', 'vidssave-net', 'snapany', 'genspark'],
    },
  });
}

export function createDownloaderRoutes() {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/v1/download', handleDownload);
  r.post('/v1/download', handleDownload);
  r.post('/v1/bulk', handleBulkDownload);
  r.get('/v1/mirrors', handleMirrors);
  return r;
}
