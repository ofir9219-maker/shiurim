// Grabadora: recordings made in the browser (/grabadora). Chunks arrive every few seconds, grouped in "takes"
// (a take = one continuous MediaRecorder run; pause ends a take, "reemplazar" discards the last one).
// Everything lives in $STORAGE_DIR/grabadora/<id>/: meta.json, takes/<n>/<seq>.part, transcript.json.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { STORAGE_DIR, readJson, writeJson } from "../storage";
import type { TakeRef } from "./timeline";

export type RecStatus = "grabando" | "subiendo" | "transcribiendo" | "lista" | "error" | "procesada";
export type Take = { n: number; startedAt: string; endedAt?: string; chunks: number; bytes: number; discarded?: boolean; ref?: TakeRef; sizes?: Record<string, number> };
/** A video recording: its pieces go straight to R2 (the volume is small) and the video is kept only in Drive, never published. */
export type RecFileKind = "pdf" | "mareh" | "transcripcion" | "maamar" | "otro";
export type RecFile = { kind: RecFileKind; name: string; driveId: string; mime?: string };
export type VideoInfo = { quality: string; drive?: "subiendo" | "lista" | "error"; driveIds?: string[]; driveNames?: string[]; driveFolderId?: string; driveError?: string; inR2?: boolean };
/** The class email that the site sends to the series' list (lib/correo/clase.ts). */
export type CorreoInfo = {
  estado: "enviando" | "enviado" | "error"; at: string; enviadoAt?: string; para?: string[]; lista?: string;
  adjuntos?: string[]; audio?: "adjunto" | "enlace"; noCompartido?: string[]; error?: string; veces?: number;
};
export type Rec = {
  id: string; title?: string; createdAt: string; endedAt?: string; mime: string; ext: string;
  status: RecStatus; takes: Take[]; durationMs?: number; r2Key?: string; audioUrl?: string; sizeBytes?: number;
  error?: string; attempts: number; updatedAt: string;
  // Set by Claude Duet through the connector:
  video?: VideoInfo;
  folderId?: string; folderName?: string; driveFileId?: string; driveName?: string; nota?: string; procesadaAt?: string;
  correo?: CorreoInfo;
  correoOfir?: CorreoInfo; // último envío solo a Ofir (revisión o reenvío), aparte del correo a la lista
  resumen?: string; // mini resumen de los puntos de la clase, para el correo (lo pone Claude Duet al marcarla procesada)
  files?: RecFile[]; // PDF, mareh mekomot, transcripción… that Claude Duet made from it, to view and download on the iPad
};
export type TSeg = { startMs: number; endMs: number; text: string };
export type Transcript = { model: string; language: string; text: string; segments: TSeg[]; createdAt: string };

export const GRAB_DIR = () => path.join(STORAGE_DIR, "grabadora");
const ID_RE = /^g[0-9a-z]{6,40}$/;
export const validId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const dir = (id: string) => path.join(GRAB_DIR(), id);
const metaFile = (id: string) => path.join(dir(id), "meta.json");
export const takeDir = (id: string, n: number) => path.join(dir(id), "takes", String(n));
export const transcriptFile = (id: string) => path.join(dir(id), "transcript.json");

export function newId(now = new Date()): string {
  const d = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `g${d}${crypto.randomBytes(4).toString("hex")}`;
}
export function getRec(id: string): Rec | null { return validId(id) ? readJson<Rec | null>(metaFile(id), null) : null; }
export function saveRec(r: Rec): Rec { r.updatedAt = new Date().toISOString(); writeJson(metaFile(r.id), r); return r; }
export function patchRec(id: string, p: Partial<Rec>): Rec | null { const r = getRec(id); return r ? saveRec({ ...r, ...p }) : null; }

