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
  /** folderId (de una serie o de cualquier carpeta de Drive) -> destinatarios. Manda la carpeta más cercana. */
  series: Record<string, string[]>;
  /** Nombre a mostrar de las carpetas que no son series del sitio. */
  nombres?: Record<string, string>;
  /** Mandar solo cuando Claude marca la clase como procesada. */
  auto: boolean;
  /** Ofir las revisó y guardó en el admin. Sin esto el sitio no manda nada. */
  confirmadas: boolean;
  updatedAt?: string;
};

const FILE = () => path.join(STORAGE_DIR, "correos.json");
export const esIdDrive = (s: string) => /^[A-Za-z0-9_-]{10,80}$/.test(s);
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

/** Siembra opcional desde CORREO_LISTAS: {"general":[...],"series":{"<nombre, slug o folderId>":[...]},"nombres":{"<folderId>":"nombre"}}. */
function semilla(cols: Collection[]): Listas {
  const base: Listas = { general: [], series: {}, nombres: {}, auto: true, confirmadas: false };
  const env = process.env.CORREO_LISTAS; if (!env) return base;
  try {
    const j = JSON.parse(env) as { general?: unknown; series?: Record<string, unknown>; nombres?: Record<string, unknown> };
    base.general = parseLista(j.general).ok;
    for (const [k, v] of Object.entries(j.series ?? {})) {
      const c = cols.find((x) => x.folderId === k || x.slug === k || x.name === k);
      const id = c?.folderId ?? (esIdDrive(k) ? k : null);
      if (id) base.series[id] = parseLista(v).ok;
    }
    for (const [k, v] of Object.entries(j.nombres ?? {})) if (esIdDrive(k) && typeof v === "string") base.nombres![k] = v.slice(0, 120);
  } catch (e) { console.error("CORREO_LISTAS inválida:", (e as Error).message); }
  return base;
}

export function getListas(): Listas {
  const f = readJson<Listas | null>(FILE(), null);
  if (f) return { ...f, nombres: f.nombres ?? {} };
  return semilla(listCollections());
}

export function saveListas(input: { general?: unknown; series?: Record<string, unknown>; nombres?: Record<string, unknown>; auto?: unknown }): { listas: Listas; malas: string[] } {
  const cols = listCollections();
  const malas: string[] = [];
  const g = parseLista(input.general); malas.push(...g.malas);
  const series: Record<string, string[]> = {}, nombres: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.series ?? {})) {
    if (!esIdDrive(k)) continue;
    const p = parseLista(v); malas.push(...p.malas);
    if (!p.ok.length) continue;
    series[k] = p.ok;
    const n = input.nombres?.[k];
    if (!cols.some((c) => c.folderId === k)) nombres[k] = typeof n === "string" && n.trim() ? n.trim().slice(0, 120) : k;
  }
  const listas: Listas = { general: g.ok, series, nombres, auto: input.auto !== false, confirmadas: true, updatedAt: new Date().toISOString() };
  if (!malas.length) writeJson(FILE(), listas);
  return { listas, malas };
}

/** La serie de una carpeta: la propia carpeta o la serie más cercana hacia arriba (parents en orden). */
export function serieDe(folderIds: string[], cols = listCollections()): Collection | null {
  for (const id of folderIds) { const c = cols.find((x) => x.folderId === id); if (c) return c; }
  return null;
}

/** A quién va: la lista de la carpeta más cercana (la propia, luego hacia arriba) que tenga una; si ninguna, la general. */
export function destinatarios(cadena: string[], l = getListas(), cols = listCollections()): { para: string[]; lista: string } {
  for (const id of cadena) {
    const own = l.series[id];
    if (own?.length) return { para: own, lista: cols.find((c) => c.folderId === id)?.name ?? l.nombres?.[id] ?? id };
  }
  return { para: l.general, lista: "general" };
}

/** Nombre a mostrar de una lista (serie del sitio, carpeta con nombre o "general"). */
export function nombreLista(id: string, l = getListas(), cols = listCollections()): string {
  if (id === "general") return "general";
  return cols.find((c) => c.folderId === id)?.name ?? l.nombres?.[id] ?? id;
}

/** "general", un folderId, o el nombre/slug de una serie o de una carpeta ya nombrada -> clave de la lista. */
export function claveDeLista(ref: string, l = getListas(), cols = listCollections()): string | null {
  const r = ref.trim();
  if (!r) return null;
  if (r.toLowerCase() === "general") return "general";
  const c = cols.find((x) => x.folderId === r || x.slug === r || x.name === r);
  if (c) return c.folderId;
  const n = Object.entries(l.nombres ?? {}).find(([, v]) => v === r);
  if (n) return n[0];
  return esIdDrive(r) ? r : null;
}

/** Agrega o quita direcciones de una lista (lo usa Claude con el conector, por pedido de Ofir). Respeta confirmadas y auto. */
export function cambiarLista(ref: string, o: { agregar?: unknown; quitar?: unknown; nombre?: string }): { lista: string; para: string[]; malas: string[]; agregadas: string[]; quitadas: string[] } {
  const cols = listCollections();
  const l = getListas();
  const clave = claveDeLista(ref, l, cols);
  if (!clave) throw new Error(`No encuentro la lista «${ref}». Usa "general", el nombre de una serie o el id de una carpeta de Drive.`);
  const add = parseLista(o.agregar ?? []), del = parseLista(o.quitar ?? []);
  const malas = [...add.malas, ...del.malas];
  if (malas.length) return { lista: nombreLista(clave, l, cols), para: [], malas, agregadas: [], quitadas: [] };
  const actual = clave === "general" ? [...l.general] : [...(l.series[clave] ?? [])];
  const agregadas = add.ok.filter((e) => !actual.includes(e));
  const quitadas = del.ok.filter((e) => actual.includes(e));
  const para = [...actual.filter((e) => !del.ok.includes(e)), ...agregadas].slice(0, 50);
  const series = { ...l.series }, nombres = { ...(l.nombres ?? {}) };
  if (clave === "general") l.general = para;
  else if (para.length) {
    series[clave] = para;
    if (!cols.some((c) => c.folderId === clave)) nombres[clave] = o.nombre?.trim().slice(0, 120) || nombres[clave] || clave;
  } else { delete series[clave]; delete nombres[clave]; }
  writeJson(FILE(), { ...l, series, nombres, updatedAt: new Date().toISOString() } satisfies Listas);
  return { lista: nombreLista(clave, { ...l, nombres }, cols), para, malas: [], agregadas, quitadas };
}
