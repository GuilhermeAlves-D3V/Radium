import {
  ArrowUp,
  Check,
  Flame,
  ListMusic,
  ListStart,
  Maximize2,
  Mic2,
  Minimize2,
  Music2,
  Pause,
  Play,
  Plus,
  QrCode,
  Radio,
  Search,
  Settings2,
  SkipBack,
  SkipForward,
  Trash2,
  Tv,
  X
} from "lucide-react";
import QRCode from "qrcode";
import type { CSSProperties, SyntheticEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GAIntroSplash } from "./components/GAIntroSplash";
import {
  clearFallbackPlaylist,
  clearQueue,
  connectEvents,
  controlPlayer,
  enqueueTrack,
  getLyrics,
  getState,
  getVoterId,
  notifyTrackEnded,
  queueAction,
  searchTracks,
  sendTvHeartbeat,
  setFallbackPlaylist,
  toggleVote
} from "./api";
import type { JukeboxCommand, JukeboxSnapshot, SearchTrack, TrackLyrics } from "./types";

type AppRoute = "remote" | "tv";

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YtPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YtPlayerInstance }) => void;
            onError?: () => void;
          };
        }
      ) => YtPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

type YtPlayerInstance = {
  playVideo: () => void;
  pauseVideo: () => void;
  setVolume: (volume: number) => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  destroy: () => void;
};

function getRouteFromLocation(): AppRoute {
  const path = window.location.pathname.toLowerCase();
  if (path === "/tv" || path.startsWith("/tv/")) {
    return "tv";
  }
  return "remote";
}

function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function handleCoverError(
  event: SyntheticEvent<HTMLImageElement>,
  videoId: string
) {
  const fallback = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  if (event.currentTarget.src !== fallback) {
    event.currentTarget.src = fallback;
  }
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => getRouteFromLocation());

  useEffect(() => {
    if (window.location.pathname === "/admin") {
      window.history.replaceState(null, "", "/");
    }

    const onPopState = () => setRoute(getRouteFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function navigate(next: AppRoute) {
    const targetPath = next === "tv" ? "/tv" : "/";
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, "", targetPath);
    }
    setRoute(next);
  }

  return (
    <>
      <GAIntroSplash brandLabel="MYHOME" appName="RADIUM" />
      {route === "tv" ? (
        <TvStagePage />
      ) : (
        <PartyRemotePage onNavigateTv={() => navigate("tv")} />
      )}
    </>
  );
}

function QrCodeBox({ url, size }: { url: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string>("");

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(url, {
      width: 512,
      margin: 1,
      errorCorrectionLevel: "M",
      color: {
        dark: "#11100f",
        light: "#ffffff"
      }
    })
      .then((generated) => {
        if (active) {
          setDataUrl(generated);
        }
      })
      .catch(() => {
        if (active) {
          setDataUrl("");
        }
      });

    return () => {
      active = false;
    };
  }, [url]);

  const frameStyle = size
    ? ({ "--qr-size": `${size}px` } as CSSProperties)
    : undefined;

  return (
    <div className="qr-frame" style={frameStyle}>
      {dataUrl ? (
        <img className="qr-img" src={dataUrl} alt={`QR code para ${url}`} />
      ) : (
        <span className="qr-fallback">{url}</span>
      )}
    </div>
  );
}

