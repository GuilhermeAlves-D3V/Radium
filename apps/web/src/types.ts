export type SearchTrack = {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  durationSeconds: number;
  thumbnailUrl: string;
};

export type TrackSource = "guest" | "fallback" | "autoplay";

export type QueueTrack = {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  thumbnailUrl: string;
  durationSeconds: number;
  addedBy: string;
  votes: string[];
  priority: number;
  addedAt: string;
  source: TrackSource;
};

export type PlaybackState = {
  isPlaying: boolean;
  progressSeconds: number;
  durationSeconds: number;
  volume: number;
  updatedAt: string;
  lastTvPingAt: string | null;
  tvConnected: boolean;
};

export type JukeboxSnapshot = {
  revision: number;
  publicUrl: string;
  currentTrack: QueueTrack | null;
  queue: QueueTrack[];
  history: QueueTrack[];
  fallbackPlaylist: {
    title: string;
    url: string;
    totalTracks: number;
  } | null;
  playback: PlaybackState;
};

export type JukeboxCommand = {
  type: "play" | "pause" | "skip" | "volume" | "seek";
  value?: number;
  trackId?: string;
};

export type EnqueueResult = {
  status: "playing" | "queued" | "upvoted";
  track: QueueTrack;
  snapshot: JukeboxSnapshot;
};

export type LyricLine = {
  timeSeconds: number;
  text: string;
};

export type TrackLyrics = {
  videoId: string;
  synced: boolean;
  lines: LyricLine[];
  plainLines: string[];
  source: "lrclib" | "youtube" | "none";
};
