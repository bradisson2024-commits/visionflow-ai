import { config } from '../config.js';
import { cacheGet, cacheSet, trackUsage } from '../db.js';

/*
 * YouTube Data API v3. Coste de cuota (10.000 unidades/día gratis): search.list = 100, videos/channels.list = 1.
 * Todo se guarda en caché 6 h para no gastar cuota repitiendo búsquedas.
 * Solo se usan datos PÚBLICOS. La monetización NO es verificable por API: se marca como estimación.
 */
const API = 'https://www.googleapis.com/youtube/v3';
const TTL = 6 * 3600e3;

export class YouTubeError extends Error {}
export const youtubeConfigured = () => !!config.youtubeKey;

async function yt(endpoint, params, units) {
  if (!config.youtubeKey) throw new YouTubeError('Falta YOUTUBE_API_KEY en .env (gratis en Google Cloud Console → YouTube Data API v3).');
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== null));
  const key = `yt:${endpoint}:${qs}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  const r = await fetch(`${API}/${endpoint}?${qs}`, { headers: { 'x-goog-api-key': config.youtubeKey }, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = j.error?.errors?.[0]?.reason || '';
    throw new YouTubeError(reason === 'quotaExceeded' ? 'Cuota diaria de YouTube agotada (se renueva a medianoche, hora del Pacífico).' : `YouTube ${r.status}: ${j.error?.message || reason}`);
  }
  trackUsage('youtube_units', 'youtube', 0, units);
  cacheSet(key, j, TTL);
  return j;
}

/** ISO 8601 (PT1H2M3S) → segundos */
export function isoDuration(s = '') {
  const m = s.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}
const daysSince = d => Math.max(1, (Date.now() - new Date(d).getTime()) / 86400e3);
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function videosById(ids) {
  const out = [];
  for (const c of chunk([...new Set(ids)], 50)) {
    const j = await yt('videos', { part: 'snippet,statistics,contentDetails', id: c.join(','), maxResults: 50 }, 1);
    out.push(...(j.items || []));
  }
  return out;
}
async function channelsById(ids) {
  const out = [];
  for (const c of chunk([...new Set(ids)], 50)) {
    const j = await yt('channels', { part: 'snippet,statistics,contentDetails,brandingSettings', id: c.join(','), maxResults: 50 }, 1);
    out.push(...(j.items || []));
  }
  return out;
}

function mapVideo(v, ch) {
  const views = Number(v.statistics?.viewCount || 0);
  const subs = ch && !ch.statistics?.hiddenSubscriberCount ? Number(ch.statistics?.subscriberCount || 0) : null;
  const days = daysSince(v.snippet.publishedAt);
  return {
    id: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, title: v.snippet.title,
    thumbnail: v.snippet.thumbnails?.high?.url || v.snippet.thumbnails?.medium?.url,
    channelId: v.snippet.channelId, channelTitle: v.snippet.channelTitle, channelUrl: `https://www.youtube.com/channel/${v.snippet.channelId}`,
    publishedAt: v.snippet.publishedAt, duration: isoDuration(v.contentDetails?.duration), language: v.snippet.defaultAudioLanguage || v.snippet.defaultLanguage || null,
    views, likes: Number(v.statistics?.likeCount || 0) || null, comments: Number(v.statistics?.commentCount || 0) || null,
    viewsPerDay: Math.round(views / days), channelSubs: subs, viewsToSubs: subs ? +(views / Math.max(1, subs)).toFixed(2) : null,
    smallChannelViral: subs !== null && subs < 50000 && views > subs * 3,
  };
}

const DATE_RANGES = { '7d': 7, '30d': 30, '90d': 90, '365d': 365, all: null };
// Redondeado al día: así la misma búsqueda reutiliza la caché y no gasta 100 unidades de cuota otra vez
const publishedAfter = r => (DATE_RANGES[r] ? new Date(Date.now() - DATE_RANGES[r] * 86400e3).toISOString().slice(0, 10) + 'T00:00:00Z' : undefined);

async function searchVideoIds({ q, lang, region, range, pages = 1, duration }) {
  const ids = [];
  let pageToken;
  for (let i = 0; i < pages; i++) {
    const j = await yt('search', {
      part: 'snippet', type: 'video', q, maxResults: 50, order: 'viewCount', relevanceLanguage: lang, regionCode: region,
      publishedAfter: publishedAfter(range), videoDuration: duration, pageToken,
    }, 100);
    ids.push(...(j.items || []).map(x => x.id.videoId).filter(Boolean));
    pageToken = j.nextPageToken;
    if (!pageToken) break;
  }
  return ids;
}

/** Buscador de vídeos virales. */
export async function findViralVideos({ q, lang = 'es', region, range = '30d', minViews = 0, maxSubs, duration, pages = 1 }) {
  if (!q?.trim()) throw new YouTubeError('Escribe una temática o palabras clave');
  const ids = await searchVideoIds({ q, lang, region, range, pages: Math.min(3, pages), duration });
  const vids = await videosById(ids);
  const chans = new Map((await channelsById(vids.map(v => v.snippet.channelId))).map(c => [c.id, c]));
  return vids.map(v => mapVideo(v, chans.get(v.snippet.channelId)))
    .filter(v => v.views >= (Number(minViews) || 0))
    .filter(v => !maxSubs || (v.channelSubs !== null && v.channelSubs <= Number(maxSubs)))
    .sort((a, b) => b.viewsPerDay - a.viewsPerDay);
}

/**
 * Buscador de canales ganadores: parte de los vídeos más vistos del periodo y analiza sus canales.
 * Prioriza canales jóvenes con muchas visualizaciones por suscriptor.
 */