function PartyRemotePage({ onNavigateTv }: { onNavigateTv: () => void }) {
  const voterId = useMemo(() => getVoterId(), []);
  const [snapshot, setSnapshot] = useState<JukeboxSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchTrack[]>([]);
  const [addedFeedback, setAddedFeedback] = useState<Record<string, string>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [localProgress, setLocalProgress] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [playlistUrl, setPlaylistUrl] = useState("");
  const [savingPlaylist, setSavingPlaylist] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getState()
      .then((data) => {
        if (active) {
          setSnapshot(data);
          setLocalProgress(data.playback.progressSeconds);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Erro ao ligar ao servidor.");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    const disconnect = connectEvents((next) => {
      setSnapshot(next);
      setLocalProgress(next.playback.progressSeconds);
      setError(null);
    });

    return () => {
      active = false;
      disconnect();
    };
  }, []);

  useEffect(() => {
    if (!snapshot?.currentTrack || !snapshot.playback.isPlaying) {
      return;
    }

    const duration =
      snapshot.playback.durationSeconds || snapshot.currentTrack.durationSeconds || 0;

    const timer = window.setInterval(() => {
      setLocalProgress((prev) => {
        const next = prev + 1;
        return duration > 0 ? Math.min(duration, next) : next;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    snapshot?.currentTrack?.id,
    snapshot?.playback.isPlaying,
    snapshot?.playback.durationSeconds,
    snapshot?.playback.progressSeconds
  ]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timeoutId = window.setTimeout(() => {
      void searchTracks(trimmed)
        .then((res) => {
          if (!cancelled) {
            setResults(res.tracks);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setError("Pesquisa indisponível neste momento.");
          }
        })
        .finally(() => {
          if (!cancelled) {
            setSearching(false);
          }
        });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [query]);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const id = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(id);
  }, [toast]);

  const currentTrack = snapshot?.currentTrack ?? null;
  const durationSeconds =
    snapshot?.playback.durationSeconds || currentTrack?.durationSeconds || 0;
  const progressRatio =
    durationSeconds > 0 ? Math.min(100, Math.max(0, (localProgress / durationSeconds) * 100)) : 0;
  const publicUrl = snapshot?.publicUrl || window.location.origin;

  async function handleAddTrack(track: SearchTrack, playNext = false) {
    setBusyAction(track.videoId);
    setError(null);

    try {
      const result = await enqueueTrack({
        track,
        playNext
      });
      setSnapshot(result.snapshot);
      const label =
        result.status === "playing"
          ? "A tocar agora"
          : result.status === "upvoted"
            ? "Voto adicionado"
            : playNext
              ? "Vai tocar a seguir"
              : "Na fila";
      setAddedFeedback((prev) => ({ ...prev, [track.videoId]: label }));
      setToast(`${track.title} — ${label}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível adicionar a música.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVote(id: string) {
    try {
      const next = await toggleVote(id);
      setSnapshot(next);
    } catch {
      // Ignore transient vote conflict.
    }
  }

  async function handleQueueAction(id: string, action: "top" | "up" | "down" | "remove") {
    try {
      const next = await queueAction(id, action);
      setSnapshot(next);
    } catch {
      // Ignore if item already advanced.
    }
  }

  async function handleSavePlaylist(event: React.FormEvent) {
    event.preventDefault();
    if (!playlistUrl.trim()) {
      return;
    }

    setSavingPlaylist(true);
    setError(null);

    try {
      const next = await setFallbackPlaylist(playlistUrl);
      setSnapshot(next);
      setPlaylistUrl("");
      setToast(`Playlist "${next.fallbackPlaylist?.title}" ligada!`);
      setOptionsOpen(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Não deu para carregar a playlist (${err.message}).`
          : "URL de playlist inválido."
      );
    } finally {
      setSavingPlaylist(false);
    }
  }

  async function handleClearPlaylist() {
    setSavingPlaylist(true);
    try {
      const next = await clearFallbackPlaylist();
      setSnapshot(next);
      setToast("Playlist de fundo removida.");
    } finally {
      setSavingPlaylist(false);
    }
  }

  async function handleClearQueue() {
    const next = await clearQueue();
    setSnapshot(next);
    setToast("Fila limpa.");
    setOptionsOpen(false);
  }

  return (
    <div className="remote-shell">
      <header className="remote-header">
        <div className="brand-block">
          <span className="brand-badge" aria-hidden="true">
            <Radio size={20} />
          </span>
          <div>
            <p className="brand-eyebrow">House Party</p>
            <h1>Radium</h1>
          </div>
        </div>

        <div className="header-tools">
          <button
            type="button"
            className={`tv-pill ${snapshot?.playback.tvConnected ? "is-online" : ""}`}
            onClick={onNavigateTv}
            title="Abrir ecrã principal da TV"
          >
            <Tv size={15} />
            <span>{snapshot?.playback.tvConnected ? "TV ligada" : "Ecrã TV"}</span>
          </button>

          <button
            type="button"
            className="icon-pill"
            onClick={() => setQrOpen(true)}
            aria-label="Mostrar QR Code"
            title="QR Code da festa"
          >
            <QrCode size={18} />
          </button>

          <button
            type="button"
            className="icon-pill"
            onClick={() => setOptionsOpen(true)}
            aria-label="Playlist e opções"
            title="Playlist de fundo e opções"
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>

      {toast ? <div className="toast-banner">{toast}</div> : null}
      {error ? <div className="error-banner">{error}</div> : null}

      <main className="remote-main">
        <section className="now-playing-card">
          {currentTrack ? (
            <>
              <div className="now-top">
                <img
                  className="now-cover"
                  src={currentTrack.thumbnailUrl}
                  alt={currentTrack.title}
                  onError={(e) => handleCoverError(e, currentTrack.videoId)}
                />
                <div className="now-meta">
                  <div className="now-chip-row">
                    <span className={`live-dot ${snapshot?.playback.isPlaying ? "playing" : ""}`} />
                    <span>{snapshot?.playback.isPlaying ? "A tocar na TV" : "Em pausa"}</span>
                  </div>
                  <h2>{currentTrack.title}</h2>
                  <p className="now-artist">{currentTrack.artist}</p>
                </div>
              </div>

              <div className="progress-wrap">
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progressRatio}%` }} />
                </div>
                <div className="progress-times">
                  <span>{formatSeconds(localProgress)}</span>
                  <span>{durationSeconds > 0 ? formatSeconds(durationSeconds) : "--:--"}</span>
                </div>
              </div>
            </>
          ) : (
            <div className="now-empty">
              <Music2 size={28} />
              <div>
                <h2>{loading ? "A ligar à festa..." : "Nenhuma música a tocar"}</h2>
                <p>Pesquisa uma música abaixo para abrir a pista na TV.</p>
              </div>
            </div>
          )}
        </section>

        <section className="search-card">
          <div className="search-input-box">
            <Search size={19} className="search-icon" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Pesquisar música ou artista..."
              autoComplete="off"
              aria-label="Pesquisar música ou artista"
            />
            {query ? (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => {
                  setQuery("");
                  setResults([]);
                }}
                aria-label="Limpar pesquisa"
              >
                <X size={16} />
              </button>
            ) : null}
          </div>

          {searching ? <p className="search-status">A procurar no YouTube Music...</p> : null}

          {results.length > 0 ? (
            <div className="results-list">
              {results.map((track) => {
                const feedback = addedFeedback[track.videoId];
                const isBusy = busyAction === track.videoId;
                return (
                  <div className="track-row" key={track.videoId}>
                    <img
                      className="track-thumb"
                      src={track.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      onError={(e) => handleCoverError(e, track.videoId)}
                    />
                    <div className="track-info">
                      <strong>{track.title}</strong>
                      <span>
                        {track.artist}
                        {track.durationSeconds > 0
                          ? ` • ${formatSeconds(track.durationSeconds)}`
                          : ""}
                      </span>
                    </div>
                    <div className="track-actions">
                      <button
                        type="button"
                        className="next-btn"
                        disabled={isBusy}
                        onClick={() => void handleAddTrack(track, true)}
                        title="Tocar logo a seguir"
                        aria-label="Tocar logo a seguir"
                      >
                        <ListStart size={16} />
                      </button>
                      <button
                        type="button"
                        className={`add-btn ${feedback ? "is-added" : ""}`}
                        disabled={isBusy}
                        onClick={() => void handleAddTrack(track, false)}
                      >
                        {feedback ? <Check size={16} /> : <Plus size={16} />}
                        <span>{feedback || "Pedir"}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : query.trim().length >= 2 && !searching ? (
            <p className="search-status">Sem resultados para "{query.trim()}".</p>
          ) : null}
        </section>

        <section className="queue-card">
          <div className="section-head">
            <div className="section-title">
              <ListMusic size={18} />
              <h3>A seguir</h3>
            </div>
            <span className="count-pill">{snapshot?.queue.length ?? 0}</span>
          </div>

          {snapshot && snapshot.queue.length > 0 ? (
            <div className="queue-list">
              {snapshot.queue.map((item, index) => {
                const voted = item.votes.includes(voterId);
                return (
                  <div className="queue-item" key={item.id}>
                    <span className="queue-index">{index + 1}</span>
                    <img
                      className="track-thumb"
                      src={item.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      onError={(e) => handleCoverError(e, item.videoId)}
                    />
                    <div className="track-info">
                      <strong>{item.title}</strong>
                      <span>{item.artist}</span>
                    </div>
                    <div className="queue-item-actions">
                      <button
                        type="button"
                        className={`vote-btn ${voted ? "is-voted" : ""}`}
                        onClick={() => void handleVote(item.id)}
                        title="Votar para subir na fila"
                      >
                        <Flame size={15} />
                        <span>{item.votes.length}</span>
                      </button>
                      {index > 0 ? (
                        <button
                          type="button"
                          className="mini-icon-btn"
                          onClick={() => void handleQueueAction(item.id, "up")}
                          title="Subir na fila"
                          aria-label="Subir na fila"
                        >
                          <ArrowUp size={15} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="mini-icon-btn is-danger"
                        onClick={() => void handleQueueAction(item.id, "remove")}
                        title="Remover da fila"
                        aria-label="Remover da fila"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="queue-empty">
              <p>A fila está vazia.</p>
              <span>
                {snapshot?.fallbackPlaylist
                  ? `Quando a música acabar, continua a playlist "${snapshot.fallbackPlaylist.title}".`
                  : "Quando acabar, o Radium escolhe automaticamente uma faixa parecida."}
              </span>
            </div>
          )}
        </section>
      </main>

      {qrOpen ? (
        <div className="modal-backdrop" onClick={() => setQrOpen(false)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <h3>Partilhar festa</h3>
              <button type="button" className="icon-pill" onClick={() => setQrOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-qr-body">
              <QrCodeBox url={publicUrl} size={220} />
              <p>Lê para pedir música no mesmo Wi-Fi:</p>
              <code className="url-code">{publicUrl}</code>
            </div>
          </div>
        </div>
      ) : null}

      {optionsOpen ? (
        <div className="modal-backdrop" onClick={() => setOptionsOpen(false)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <h3>Opções da festa</h3>
              <button type="button" className="icon-pill" onClick={() => setOptionsOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="modal-section">
                <h4>Playlist de fundo (YouTube / YouTube Music)</h4>
                <p className="muted-copy">
                  Toca automaticamente sempre que não houver pedidos na fila.
                </p>

                {snapshot?.fallbackPlaylist ? (
                  <div className="active-playlist-box">
                    <div>
                      <strong>{snapshot.fallbackPlaylist.title}</strong>
                      <span>{snapshot.fallbackPlaylist.totalTracks} músicas carregadas</span>
                    </div>
                    <button
                      type="button"
                      className="ghost-danger-btn"
                      disabled={savingPlaylist}
                      onClick={() => void handleClearPlaylist()}
                    >
                      Remover
                    </button>
                  </div>
                ) : null}

                <form className="playlist-form" onSubmit={(event) => void handleSavePlaylist(event)}>
                  <input
                    type="url"
                    value={playlistUrl}
                    onChange={(event) => setPlaylistUrl(event.target.value)}
                    placeholder="https://music.youtube.com/playlist?list=..."
                    required
                  />
                  <button type="submit" className="primary-pill-btn" disabled={savingPlaylist}>
                    {savingPlaylist ? "A carregar..." : "Usar playlist"}
                  </button>
                </form>
              </div>

              <div className="modal-section modal-actions-row">
                <button type="button" className="secondary-pill-btn" onClick={onNavigateTv}>
                  <Tv size={16} />
                  Abrir modo TV (/tv)
                </button>
                <button
                  type="button"
                  className="ghost-danger-btn"
                  onClick={() => void handleClearQueue()}
                  disabled={!snapshot?.queue.length}
                >
                  <Trash2 size={16} />
                  Limpar fila
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TvStagePage() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YtPlayerInstance | null>(null);
  const endedSentForIdRef = useRef<string | null>(null);
  const snapshotRef = useRef<JukeboxSnapshot | null>(null);
  const lyricsScrollRef = useRef<HTMLDivElement | null>(null);
  const activeLyricRef = useRef<HTMLParagraphElement | null>(null);
  const lastScrolledIndexRef = useRef<number>(-1);

  const [snapshot, setSnapshot] = useState<JukeboxSnapshot | null>(null);
  const [started, setStarted] = useState(false);
  const [useYoutubeFallback, setUseYoutubeFallback] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [karaokeMode, setKaraokeMode] = useState(false);
  const [lyrics, setLyrics] = useState<TrackLyrics | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  snapshotRef.current = snapshot;
  const currentTrack = snapshot?.currentTrack ?? null;
  const publicUrl = snapshot?.publicUrl || window.location.origin;

  const triggerTrackEnded = useCallback((trackId: string) => {
    if (endedSentForIdRef.current === trackId) {
      return;
    }
    endedSentForIdRef.current = trackId;
    void notifyTrackEnded(trackId)
      .then((next) => setSnapshot(next))
      .catch(() => {
        endedSentForIdRef.current = null;
      });
  }, []);

  const handleCommand = useCallback((command: JukeboxCommand) => {
    const audio = audioRef.current;
    const ytPlayer = ytPlayerRef.current;

    if (command.type === "seek" && typeof command.value === "number") {
      if (audio && !useYoutubeFallback) {
        audio.currentTime = command.value;
      }
      ytPlayer?.seekTo(command.value, true);
      setProgress(command.value);
      return;
    }

    if (command.type === "play") {
      if (useYoutubeFallback) {
        ytPlayer?.playVideo();
      } else {
        void audio?.play().catch(() => undefined);
      }
      return;
    }

    if (command.type === "pause") {
      if (useYoutubeFallback) {
        ytPlayer?.pauseVideo();
      } else {
        audio?.pause();
      }
    }
  }, [useYoutubeFallback]);

  useEffect(() => {
    let active = true;
    void getState()
      .then((data) => {
        if (active) {
          setSnapshot(data);
        }
      })
      .catch(() => undefined);

    const disconnect = connectEvents(
      (next) => {
        setSnapshot(next);
      },
      (cmd) => {
        handleCommand(cmd);
      }
    );

    return () => {
      active = false;
      disconnect();
    };
  }, [handleCommand]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    endedSentForIdRef.current = null;
    lastScrolledIndexRef.current = -1;
    setUseYoutubeFallback(false);
    setStatusNotice(null);
    setProgress(0);
    setDuration(currentTrack?.durationSeconds ?? 0);
  }, [currentTrack?.id]);

  // Preload lyrics whenever the current track changes so Karaoke mode toggles instantaneously.
  useEffect(() => {
    if (!currentTrack) {
      setLyrics(null);
      setLyricsLoading(false);
      return;
    }

    let cancelled = false;
    setLyricsLoading(true);
    setLyrics(null);

    void getLyrics({
      videoId: currentTrack.videoId,
      title: currentTrack.title,
      artist: currentTrack.artist,
      durationSeconds: currentTrack.durationSeconds
    })
      .then((res) => {
        if (!cancelled) {
          setLyrics(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLyrics({
            videoId: currentTrack.videoId,
            synced: false,
            lines: [],
            plainLines: [],
            source: "none"
          });
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLyricsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.videoId]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !started || !currentTrack || useYoutubeFallback) {
      return;
    }

    const expectedSrc = `${window.location.origin}/api/stream/${currentTrack.videoId}`;
    if (audio.src !== expectedSrc) {
      audio.src = expectedSrc;
      audio.load();
    }

    audio.volume = 1;

    if (snapshot?.playback.isPlaying) {
      void audio.play().catch(() => undefined);
    } else {
      audio.pause();
    }
  }, [
    started,
    currentTrack?.id,
    currentTrack?.videoId,
    snapshot?.playback.isPlaying,
    useYoutubeFallback
  ]);

  useEffect(() => {
    if (!started || !currentTrack || !useYoutubeFallback || !ytContainerRef.current) {
      return;
    }

    let cancelled = false;
    let watchdogTimer: number | null = null;
    let pollTimer: number | null = null;

    const mountPlayer = () => {
      if (cancelled || !window.YT?.Player || !ytContainerRef.current) {
        return;
      }

      ytPlayerRef.current?.destroy();
      ytContainerRef.current.innerHTML = "";

      const targetEl = document.createElement("div");
      ytContainerRef.current.appendChild(targetEl);

      watchdogTimer = window.setTimeout(() => {
        if (!cancelled) {
          setStatusNotice("Faixa indisponível, a passar para a próxima...");
          triggerTrackEnded(currentTrack.id);
        }
      }, 10_000);

      ytPlayerRef.current = new window.YT.Player(targetEl, {
        videoId: currentTrack.videoId,
        playerVars: {
          autoplay: 1,
          controls: 0,
          rel: 0,
          modestbranding: 1,
          playsinline: 1
        },
        events: {
          onReady: (event) => {
            if (cancelled) {
              return;
            }
            event.target.setVolume(100);
            if (snapshotRef.current?.playback.isPlaying) {
              event.target.playVideo();
            } else {
              event.target.pauseVideo();
            }
            pollTimer = window.setInterval(() => {
              if (cancelled || !ytPlayerRef.current) {
                return;
              }
              const curr = ytPlayerRef.current.getCurrentTime() || 0;
              const dur = ytPlayerRef.current.getDuration() || currentTrack.durationSeconds || 0;
              setProgress(curr);
              if (dur > 0) {
                setDuration(dur);
              }
            }, 250);
          },
          onStateChange: (event) => {
            if (cancelled) {
              return;
            }
            if (event.data === window.YT?.PlayerState?.PLAYING && watchdogTimer !== null) {
              window.clearTimeout(watchdogTimer);
              watchdogTimer = null;
              setStatusNotice(null);
            }
            if (event.data === window.YT?.PlayerState?.ENDED) {
              triggerTrackEnded(currentTrack.id);
            }
          },
          onError: () => {
            if (!cancelled) {
              setStatusNotice("Faixa bloqueada ou indisponível, a saltar...");
              triggerTrackEnded(currentTrack.id);
            }
          }
        }
      });
    };

    if (window.YT?.Player) {
      mountPlayer();
    } else {
      window.onYouTubeIframeAPIReady = mountPlayer;
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.async = true;
        document.body.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (watchdogTimer !== null) {
        window.clearTimeout(watchdogTimer);
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
      ytPlayerRef.current?.destroy();
      ytPlayerRef.current = null;
    };
  }, [started, currentTrack?.id, currentTrack?.videoId, useYoutubeFallback, triggerTrackEnded]);

  useEffect(() => {
    if (!started) {
      return;
    }

    const sendPing = () => {
      const snap = snapshotRef.current;
      const track = snap?.currentTrack;
      const audio = audioRef.current;
      const currentProgress =
        !useYoutubeFallback && audio && Number.isFinite(audio.currentTime)
          ? audio.currentTime
          : progress;
      const currentDuration =
        !useYoutubeFallback && audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : duration || track?.durationSeconds || 0;

      void sendTvHeartbeat({
        trackId: track?.id,
        isPlaying: Boolean(snap?.playback.isPlaying),
        progressSeconds: currentProgress,
        durationSeconds: currentDuration
      }).catch(() => undefined);
    };

    sendPing();
    const id = window.setInterval(sendPing, 2000);
    return () => window.clearInterval(id);
  }, [started, progress, duration, useYoutubeFallback]);

  const effectiveDuration = duration || currentTrack?.durationSeconds || 0;
  const progressPct =
    effectiveDuration > 0
      ? Math.min(100, Math.max(0, (progress / effectiveDuration) * 100))
      : 0;

  const activeLyricIndex = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) {
      return -1;
    }

    let found = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (lyrics.lines[i]!.timeSeconds <= progress + 0.35) {
        found = i;
      } else {
        break;
      }
    }
    return found;
  }, [lyrics, progress]);

  // Smoothly keep the active synced lyric centered in Karaoke mode.
  useEffect(() => {
    if (!karaokeMode || !lyrics?.synced || activeLyricIndex < 0) {
      return;
    }
    if (lastScrolledIndexRef.current === activeLyricIndex) {
      return;
    }
    lastScrolledIndexRef.current = activeLyricIndex;
    activeLyricRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center"
    });
  }, [karaokeMode, lyrics?.synced, activeLyricIndex]);

  // Proportional auto-scroll for unsynced plain lyrics.
  useEffect(() => {
    if (!karaokeMode || !lyrics || lyrics.synced || lyrics.plainLines.length === 0) {
      return;
    }
    const container = lyricsScrollRef.current;
    if (!container || effectiveDuration <= 0) {
      return;
    }

    const scrollable = container.scrollHeight - container.clientHeight;
    if (scrollable > 0) {
      const ratio = Math.min(1, Math.max(0, progress / effectiveDuration));
      container.scrollTop = scrollable * ratio;
    }
  }, [karaokeMode, lyrics, progress, effectiveDuration]);

  async function startPartyTv() {
    setStarted(true);
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<unknown> };
      };
      await nav.wakeLock?.request("screen");
    } catch {
      // Wake Lock is optional on older TV browsers.
    }

    const audio = audioRef.current;
    if (audio && currentTrack) {
      audio.src = `${window.location.origin}/api/stream/${currentTrack.videoId}`;
      audio.volume = 1;
      void audio.play().catch(() => undefined);
    }
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial on TV browsers.
    }
  }

  return (
    <div className="tv-stage">
      {currentTrack ? (
        <div
          className="tv-backdrop"
          style={{ backgroundImage: `url(${currentTrack.thumbnailUrl})` }}
          aria-hidden="true"
        />
      ) : null}
      <div className="tv-scrim" aria-hidden="true" />

      <audio
        ref={audioRef}
        preload="auto"
        onTimeUpdate={(event) => {
          const el = event.currentTarget;
          setProgress(el.currentTime || 0);
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
          }
        }}
        onEnded={() => {
          if (currentTrack) {
            triggerTrackEnded(currentTrack.id);
          }
        }}
        onError={() => {
          if (started && currentTrack && !useYoutubeFallback) {
            setStatusNotice("A usar player YouTube alternativo para esta faixa...");
            setUseYoutubeFallback(true);
          }
        }}
      />

      {!started ? (
        <div className="tv-start-overlay">
          <div className="tv-start-box">
            <span className="brand-badge tv-badge">
              <Radio size={28} />
            </span>
            <h1>Radium Party TV</h1>
            <p>
              Clica abaixo para ativar o áudio sem anúncios nesta TV e mostrar o QR Code aos
              convidados.
            </p>
            <button type="button" className="tv-start-btn" onClick={() => void startPartyTv()}>
              <Play size={22} fill="currentColor" />
              <span>Iniciar Festa na TV</span>
            </button>
          </div>
        </div>
      ) : null}

      <div className="tv-grid">
        <section className="tv-main-pane">
          <header className="tv-top-bar">
            <div className="tv-brand-pill">
              <Radio size={18} />
              <span>RADIUM</span>
            </div>

            <span className={`tv-state-pill ${snapshot?.playback.isPlaying ? "is-playing" : ""}`}>
              {snapshot?.playback.isPlaying ? "A TOCAR" : currentTrack ? "EM PAUSA" : "À ESPERA"}
            </span>
          </header>

          <div className={`tv-hero-center ${karaokeMode && currentTrack ? "is-karaoke" : ""}`}>
            {currentTrack ? (
              karaokeMode ? (
                <div className="tv-karaoke-view">
                  {useYoutubeFallback ? (
                    <div ref={ytContainerRef} className="tv-yt-hidden" />
                  ) : null}

                  <div className="tv-karaoke-head">
                    <img
                      className="tv-karaoke-thumb"
                      src={currentTrack.thumbnailUrl}
                      alt={currentTrack.title}
                      onError={(e) => handleCoverError(e, currentTrack.videoId)}
                    />
                    <div className="tv-karaoke-meta">
                      <h2>{currentTrack.title}</h2>
                      <p>{currentTrack.artist}</p>
                    </div>
                    <span className="tv-karaoke-badge">
                      {lyrics?.synced ? "KARAOKE SYNC" : "MODO LETRA"}
                    </span>
                  </div>

                  <div ref={lyricsScrollRef} className="tv-lyrics-scroll">
                    {lyricsLoading ? (
                      <p className="tv-lyrics-status">A procurar letra...</p>
                    ) : lyrics?.synced && lyrics.lines.length > 0 ? (
                      <div className="tv-lyrics-lines">
                        {lyrics.lines.map((line, idx) => {
                          const isActive = idx === activeLyricIndex;
                          const isPast = activeLyricIndex >= 0 && idx < activeLyricIndex;
                          return (
                            <p
                              key={`${line.timeSeconds}-${idx}`}
                              ref={isActive ? activeLyricRef : undefined}
                              className={`tv-lyric-line ${isActive ? "is-active" : ""} ${isPast ? "is-past" : ""}`}
                            >
                              {line.text}
                            </p>
                          );
                        })}
                      </div>
                    ) : lyrics && lyrics.plainLines.length > 0 ? (
                      <div className="tv-lyrics-lines">
                        {lyrics.plainLines.map((line, idx) => (
                          <p key={idx} className="tv-lyric-line is-plain">
                            {line}
                          </p>
                        ))}
                      </div>
                    ) : (
                      <p className="tv-lyrics-status">
                        Letra não encontrada para esta faixa.
                      </p>
                    )}
                  </div>

                  <div className="tv-progress-block is-karaoke">
                    <div className="tv-progress-bar">
                      <div className="tv-progress-fill" style={{ width: `${progressPct}%` }} />
                    </div>
                    <div className="tv-time-labels">
                      <span>{formatSeconds(progress)}</span>
                      <span>{effectiveDuration > 0 ? formatSeconds(effectiveDuration) : "--:--"}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="tv-artwork-wrap">
                    {useYoutubeFallback ? (
                      <div ref={ytContainerRef} className="tv-yt-fallback" />
                    ) : (
                      <img
                        className="tv-artwork"
                        src={currentTrack.thumbnailUrl}
                        alt={currentTrack.title}
                        onError={(e) => handleCoverError(e, currentTrack.videoId)}
                      />
                    )}
                  </div>

                  <div className="tv-track-details">
                    <h2>{currentTrack.title}</h2>
                    <p className="tv-artist">{currentTrack.artist}</p>
                    {statusNotice ? <p className="tv-notice">{statusNotice}</p> : null}
                  </div>

                  <div className="tv-progress-block">
                    <div className="tv-progress-bar">
                      <div className="tv-progress-fill" style={{ width: `${progressPct}%` }} />
                    </div>
                    <div className="tv-time-labels">
                      <span>{formatSeconds(progress)}</span>
                      <span>{effectiveDuration > 0 ? formatSeconds(effectiveDuration) : "--:--"}</span>
                    </div>
                  </div>
                </>
              )
            ) : (
              <div className="tv-waiting">
                <Music2 size={56} />
                <h2>Pista pronta!</h2>
                <p>Lê o QR Code ao lado para escolheres a primeira música da noite.</p>
              </div>
            )}
          </div>

          <footer className="tv-controls-bar">
            <div className="tv-controls-left">
              <button
                type="button"
                className={`tv-mode-btn ${karaokeMode ? "is-active" : ""}`}
                onClick={() => setKaraokeMode((prev) => !prev)}
                disabled={!currentTrack}
                aria-pressed={karaokeMode}
              >
                <Mic2 size={17} />
                <span>Letra</span>
              </button>
            </div>

            <div className="tv-transport">
              <button
                type="button"
                className="tv-ctrl-btn"
                onClick={() => void controlPlayer("previous")}
                aria-label="Anterior"
              >
                <SkipBack size={20} />
              </button>
              <button
                type="button"
                className="tv-ctrl-btn is-primary"
                onClick={() => void controlPlayer("toggle")}
                aria-label={snapshot?.playback.isPlaying ? "Pausar" : "Tocar"}
              >
                {snapshot?.playback.isPlaying ? (
                  <Pause size={22} fill="currentColor" />
                ) : (
                  <Play size={22} fill="currentColor" />
                )}
              </button>
              <button
                type="button"
                className="tv-ctrl-btn"
                onClick={() => void controlPlayer("skip")}
                aria-label="Próxima"
              >
                <SkipForward size={20} />
              </button>
            </div>

            <div className="tv-controls-right">
              <button
                type="button"
                className="tv-ctrl-btn"
                onClick={() => void toggleFullscreen()}
                aria-label={isFullscreen ? "Sair de ecrã inteiro" : "Ecrã inteiro"}
              >
                {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
              </button>
            </div>
          </footer>
        </section>

        <aside className="tv-side-pane">
          <div className="tv-qr-card">
            <QrCodeBox url={publicUrl} />
            <div className="tv-qr-copy">
              <strong>Lê para pedir música</strong>
              <code>{publicUrl}</code>
            </div>
          </div>

          <div className="tv-queue-card">
            <div className="tv-queue-head">
              <h3>A seguir</h3>
              <span>{snapshot?.queue.length ?? 0} na fila</span>
            </div>

            {snapshot && snapshot.queue.length > 0 ? (
              <div className="tv-queue-list">
                {snapshot.queue.slice(0, 4).map((item, idx) => (
                  <div className="tv-queue-row" key={item.id}>
                    <span className="tv-q-num">{idx + 1}</span>
                    <img
                      className="tv-q-thumb"
                      src={item.thumbnailUrl}
                      alt=""
                      onError={(e) => handleCoverError(e, item.videoId)}
                    />
                    <div className="tv-q-info">
                      <strong>{item.title}</strong>
                      <span>{item.artist}</span>
                    </div>
                    {item.votes.length > 0 ? (
                      <span className="tv-q-votes">
                        <Flame size={14} />
                        {item.votes.length}
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <div className="tv-queue-empty">
                <p>Sem pedidos na fila ainda.</p>
                <span>
                  {snapshot?.fallbackPlaylist
                    ? `Playlist de fundo: ${snapshot.fallbackPlaylist.title}`
                    : "Autoplay ativo entre pedidos."}
                </span>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
