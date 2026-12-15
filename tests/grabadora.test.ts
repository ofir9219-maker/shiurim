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

test("video: pieces go to R2, audio is taken from the video, Drive gets the whole take in parts", async () => {
  const mem = new Map<string, Buffer>();
  const { setR2Mock } = await import("../lib/ingest/r2");
  setR2Mock({
    put: async () => {}, size: async () => null,
    deletePrefix: async (p) => { for (const k of [...mem.keys()]) if (k.startsWith(p)) mem.delete(k); },
    putBuf: async (k, b) => { mem.set(k, Buffer.from(b)); },
    getBuf: async (k) => mem.get(k)!,
    keys: async (p) => [...mem.entries()].filter(([k]) => k.startsWith(p)).map(([key, b]) => ({ key, size: b.length })).sort((a, b) => a.key.localeCompare(b.key)),
  });
  // 6 s fragmented MP4 with video + 440 Hz audio, like Safari's MediaRecorder output.
  const src = path.join(tmp, "v.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=6", "-f", "lavfi", "-i", "sine=f=440:d=6",
    "-c:v", "libx264", "-preset", "ultrafast", "-g", "15", "-c:a", "aac", "-shortest", "-movflags", "frag_keyframe+empty_moov+default_base_moof", src]);
  const all = fs.readFileSync(src);
  const store = await import("../lib/grabadora/store");
  const video = await import("../lib/grabadora/video");
  const { buildAudio } = await import("../lib/grabadora/process");
  const r0 = store.createRec("video/mp4", "clase en video", "g20261215video001", "720");
  assert.equal(r0.video?.quality, "720");
  const piece = 9000; let seq = 0;
  for (let o = 0; o < all.length; o += piece, seq++) {
    const b = all.subarray(o, o + piece);
    await video.putVideoChunk(r0.id, 1, seq, b); store.noteVideoChunk(r0.id, 1, seq, b.length);
  }
  await video.putVideoChunk(r0.id, 1, 0, all.subarray(0, piece)); store.noteVideoChunk(r0.id, 1, 0, piece); // retry of a piece: idempotent
  const r = store.getRec(r0.id)!;
  assert.equal(r.takes[0].bytes, all.length); assert.equal(r.takes[0].chunks, seq);
  assert.ok(!fs.existsSync(path.join(process.env.STORAGE_DIR!, "grabadora", r.id, "takes")), "no video on the volume");
  const out = await buildAudio(r, path.join(tmp, "work-video"));
  assert.ok(out.durationMs > 5500 && out.durationMs < 6600, `audio ${out.durationMs} ms`);
  const keys = await video.takeKeys(r.id, 1);
  assert.equal(Buffer.concat(keys.map((k) => mem.get(k.key)!)).equals(all), true);
});

test("video to Drive: resumable upload in 8 MiB parts with the right ranges", async () => {
  const video = await import("../lib/grabadora/video");
  const id = "g20261215video002"; const big = Buffer.alloc(20 * 1024 * 1024 + 12345, 7); const step = 3 * 1024 * 1024;
  for (let o = 0, s = 0; o < big.length; o += step, s++) await video.putVideoChunk(id, 1, s, big.subarray(o, o + step));
  const calls: { method: string; range?: string; len: number }[] = []; const got: Buffer[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const h = (init.headers ?? {}) as Record<string, string>;
    if (init.method === "POST") return new Response("{}", { status: 200, headers: { location: "https://upload.example/x" } });
    const b = Buffer.from(init.body as Uint8Array); got.push(b); calls.push({ method: "PUT", range: h["content-range"], len: b.length });
    const end = Number(h["content-range"].split("-")[1].split("/")[0]);
    return end + 1 === big.length ? new Response(JSON.stringify({ id: "drv1", name: "x.mp4" }), { status: 200 }) : new Response("", { status: 308 });
  }) as typeof fetch;
  try {
    const up = await video.takeToDrive(id, 1, "folder", "x.mp4", async () => "tok");
    assert.equal(up.id, "drv1");
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(calls.map((c) => c.range), [`bytes 0-8388607/${big.length}`, `bytes 8388608-16777215/${big.length}`, `bytes 16777216-${big.length - 1}/${big.length}`]);
  assert.equal(Buffer.concat(got).equals(big), true);
});
