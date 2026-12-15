// Grabadora video: pieces live in R2 under grabadora/video/<id>/<take>/<seq>.part while recording.
// For the class we only need the sound: ffmpeg reads the take from R2 piece by piece and keeps the audio track.
// The video itself goes to Drive (one file per take; pieces of one take are byte-continuous fragmented MP4),
// then its pieces are deleted from R2. It is never published on the site.
import { spawn } from "node:child_process";
import { ffmpegBin } from "../ingest/ffmpeg";
import { r2DeletePrefix, r2GetBuf, r2Keys, r2PutBuf } from "../ingest/r2";
import { accessToken } from "../ingest/drive";
import { fetchRetry, okJson } from "../ingest/http";
import { getRec, liveTakes, patchRec, type Rec } from "./store";

export const videoPrefix = (id: string) => `grabadora/video/${id}/`;
const takePrefix = (id: string, n: number) => `${videoPrefix(id)}${String(n).padStart(4, "0")}/`;
export const videoKey = (id: string, n: number, seq: number) => `${takePrefix(id, n)}${String(seq).padStart(6, "0")}.part`;
export const putVideoChunk = (id: string, n: number, seq: number, b: Buffer) => r2PutBuf(videoKey(id, n, seq), b, "video/mp4");
export const takeKeys = (id: string, n: number) => r2Keys(takePrefix(id, n));

/** Audio track of one video take -> dest (.m4a), streaming the pieces from R2 into ffmpeg. */
export async function extractTakeAudio(id: string, n: number, dest: string): Promise<void> {
  const keys = await takeKeys(id, n);
  if (!keys.length) throw new Error(`el tramo ${n} del video no está en el almacenamiento`);
  const bin = await ffmpegBin();
  await new Promise<void>((res, rej) => {
    const p = spawn(bin, ["-y", "-hide_banner", "-fflags", "+genpts+discardcorrupt", "-i", "pipe:0", "-vn", "-ac", "1", "-c:a", "aac", "-b:a", "128k", dest], { stdio: ["pipe", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    p.on("error", rej);
    p.on("close", (code) => code === 0 ? res() : rej(new Error(`ffmpeg no pudo sacar el audio del video: ${err.split("\n").filter(Boolean).slice(-2).join(" | ")}`)));
    p.stdin.on("error", () => { /* ffmpeg closed early; its exit code says why */ });
    (async () => {
      for (const k of keys) { const b = await r2GetBuf(k.key); if (!p.stdin.write(b)) await new Promise((r) => p.stdin.once("drain", r)); }
      p.stdin.end();
    })().catch((e) => { p.kill(); rej(e); });
  });
}

const PART = 32 * 256 * 1024; // 8 MiB, a multiple of 256 KiB as Drive's resumable upload requires

/** Upload one take to Drive as an .mp4, in 8 MiB parts read from R2. */
export async function takeToDrive(id: string, n: number, folderId: string, fileName: string, token: () => Promise<string> = accessToken): Promise<{ id: string; name: string }> {
  const keys = await takeKeys(id, n);
  const total = keys.reduce((a, k) => a + k.size, 0);
  if (!total) throw new Error(`el tramo ${n} del video está vacío`);
  const auth = { authorization: `Bearer ${await token()}` };
  const init = await fetchRetry("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(total) },
    body: JSON.stringify({ name: fileName, parents: [folderId], mimeType: "video/mp4" }),
  });
  if (!init.ok) throw new Error(`drive no aceptó la subida del video (${init.status}): ${(await init.text()).slice(0, 200)}`);
  const loc = init.headers.get("location"); if (!loc) throw new Error("drive no devolvió la dirección de subida");
  let buf = Buffer.alloc(0), sent = 0, i = 0;
  const send = async (b: Buffer, last: boolean) => {
    const range = `bytes ${sent}-${sent + b.length - 1}/${total}`;
    const r = await fetchRetry(loc, { method: "PUT", headers: { "content-length": String(b.length), "content-range": range }, body: new Uint8Array(b) });
    if (last) return okJson<{ id: string; name: string }>(r, "drive video");
    if (r.status !== 308) throw new Error(`drive cortó la subida del video (${r.status})`);
    sent += b.length; return null;
  };
  while (i < keys.length || buf.length) {
    while (buf.length < PART && i < keys.length) buf = Buffer.concat([buf, await r2GetBuf(keys[i++].key)]);
    if (i >= keys.length && buf.length <= PART) return (await send(buf, true))!;
    const part = buf.subarray(0, PART); buf = buf.subarray(PART);
    await send(part, false);
  }
  throw new Error("subida del video incompleta");
}

const uploading = new Set<string>();
/** In the background: every take of the video to <folderId>, then free R2. Status in rec.video.drive. */
export function videoToDrive(r: Rec, folderId: string, base: string, exact = false) {
  if (!r.video || uploading.has(r.id)) return;
  uploading.add(r.id);
  patchRec(r.id, { video: { ...r.video, drive: "subiendo", driveError: undefined } });
  void (async () => {
    try {
      const takes = liveTakes(r); const ids: string[] = [], names: string[] = [];
      for (const [k, t] of takes.entries()) {
        const tag = exact ? "" : " (video)";
        const name = takes.length === 1 ? `${base}${tag}.mp4` : `${base}${exact ? "" : " (video,"}${exact ? ` (parte ${k + 1})` : ` parte ${k + 1})`}.mp4`;
        const up = await takeToDrive(r.id, t.n, folderId, name); ids.push(up.id); names.push(up.name);
      }
      await r2DeletePrefix(videoPrefix(r.id)).catch(() => {});
      const cur = getRec(r.id); if (cur?.video) patchRec(r.id, { video: { ...cur.video, drive: "lista", driveIds: ids, driveNames: names, driveFolderId: folderId, inR2: false } });
    } catch (e) {
      const cur = getRec(r.id); if (cur?.video) patchRec(r.id, { video: { ...cur.video, drive: "error", driveError: (e as Error).message.slice(0, 300) } });
    } finally { uploading.delete(r.id); }
  })();
}
export const videoUploading = (id: string) => uploading.has(id);
