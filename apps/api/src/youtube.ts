import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Innertube } from "youtubei.js";
import type { SearchTrack } from "./types.js";

const execFileAsync = promisify(execFile);

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const STREAM_CACHE_TTL_MS = 25 * 60 * 1000;

type CachedSearch = {
  tracks: SearchTrack[];
  fetchedAt: number;
};

export type ResolvedAudioStream = {
  url: string;
  mimeType: string;
  fetchedAt: number;
};

const searchCache = new Map<string, CachedSearch>();
const streamCache = new Map<string, ResolvedAudioStream>();

let innertubePromise: Promise<Innertube> | null = null;
let resolvedYtDlpBin: string | null = null;

export function isValidVideoId(videoId: string): boolean {
  return VIDEO_ID_REGEX.test(videoId);
}

async function getInnertube(): Promise<Innertube> {
  if (!innertubePromise) {
    innertubePromise = Innertube.create({ retrieve_player: false }).catch((error) => {
      innertubePromise = null;
      throw error;
    });
  }

  return innertubePromise;
}

function asText(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") {
      return record.text.trim();
    }
    if (typeof record.name === "string") {
      return record.name.trim();
    }
    if (typeof record.toString === "function") {
      const str = record.toString();
      if (str && str !== "[object Object]") {
        return str.trim();
      }
    }
  }

  return "";
}