export function listRecs(): Rec[] {
  let names: string[] = [];
  try { names = fs.readdirSync(GRAB_DIR()); } catch { return []; }
  return names.filter((n) => ID_RE.test(n)).map((n) => getRec(n)).filter((r): r is Rec => !!r)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createRec(mime: string, title?: string, id?: string, quality?: string): Rec {
  if (id !== undefined) { if (!validId(id)) throw new Error("id inválido"); const old = getRec(id); if (old) return old; }
  const ext = /mp4|m4a|aac/i.test(mime) ? ".m4a" : /ogg/i.test(mime) ? ".ogg" : ".webm";
  const now = new Date().toISOString();
  const r: Rec = { id: id ?? newId(), title: title?.trim().slice(0, 200) || undefined, createdAt: now, mime: mime.slice(0, 80), ext, status: "grabando", takes: [], attempts: 0, updatedAt: now };
  if (/^video\//i.test(mime)) r.video = { quality: /^(480|720|1080)$/.test(quality ?? "") ? quality! : "720", inR2: true };
  return saveRec(r);
}

const MAX_CHUNK = 12 * 1024 * 1024;
/** Store chunk <seq> of take <n>. Idempotent: re-sending the same seq overwrites it (client retries after a lost response). */
export function addChunk(id: string, n: number, seq: number, buf: Buffer, ref?: TakeRef): Rec {
  const r = getRec(id); if (!r) throw new Error("grabación no encontrada");
  if (r.status !== "grabando") throw new Error("la grabación ya terminó");
  if (!Number.isInteger(n) || n < 1 || n > 500 || !Number.isInteger(seq) || seq < 0 || seq > 100000) throw new Error("tramo inválido");
  if (!buf.length || buf.length > MAX_CHUNK) throw new Error("pedazo vacío o demasiado grande");
  let t = r.takes.find((x) => x.n === n);
  if (!t) { t = { n, startedAt: new Date().toISOString(), chunks: 0, bytes: 0, ...(ref ? { ref } : {}) }; r.takes.push(t); r.takes.sort((a, b) => a.n - b.n); }
  if (t.discarded) throw new Error("ese tramo fue reemplazado");
  const f = path.join(takeDir(id, n), `${String(seq).padStart(6, "0")}.part`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const existed = fs.existsSync(f) ? fs.statSync(f).size : -1;
  fs.writeFileSync(f, buf);
  if (existed < 0) t.chunks += 1;
  t.bytes += buf.length - Math.max(existed, 0);
  return saveRec(r);
}
/** Video: the piece is already in R2; record it in the take (idempotent per seq). */
export function noteVideoChunk(id: string, n: number, seq: number, size: number, ref?: TakeRef): Rec {
  const r = getRec(id); if (!r) throw new Error("grabación no encontrada");
  let t = r.takes.find((x) => x.n === n);
  if (!t) { t = { n, startedAt: new Date().toISOString(), chunks: 0, bytes: 0, sizes: {}, ...(ref ? { ref } : {}) }; r.takes.push(t); r.takes.sort((a, b) => a.n - b.n); }
  t.sizes ??= {};
  const old = t.sizes[String(seq)];
  if (old === undefined) t.chunks += 1;
  t.bytes += size - (old ?? 0); t.sizes[String(seq)] = size;
  return saveRec(r);
}
export function checkChunk(r: Rec, n: number, seq: number, len: number) {
  if (r.status !== "grabando") throw new Error("la grabación ya terminó");
  if (!Number.isInteger(n) || n < 1 || n > 500 || !Number.isInteger(seq) || seq < 0 || seq > 100000) throw new Error("tramo inválido");
  if (!len || len > MAX_CHUNK) throw new Error("pedazo vacío o demasiado grande");
  if (r.takes.find((x) => x.n === n)?.discarded) throw new Error("ese tramo fue reemplazado");
}

export function endTake(id: string, n: number): Rec | null {
  const r = getRec(id); if (!r) return null;
  const t = r.takes.find((x) => x.n === n); if (t && !t.endedAt) t.endedAt = new Date().toISOString();
  return saveRec(r);
}
/** "Reemplazar": the take is kept on disk but left out of the final audio. */
export function discardTake(id: string, n: number): Rec | null {
  const r = getRec(id); if (!r) return null;
  const t = r.takes.find((x) => x.n === n); if (t) { t.discarded = true; t.endedAt ??= new Date().toISOString(); }
  return saveRec(r);
}
export const liveTakes = (r: Rec) => r.takes.filter((t) => !t.discarded && t.chunks > 0).sort((a, b) => a.n - b.n);

/** Concatenate the chunk files of one take into one file (MediaRecorder timeslice chunks are byte-continuous). */
export function joinTake(id: string, n: number, dest: string): number {
  const d = takeDir(id, n);
  const parts = fs.readdirSync(d).filter((f) => f.endsWith(".part")).sort();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const fd = fs.openSync(dest, "w"); let total = 0;
  try { for (const p of parts) { const b = fs.readFileSync(path.join(d, p)); fs.writeSync(fd, b); total += b.length; } } finally { fs.closeSync(fd); }
  return total;
}
export function removeTakes(id: string) { fs.rmSync(path.join(dir(id), "takes"), { recursive: true, force: true }); }
export function deleteRec(id: string) { if (validId(id)) fs.rmSync(dir(id), { recursive: true, force: true }); }

export const getTranscript = (id: string): Transcript | null => readJson<Transcript | null>(transcriptFile(id), null);
export const saveTranscript = (id: string, t: Transcript) => writeJson(transcriptFile(id), t);

/** AssemblyAI words -> readable segments: break at sentence ends after ~8 s, at pauses > 1.2 s, or at 30 s. */
export function wordsToSegments(words: { text: string; start: number; end: number }[]): TSeg[] {
  const out: TSeg[] = []; let cur: { s: number; e: number; w: string[] } | null = null; let lastEnd = 0;
  for (const w of words) {
    const s = Math.round(w.start * 1000), e = Math.round(Math.max(w.end, w.start) * 1000);
    if (cur && (s - lastEnd > 1200 || s - cur.s > 30000)) { out.push({ startMs: cur.s, endMs: cur.e, text: cur.w.join(" ") }); cur = null; }
    if (!cur) cur = { s, e, w: [] };
    cur.w.push(w.text); cur.e = e; lastEnd = e;
    if (/[.?!…]$/.test(w.text) && cur.e - cur.s > 8000) { out.push({ startMs: cur.s, endMs: cur.e, text: cur.w.join(" ") }); cur = null; }
  }
  if (cur) out.push({ startMs: cur.s, endMs: cur.e, text: cur.w.join(" ") });
  return out;
}
export const fmtMs = (ms: number) => { const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h ? h + ":" : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(x).padStart(2, "0")}`; };
