// El correo de una clase de la grabadora: lo arma y lo manda el sitio, a la lista de su serie (/admin/correos).
// Lleva el maamar y el מראה מקומות en PDF (adjuntos y por enlace) y el audio en una copia liviana solo para el correo
// (o solo por enlace si no cabe). Nunca la transcripción. Los archivos se comparten en Drive como lector con cada
// destinatario, sin aviso de Drive. El audio original en Drive y en el sitio no se toca.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WORK_DIR } from "../storage";
import { getRec, patchRec, type CorreoInfo, type Rec, type RecFile } from "../grabadora/store";
import { accessToken, loadToken } from "../ingest/drive";
import { ffmpegBin, durationMs } from "../ingest/ffmpeg";
import { listCollections } from "../center/collections";
import { getListas, serieDe, destinatarios } from "./listas";
import { mandar, correoConfigurado, LIMITE_ADJUNTOS, type Adjunto } from "./enviar";

const DRIVE = "https://www.googleapis.com/drive/v3";
export const enlace = (id: string) => `https://drive.google.com/file/d/${id}/view?usp=drivesdk`;
const ETIQUETA: Record<string, string> = { pdf: "Maamar", maamar: "Maamar", mareh: "מראה מקומות" };
/** Solo estos van en el correo; la transcripción nunca. */
export const archivosDelCorreo = (r: Rec): RecFile[] => (r.files ?? []).filter((f) => f.kind === "pdf" || f.kind === "maamar" || f.kind === "mareh")
  .sort((a, b) => (a.kind === "mareh" ? 1 : 0) - (b.kind === "mareh" ? 1 : 0));

/** Qué le falta a una grabación para poder mandar su correo (null = está lista). */
export function faltaParaCorreo(r: Rec): string | null {
  if (!r.driveFileId) return "el audio todavía no está en Drive";
  if (!archivosDelCorreo(r).some((f) => f.kind !== "mareh")) return "todavía no tiene el PDF de la clase";
  return null;
}

/** "97. ברכות יג ע׳׳ב - temas" -> número y temas. */
export function partesDelNombre(nombre: string): { n?: string; temas?: string } {
  const m = nombre.match(/^\s*(\d+)\.\s*.+?\s+-\s+(.+?)\s*$/);
  return m ? { n: m[1], temas: m[2] } : {};
}
const sinExt = (n: string) => n.replace(/\.(m4a|mp3|mp4|pdf|webm|ogg)$/i, "").trim();

/** Tasa de bits (kbps) para que el audio quepa junto a los PDF; null = no cabe, va por enlace. */
export function kbpsPara(durMs: number, presupuesto: number): number | null {
  if (!durMs || presupuesto <= 0) return null;
  const k = (presupuesto * 8 * 0.95) / (durMs / 1000) / 1000;
  for (const s of [48, 40, 32, 24, 16]) if (s <= k) return s;
  return null;
}

