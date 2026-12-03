import type {
  EnqueueResult,
  JukeboxCommand,
  JukeboxSnapshot,
  SearchTrack,
  TrackLyrics
} from "./types";

const VOTER_KEY = "radium_voter_id";
const NAME_KEY = "radium_guest_name";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(path, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined)
    }
  });

  if (!response.ok) {
    let message = `Erro ${response.status}`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) {
        message = payload.error;
      }
    } catch {
      // Ignore invalid error JSON.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

function createLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `guest-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getVoterId(): string {
  try {
    const existing = window.localStorage.getItem(VOTER_KEY);
    if (existing) {
      return existing;
    }
    const created = createLocalId();
    window.localStorage.setItem(VOTER_KEY, created);
    return created;
  } catch {
    return createLocalId();
  }
}

export function getGuestName(): string {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setGuestName(name: string): void {
  try {
    const clean = name.trim().slice(0, 60);
    if (clean) {
      window.localStorage.setItem(NAME_KEY, clean);
    } else {
      window.localStorage.removeItem(NAME_KEY);
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function getState(): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/state");
}

export function searchTracks(query: string): Promise<{ tracks: SearchTrack[] }> {
  return request<{ tracks: SearchTrack[] }>(
    `/api/search?q=${encodeURIComponent(query.trim())}`
  );
}

export function enqueueTrack(input: {
  track: SearchTrack;
  addedBy?: string;
  playNext?: boolean;
}): Promise<EnqueueResult> {
  return request<EnqueueResult>("/api/queue", {
    method: "POST",
    body: JSON.stringify({
      videoId: input.track.videoId,
      title: input.track.title,
      artist: input.track.artist,
      thumbnailUrl: input.track.thumbnailUrl,
      durationSeconds: input.track.durationSeconds,
      addedBy: input.addedBy?.trim() || "Convidado",
      voterId: getVoterId(),
      playNext: Boolean(input.playNext)
    })
  });
}

export function toggleVote(id: string): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>(`/api/queue/${id}/vote`, {
    method: "POST",
    body: JSON.stringify({ voterId: getVoterId() })
  });
}

export function queueAction(
  id: string,
  action: "top" | "up" | "down" | "remove"
): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>(`/api/queue/${id}/action`, {
    method: "POST",
    body: JSON.stringify({ action })
  });
}

export function clearQueue(): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/queue", {
    method: "DELETE"
  });
}

export function controlPlayer(
  action: "play" | "pause" | "toggle" | "skip" | "previous" | "volume" | "seek",
  value?: number
): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/player/control", {
    method: "POST",
    body: JSON.stringify(value === undefined ? { action } : { action, value })
  });
}

export function notifyTrackEnded(trackId: string): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/player/ended", {
    method: "POST",
    body: JSON.stringify({ trackId })
  });
}

export function sendTvHeartbeat(input: {
  trackId?: string;
  isPlaying: boolean;
  progressSeconds: number;
  durationSeconds: number;
}): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/tv/heartbeat", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function setFallbackPlaylist(url: string): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/fallback-playlist", {
    method: "POST",
    body: JSON.stringify({ url })
  });
}

export function clearFallbackPlaylist(): Promise<JukeboxSnapshot> {
  return request<JukeboxSnapshot>("/api/fallback-playlist", {
    method: "DELETE"
  });
}

export function getLyrics(track: {
  videoId: string;
  title: string;
  artist: string;
  durationSeconds: number;
}): Promise<TrackLyrics> {
  const params = new URLSearchParams({
    videoId: track.videoId,
    title: track.title,
    artist: track.artist,
    duration: String(Math.round(track.durationSeconds || 0))
  });
  return request<TrackLyrics>(`/api/lyrics?${params.toString()}`);
}

export function connectEvents(
  onState: (snapshot: JukeboxSnapshot) => void,
  onCommand?: (command: JukeboxCommand) => void
): () => void {
  let closed = false;
  let source: EventSource | null = null;
  let fallbackTimer: number | null = null;

  const startFallbackPoll = () => {
    if (fallbackTimer !== null) {
      return;
    }
    fallbackTimer = window.setInterval(() => {
      void getState()
        .then((snapshot) => {
          if (!closed) {
            onState(snapshot);
          }
        })
        .catch(() => undefined);
    }, 6000);
  };

  const stopFallbackPoll = () => {
    if (fallbackTimer !== null) {
      window.clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const open = () => {
    if (closed) {
      return;
    }
    source = new EventSource("/api/events");

    source.addEventListener("state", (event) => {
      stopFallbackPoll();
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as JukeboxSnapshot;
        onState(parsed);
      } catch {
        // Ignore malformed SSE frame.
      }
    });

    source.addEventListener("command", (event) => {
      if (!onCommand) {
        return;
      }
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as JukeboxCommand;
        onCommand(parsed);
      } catch {
        // Ignore malformed SSE frame.
      }
    });

    source.onerror = () => {
      startFallbackPoll();
    };
  };

  open();

  return () => {
    closed = true;
    stopFallbackPoll();
    source?.close();
  };
}
