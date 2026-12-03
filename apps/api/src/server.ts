import fastifyCors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { config } from "./config.js";
import { jukeboxStore, resolvePublicUrl } from "./jukeboxStore.js";
import { getTrackLyrics } from "./lyrics.js";
import {
  invalidateAudioCache,
  isValidVideoId,
  isYtDlpAvailable,
  resolveAudioStream,
  searchMusic
} from "./youtube.js";

const STREAM_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";

const enqueueSchema = z.object({
  videoId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
  title: z.string().trim().min(1).max(160),
  artist: z.string().trim().max(120).optional().default("YouTube Music"),
  thumbnailUrl: z.string().trim().max(500).optional(),
  durationSeconds: z.number().nonnegative().optional(),
  addedBy: z.string().trim().max(60).optional(),
  voterId: z.string().trim().max(80).optional(),
  playNext: z.boolean().optional()
});

const voteSchema = z.object({
  voterId: z.string().trim().min(1).max(80)
});

const queueActionSchema = z.object({
  action: z.enum(["top", "up", "down", "remove"])
});

const playerControlSchema = z.object({
  action: z.enum(["play", "pause", "toggle", "skip", "previous", "volume", "seek"]),
  value: z.number().optional()
});

const trackEndedSchema = z.object({
  trackId: z.string().trim().min(1).max(120)
});

const heartbeatSchema = z.object({
  trackId: z.string().trim().max(120).optional(),
  isPlaying: z.boolean(),
  progressSeconds: z.number().nonnegative(),
  durationSeconds: z.number().nonnegative()
});

const fallbackPlaylistSchema = z.object({
  url: z.string().trim().min(5).max(500)
});

const lyricsQuerySchema = z.object({
  videoId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
  title: z.string().trim().max(180).optional(),
  artist: z.string().trim().max(140).optional(),
  duration: z.coerce.number().nonnegative().optional()
});

const app = Fastify({
  logger: {
    level: config.logLevel
  }
});

await app.register(fastifyCors, {
  origin: config.corsOrigin ? config.corsOrigin.split(",") : true
});

app.get("/health", async () => ({
  ok: true,
  service: "radium-api",
  time: new Date().toISOString(),
  ytDlpAvailable: await isYtDlpAvailable(),
  publicUrl: resolvePublicUrl()
}));

app.get("/api/state", async () => jukeboxStore.getSnapshot());

app.get("/api/events", async (request, reply) => {
  reply.hijack();

  const raw = reply.raw;
  raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });

  const writeEvent = (event: string, data: unknown) => {
    if (!raw.writableEnded) {
      raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  const snapshot = await jukeboxStore.getSnapshot();
  writeEvent("state", snapshot);

  const unsubscribe = jukeboxStore.subscribe((evt) => {
    writeEvent(evt.event, evt.data);
  });

  const keepAliveId = setInterval(() => {
    if (!raw.writableEnded) {
      raw.write(": keepalive\n\n");
    }
  }, 20_000);

  request.raw.on("close", () => {
    clearInterval(keepAliveId);
    unsubscribe();
    if (!raw.writableEnded) {
      raw.end();
    }
  });
});

app.get<{
  Querystring: {
    q?: string;
  };
}>("/api/search", async (request, reply) => {
  const query = (request.query.q ?? "").trim();
  if (query.length < 2) {
    return reply.code(400).send({ error: "query_too_short" });
  }

  try {
    const tracks = await searchMusic(query, 10);
    return { tracks };
  } catch (error) {
    request.log.error(error, "music search failed");
    return reply.code(502).send({ error: "search_failed" });
  }
});

app.get("/api/lyrics", async (request, reply) => {
  const parsed = lyricsQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_lyrics_query" });
  }

  try {
    return await getTrackLyrics({
      videoId: parsed.data.videoId,
      title: parsed.data.title,
      artist: parsed.data.artist,
      durationSeconds: parsed.data.duration
    });
  } catch (error) {
    request.log.warn(error, "lyrics fetch failed");
    return reply.code(502).send({ error: "lyrics_unavailable" });
  }
});

app.post("/api/queue", async (request, reply) => {
  const parsed = enqueueSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({
      error: "invalid_track",
      issues: parsed.error.issues
    });
  }

  const result = await jukeboxStore.enqueueTrack(parsed.data);
  return reply.code(201).send(result);
});

app.post<{
  Params: { id: string };
}>("/api/queue/:id/vote", async (request, reply) => {
  const parsed = voteSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_voter" });
  }

  try {
    return await jukeboxStore.toggleVote(request.params.id, parsed.data.voterId);
  } catch {
    return reply.code(404).send({ error: "track_not_found" });
  }
});

