import assert from "node:assert/strict";
import test from "node:test";
import { cleanTrackTitle, extractPrimaryArtist, parseLrc } from "./lyrics.js";

test("parseLrc parses single, millisecond, and multi-timestamp lines in chronological order", () => {
  const sample = [
    "[ti:Sample]",
    "[00:30.50]Second line",
    "[00:12.345][00:45.00]Repeated chorus",
    "[00:05.10]First line",
    "[00:20.00]   "
  ].join("\n");

  const parsed = parseLrc(sample);
  assert.deepEqual(parsed, [
    { timeSeconds: 5.1, text: "First line" },
    { timeSeconds: 12.345, text: "Repeated chorus" },
    { timeSeconds: 30.5, text: "Second line" },
    { timeSeconds: 45, text: "Repeated chorus" }
  ]);
});

test("cleanTrackTitle and extractPrimaryArtist strip YouTube noise suffixes", () => {
  assert.equal(
    cleanTrackTitle("Get Lucky (feat. Pharrell Williams and Nile Rodgers) - Radio Edit"),
    "Get Lucky"
  );
  assert.equal(
    cleanTrackTitle("Blinding Lights (Official Video) [Lyrics]"),
    "Blinding Lights"
  );
  assert.equal(
    extractPrimaryArtist("Daft Punk, Pharrell Williams, Nile Rodgers"),
    "Daft Punk"
  );
  assert.equal(extractPrimaryArtist("Calvin Harris & Dua Lipa"), "Calvin Harris");
});
