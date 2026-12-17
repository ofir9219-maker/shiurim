import { NextResponse } from "next/server";
import { COOKIE, adminEnabled, checkPassword, isAdmin, isSecure, makeToken } from "@/lib/admin-auth";
import { addChunk, checkChunk, noteVideoChunk, createRec, deleteRec, discardTake, endTake, getRec, getTranscript, listRecs, patchRec, validId, type Rec } from "@/lib/grabadora/store";
import { isRunning, processRec } from "@/lib/grabadora/process";
import { r2DeletePrefix } from "@/lib/ingest/r2";
import { putVideoChunk, videoPrefix, videoUploading } from "@/lib/grabadora/video";
import { rateLimited, clientIp } from "@/lib/zone/http";
import { ownsDriveId, recFiles } from "@/lib/grabadora/files";
import { accessToken } from "@/lib/ingest/drive";
import { correoEnCurso, enviarCorreoClase, faltaParaCorreo } from "@/lib/correo/clase";
import { correoConfigurado } from "@/lib/correo/enviar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
type P = { params: Promise<{ action: string }> };
const j = (v: unknown, status = 200) => NextResponse.json(v, { status, headers: { "cache-control": "no-store" } });
const view = (r: Rec) => ({
  id: r.id, title: r.title, createdAt: r.createdAt, endedAt: r.endedAt, status: r.status, durationMs: r.durationMs, error: r.error,
  takes: r.takes.map((t) => ({ n: t.n, chunks: t.chunks, bytes: t.bytes, discarded: !!t.discarded, ended: !!t.endedAt, ref: t.ref })),
  audioUrl: r.audioUrl, folderName: r.folderName, driveName: r.driveName, nota: r.nota, busy: isRunning(r.id) || videoUploading(r.id), video: r.video ? { quality: r.video.quality, drive: r.video.drive, bytes: r.takes.reduce((a, t) => a + t.bytes, 0) } : undefined, hasTranscript: !!getTranscript(r.id), files: recFiles(r, !!getTranscript(r.id)),
  correo: r.correo ? { ...r.correo, estado: correoEnCurso(r.id) ? "enviando" : r.correo.estado === "enviando" ? "error" : r.correo.estado, ...(r.correo.estado === "enviando" && !correoEnCurso(r.id) ? { error: "se interrumpió; vuelve a intentarlo" } : {}) } : undefined,
  correoFalta: faltaParaCorreo(r) ?? undefined,
});
const LONG_DAYS = 180; // the iPad home-screen app keeps its own cookie: stay signed in

