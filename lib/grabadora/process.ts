// Grabadora: after "Terminar" -> join takes, normalize to one .m4a with ffmpeg, upload to R2, transcribe with AssemblyAI.
// Runs in the background of the Node server; a recording stuck in "subiendo"/"transcribiendo" after a restart is resumed at startup.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { ffmpegBin, parseDuration } from "../ingest/ffmpeg";
import { r2Put, r2Ready, publicUrl } from "../ingest/r2";
import { assemblyTranscribe } from "../ingest/assembly";
import { DEFAULT_FAL_MODEL, DEFAULT_LANGUAGE } from "../center/fal-models";
import { compose, type Piece, type TLTake } from "./timeline";
import { extractTakeAudio } from "./video";
import { getRec, joinTake, listRecs, liveTakes, patchRec, removeTakes, saveTranscript, wordsToSegments, type Rec } from "./store";

const running = new Set<string>();
const work = (id: string) => path.join(process.env.WORK_DIR || path.join(os.tmpdir(), "shiurim-work"), "grabadora", id);

function ff(args: string[]): Promise<{ code: number; err: string }> {
  return ffmpegBin().then((b) => new Promise((res, rej) => {
    const p = spawn(b, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on("error", rej); p.on("close", (code) => res({ code: code ?? 1, err }));
  }));
}

/** Exact length of a take, by decoding it (fragmented MP4 from Safari often has no duration in its header). */
async function decodedMs(file: string): Promise<number> {
  const res = await ff(["-hide_banner", "-nostats", "-i", file, "-vn", "-f", "null", "-progress", "pipe:2", "-"]);
  const all = [...res.err.matchAll(/out_time_us=(\d+)/g)];
  if (all.length) return Math.round(Number(all[all.length - 1][1]) / 1000);
  const t = [...res.err.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
  return t ? Math.round((Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3])) * 1000) : 0;
}

/** Takes -> one mono AAC .m4a, laid out on the timeline (appended takes in order; "reemplazar" takes over the
 *  part they were recorded over). Re-encoded, so takes with different init segments join cleanly. */
/** Bring speech to a normal listening level (the iPad mic in a web page records quietly): mono, loudness -16 LUFS, peaks under -1.5 dB. */
const LEVEL = "aformat=channel_layouts=mono,loudnorm=I=-16:TP=-1.5:LRA=11";

export async function buildAudio(r: Rec, outDir: string): Promise<{ file: string; durationMs: number }> {
  const takes = liveTakes(r);
  if (!takes.length) throw new Error("la grabación no tiene audio");
  fs.mkdirSync(outDir, { recursive: true });
  const files = new Map<number, string>(); const tl: TLTake[] = [];
  for (const t of takes) {
    const f = path.join(outDir, `take-${t.n}${r.video ? ".m4a" : r.ext}`);
    if (r.video) await extractTakeAudio(r.id, t.n, f); else joinTake(r.id, t.n, f);
    files.set(t.n, f);
    tl.push({ n: t.n, durMs: await decodedMs(f), ref: t.ref ?? null });
  }
  const { pieces } = compose(tl);
  if (!pieces.length) throw new Error("la grabación no tiene audio");
  const out = path.join(outDir, `${r.id}.m4a`);
  const args = ["-y", "-hide_banner"];
  for (const p of pieces) args.push("-fflags", "+genpts+discardcorrupt", "-i", files.get(p.take)!);
  const whole = (p: Piece) => p.src0 === 0 && p.src1 === tl.find((t) => t.n === p.take)!.durMs;
  const filter = pieces.map((p, i) => whole(p) ? `[${i}:a]anull[p${i}]` : `[${i}:a]atrim=start=${(p.src0 / 1000).toFixed(3)}:end=${(p.src1 / 1000).toFixed(3)},asetpts=PTS-STARTPTS[p${i}]`).join(";")
    + ";" + pieces.map((_, i) => `[p${i}]`).join("") + `concat=n=${pieces.length}:v=0:a=1,${LEVEL}[a]`;
  args.push("-filter_complex", filter, "-map", "[a]", "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out);
  const res = await ff(args);
  if (res.code !== 0 || !fs.existsSync(out) || fs.statSync(out).size < 1000) throw new Error(`ffmpeg no pudo unir el audio: ${res.err.split("\n").filter(Boolean).slice(-3).join(" | ")}`);
  const probe = await ff(["-hide_banner", "-i", out]);
  return { file: out, durationMs: parseDuration(probe.err) ?? 0 };
}

export async function processRec(id: string): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  const wd = work(id);
  try {
    let r = getRec(id); if (!r) return;
    if (!r.r2Key) {
      r = patchRec(id, { status: "subiendo", error: undefined, attempts: r.attempts + 1 })!;
      const { file, durationMs } = await buildAudio(r, wd);
      if (!r2Ready()) throw new Error("R2 no está configurado");
      const key = `grabadora/${id}.m4a`;
      await r2Put(key, file, "audio/mp4");
      r = patchRec(id, { r2Key: key, audioUrl: publicUrl(key), durationMs, sizeBytes: fs.statSync(file).size })!;
      removeTakes(id); // the joined audio is safe in R2: free the volume
    }
    r = patchRec(id, { status: "transcribiendo", error: undefined })!;
    const res = await assemblyTranscribe(r.audioUrl!, id, { model: DEFAULT_FAL_MODEL, language: DEFAULT_LANGUAGE });
    const words = res.words.filter((w) => w.type === "word").map((w) => ({ text: w.text, start: w.start, end: w.end }));
    saveTranscript(id, { model: DEFAULT_FAL_MODEL, language: DEFAULT_LANGUAGE, text: res.text ?? "", segments: wordsToSegments(words), createdAt: new Date().toISOString() });
    patchRec(id, { status: "lista", error: undefined });
  } catch (e) {
    patchRec(id, { status: "error", error: (e as Error).message.slice(0, 500) });
  } finally {
    running.delete(id);
    fs.rmSync(wd, { recursive: true, force: true });
  }
}
export const isRunning = (id: string) => running.has(id);

/** At startup: resume recordings that were mid-process when the server restarted. */
export function resumeAll() {
  for (const r of listRecs()) if ((r.status === "subiendo" || r.status === "transcribiendo") && !running.has(r.id)) void processRec(r.id);
}
