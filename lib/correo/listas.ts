// Listas de correo de las clases: a quién manda el sitio el correo de cada clase, por serie.
// Se editan en /admin/correos y se guardan en $STORAGE_DIR/correos.json (nunca en el repositorio).
// La primera vez se pueden sembrar con la variable CORREO_LISTAS (JSON), pero no se manda nada
// hasta que Ofir las revisa y las guarda en el admin (confirmadas=true).
import path from "node:path";
import { STORAGE_DIR, readJson, writeJson } from "../storage";
import { listCollections, type Collection } from "../center/collections";

export type Listas = {
  /** Cualquier clase cuya serie no tenga lista propia. */
  general: string[];
  /** folderId de la serie -> destinatarios. */
  series: Record<string, string[]>;
  /** Mandar solo cuando Claude marca la clase como procesada. */
  auto: boolean;
  /** Ofir las revisó y guardó en el admin. Sin esto el sitio no manda nada. */
  confirmadas: boolean;
  firma: string;
  updatedAt?: string;
};

const FILE = () => path.join(STORAGE_DIR, "correos.json");
const RE = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[a-z]{2,}$/i;
export const correoValido = (e: string) => RE.test(e.trim());

/** Texto libre (comas, espacios, renglones) -> direcciones válidas, en minúsculas, sin repetir. */
export function parseLista(v: unknown): { ok: string[]; malas: string[] } {
  const raw = Array.isArray(v) ? v.map(String) : String(v ?? "").split(/[\s,;]+/);
  const ok: string[] = [], malas: string[] = [];
  for (const x of raw.map((s) => s.trim()).filter(Boolean)) {
    const e = x.toLowerCase();
    if (!correoValido(e)) malas.push(x); else if (!ok.includes(e)) ok.push(e);
  }
  return { ok: ok.slice(0, 50), malas };
}

/** Siembra opcional desde CORREO_LISTAS: {"general":[...],"series":{"<nombre, slug o folderId>":[...]}}. */
function semilla(cols: Collection[]): Listas {
  const base: Listas = { general: [], series: {}, auto: true, confirmadas: false, firma: "Ofir" };
  const env = process.env.CORREO_LISTAS; if (!env) return base;
  try {
    const j = JSON.parse(env) as { general?: unknown; series?: Record<string, unknown> };
    base.general = parseLista(j.general).ok;
    for (const [k, v] of Object.entries(j.series ?? {})) {
      const c = cols.find((x) => x.folderId === k || x.slug === k || x.name === k);
      if (c) base.series[c.folderId] = parseLista(v).ok;
    }
  } catch (e) { console.error("CORREO_LISTAS inválida:", (e as Error).message); }
  return base;
}

export function getListas(): Listas {
  const f = readJson<Listas | null>(FILE(), null);
  if (f) return { ...f, firma: f.firma || "Ofir" };
  return semilla(listCollections());
}

export function saveListas(input: { general?: unknown; series?: Record<string, unknown>; auto?: unknown; firma?: unknown }): { listas: Listas; malas: string[] } {
  const cols = listCollections();
  const malas: string[] = [];
  const g = parseLista(input.general); malas.push(...g.malas);
  const series: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(input.series ?? {})) {
    if (!cols.some((c) => c.folderId === k)) continue;
    const p = parseLista(v); malas.push(...p.malas);
    if (p.ok.length) series[k] = p.ok;
  }
  const firma = typeof input.firma === "string" && input.firma.trim() ? input.firma.trim().slice(0, 80) : "Ofir";
  const listas: Listas = { general: g.ok, series, auto: input.auto !== false, confirmadas: true, firma, updatedAt: new Date().toISOString() };
  if (!malas.length) writeJson(FILE(), listas);
  return { listas, malas };
}

/** La serie de una carpeta: la propia carpeta o la serie más cercana hacia arriba (parents en orden). */
export function serieDe(folderIds: string[], cols = listCollections()): Collection | null {
  for (const id of folderIds) { const c = cols.find((x) => x.folderId === id); if (c) return c; }
  return null;
}

export function destinatarios(serie: Collection | null, l = getListas()): { para: string[]; lista: string } {
  const own = serie ? l.series[serie.folderId] : undefined;
  if (own?.length) return { para: own, lista: serie!.name };
  return { para: l.general, lista: "general" };
}