export async function POST(req: Request, { params }: P) {
  const { action } = await params;
  if (action === "login") {
    if (!adminEnabled()) return j({ error: "ADMIN_PASSWORD no configurada" }, 503);
    if (rateLimited(`gbad:${clientIp(req)}`, 10, 600_000)) return j({ error: "Demasiados intentos, espera unos minutos" }, 429);
    const { password } = (await req.json().catch(() => ({}))) as { password?: string };
    if (!password || !checkPassword(password)) return j({ error: "Contraseña incorrecta" }, 401);
    const res = j({ ok: true });
    res.cookies.set(COOKIE, makeToken(LONG_DAYS), { httpOnly: true, sameSite: "lax", secure: isSecure(req), path: "/", maxAge: LONG_DAYS * 86400 });
    return res;
  }
  if (!(await isAdmin())) return j({ error: "no autorizado" }, 401);
  const u = new URL(req.url);

  if (action === "chunk") {
    const id = u.searchParams.get("id"), take = Number(u.searchParams.get("take")), seq = Number(u.searchParams.get("seq"));
    if (!validId(id)) return j({ error: "id inválido" }, 400);
    const buf = Buffer.from(await req.arrayBuffer());
    const rt = Number(u.searchParams.get("rt")), ro = Number(u.searchParams.get("ro"));
    const ref = Number.isInteger(rt) && rt >= 1 && Number.isFinite(ro) && ro >= 0 ? { take: rt, offsetMs: Math.round(ro) } : undefined;
    try {
      // The iPad names the recording itself, so it can record with no internet; the first chunk to arrive creates it.
      const rec = getRec(id) ?? createRec(u.searchParams.get("mime") || "audio/mp4", undefined, id, u.searchParams.get("q") ?? undefined);
      if (rec.video) { // video pieces go straight to R2: the volume is too small for video
        checkChunk(rec, take, seq, buf.length);
        await putVideoChunk(id, take, seq, buf);
        const r = noteVideoChunk(id, take, seq, buf.length, ref); return j({ ok: true, bytes: r.takes.find((t) => t.n === take)?.bytes ?? 0 });
      }
      const r = addChunk(id, take, seq, buf, ref); return j({ ok: true, bytes: r.takes.find((t) => t.n === take)?.bytes ?? 0 }); }
    catch (e) { return j({ error: (e as Error).message }, 409); }
  }

  const body = (await req.json().catch(() => ({}))) as { id?: string; mime?: string; title?: string; take?: number; quality?: string };
  switch (action) {
    case "start": {
      const mime = typeof body.mime === "string" && body.mime ? body.mime : "audio/mp4";
      try { return j({ rec: view(createRec(mime, body.title, validId(body.id) ? body.id : undefined, body.quality)) }); }
      catch (e) { return j({ error: (e as Error).message }, 400); }
    }
    case "end-take": case "discard-take": {
      if (!validId(body.id) || typeof body.take !== "number") return j({ error: "datos inválidos" }, 400);
      const r = action === "end-take" ? endTake(body.id, body.take) : discardTake(body.id, body.take);
      return r ? j({ rec: view(r) }) : j({ error: "no encontrada" }, 404);
    }
    case "title": {
      if (!validId(body.id)) return j({ error: "id inválido" }, 400);
      const r = patchRec(body.id, { title: (body.title ?? "").trim().slice(0, 200) || undefined });
      return r ? j({ rec: view(r) }) : j({ error: "no encontrada" }, 404);
    }
    case "finish": case "retry": {
      if (!validId(body.id)) return j({ error: "id inválido" }, 400);
      const r = getRec(body.id); if (!r) return j({ error: "no encontrada" }, 404);
      if (action === "finish" && r.status !== "grabando") return j({ rec: view(r) });
      if (action === "retry" && !["error", "subiendo", "transcribiendo"].includes(r.status)) return j({ error: "no hay nada que reintentar" }, 409);
      const live = r.takes.filter((t) => !t.discarded && t.chunks > 0);
      if (!live.length && !r.r2Key) return j({ error: "la grabación no tiene audio" }, 409);
      const p = patchRec(r.id, { endedAt: r.endedAt ?? new Date().toISOString(), status: "subiendo", takes: r.takes.map((t) => ({ ...t, endedAt: t.endedAt ?? new Date().toISOString() })) })!;
      void processRec(r.id);
      return j({ rec: view(p) });
    }
    case "correo": {
      // The site sends the class email to the series' list from /admin/correos; the iPad only says which class.
      if (!validId(body.id)) return j({ error: "id inválido" }, 400);
      const r = getRec(body.id); if (!r) return j({ error: "no encontrada" }, 404);
      if (!correoConfigurado()) return j({ error: "El correo del sitio todavía no está configurado en Railway." }, 503);
      const falta = faltaParaCorreo(r); if (falta) return j({ error: `Todavía no: ${falta}.` }, 409);
      if (correoEnCurso(r.id)) return j({ error: "Ya se está mandando." }, 409);
      const reenviar = (body as { reenviar?: boolean }).reenviar === true;
      if (r.correo?.enviadoAt && !reenviar) return j({ error: "El correo de esta clase ya salió." }, 409);
      void enviarCorreoClase(r.id, { reenviar }).catch((e) => console.error("correo:", e));
      return j({ rec: view({ ...r, correo: { estado: "enviando", at: new Date().toISOString(), enviadoAt: r.correo?.enviadoAt } }) });
    }
    case "delete": {
      if (!validId(body.id)) return j({ error: "id inválido" }, 400);
      const r = getRec(body.id); if (!r) return j({ ok: true });
      if (isRunning(r.id) || videoUploading(r.id) || r.status === "subiendo" || r.status === "transcribiendo") return j({ error: "Se está procesando; bórrala cuando termine." }, 409);
      // A processed recording's audio may already be used by the published class: keep it; only the inbox entry goes.
      if (r.r2Key && r.status !== "procesada") await r2DeletePrefix(r.r2Key).catch(() => {});
      if (r.video?.inR2) await r2DeletePrefix(videoPrefix(r.id)).catch(() => {});
      deleteRec(r.id); return j({ ok: true });
    }
    default: return j({ error: "acción desconocida" }, 404);
  }
}