export function cuerpo(o: { nombre: string; serie?: string; firma: string; enlaces: { etiqueta: string; url: string }[]; adjuntos: string[]; audio: "adjunto" | "enlace" }): string {
  const { n, temas } = partesDelNombre(o.nombre);
  const intro = n && temas ? `Les mando la clase ${n}${o.serie ? ` de ${o.serie}` : ""}: ${temas}.` : `Les mando la clase ${o.nombre}.`;
  const lista = (xs: string[]) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`;
  const docs = o.adjuntos.map((a) => `el ${a}`);
  let nota = "";
  if (o.audio === "adjunto") nota = `Van adjuntos ${lista([...docs, "el audio (una copia más liviana para el correo)"])}.`;
  else nota = `${docs.length ? `Van adjuntos ${lista(docs)} en PDF. ` : ""}El audio va solo por enlace porque es muy pesado para el correo.`;
  return [`Hola,`, ``, intro, ``, ...o.enlaces.map((e) => `${e.etiqueta}: ${e.url}`), ``, nota, ``, o.firma].join("\n");
}

export type Deps = {
  token: () => Promise<string>;
  parents: (id: string) => Promise<string[]>;
  bajar: (id: string) => Promise<Buffer>;
  compartir: (id: string, email: string) => Promise<void>;
  achicar: (r: Rec, kbps: number) => Promise<Buffer | null>;
  mandar: typeof mandar;
  dueño: () => string | undefined;
};

async function gfetch(url: string, init: RequestInit = {}) {
  return fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${await accessToken()}` } });
}
const realDeps: Deps = {
  token: accessToken,
  async parents(id) {
    const r = await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}?fields=parents&supportsAllDrives=true`);
    return r.ok ? ((await r.json()) as { parents?: string[] }).parents ?? [] : [];
  },
  async bajar(id) {
    const r = await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`);
    if (!r.ok) throw new Error(`no se pudo bajar de Drive (${r.status})`);
    return Buffer.from(await r.arrayBuffer());
  },
  async compartir(id, email) {
    const r = await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "reader", type: "user", emailAddress: email }),
    });
    if (!r.ok) throw new Error(`Drive (${r.status}): ${(await r.text()).slice(0, 160)}`);
  },
  async achicar(r, kbps) {
    const dir = path.join(WORK_DIR, "correo", r.id); fs.mkdirSync(dir, { recursive: true });
    const src = path.join(dir, "original"), out = path.join(dir, "correo.mp3");
    try {
      let buf: Buffer;
      if (r.audioUrl) { const x = await fetch(r.audioUrl); if (!x.ok) throw new Error(`audio ${x.status}`); buf = Buffer.from(await x.arrayBuffer()); }
      else buf = await realDeps.bajar(r.driveFileId!);
      fs.writeFileSync(src, buf);
      const bin = await ffmpegBin();
      const code = await new Promise<number>((res, rej) => {
        const p = spawn(bin, ["-v", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", kbps <= 24 ? "16000" : "22050", "-b:a", `${kbps}k`, out], { stdio: "ignore" });
        p.on("error", rej); p.on("close", (c) => res(c ?? 1));
      });
      if (code !== 0) return null;
      const [a, b] = [await durationMs(src), await durationMs(out)];
      if (Math.abs(a - b) > Math.max(3000, a * 0.02)) return null; // la copia salió cortada
      return fs.readFileSync(out);
    } catch (e) { console.error("correo: no se pudo achicar el audio:", (e as Error).message); return null; }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  },
  mandar: (m) => mandar(m),
  dueño: () => loadToken()?.email?.toLowerCase(),
};

const enCurso = new Set<string>();
export const correoEnCurso = (id: string) => enCurso.has(id);

/** Prepara qué se mandaría (sin mandar nada): para el admin y para avisar antes. */
export async function planDelCorreo(r: Rec, d: Pick<Deps, "parents"> = realDeps) {
  const cols = listCollections();
  const cadena: string[] = [];
  let cur = r.folderId;
  for (let i = 0; cur && i < 5; i++) { cadena.push(cur); if (cols.some((c) => c.folderId === cur)) break; cur = (await d.parents(cur).catch(() => []))[0]; }
  const serie = serieDe(cadena, cols);
  const l = getListas();
  return { serie, l, ...destinatarios(serie, l) };
}

/** Manda el correo de una grabación. Una sola vez, salvo reenviar=true. Devuelve el estado guardado. */
export async function enviarCorreoClase(id: string, opt: { reenviar?: boolean; deps?: Partial<Deps> } = {}): Promise<CorreoInfo> {
  const d: Deps = { ...realDeps, ...opt.deps };
  const r0 = getRec(id); if (!r0) throw new Error("grabación no encontrada");
  if (enCurso.has(id)) throw new Error("ya se está mandando");
  const prev = r0.correo;
  if (prev?.enviadoAt && !opt.reenviar) throw new Error("el correo de esta clase ya salió; usa Reenviar");
  const falta = faltaParaCorreo(r0); if (falta) throw new Error(`No se puede mandar: ${falta}.`);
  if (!correoConfigurado()) throw new Error("El correo del sitio no está configurado (faltan CORREO_WEBHOOK y CORREO_SECRETO en Railway).");
  enCurso.add(id);
  const guardar = (c: CorreoInfo) => {
    const full: CorreoInfo = { ...c, enviadoAt: c.estado === "enviado" ? c.at : prev?.enviadoAt, veces: (prev?.veces ?? 0) + (c.estado === "enviado" ? 1 : 0) };
    patchRec(id, { correo: full }); return full;
  };
  guardar({ estado: "enviando", at: new Date().toISOString() });
  try {
    const r = r0;
    const plan = await planDelCorreo(r, d);
    if (!plan.l.confirmadas) throw new Error("Las listas de correo todavía no están confirmadas: revísalas y guárdalas en Admin > Correos.");
    if (!plan.para.length) throw new Error(`La lista «${plan.lista}» está vacía.`);
    const nombre = sinExt(r.driveName || r.title || r.id);
    const docs = archivosDelCorreo(r);

    // Compartir en Drive como lector (sin aviso) con cada destinatario que no es el dueño.
    const dueño = d.dueño();
    const noCompartido: string[] = [];
    const ids = [r.driveFileId!, ...docs.map((f) => f.driveId)];
    for (const email of plan.para.filter((e) => e !== dueño)) for (const fid of ids) {
      try { await d.compartir(fid, email); } catch (e) { console.error(`correo: no se pudo compartir con ${email}:`, (e as Error).message); if (!noCompartido.includes(email)) noCompartido.push(email); }
    }

    const adjuntos: Adjunto[] = []; const etiquetas: string[] = [];
    for (const f of docs) {
      const datos = await d.bajar(f.driveId);
      const n = f.name.toLowerCase().endsWith(".pdf") ? f.name : `${f.name}.pdf`;
      adjuntos.push({ nombre: n, tipo: f.mime && f.mime !== "application/octet-stream" ? f.mime : "application/pdf", datos });
      etiquetas.push(ETIQUETA[f.kind] ?? "PDF");
    }
    const usado = adjuntos.reduce((a, x) => a + x.datos.length, 0);
    if (usado > LIMITE_ADJUNTOS) throw new Error("los PDF pesan demasiado para Gmail");
    let audio: "adjunto" | "enlace" = "enlace";
    const k = kbpsPara(r.durationMs ?? 0, LIMITE_ADJUNTOS - usado);
    if (k) {
      const mp3 = await d.achicar(r, k);
      if (mp3 && mp3.length + usado <= LIMITE_ADJUNTOS) { adjuntos.push({ nombre: `${nombre}.mp3`, tipo: "audio/mpeg", datos: mp3 }); audio = "adjunto"; }
    }
    const enlaces = [{ etiqueta: "Audio", url: enlace(r.driveFileId!) }, ...docs.map((f) => ({ etiqueta: ETIQUETA[f.kind] ?? "PDF", url: enlace(f.driveId) }))];
    const texto = cuerpo({ nombre, serie: plan.serie?.name, firma: plan.l.firma, enlaces, adjuntos: etiquetas, audio });
    await d.mandar({ para: plan.para, asunto: nombre, texto, adjuntos });
    console.log(`correo: clase «${nombre}» mandada a ${plan.para.length} (${plan.lista}), audio ${audio}`);
    return guardar({ estado: "enviado", at: new Date().toISOString(), para: plan.para, lista: plan.lista, adjuntos: adjuntos.map((a) => a.nombre), audio, ...(noCompartido.length ? { noCompartido } : {}) });
  } catch (e) {
    console.error(`correo: falló la clase ${id}:`, (e as Error).message);
    return guardar({ estado: "error", at: new Date().toISOString(), error: (e as Error).message.slice(0, 400), ...(prev?.para ? { para: prev.para, lista: prev.lista } : {}) });
  } finally { enCurso.delete(id); }
}
