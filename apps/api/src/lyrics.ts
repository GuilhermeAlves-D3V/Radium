import type { LyricLine, TrackLyrics } from "./types.js";
import { getYoutubeLyrics, isValidVideoId } from "./youtube.js";

const LYRICS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LRCLIB_TIMEOUT_MS = 6000;
const LRCLIB_USER_AGENT = "Radium/1.0.0 (https://github.com/GuilhermeAlves-D3V/Radium)";

type CachedLyrics = {
  payload: TrackLyrics;
  fetchedAt: number;
};

type LrcLibItem = {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
};

const lyricsCache = new Map<string, CachedLyrics>();

export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const timestampRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lrc.split(/\r?\n/)) {
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    timestampRegex.lastIndex = 0;

    while ((match = timestampRegex.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fractionRaw = match[3] ?? "0";
      const fraction =
        fractionRaw.length === 3
          ? Number(fractionRaw) / 1000
          : fractionRaw.length === 2
            ? Number(fractionRaw) / 100
            : Number(fractionRaw) / 10;

      if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(fraction)) {
        timestamps.push(Math.round((minutes * 60 + seconds + fraction) * 1000) / 1000);
      }
    }

    const text = rawLine.replace(timestampRegex, "").trim();
    if (!text || timestamps.length === 0) {
      continue;
    }

    for (const timeSeconds of timestamps) {
      lines.push({ timeSeconds, text });
    }
  }

  return lines.sort((a, b) => a.timeSeconds - b.timeSeconds);
}

export function cleanTrackTitle(title: string): string {
  return title
    .replace(/\s*\((?:feat\.?|ft\.?|with|official[^)]*|audio|video|lyrics?|visualizer|remaster(?:ed)?[^)]*|radio edit|album version|explicit|clean)[^)]*\)/gi, "")
    .replace(/\s*\[(?:feat\.?|ft\.?|official[^\]]*|audio|video|lyrics?|visualizer|remaster(?:ed)?[^\]]*|hd|4k)[^\]]*\]/gi, "")
    .replace(/\s*-\s*(?:radio edit|single version|album version|remaster(?:ed)?(?:\s*\d{4})?|official\s*(?:audio|video|lyric video))\s*$/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractPrimaryArtist(artist: string): string {
  const first = artist.split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b/i)[0] ?? artist;
  return first.replace(/\s+/g, " ").trim();
}

function splitPlainLyrics(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function lrcItemToLyrics(videoId: string, item: LrcLibItem): TrackLyrics | null {
  if (item.syncedLyrics) {
    const lines = parseLrc(item.syncedLyrics);
    if (lines.length > 0) {
      return {
        videoId,
        synced: true,
        lines,
        plainLines: lines.map((line) => line.text),
        source: "lrclib"
      };
    }
  }

  if (item.plainLyrics) {
    const plainLines = splitPlainLyrics(item.plainLyrics);
    if (plainLines.length > 0) {
      return {
        videoId,
        synced: false,
        lines: [],
        plainLines,
        source: "lrclib"
      };
    }
  }

  return null;
}

async function fetchLrcLibJson<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LRCLIB_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": LRCLIB_USER_AGENT
      },
      signal: controller.signal
    });

    if (!response.ok) {
      return null;
    }

    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getTrackLyrics(input: {
  videoId: string;
  title?: string;
  artist?: string;
  durationSeconds?: number;
}): Promise<TrackLyrics> {
  const { videoId } = input;
  if (!isValidVideoId(videoId)) {
    throw new Error("invalid_video_id");
  }

  const cached = lyricsCache.get(videoId);
  if (cached && Date.now() - cached.fetchedAt < LYRICS_CACHE_TTL_MS) {
    return cached.payload;
  }

  const cleanTitle = cleanTrackTitle(input.title ?? "");
  const primaryArtist = extractPrimaryArtist(input.artist ?? "");
  const duration = Math.round(input.durationSeconds ?? 0);

  if (cleanTitle && primaryArtist) {
    if (duration > 0) {
      const exactWithDuration = await fetchLrcLibJson<LrcLibItem>(
        `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(primaryArtist)}&duration=${duration}`
      );
      if (exactWithDuration) {
        const parsed = lrcItemToLyrics(videoId, exactWithDuration);
        if (parsed) {
          lyricsCache.set(videoId, { payload: parsed, fetchedAt: Date.now() });
          return parsed;
        }
      }
    }

    const exactNoDuration = await fetchLrcLibJson<LrcLibItem>(
      `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(primaryArtist)}`
    );
    if (exactNoDuration) {
      const parsed = lrcItemToLyrics(videoId, exactNoDuration);
      if (parsed) {
        lyricsCache.set(videoId, { payload: parsed, fetchedAt: Date.now() });
        return parsed;
      }
    }
  }

  const searchQuery = [primaryArtist, cleanTitle].filter(Boolean).join(" ").trim();
  if (searchQuery.length >= 2) {
    const searchHits = await fetchLrcLibJson<LrcLibItem[]>(
      `https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`
    );

    if (Array.isArray(searchHits) && searchHits.length > 0) {
      const syncedHit = searchHits.find((item) => Boolean(item.syncedLyrics));
      const chosen = syncedHit ?? searchHits.find((item) => Boolean(item.plainLyrics));
      if (chosen) {
        const parsed = lrcItemToLyrics(videoId, chosen);
        if (parsed) {
          lyricsCache.set(videoId, { payload: parsed, fetchedAt: Date.now() });
          return parsed;
        }
      }
    }
  }

  const youtubeLines = await getYoutubeLyrics(videoId);
  if (youtubeLines.length > 0) {
    const payload: TrackLyrics = {
      videoId,
      synced: false,
      lines: [],
      plainLines: youtubeLines,
      source: "youtube"
    };
    lyricsCache.set(videoId, { payload, fetchedAt: Date.now() });
    return payload;
  }

  const empty: TrackLyrics = {
    videoId,
    synced: false,
    lines: [],
    plainLines: [],
    source: "none"
  };
  lyricsCache.set(videoId, { payload: empty, fetchedAt: Date.now() });
  return empty;
}
