// El correo de una clase de la grabadora: lo arma y lo manda el sitio, a la lista de su serie (/admin/correos).
// Lleva el maamar y el מראה מקומות en PDF (adjuntos y por enlace) y el audio en una copia liviana solo para el correo
// (o solo por enlace si no cabe). Nunca la transcripción. Los archivos se comparten en Drive como lector con cada
// destinatario, sin aviso de Drive. El audio original en Drive y en el sitio no se toca.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WORK_DIR, STORAGE_DIR, readJson, writeJson } from "../storage";
import { getRec, patchRec, type CorreoInfo, type Rec, type RecFile } from "../grabadora/store";
import { accessToken, loadToken, FOLDER_ID } from "../ingest/drive";
import { ffmpegBin, durationMs } from "../ingest/ffmpeg";
import { listCollections } from "../center/collections";
import { getListas, serieDe, destinatarios } from "./listas";
import { mandar, correoConfigurado, LIMITE_ADJUNTOS, type Adjunto } from "./enviar";
import { htmlClase, puntosDe, ICONO_PDF } from "./plantilla";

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

/** La sidra que va en el encabezado del correo (pedido de Ofir): la serie del sitio más cercana a la clase; si esa es
 *  solo la carpeta general de shiurim (o no hay), el nombre de la carpeta de la clase. */
export function sidraDelCorreo(serie: { name: string; folderId: string } | null | undefined, carpeta: string | undefined, lista: string): string {
  const general = !serie || serie.folderId === FOLDER_ID() || serie.name.trim() === "שיעורים";
  if (!general) return serie!.name;
  return carpeta?.trim() || (lista !== "general" ? lista : serie?.name ?? "");
}

/** Argumentos de ffmpeg con el título (nombre de la clase) y el álbum (carpeta) del MP3 del correo, en ID3v2.3. */
export function etiquetasAudio(r: Pick<Rec, "driveName" | "title" | "id" | "folderName">): string[] {
  const limpio = (t: string) => t.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
  const a = ["-id3v2_version", "3", "-write_id3v1", "0", "-metadata", `title=${limpio(sinExt(r.driveName || r.title || r.id))}`];
  if (r.folderName?.trim()) a.push("-metadata", `album=${limpio(r.folderName)}`);
  return a;
}

/** Tasa de bits (kbps) para que el audio quepa junto a los PDF; null = no cabe, va por enlace. */
export function kbpsPara(durMs: number, presupuesto: number): number | null {
  if (!durMs || presupuesto <= 0) return null;
  const k = (presupuesto * 8 * 0.95) / (durMs / 1000) / 1000;
  for (const s of [48, 40, 32, 24, 16]) if (s <= k) return s;
  return null;
}

/** Cuerpo del correo (pedido de Ofir): el título, un mini resumen de los puntos de la clase y los enlaces. Sin saludo ni firma. */
export function cuerpo(o: { titulo: string; resumen?: string; enlaces: { etiqueta: string; url: string }[] }): string {
  const partes = [o.titulo];
  if (o.resumen?.trim()) partes.push(o.resumen.trim());
  partes.push(o.enlaces.map((e) => `${e.etiqueta}: ${e.url}`).join("\n"));
  return partes.join("\n\n");
}