export async function findChannels({ q, lang = 'es', region, range = '90d', minSubs = 0, maxSubs = 500000, maxAgeDays, pages = 2 }) {
  if (!q?.trim()) throw new YouTubeError('Escribe un nicho o palabras clave');
  const ids = await searchVideoIds({ q, lang, region, range, pages: Math.min(3, pages) });
  const vids = await videosById(ids);
  const chans = await channelsById(vids.map(v => v.snippet.channelId));
  const byChannel = new Map();
  for (const v of vids) {
    const arr = byChannel.get(v.snippet.channelId) || [];
    arr.push(v); byChannel.set(v.snippet.channelId, arr);
  }
  const out = [];
  for (const c of chans) {
    const hidden = !!c.statistics?.hiddenSubscriberCount;
    const subs = hidden ? null : Number(c.statistics?.subscriberCount || 0);
    const created = c.snippet?.publishedAt || null;
    const ageDays = created ? Math.round(daysSince(created)) : null;
    if (subs !== null && (subs < Number(minSubs || 0) || subs > Number(maxSubs || Infinity))) continue;
    if (maxAgeDays && ageDays !== null && ageDays > Number(maxAgeDays)) continue;
    const totalViews = Number(c.statistics?.viewCount || 0);
    const videoCount = Number(c.statistics?.videoCount || 0);
    const top = (byChannel.get(c.id) || []).map(v => mapVideo(v, c)).sort((a, b) => b.views - a.views);
    const topViews = top[0]?.views || 0;
    const viewsPerSub = subs ? totalViews / Math.max(1, subs) : null;
    const viewsPerDayChannel = ageDays ? totalViews / ageDays : null;
    // Puntuación de oportunidad (0-100): canal joven + muchas vistas por suscriptor + vídeo destacado reciente fuerte
    const sAge = ageDays === null ? 0.4 : Math.max(0, 1 - ageDays / 730);
    const sRatio = viewsPerSub === null ? 0.3 : Math.min(1, Math.log10(1 + viewsPerSub) / 3);
    const sTop = Math.min(1, Math.log10(1 + (top[0]?.viewsPerDay || 0)) / 5);
    const score = Math.round(100 * (0.35 * sAge + 0.35 * sRatio + 0.3 * sTop));
    const insights = [];
    if (ageDays !== null && ageDays < 365) insights.push(`Canal creado hace ${ageDays} días`);
    if (viewsPerSub && viewsPerSub > 50) insights.push(`${Math.round(viewsPerSub)} vistas por suscriptor: el algoritmo lo está recomendando`);
    if (top[0] && subs && top[0].views > subs * 5) insights.push(`Su vídeo destacado supera ${Math.round(top[0].views / subs)}× sus suscriptores`);
    if (videoCount && videoCount < 30) insights.push(`Solo ${videoCount} vídeos publicados: nicho con poca competencia interna`);
    out.push({
      id: c.id, title: c.snippet.title, url: c.snippet.customUrl ? `https://www.youtube.com/${c.snippet.customUrl}` : `https://www.youtube.com/channel/${c.id}`,
      thumbnail: c.snippet.thumbnails?.medium?.url || c.snippet.thumbnails?.default?.url, country: c.snippet.country || null,
      language: c.snippet.defaultLanguage || null, createdAt: created, ageDays, subscribers: subs, subscribersHidden: hidden,
      totalViews, videoCount, viewsPerSub: viewsPerSub ? Math.round(viewsPerSub) : null, viewsPerDay: viewsPerDayChannel ? Math.round(viewsPerDayChannel) : null,
      topVideos: top.slice(0, 3), score, insights,
      monetization: {
        confirmed: false,
        estimate: subs === null ? 'Desconocido (suscriptores ocultos)' : subs >= 1000 ? 'Posible: supera 1.000 suscriptores (requisito público del YPP); las horas de visualización no son públicas' : 'Improbable: menos de 1.000 suscriptores',
        note: 'YouTube no publica si un canal está monetizado. Esto es una estimación, no un dato confirmado.',
      },
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

export function parseVideoId(url = '') {
  const m = String(url).match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/) || String(url).match(/^([\w-]{11})$/);
  return m ? m[1] : null;
}

export async function videoDetails(id) {
  const [v] = await videosById([id]);
  if (!v) throw new YouTubeError('Vídeo no encontrado o privado');
  const [c] = await channelsById([v.snippet.channelId]);
  return { ...mapVideo(v, c), description: v.snippet.description, tags: v.snippet.tags || [], categoryId: v.snippet.categoryId };
}

/** Transcripción pública (subtítulos). Requiere acceso a youtube.com; si no hay acceso o no hay subtítulos, devuelve null. */
export async function fetchTranscript(id, lang = 'es') {
  try {
    const html = await (await fetch(`https://www.youtube.com/watch?v=${id}&hl=${lang}`, { headers: { 'accept-language': lang }, signal: AbortSignal.timeout(15000) })).text();
    const m = html.match(/"captionTracks":(\[.*?\])/);
    if (!m) return null;
    const tracks = JSON.parse(m[1]);
    const t = tracks.find(x => x.languageCode?.startsWith(lang)) || tracks[0];
    const xml = await (await fetch(t.baseUrl, { signal: AbortSignal.timeout(15000) })).text();
    const text = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map(x => x[1]).join(' ')
      .replace(/&amp;#39;|&#39;/g, "'").replace(/&amp;quot;|&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    return text || null;
  } catch { return null; }
}
