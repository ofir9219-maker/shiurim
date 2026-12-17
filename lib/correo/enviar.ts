// Envío de correo del sitio. Railway no deja salir SMTP en el plan Hobby, así que el sitio manda por HTTPS
// a un Apps Script de la cuenta de Gmail de Ofir (scripts/correo-apps-script.gs), igual que el portal del Kolel.
// Variables: CORREO_WEBHOOK (URL de la aplicación web, termina en /exec) y CORREO_SECRETO (la propiedad SECRETO del script).
export type Adjunto = { nombre: string; tipo: string; datos: Buffer };
export type Mensaje = { para: string[]; asunto: string; texto: string; html?: string; adjuntos?: Adjunto[]; prueba?: boolean };

export const correoConfigurado = () => !!(process.env.CORREO_WEBHOOK && process.env.CORREO_SECRETO);

/** Lo que Gmail acepta en un correo, contado sin la codificación base64. */
export const LIMITE_ADJUNTOS = 17 * 1024 * 1024;

export async function mandar(m: Mensaje, f: typeof fetch = fetch): Promise<{ ok: true; de?: string }> {
  const url = process.env.CORREO_WEBHOOK, secreto = process.env.CORREO_SECRETO;
  if (!url || !secreto) throw new Error("El correo del sitio no está configurado (faltan CORREO_WEBHOOK y CORREO_SECRETO en Railway).");
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) throw new Error("CORREO_WEBHOOK no es una dirección de Apps Script.");
  const total = (m.adjuntos ?? []).reduce((a, x) => a + x.datos.length, 0);
  if (total > LIMITE_ADJUNTOS) throw new Error("los adjuntos pesan demasiado para Gmail");
  const body = JSON.stringify({
    secreto, para: m.para, asunto: m.asunto, texto: m.texto, html: m.html, prueba: !!m.prueba,
    adjuntos: (m.adjuntos ?? []).map((a) => ({ nombre: a.nombre, tipo: a.tipo, base64: a.datos.toString("base64") })),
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