export async function GET(req: Request, { params }: P) {
  const { action } = await params;
  if (!(await isAdmin())) return j({ error: "no autorizado" }, 401);
  if (action === "list") return j({ recs: listRecs().slice(0, 100).map(view) });
  if (action === "get") {
    const id = new URL(req.url).searchParams.get("id"); const r = id ? getRec(id) : null;
    return r ? j({ rec: view(r), transcript: getTranscript(r.id) }) : j({ error: "no encontrada" }, 404);
  }
  if (action === "archivo") return archivo(req);
  return j({ error: "acción desconocida" }, 404);
}

const disp = (dl: boolean, name: string) => `${dl ? "attachment" : "inline"}; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
/** A file of a recording, to view (inline) or download (dl=1). Video keeps byte ranges so it can be scrubbed. */
async function archivo(req: Request) {
  const u = new URL(req.url); const id = u.searchParams.get("id"), k = u.searchParams.get("k") ?? "", dl = u.searchParams.get("dl") === "1";
  const r = id ? getRec(id) : null; if (!r) return j({ error: "no encontrada" }, 404);
  if (k === "t") {
    const t = getTranscript(r.id); if (!t) return j({ error: "sin transcripción" }, 404);
    const name = `${(r.title || r.id).replace(/[\\/:*?"<>|]/g, " ").trim()}.txt`;
    return new Response(t.text, { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": disp(dl, name), "cache-control": "no-store" } });
  }
  if (!/^[\w-]{10,100}$/.test(k) || !ownsDriveId(r, k)) return j({ error: "archivo no encontrado" }, 404);
  const tok = await accessToken();
  const meta = await fetch(`https://www.googleapis.com/drive/v3/files/${k}?supportsAllDrives=true&fields=name,mimeType,size`, { headers: { authorization: `Bearer ${tok}` } });
  if (!meta.ok) return j({ error: "no está en Drive" }, 404);
  const m = (await meta.json()) as { name: string; mimeType: string };
  const gdoc = m.mimeType.startsWith("application/vnd.google-apps.");
  const src = gdoc
    ? `https://www.googleapis.com/drive/v3/files/${k}/export?mimeType=application/pdf`
    : `https://www.googleapis.com/drive/v3/files/${k}?alt=media&supportsAllDrives=true`;
  const range = req.headers.get("range");
  const f = await fetch(src, { headers: { authorization: `Bearer ${tok}`, ...(range && !gdoc ? { range } : {}) } });
  if (!f.ok && f.status !== 206) return j({ error: "no se pudo leer de Drive" }, 502);
  const name = gdoc ? `${m.name}.pdf` : m.name;
  let type = gdoc ? "application/pdf" : m.mimeType || "application/octet-stream";
  if (/\.(md|txt)$/i.test(name)) type = "text/plain; charset=utf-8";
  const h: Record<string, string> = { "content-type": type, "content-disposition": disp(dl, name), "cache-control": "private, max-age=300", "accept-ranges": gdoc ? "none" : "bytes" };
  for (const x of ["content-length", "content-range"]) { const v = f.headers.get(x); if (v) h[x] = v; }
  return new Response(f.body, { status: f.status, headers: h });
}
