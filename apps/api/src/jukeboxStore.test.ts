import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJukeboxStore } from "./jukeboxStore.js";

test("jukeboxStore: first track plays immediately, duplicates upvote, votes/top reorder, and track end is idempotent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "radium-jukebox-"));

  try {
    const store = createJukeboxStore({
      stateFile: join(dir, "state.json"),
      fetchPlaylist: async () => ({
        title: "Festa Mix",
        tracks: [
          {
            videoId: "fbTrack0001",
            title: "Fallback One",
            artist: "DJ Fallback",
            album: "",
            durationSeconds: 180,
            thumbnailUrl: ""
          }
        ]
      }),
      findRelatedTrack: async () => null
    });

    // 1. First enqueued track becomes currentTrack immediately.
    const first = await store.enqueueTrack({
      videoId: "trackA00001",
      title: "Track A",
      artist: "Artist A",
      durationSeconds: 200,
      addedBy: "Gui",
      voterId: "v1"
    });
    assert.equal(first.status, "playing");
    assert.equal(first.snapshot.currentTrack?.videoId, "trackA00001");
    assert.equal(first.snapshot.playback.isPlaying, true);
    assert.equal(first.snapshot.queue.length, 0);

    // 2. Subsequent tracks enter the queue.
    const second = await store.enqueueTrack({
      videoId: "trackB00002",
      title: "Track B",
      artist: "Artist B",
      addedBy: "Ana",
      voterId: "v2"
    });
    assert.equal(second.status, "queued");

    const third = await store.enqueueTrack({
      videoId: "trackC00003",
      title: "Track C",
      artist: "Artist C",
      addedBy: "Ivo",
      voterId: "v3"
    });
    assert.equal(third.status, "queued");
    assert.equal(third.snapshot.queue.length, 2);

    // 3. Duplicate enqueue converts to an upvote instead of adding duplicate row.
    const dup = await store.enqueueTrack({
      videoId: "trackC00003",
      title: "Track C",
      artist: "Artist C",
      addedBy: "Gui",
      voterId: "v1"
    });
    assert.equal(dup.status, "upvoted");
    assert.equal(dup.snapshot.queue.length, 2);
    assert.equal(dup.snapshot.queue[0]?.videoId, "trackC00003");
    assert.equal(dup.snapshot.queue[0]?.votes.length, 2);

    // 4. Explicit "top" action boosts Track B above Track C regardless of votes.
    const trackBId = dup.snapshot.queue[1]!.id;
    const boosted = await store.actOnQueueItem(trackBId, "top");
    assert.equal(boosted.queue[0]?.videoId, "trackB00002");

    // 5. handleTrackEnded is idempotent and advances currentTrack -> queue -> fallback playlist.
    const currentId = boosted.currentTrack!.id;
    const afterEnd1 = await store.handleTrackEnded(currentId);
    const afterEnd2 = await store.handleTrackEnded(currentId);
    assert.equal(afterEnd1.currentTrack?.videoId, "trackB00002");
    assert.equal(afterEnd2.currentTrack?.videoId, "trackB00002");
    assert.equal(afterEnd2.history[0]?.videoId, "trackA00001");

    // Advance remaining queued song then verify fallback playlist kicks in.
    await store.handleTrackEnded(afterEnd2.currentTrack!.id);
    const snapAfterC = await store.getSnapshot();
    assert.equal(snapAfterC.currentTrack?.videoId, "trackC00003");

    await store.setFallbackPlaylist("https://youtube.com/playlist?list=PL1234567890");
    const afterFallback = await store.handleTrackEnded(snapAfterC.currentTrack!.id);
    assert.equal(afterFallback.currentTrack?.videoId, "fbTrack0001");
    assert.equal(afterFallback.currentTrack?.source, "fallback");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