function normalizeThumbnailUrl(rawUrl: string | undefined, videoId: string): string {
  if (!rawUrl) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }

  if (
    rawUrl.includes("lh3.googleusercontent.com") ||
    rawUrl.includes("yt3.googleusercontent.com")
  ) {
    return rawUrl.replace(/=w\d+-h\d+[^/?#]*$/, "=w544-h544-l90-rj");
  }

  return rawUrl;
}

function pickBestThumbnail(thumbnails: unknown, videoId: string): string {
  if (Array.isArray(thumbnails) && thumbnails.length > 0) {
    const sorted = [...thumbnails].sort((a, b) => {
      const aw = Number((a as { width?: number })?.width ?? 0);
      const bw = Number((b as { width?: number })?.width ?? 0);
      return bw - aw;
    });
    const bestUrl = (sorted[0] as { url?: string })?.url;
    return normalizeThumbnailUrl(bestUrl, videoId);
  }

  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function parseDurationText(text: string): number {
  const parts = text
    .split(":")
    .map((part) => Number(part.trim()))
    .filter((num) => Number.isFinite(num));

  if (parts.length === 2) {
    return Math.max(0, parts[0]! * 60 + parts[1]!);
  }

  if (parts.length === 3) {
    return Math.max(0, parts[0]! * 3600 + parts[1]! * 60 + parts[2]!);
  }

  return 0;
}

function parseDurationSeconds(duration: unknown): number {
  if (typeof duration === "number" && Number.isFinite(duration)) {
    return Math.max(0, Math.round(duration));
  }

  if (duration && typeof duration === "object") {
    const record = duration as { seconds?: unknown; text?: unknown };
    if (typeof record.seconds === "number" && Number.isFinite(record.seconds)) {
      return Math.max(0, Math.round(record.seconds));
    }
    if (typeof record.text === "string") {
      return parseDurationText(record.text);
    }
  }

  if (typeof duration === "string") {
    return parseDurationText(duration);
  }

  return 0;
}

function extractMusicArtists(item: Record<string, unknown>): string {
  if (Array.isArray(item.artists) && item.artists.length > 0) {
    const names = item.artists.map((artist) => asText(artist)).filter(Boolean);
    if (names.length > 0) {
      return names.join(", ");
    }
  }

  if (Array.isArray(item.authors) && item.authors.length > 0) {
    const names = item.authors.map((author) => asText(author)).filter(Boolean);
    if (names.length > 0) {
      return names.join(", ");
    }
  }

  const author = asText(item.author);
  if (author) {
    return author;
  }

  const subtitle = asText(item.subtitle);
  if (subtitle) {
    return subtitle;
  }

  return "YouTube Music";
}

function normalizeRawTrack(raw: unknown): SearchTrack | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const item = raw as Record<string, unknown>;
  const metadata =
    item.metadata && typeof item.metadata === "object"
      ? (item.metadata as Record<string, unknown>)
      : null;

  const videoIdCandidate = asText(item.video_id) || asText(item.id) || asText(item.content_id);
  if (!isValidVideoId(videoIdCandidate)) {
    return null;
  }

  const title =
    asText(item.title) ||
    asText(metadata?.title) ||
    asText(item.name);
  if (!title) {
    return null;
  }

  let artist = extractMusicArtists(item);
  if (artist === "YouTube Music" && metadata) {
    const nestedMeta = metadata.metadata as { metadata_rows?: Array<{ metadata_parts?: Array<{ text?: unknown }> }> } | undefined;
    const parts = nestedMeta?.metadata_rows?.[0]?.metadata_parts;
    if (Array.isArray(parts) && parts.length > 0) {
      const joined = parts.map((part) => asText(part?.text)).filter(Boolean).join(" ");
      if (joined) {
        artist = joined;
      }
    }
  }

  const album = asText(item.album);
  const durationSeconds = parseDurationSeconds(item.duration ?? item.length_seconds);
  const contentImage =
    item.content_image && typeof item.content_image === "object"
      ? (item.content_image as { image?: unknown }).image
      : undefined;
  const thumbnailObj =
    item.thumbnail && typeof item.thumbnail === "object" && !Array.isArray(item.thumbnail)
      ? (item.thumbnail as { contents?: unknown }).contents
      : item.thumbnail;

  const thumbnailUrl = pickBestThumbnail(
    item.thumbnails ?? thumbnailObj ?? contentImage,
    videoIdCandidate
  );

  return {
    videoId: videoIdCandidate,
    title,
    artist,
    album,
    durationSeconds,
    thumbnailUrl
  };
}

function dedupeTracks(items: unknown[], limit: number): SearchTrack[] {
  const seen = new Set<string>();
  const tracks: SearchTrack[] = [];

  for (const raw of items) {
    const normalized = normalizeRawTrack(raw);
    if (!normalized || seen.has(normalized.videoId)) {
      continue;
    }

    seen.add(normalized.videoId);
    tracks.push(normalized);

    if (tracks.length >= limit) {
      break;
    }
  }

  return tracks;
}

export async function searchMusic(query: string, limit = 10): Promise<SearchTrack[]> {
  const cleanQuery = query.trim().replace(/\s+/g, " ");
  if (cleanQuery.length < 2) {
    return [];
  }

  const cacheKey = `${cleanQuery.toLowerCase()}::${limit}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < SEARCH_CACHE_TTL_MS) {
    return cached.tracks;
  }

  const yt = await getInnertube();
  let tracks: SearchTrack[] = [];

  try {
    const musicResult = await yt.music.search(cleanQuery, { type: "song" });
    const songItems = (musicResult as { songs?: { contents?: unknown[] } })?.songs?.contents ?? [];
    tracks = dedupeTracks(songItems, limit);
  } catch {
    tracks = [];
  }

  if (tracks.length === 0) {
    const videoResult = await yt.search(cleanQuery, { type: "video" });
    const videoItems = (videoResult as { videos?: unknown[]; results?: unknown[] })?.videos ??
      (videoResult as { results?: unknown[] })?.results ??
      [];
    tracks = dedupeTracks(videoItems, limit);
  }

  searchCache.set(cacheKey, { tracks, fetchedAt: Date.now() });
  return tracks;
}

function extractPlaylistId(urlOrId: string): string {
  const trimmed = urlOrId.trim();
  if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const listParam = parsed.searchParams.get("list");
    if (listParam && /^[a-zA-Z0-9_-]{10,}$/.test(listParam)) {
      return listParam;
    }
  } catch {
    // Ignore invalid URL and let regex fallback check below.
  }

  const match = trimmed.match(/[?&]list=([a-zA-Z0-9_-]{10,})/);
  if (match?.[1]) {
    return match[1];
  }

  throw new Error("invalid_playlist_url");
}

export async function getPlaylistTracks(
  urlOrId: string,
  limit = 50
): Promise<{ title: string; tracks: SearchTrack[] }> {
  const playlistId = extractPlaylistId(urlOrId);
  const yt = await getInnertube();

  try {
    const playlist = await yt.getPlaylist(playlistId);
    const tracks = dedupeTracks(playlist.items ?? [], limit);
    if (tracks.length > 0) {
      return {
        title: asText(playlist.info?.title) || "YouTube Playlist",
        tracks
      };
    }
  } catch {
    // Fall back to music playlist endpoint below.
  }

  const musicPlaylist = await yt.music.getPlaylist(playlistId);
  const rawContents = (musicPlaylist as { contents?: unknown[]; items?: unknown[] })?.contents ??
    (musicPlaylist as { items?: unknown[] })?.items ??
    [];
  const tracks = dedupeTracks(rawContents, limit);

  if (tracks.length === 0) {
    throw new Error("empty_playlist");
  }

  const headerTitle = asText(
    (musicPlaylist as { header?: { title?: unknown } })?.header?.title
  );

  return {
    title: headerTitle || "YouTube Music Playlist",
    tracks
  };
}

export async function getRelatedTrack(
  videoId: string,
  excludeVideoIds: Set<string>
): Promise<SearchTrack | null> {
  if (!isValidVideoId(videoId)) {
    return null;
  }

  try {
    const yt = await getInnertube();
    const upNext = await yt.music.getUpNext(videoId);
    const candidates = dedupeTracks(upNext.contents ?? [], 30);

    for (const candidate of candidates) {
      if (candidate.videoId !== videoId && !excludeVideoIds.has(candidate.videoId)) {
        return candidate;
      }
    }

    return candidates.find((candidate) => candidate.videoId !== videoId) ?? null;
  } catch {
    return null;
  }
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function findYtDlpBin(): Promise<string | null> {
  if (resolvedYtDlpBin) {
    return resolvedYtDlpBin;
  }

  const candidates = [
    process.env.YTDLP_PATH,
    "yt-dlp",
    join(homedir(), ".local", "bin", "yt-dlp"),
    "/data/data/com.termux/files/usr/bin/yt-dlp",
    "/usr/local/bin/yt-dlp",
    "/usr/bin/yt-dlp"
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (candidate === "yt-dlp") {
      try {
        await execFileAsync(candidate, ["--version"], { timeout: 5000 });
        resolvedYtDlpBin = candidate;
        return candidate;
      } catch {
        continue;
      }
    }

    if (await fileExists(candidate)) {
      resolvedYtDlpBin = candidate;
      return candidate;
    }
  }

  return null;
}

export async function isYtDlpAvailable(): Promise<boolean> {
  return Boolean(await findYtDlpBin());
}

function extToMimeType(ext: string): string {
  const normalized = ext.trim().toLowerCase();
  if (normalized === "m4a" || normalized === "mp4") {
    return "audio/mp4";
  }
  if (normalized === "webm") {
    return "audio/webm";
  }
  if (normalized === "opus" || normalized === "ogg") {
    return "audio/ogg";
  }
  if (normalized === "mp3") {
    return "audio/mpeg";
  }
  return "audio/mp4";
}

export function invalidateAudioCache(videoId: string): void {
  streamCache.delete(videoId);
}

export async function resolveAudioStream(
  videoId: string,
  forceRefresh = false
): Promise<ResolvedAudioStream> {
  if (!isValidVideoId(videoId)) {
    throw new Error("invalid_video_id");
  }

  if (!forceRefresh) {
    const cached = streamCache.get(videoId);
    if (cached && Date.now() - cached.fetchedAt < STREAM_CACHE_TTL_MS) {
      return cached;
    }
  } else {
    streamCache.delete(videoId);
  }

  const ytDlpBin = await findYtDlpBin();
  if (ytDlpBin) {
    try {
      const { stdout } = await execFileAsync(
        ytDlpBin,
        [
          "--no-playlist",
          "--no-warnings",
          "-f",
          "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio",
          "--print",
          "%(ext)s\t%(url)s",
          `https://www.youtube.com/watch?v=${videoId}`
        ],
        { timeout: 20000 }
      );

      const firstLine = stdout.trim().split(/\r?\n/)[0] ?? "";
      const [ext = "m4a", url = ""] = firstLine.split("\t");
      if (url.startsWith("http")) {
        const resolved: ResolvedAudioStream = {
          url,
          mimeType: extToMimeType(ext),
          fetchedAt: Date.now()
        };
        streamCache.set(videoId, resolved);
        return resolved;
      }
    } catch {
      // Fall through to youtubei.js fallback below.
    }
  }

  const yt = await getInnertube();
  const info = await yt.getBasicInfo(videoId);
  const format = info.chooseFormat({ type: "audio", quality: "best" });
  const fallbackUrl = format?.decipher
    ? await format.decipher(yt.session.player)
    : format?.url;

  if (!fallbackUrl || !fallbackUrl.startsWith("http")) {
    throw new Error("audio_stream_unavailable");
  }

  const mimeBase = format?.mime_type?.split(";")[0]?.trim() || "audio/mp4";
  const resolved: ResolvedAudioStream = {
    url: fallbackUrl,
    mimeType: mimeBase,
    fetchedAt: Date.now()
  };
  streamCache.set(videoId, resolved);
  return resolved;
}

export async function getYoutubeLyrics(videoId: string): Promise<string[]> {
  if (!isValidVideoId(videoId)) {
    return [];
  }

  try {
    const yt = await getInnertube();
    const lyrics = await yt.music.getLyrics(videoId);
    const text = asText((lyrics as { description?: unknown } | undefined)?.description);
    if (!text) {
      return [];
    }

    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}