export type Deps = {
  token: () => Promise<string>;
  parents: (id: string) => Promise<string[]>;
  /** Nombre actual de una carpeta en Drive (por si Ofir la renombró); null si no se pudo leer. */
  nombreCarpeta?: (id: string) => Promise<string | null>;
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
  async nombreCarpeta(id) {
    const r = await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}?fields=name&supportsAllDrives=true`);
    return r.ok ? ((await r.json()) as { name?: string }).name?.trim() || null : null;
  },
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
        // Etiquetas ID3v2.3 (texto en UTF-16, que leen bien iPhone, iPad y Windows): sin ellas algunos reproductores
        // muestran el nombre del audio como "????". Se quitan las etiquetas que traiga el original.
        const p = spawn(bin, ["-v", "error", "-y", "-i", src, "-vn", "-map_metadata", "-1", "-ac", "1", "-ar", kbps <= 24 ? "16000" : "22050", "-b:a", `${kbps}k`,
          ...etiquetasAudio(r), out], { stdio: "ignore" });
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
  for (let i = 0; cur && i < 6 && !cadena.includes(cur); i++) { cadena.push(cur); cur = (await d.parents(cur).catch(() => []))[0]; }
  const serie = serieDe(cadena, cols);
  const l = getListas();
  return { serie, l, ...destinatarios(cadena, l, cols) };
}

/** Manda el correo de una grabación. Una sola vez, salvo reenviar=true. Devuelve el estado guardado.
 *  soloOfir=true: lo manda solo a la cuenta dueña del script de Gmail (Ofir), sin listas ni compartir en Drive, y no
 *  cambia el estado del correo de la clase (queda en r.correoOfir). Sirve para revisar o reenviarle a él una clase. */
export async function enviarCorreoClase(id: string, opt: { reenviar?: boolean; soloOfir?: boolean; deps?: Partial<Deps> } = {}): Promise<CorreoInfo> {
  const d: Deps = { ...realDeps, ...opt.deps };
  const r0 = getRec(id); if (!r0) throw new Error("grabación no encontrada");
  if (enCurso.has(id)) throw new Error("ya se está mandando");
  const prev = r0.correo;
  const solo = !!opt.soloOfir;
  if (prev?.enviadoAt && !opt.reenviar && !solo) throw new Error("el correo de esta clase ya salió; usa Reenviar");
  const falta = faltaParaCorreo(r0); if (falta) throw new Error(`No se puede mandar: ${falta}.`);
  if (!correoConfigurado()) throw new Error("El correo del sitio no está configurado (falta CORREO_WEBHOOK en Railway).");
  enCurso.add(id);
  const guardar = (c: CorreoInfo) => {
    if (solo) { patchRec(id, { correoOfir: c }); return c; }
    const full: CorreoInfo = { ...c, enviadoAt: c.estado === "enviado" ? c.at : prev?.enviadoAt, veces: (prev?.veces ?? 0) + (c.estado === "enviado" ? 1 : 0) };
    patchRec(id, { correo: full }); return full;
  };
  guardar({ estado: "enviando", at: new Date().toISOString() });
  try {
    const r = r0;
    const plan0 = await planDelCorreo(r, d);
    const dueño = d.dueño();
    const plan = solo ? { ...plan0, para: [dueño || "ofir"], lista: "solo Ofir" } : plan0;
    if (!solo && !plan.l.confirmadas) throw new Error("Las listas de correo todavía no están confirmadas: revísalas y guárdalas en Admin > Correos.");
    if (!plan.para.length) throw new Error(`La lista «${plan.lista}» está vacía.`);
    const nombre = sinExt(r.driveName || r.title || r.id);
    const docs = archivosDelCorreo(r);

    // Compartir en Drive como lector (sin aviso) con cada destinatario que no es el dueño.
    const noCompartido: string[] = [];
    const ids = [r.driveFileId!, ...docs.map((f) => f.driveId)];
    for (const email of (solo ? [] : plan.para.filter((e) => e !== dueño))) for (const fid of ids) {
      try { await d.compartir(fid, email); } catch (e) { console.error(`correo: no se pudo compartir con ${email}:`, (e as Error).message); if (!noCompartido.includes(email)) noCompartido.push(email); }
    }

    const adjuntos: Adjunto[] = [];
    for (const f of docs) {
      const datos = await d.bajar(f.driveId);
      const n = f.name.toLowerCase().endsWith(".pdf") ? f.name : `${f.name}.pdf`;
      adjuntos.push({ nombre: n, tipo: f.mime && f.mime !== "application/octet-stream" ? f.mime : "application/pdf", datos });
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
    const texto = cuerpo({ titulo: nombre, resumen: r.resumen, enlaces });
    const carpeta = (r.folderId && d.nombreCarpeta ? await d.nombreCarpeta(r.folderId).catch(() => null) : null) ?? r.folderName;
    const serie = sidraDelCorreo(plan.serie, carpeta, plan.lista);
    const pdf = docs.find((f) => f.kind !== "mareh")!, mareh = docs.find((f) => f.kind === "mareh");
    const html = htmlClase({
      serie, subserie: carpeta && carpeta !== serie ? carpeta : undefined, titulo: nombre, puntos: puntosDe(r.resumen),
      urlPdf: enlace(pdf.driveId), urlAudio: enlace(r.driveFileId!), urlMareh: mareh ? enlace(mareh.driveId) : undefined,
    });
    // prueba=true: el script de Gmail lo manda solo a su propia cuenta, pase lo que pase con las listas.
    await d.mandar({ para: plan.para, asunto: nombre, texto, html, adjuntos, imagenes: [ICONO_PDF], ...(solo ? { prueba: true } : {}) });
    console.log(`correo: clase «${nombre}» mandada a ${plan.para.length} (${plan.lista}), audio ${audio}`);
    return guardar({ estado: "enviado", at: new Date().toISOString(), para: plan.para, lista: plan.lista, adjuntos: adjuntos.map((a) => a.nombre), audio, ...(noCompartido.length ? { noCompartido } : {}) });
  } catch (e) {
    console.error(`correo: falló la clase ${id}:`, (e as Error).message);
    return guardar({ estado: "error", at: new Date().toISOString(), error: (e as Error).message.slice(0, 400), ...(prev?.para ? { para: prev.para, lista: prev.lista } : {}) });
  } finally { enCurso.delete(id); }
}

/** Para CORREO_A_OFIR="<id> [vez]": manda el correo de la clase solo a Ofir una vez por valor (marca en STORAGE_DIR).
 *  Para volver a mandarla, cambia "vez" (p. ej. "g2026121865a45c0b 2"). */
export async function enviarCorreoAOfirUnaVez(valor: string, deps?: Partial<Deps>): Promise<CorreoInfo | null> {
  const clave = valor.trim().replace(/\s+/g, " ");
  const id = clave.split(" ")[0];
  if (!/^g\d{8}[0-9a-f]{8}$/.test(id)) { console.error(`correo a Ofir: id inválido «${id}»`); return null; }
  const marca = path.join(STORAGE_DIR, "correo-a-ofir.json");
  const hechos = readJson<string[]>(marca, []);
  if (hechos.includes(clave)) return null;
  writeJson(marca, [...hechos, clave].slice(-50)); // se marca antes de mandar: nunca dos veces aunque se reinicie a medias
  const c = await enviarCorreoClase(id, { soloOfir: true, deps });
  console.log(`correo a Ofir: clase ${id} ${c.estado}${c.error ? `: ${c.error}` : ""}${c.adjuntos ? ` (${c.adjuntos.join(", ")})` : ""}`);
  return c;
}
