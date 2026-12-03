import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import type {
  FallbackPlaylist,
  JukeboxCommand,
  JukeboxEvent,
  JukeboxSnapshot,
  PlaybackState,
  QueueTrack,
  SearchTrack,
  TrackSource
} from "./types.js";
import { getPlaylistTracks, getRelatedTrack, isValidVideoId } from "./youtube.js";

const here = dirname(fileURLToPath(import.meta.url));
const defaultStateFile = join(here, "..", "data", "jukebox-state.json");
const TV_CONNECTED_TTL_MS = 10_000;
const MAX_HISTORY = 20;

type PersistedJukeboxState = {
  revision: number;
  currentTrack: QueueTrack | null;
  queue: QueueTrack[];
  history: QueueTrack[];
  fallbackPlaylist: FallbackPlaylist | null;
  playback: PlaybackState;
};

export type EnqueueTrackInput = {
  videoId: string;
  title: string;
  artist: string;
  thumbnailUrl?: string;
  durationSeconds?: number;
  addedBy?: string;
  voterId?: string;
  playNext?: boolean;
};

export type EnqueueResult = {
  status: "playing" | "queued" | "upvoted";
  track: QueueTrack;
  snapshot: JukeboxSnapshot;
};

type RelatedTrackFinder = (
  videoId: string,
  excludeVideoIds: Set<string>
) => Promise<SearchTrack | null>;

type PlaylistFetcher = (
  urlOrId: string,
  limit?: number
) => Promise<{ title: string; tracks: SearchTrack[] }>;

export type JukeboxStoreOptions = {
  stateFile?: string;
  findRelatedTrack?: RelatedTrackFinder;
  fetchPlaylist?: PlaylistFetcher;
};

function createInitialState(): PersistedJukeboxState {
  return {
    revision: 1,
    currentTrack: null,
    queue: [],
    history: [],
    fallbackPlaylist: null,
    playback: {
      isPlaying: false,
      progressSeconds: 0,
      durationSeconds: 0,
      volume: 0.85,
      updatedAt: new Date().toISOString(),
      lastTvPingAt: null
    }
  };
}

function normalizeLabel(value: unknown, fallback: string, maxLength = 120): string {
  const clean = String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, maxLength);
  return clean || fallback;
}

function compareQueueTracks(a: QueueTrack, b: QueueTrack): number {
  if (b.priority !== a.priority) {
    return b.priority - a.priority;
  }
  if (b.votes.length !== a.votes.length) {
    return b.votes.length - a.votes.length;
  }
  return a.addedAt.localeCompare(b.addedAt);
}

function sortQueue(queue: QueueTrack[]): QueueTrack[] {
  return [...queue].sort(compareQueueTracks);
}

function toQueueTrack(
  track: SearchTrack,
  addedBy: string,
  source: TrackSource,
  voterId?: string,
  priority = 0
): QueueTrack {
  return {
    id: randomUUID(),
    videoId: track.videoId,
    title: normalizeLabel(track.title, "Sem titulo", 160),
    artist: normalizeLabel(track.artist, "YouTube Music", 120),
    thumbnailUrl:
      track.thumbnailUrl || `https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`,
    durationSeconds: Math.max(0, Math.round(track.durationSeconds || 0)),
    addedBy: normalizeLabel(addedBy, "Convidado", 60),
    votes: voterId ? [voterId] : [],
    priority,
    addedAt: new Date().toISOString(),
    source
  };
}

function isPrivateLanIpv4(address: string): boolean {
  if (address.startsWith("192.168.") || address.startsWith("10.")) {
    return true;
  }

  const parts = address.split(".").map(Number);
  return parts[0] === 172 && (parts[1] ?? 0) >= 16 && (parts[1] ?? 0) <= 31;
}

export function resolvePublicUrl(): string {
  if (config.publicUrl) {
    return config.publicUrl.replace(/\/+$/, "");
  }

  const interfaces = networkInterfaces();
  const candidates: string[] = [];

  for (const [ifaceName, entries] of Object.entries(interfaces)) {
    if (!entries) {
      continue;
    }

    for (const entry of entries) {
      if (entry.family !== "IPv4" || entry.internal) {
        continue;
      }

      if (ifaceName.startsWith("tun") || ifaceName.startsWith("tailscale")) {
        continue;
      }

      if (isPrivateLanIpv4(entry.address)) {
        return `http://${entry.address}:${config.port}`;
      }

      candidates.push(entry.address);
    }
  }

  const fallbackIp = candidates[0] ?? "localhost";
  return `http://${fallbackIp}:${config.port}`;
}

