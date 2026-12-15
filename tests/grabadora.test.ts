// Grabadora: timeline (Voice Memos style replace) + server audio assembly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grab-test-"));
process.env.STORAGE_DIR = path.join(tmp, "storage");
process.env.WORK_DIR = path.join(tmp, "work");

const { compose, locate } = await import("../lib/grabadora/timeline");

test("append takes play in order", () => {
  const { pieces, length } = compose([{ n: 1, durMs: 5000 }, { n: 2, durMs: 3000 }]);
  assert.equal(length, 8000);
  assert.deepEqual(pieces.map((p) => [p.take, p.t0, p.src0, p.src1]), [[1, 0, 0, 5000], [2, 5000, 0, 3000]]);
});

test("replace in the middle overwrites only what it covers", () => {
  const ref = locate(compose([{ n: 1, durMs: 10000 }]).pieces, 4000)!;
  assert.deepEqual(ref, { take: 1, offsetMs: 4000 });
  const { pieces, length } = compose([{ n: 1, durMs: 10000 }, { n: 2, durMs: 3000, ref }, { n: 3, durMs: 2000 }]);
  assert.equal(length, 12000);
  assert.deepEqual(pieces.map((p) => [p.take, p.t0, p.src0, p.src1]), [[1, 0, 0, 4000], [2, 4000, 0, 3000], [1, 7000, 7000, 10000], [3, 10000, 0, 2000]]);
});

test("replace past the end makes the recording longer", () => {
  const { length, pieces } = compose([{ n: 1, durMs: 5000 }, { n: 2, durMs: 4000, ref: { take: 1, offsetMs: 3000 } }]);
  assert.equal(length, 7000);
  assert.deepEqual(pieces.map((p) => [p.take, p.t0, p.src1]), [[1, 0, 3000], [2, 3000, 4000]]);
});

test("replace inside a replacement follows the source position", () => {
  const takes = [{ n: 1, durMs: 10000 }, { n: 2, durMs: 3000, ref: { take: 1, offsetMs: 2000 } }, { n: 3, durMs: 1000, ref: { take: 2, offsetMs: 1000 } }];
  const { pieces, length } = compose(takes);
  assert.equal(length, 10000);
  assert.deepEqual(pieces.map((p) => [p.take, p.t0]), [[1, 0], [2, 2000], [3, 3000], [2, 4000], [1, 5000]]);
});

test("server builds the audio with the replaced part", async () => {
  const { createRec, addChunk, getRec } = await import("../lib/grabadora/store");
  const { buildAudio } = await import("../lib/grabadora/process");
  const tone = (hz: number, s: number) => {
    const f = path.join(tmp, `t${hz}.m4a`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=${s}`, "-ac", "1", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof", f]);
    return fs.readFileSync(f);
  };
  const r = createRec("audio/mp4", undefined, "g20261215abcdef01");
  assert.equal(r.id, "g20261215abcdef01");
  addChunk(r.id, 1, 0, tone(440, 10));
  addChunk(r.id, 2, 0, tone(880, 3), { take: 1, offsetMs: 4000 });
  addChunk(r.id, 3, 0, tone(220, 2));
  assert.deepEqual(getRec(r.id)!.takes[1].ref, { take: 1, offsetMs: 4000 });
  const out = await buildAudio(getRec(r.id)!, path.join(tmp, "out"));
  assert.ok(Math.abs(out.durationMs - 12000) < 250, `duration ${out.durationMs}`);
  fs.copyFileSync(out.file, path.join(tmp, "final.m4a"));
  console.log("FINAL", path.join(tmp, "final.m4a"));
});