app.post<{
  Params: { id: string };
}>("/api/queue/:id/action", async (request, reply) => {
  const parsed = queueActionSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_action" });
  }

  try {
    return await jukeboxStore.actOnQueueItem(request.params.id, parsed.data.action);
  } catch {
    return reply.code(404).send({ error: "track_not_found" });
  }
});

app.delete("/api/queue", async () => jukeboxStore.clearQueue());

app.post("/api/player/control", async (request, reply) => {
  const parsed = playerControlSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_control" });
  }

  return jukeboxStore.controlPlayer(parsed.data.action, parsed.data.value);
});

app.post("/api/player/ended", async (request, reply) => {
  const parsed = trackEndedSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_track_id" });
  }

  return jukeboxStore.handleTrackEnded(parsed.data.trackId);
});

app.post("/api/tv/heartbeat", async (request, reply) => {
  const parsed = heartbeatSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_heartbeat" });
  }

  return jukeboxStore.updateTvHeartbeat(parsed.data);
});

app.post("/api/fallback-playlist", async (request, reply) => {
  const parsed = fallbackPlaylistSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_playlist_url" });
  }

  try {
    return await jukeboxStore.setFallbackPlaylist(parsed.data.url);
  } catch (error) {
    const message = error instanceof Error ? error.message : "playlist_load_failed";
    return reply.code(400).send({ error: message });
  }
});

app.delete("/api/fallback-playlist", async () => jukeboxStore.clearFallbackPlaylist());

async function fetchUpstreamAudio(
  videoId: string,
  rangeHeader: string | undefined,
  signal: AbortSignal,
  forceRefresh = false
) {
  const resolved = await resolveAudioStream(videoId, forceRefresh);
  const headers: Record<string, string> = {
    "User-Agent": STREAM_USER_AGENT
  };
  if (rangeHeader) {
    headers.Range = rangeHeader;
  }

  const response = await fetch(resolved.url, { headers, signal });
  return { response, resolved };
}

app.get<{
  Params: { videoId: string };
}>("/api/stream/:videoId", async (request, reply) => {
  const { videoId } = request.params;
  if (!isValidVideoId(videoId)) {
    return reply.code(400).send({ error: "invalid_video_id" });
  }

  const controller = new AbortController();
  request.raw.on("close", () => {
    controller.abort();
  });

  const rangeHeader =
    typeof request.headers.range === "string" ? request.headers.range : undefined;

  try {
    let attempt = await fetchUpstreamAudio(videoId, rangeHeader, controller.signal, false);

    if (attempt.response.status === 403 || attempt.response.status === 410) {
      await attempt.response.body?.cancel().catch(() => undefined);
      invalidateAudioCache(videoId);
      attempt = await fetchUpstreamAudio(videoId, rangeHeader, controller.signal, true);
    }

    const { response, resolved } = attempt;
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return reply.code(502).send({ error: "upstream_audio_error" });
    }

    reply.hijack();
    const raw = reply.raw;
    const responseHeaders: Record<string, string> = {
      "Content-Type": response.headers.get("content-type") || resolved.mimeType,
      "Accept-Ranges": response.headers.get("accept-ranges") || "bytes",
      "Cache-Control": "no-store"
    };

    const contentLength = response.headers.get("content-length");
    if (contentLength) {
      responseHeaders["Content-Length"] = contentLength;
    }

    const contentRange = response.headers.get("content-range");
    if (contentRange) {
      responseHeaders["Content-Range"] = contentRange;
    }

    raw.writeHead(response.status === 206 ? 206 : 200, responseHeaders);

    const nodeStream = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>);
    await pipeline(nodeStream, raw).catch(() => undefined);
  } catch (error) {
    if (!controller.signal.aborted && !reply.sent) {
      request.log.warn(error, "audio stream failed");
      return reply.code(502).send({ error: "stream_unavailable" });
    }
  }
});

const here = dirname(fileURLToPath(import.meta.url));
const webDist = resolve(here, "..", "..", "web", "dist");

if (existsSync(join(webDist, "index.html"))) {
  await app.register(fastifyStatic, {
    root: webDist,
    prefix: "/",
    wildcard: false
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? "";

    if (url.startsWith("/api/") || url === "/health") {
      return reply.code(404).send({ error: "not_found" });
    }

    return reply.sendFile("index.html");
  });
}

try {
  await app.listen({
    port: config.port,
    host: config.host
  });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
