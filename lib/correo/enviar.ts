// Envío de correo del sitio. Railway no deja salir SMTP en el plan Hobby, así que el sitio manda por HTTPS
// a un Apps Script de la cuenta de Gmail de Ofir (scripts/correo-apps-script.gs), igual que el portal del Kolel.
// Variable: CORREO_WEBHOOK (URL de la aplicación web, termina en /exec). La clave compartida la genera el sitio
// (se guarda en $STORAGE_DIR/correo-secreto.json, nadie la teclea) y el script la guarda la primera vez que la recibe.
// CORREO_SECRETO, si existe, manda sobre la generada.
import crypto from "node:crypto";
import path from "node:path";
import { STORAGE_DIR, readJson, writeJson } from "../storage";

export type Adjunto = { nombre: string; tipo: string; datos: Buffer };
export type Imagen = { cid: string; nombre: string; tipo: string; base64: string };
export type Mensaje = { para: string[]; asunto: string; texto: string; html?: string; adjuntos?: Adjunto[]; imagenes?: Imagen[]; prueba?: boolean };

export const correoConfigurado = () => !!process.env.CORREO_WEBHOOK;

const SECRETO_FILE = () => path.join(STORAGE_DIR, "correo-secreto.json");
export function secretoCorreo(): string {
  if (process.env.CORREO_SECRETO) return process.env.CORREO_SECRETO;
  const f = readJson<{ secreto?: string } | null>(SECRETO_FILE(), null);
  if (f?.secreto) return f.secreto;
  const secreto = crypto.randomBytes(32).toString("base64url");
  writeJson(SECRETO_FILE(), { secreto, creado: new Date().toISOString() });
  return secreto;
}

/** El script de Gmail rompe los caracteres de 4 bytes (emojis como 🎧): llegaban como "������". En el HTML van como
 *  entidad numérica (&#x1f3a7;), que el programa de correo dibuja bien. */
export const entidadesFueraDeBMP = (html: string) => html.replace(/[\u{10000}-\u{10FFFF}]/gu, (c) => `&#x${c.codePointAt(0)!.toString(16)};`);

/** Lo que Gmail acepta en un correo, contado sin la codificación base64. */
export const LIMITE_ADJUNTOS = 17 * 1024 * 1024;

export async function mandar(m: Mensaje, f: typeof fetch = fetch): Promise<{ ok: true; de?: string }> {
  const url = process.env.CORREO_WEBHOOK;
  if (!url) throw new Error("El correo del sitio no está configurado (falta CORREO_WEBHOOK en Railway).");
  const secreto = secretoCorreo();
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) throw new Error("CORREO_WEBHOOK no es una dirección de Apps Script.");
  const total = (m.adjuntos ?? []).reduce((a, x) => a + x.datos.length, 0);
  if (total > LIMITE_ADJUNTOS) throw new Error("los adjuntos pesan demasiado para Gmail");
  const body = JSON.stringify({
    secreto, para: m.para, asunto: m.asunto, texto: m.texto, html: m.html && entidadesFueraDeBMP(m.html), prueba: !!m.prueba,
    adjuntos: (m.adjuntos ?? []).map((a) => ({ nombre: a.nombre, tipo: a.tipo, base64: a.datos.toString("base64") })),
    imagenes: m.imagenes ?? [],
  });
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5 * 60_000);
  try {
    const r = await f(url, { method: "POST", redirect: "follow", headers: { "content-type": "text/plain;charset=utf-8" }, body, signal: ctl.signal });
    const txt = await r.text();
    let j: { ok?: boolean; error?: string; de?: string } = {};
    try { j = JSON.parse(txt); } catch { throw new Error(`el script de Gmail no respondió bien (${r.status}); revisa que esté implementado como aplicación web con acceso "Cualquier persona"`); }
    if (!j.ok) throw new Error(`Gmail no lo mandó: ${j.error ?? "error desconocido"}`);
    return { ok: true, de: j.de };
  } finally { clearTimeout(t); }
}