export function createJukeboxStore(options: JukeboxStoreOptions = {}) {
  const stateFile = options.stateFile ?? defaultStateFile;
  const findRelatedTrack = options.findRelatedTrack ?? getRelatedTrack;
  const fetchPlaylist = options.fetchPlaylist ?? getPlaylistTracks;

  let state: PersistedJukeboxState | null = null;
  let loadPromise: Promise<PersistedJukeboxState> | null = null;
  let writeChain = Promise.resolve();
  const listeners = new Set<(event: JukeboxEvent) => void>();

  async function ensureLoaded(): Promise<PersistedJukeboxState> {
    if (state) {
      return state;
    }

    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const raw = await readFile(stateFile, "utf8");
          const parsed = JSON.parse(raw) as Partial<PersistedJukeboxState>;
          const base = createInitialState();
          state = {
            revision: typeof parsed.revision === "number" ? parsed.revision : 1,
            currentTrack: parsed.currentTrack ?? null,
            queue: Array.isArray(parsed.queue) ? sortQueue(parsed.queue) : [],
            history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY) : [],
            fallbackPlaylist: parsed.fallbackPlaylist ?? null,
            playback: {
              ...base.playback,
              ...(parsed.playback ?? {}),
              isPlaying: Boolean(parsed.playback?.isPlaying),
              lastTvPingAt: parsed.playback?.lastTvPingAt ?? null
            }
          };
        } catch {
          state = createInitialState();
        }
        return state;
      })();
    }

    return loadPromise;
  }

  function buildSnapshot(current: PersistedJukeboxState): JukeboxSnapshot {
    const lastPingMs = current.playback.lastTvPingAt
      ? Date.parse(current.playback.lastTvPingAt)
      : 0;
    const tvConnected = Number.isFinite(lastPingMs) && Date.now() - lastPingMs < TV_CONNECTED_TTL_MS;

    return {
      revision: current.revision,
      publicUrl: resolvePublicUrl(),
      currentTrack: current.currentTrack,
      queue: sortQueue(current.queue),
      history: current.history.slice(0, MAX_HISTORY),
      fallbackPlaylist: current.fallbackPlaylist
        ? {
            title: current.fallbackPlaylist.title,
            url: current.fallbackPlaylist.url,
            totalTracks: current.fallbackPlaylist.tracks.length
          }
        : null,
      playback: {
        ...current.playback,
        tvConnected
      }
    };
  }

  function emit(event: JukeboxEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Ignore disconnected listener errors.
      }
    }
  }

  async function persist(current: PersistedJukeboxState): Promise<JukeboxSnapshot> {
    current.revision += 1;
    current.queue = sortQueue(current.queue);
    current.playback.updatedAt = new Date().toISOString();

    const payload = JSON.stringify(current, null, 2);
    writeChain = writeChain.then(async () => {
      await mkdir(dirname(stateFile), { recursive: true });
      const tempFile = `${stateFile}.${process.pid}.tmp`;
      await writeFile(tempFile, payload, "utf8");
      await rename(tempFile, stateFile);
    });

    await writeChain;
    const snapshot = buildSnapshot(current);
    emit({ event: "state", data: snapshot });
    return snapshot;
  }

  function pushToHistory(current: PersistedJukeboxState, track: QueueTrack | null): void {
    if (!track) {
      return;
    }

    current.history = [track, ...current.history.filter((item) => item.id !== track.id)].slice(
      0,
      MAX_HISTORY
    );
  }

  function setCurrentTrack(
    current: PersistedJukeboxState,
    track: QueueTrack | null,
    isPlaying = Boolean(track)
  ): void {
    current.currentTrack = track;
    current.playback.isPlaying = Boolean(track) && isPlaying;
    current.playback.progressSeconds = 0;
    current.playback.durationSeconds = track?.durationSeconds ?? 0;
  }

  async function pullNextTrack(current: PersistedJukeboxState): Promise<QueueTrack | null> {
    const ordered = sortQueue(current.queue);
    if (ordered.length > 0) {
      const [next, ...rest] = ordered;
      current.queue = rest;
      return next ?? null;
    }

    if (current.fallbackPlaylist && current.fallbackPlaylist.tracks.length > 0) {
      const playlist = current.fallbackPlaylist;
      const index = playlist.cursor % playlist.tracks.length;
      const picked = playlist.tracks[index]!;
      playlist.cursor = (index + 1) % playlist.tracks.length;
      return toQueueTrack(picked, playlist.title, "fallback");
    }

    const seedVideoId = current.currentTrack?.videoId ?? current.history[0]?.videoId;
    if (seedVideoId) {
      const excluded = new Set<string>([
        seedVideoId,
        ...current.history.slice(0, 8).map((item) => item.videoId)
      ]);
      const related = await findRelatedTrack(seedVideoId, excluded);
      if (related) {
        return toQueueTrack(related, "Autoplay", "autoplay");
      }
    }

    return null;
  }

  async function advanceTrack(current: PersistedJukeboxState): Promise<JukeboxSnapshot> {
    const previous = current.currentTrack;
    const next = await pullNextTrack(current);
    pushToHistory(current, previous);
    setCurrentTrack(current, next, Boolean(next));
    const snapshot = await persist(current);
    emit({
      event: "command",
      data: { type: "skip", trackId: next?.id }
    });
    return snapshot;
  }

  return {
    async getSnapshot(): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();
      return buildSnapshot(current);
    },

    subscribe(listener: (event: JukeboxEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async enqueueTrack(input: EnqueueTrackInput): Promise<EnqueueResult> {
      if (!isValidVideoId(input.videoId)) {
        throw new Error("invalid_video_id");
      }

      const current = await ensureLoaded();
      const voterId = input.voterId ? normalizeLabel(input.voterId, "", 80) : undefined;
      const addedBy = normalizeLabel(input.addedBy, "Convidado", 60);

      const searchTrack: SearchTrack = {
        videoId: input.videoId,
        title: normalizeLabel(input.title, "Sem titulo", 160),
        artist: normalizeLabel(input.artist, "YouTube Music", 120),
        album: "",
        durationSeconds: Math.max(0, Math.round(input.durationSeconds ?? 0)),
        thumbnailUrl:
          input.thumbnailUrl?.trim() ||
          `https://i.ytimg.com/vi/${input.videoId}/hqdefault.jpg`
      };

      if (!current.currentTrack) {
        const track = toQueueTrack(searchTrack, addedBy, "guest", voterId, 0);
        setCurrentTrack(current, track, true);
        const snapshot = await persist(current);
        return { status: "playing", track, snapshot };
      }

      const existing = current.queue.find((item) => item.videoId === input.videoId);
      if (existing) {
        if (voterId && !existing.votes.includes(voterId)) {
          existing.votes.push(voterId);
        }
        if (input.playNext) {
          const maxPriority = current.queue.reduce(
            (max, item) => Math.max(max, item.priority),
            0
          );
          existing.priority = maxPriority + 1;
        }
        const snapshot = await persist(current);
        return { status: "upvoted", track: existing, snapshot };
      }

      const maxPriority = current.queue.reduce((max, item) => Math.max(max, item.priority), 0);
      const priority = input.playNext ? maxPriority + 1 : 0;
      const track = toQueueTrack(searchTrack, addedBy, "guest", voterId, priority);
      current.queue.push(track);
      const snapshot = await persist(current);
      return { status: "queued", track, snapshot };
    },

    async toggleVote(id: string, voterIdRaw: string): Promise<JukeboxSnapshot> {
      const voterId = normalizeLabel(voterIdRaw, "", 80);
      if (!voterId) {
        throw new Error("voter_required");
      }

      const current = await ensureLoaded();
      const target = current.queue.find((item) => item.id === id);
      if (!target) {
        throw new Error("track_not_found");
      }

      if (target.votes.includes(voterId)) {
        target.votes = target.votes.filter((vote) => vote !== voterId);
      } else {
        target.votes.push(voterId);
      }

      return persist(current);
    },

    async actOnQueueItem(
      id: string,
      action: "top" | "up" | "down" | "remove"
    ): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();
      const ordered = sortQueue(current.queue);
      const index = ordered.findIndex((item) => item.id === id);

      if (index === -1) {
        throw new Error("track_not_found");
      }

      if (action === "remove") {
        current.queue = ordered.filter((item) => item.id !== id);
        return persist(current);
      }

      if (action === "top") {
        const maxPriority = ordered.reduce((max, item) => Math.max(max, item.priority), 0);
        ordered[index]!.priority = maxPriority + 1;
        current.queue = ordered;
        return persist(current);
      }

      const swapIndex =
        action === "up"
          ? index > 0
            ? index - 1
            : -1
          : index < ordered.length - 1
            ? index + 1
            : -1;

      if (swapIndex !== -1) {
        const moved = ordered[index]!;
        ordered[index] = ordered[swapIndex]!;
        ordered[swapIndex] = moved;

        // Walk backwards from the earlier swapped index so priority overrides votes if needed.
        const upperBound = Math.max(index, swapIndex);
        for (let i = upperBound - 1; i >= 0; i -= 1) {
          const left = ordered[i]!;
          const right = ordered[i + 1]!;
          if (compareQueueTracks(left, right) > 0) {
            left.priority = right.priority + 1;
          }
        }

        current.queue = ordered;
      }

      return persist(current);
    },

    async controlPlayer(
      action: "play" | "pause" | "toggle" | "skip" | "previous" | "volume" | "seek",
      value?: number
    ): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();

      if (action === "skip") {
        return advanceTrack(current);
      }

      if (action === "previous") {
        if (current.playback.progressSeconds > 4 || current.history.length === 0) {
          current.playback.progressSeconds = 0;
          const snapshot = await persist(current);
          emit({
            event: "command",
            data: { type: "seek", value: 0, trackId: current.currentTrack?.id }
          });
          return snapshot;
        }

        const [lastPlayed, ...remainingHistory] = current.history;
        current.history = remainingHistory;

        if (current.currentTrack) {
          const maxPriority = current.queue.reduce(
            (max, item) => Math.max(max, item.priority),
            0
          );
          current.currentTrack.priority = maxPriority + 1;
          current.queue.unshift(current.currentTrack);
        }

        setCurrentTrack(current, lastPlayed ?? null, true);
        const snapshot = await persist(current);
        emit({
          event: "command",
          data: { type: "skip", trackId: lastPlayed?.id }
        });
        return snapshot;
      }

      if (action === "volume") {
        const clamped = Math.min(1, Math.max(0, Number(value ?? current.playback.volume)));
        current.playback.volume = Math.round(clamped * 100) / 100;
        const snapshot = await persist(current);
        emit({
          event: "command",
          data: { type: "volume", value: current.playback.volume }
        });
        return snapshot;
      }

      if (action === "seek") {
        const maxDuration =
          current.playback.durationSeconds || current.currentTrack?.durationSeconds || 0;
        const clamped = Math.max(0, Math.min(maxDuration || 3600, Number(value ?? 0)));
        current.playback.progressSeconds = Math.round(clamped);
        const snapshot = await persist(current);
        emit({
          event: "command",
          data: {
            type: "seek",
            value: current.playback.progressSeconds,
            trackId: current.currentTrack?.id
          }
        });
        return snapshot;
      }

      const nextPlaying =
        action === "play"
          ? true
          : action === "pause"
            ? false
            : !current.playback.isPlaying;

      if (nextPlaying && !current.currentTrack) {
        const next = await pullNextTrack(current);
        if (next) {
          setCurrentTrack(current, next, true);
        }
      } else {
        current.playback.isPlaying = Boolean(current.currentTrack) && nextPlaying;
      }

      const snapshot = await persist(current);
      emit({
        event: "command",
        data: {
          type: current.playback.isPlaying ? "play" : "pause",
          trackId: current.currentTrack?.id
        }
      });
      return snapshot;
    },

    async handleTrackEnded(trackId: string): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();
      if (!current.currentTrack || current.currentTrack.id !== trackId) {
        return buildSnapshot(current);
      }

      return advanceTrack(current);
    },

    async updateTvHeartbeat(input: {
      trackId?: string;
      isPlaying: boolean;
      progressSeconds: number;
      durationSeconds: number;
    }): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();
      current.playback.lastTvPingAt = new Date().toISOString();

      if (!input.trackId || current.currentTrack?.id === input.trackId) {
        current.playback.isPlaying = input.isPlaying;
        current.playback.progressSeconds = Math.max(0, Math.round(input.progressSeconds || 0));
        if (input.durationSeconds > 0) {
          current.playback.durationSeconds = Math.round(input.durationSeconds);
          if (current.currentTrack && current.currentTrack.durationSeconds === 0) {
            current.currentTrack.durationSeconds = current.playback.durationSeconds;
          }
        }
      }

      current.playback.updatedAt = new Date().toISOString();
      const snapshot = buildSnapshot(current);
      emit({ event: "state", data: snapshot });
      return snapshot;
    },

    async setFallbackPlaylist(url: string): Promise<JukeboxSnapshot> {
      const { title, tracks } = await fetchPlaylist(url, 60);
      const current = await ensureLoaded();
      current.fallbackPlaylist = {
        title,
        url: url.trim(),
        tracks,
        cursor: 0
      };

      if (!current.currentTrack && tracks.length > 0) {
        const first = toQueueTrack(tracks[0]!, title, "fallback");
        current.fallbackPlaylist.cursor = 1 % tracks.length;
        setCurrentTrack(current, first, true);
      }

      return persist(current);
    },

    async clearFallbackPlaylist(): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();
      current.fallbackPlaylist = null;
      return persist(current);
    },

    async clearQueue(): Promise<JukeboxSnapshot> {
      const current = await ensureLoaded();
      current.queue = [];
      return persist(current);
    }
  };
}

export const jukeboxStore = createJukeboxStore();
