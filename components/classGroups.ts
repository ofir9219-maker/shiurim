// Pure helpers that order and group the classes of a series for the public list (no React, unit-tested).
import type { ClassSummary } from "./format";

const VAL: Record<string, number> = {
  א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50,
  ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400,
};
const QUOTES = /['"׳״`’‘]/g;

/** Hebrew numeral ("כ״א", "ט''ו", "רפ׳׳ב", "נד") -> number; 0 if it is not one. */
export function gematria(s: string): number {
  const t = s.replace(QUOTES, "").trim();
  if (!t || t.length > 4) return 0;
  let n = 0;
  for (const ch of t) { const v = VAL[ch]; if (!v) return 0; n += v; }
  return n;
}
/** Like gematria, but only for a numeral written the usual way (so words like "על" or "כי" are not read as numbers). */
export function numeral(s: string): number {
  const n = gematria(s);
  return n && toHebNum(n).replace(QUOTES, "") === s.replace(QUOTES, "").trim() ? n : 0;
}

/** Hebrew numeral for a number up to 499 (for labels): 15 -> ט״ו. */
export function toHebNum(n: number): string {
  if (n <= 0 || n >= 500) return String(n);
  const parts: string[] = [];
  let r = n;
  for (const [ch, v] of [["ת", 400], ["ש", 300], ["ר", 200], ["ק", 100]] as const) while (r >= v) { parts.push(ch); r -= v; }
  if (r === 15) parts.push("ט", "ו"); else if (r === 16) parts.push("ט", "ז");
  else {
    const tens = ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"][Math.floor(r / 10)];
    const ones = ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"][r % 10];
    if (tens) parts.push(tens); if (ones) parts.push(ones);
  }
  if (parts[0] === "ר" && parts[1] === "ע") parts.splice(0, 2, "ע", "ר"); // 270-279 is written ער, not רע
  return parts.length === 1 ? `${parts[0]}׳` : `${parts.slice(0, -1).join("")}״${parts[parts.length - 1]}`;
}

/** Display label of the class number: "4." -> "4". */
export const ordText = (c: Pick<ClassSummary, "ordLabel" | "ord">) => (c.ordLabel || String(c.ord)).replace(/\.\s*$/, "").trim();

const byOrd = (a: ClassSummary, b: ClassSummary) => (a.ord - b.ord) || ordText(a).localeCompare(ordText(b), "es", { numeric: true }) || a.id.localeCompare(b.id);

/** Berajot default: by class number. */
export const sortByClass = (list: ClassSummary[]) => [...list].sort(byOrd);

const amudN = (a: string) => (/ב/.test(a) ? 2 : 1);
/** Sort key of a class's first (lowest) daf: daf number * 10 + amud. Classes with no daf go last. */
export function dafKey(c: Pick<ClassSummary, "daf">): number {
  let best = Infinity;
  for (const d of c.daf) { const n = gematria(d.daf); if (n) best = Math.min(best, n * 10 + amudN(d.amud)); }
  return best;
}

export type DafGroup = { daf: string; key: number; list: ClassSummary[] };
/** Berajot by daf: one section per daf (gematria order), classes by amud then number. */
export function groupByDaf(list: ClassSummary[]): DafGroup[] {
  const m = new Map<number, DafGroup>();
  for (const c of list) {
    const k = dafKey(c); const n = Number.isFinite(k) ? Math.floor(k / 10) : 0;
    const g = m.get(n) ?? { daf: n ? toHebNum(n).replace(/[׳״]/g, "") : "", key: n || Infinity, list: [] };
    g.list.push(c); m.set(n, g);
  }
  const out = [...m.values()].sort((a, b) => a.key - b.key);
  out.forEach((g) => g.list.sort((a, b) => (dafKey(a) - dafKey(b)) || byOrd(a, b)));
  return out;
}

export type TorahRef = { part: 1 | 2; num: number };
const TOK = "([א-ת][א-ת'\"׳״]{0,5})";
const RE_TIN = new RegExp(`(?:תניינא|תנינא|תנינה)\\s+(?:תורה\\s+)?${TOK}`);
const RE_TOR = new RegExp(`תורה\\s+${TOK}`);
/** Which Torah of Likutei Moharan a text names ("תורה כ״א", "תניינא ס''ז", "תניינא תורה עד"); null if none. */
export function parseTorah(s: string): TorahRef | null {
  const t = RE_TIN.exec(s);
  if (t) { const n = numeral(t[1]); if (n > 0 && n <= 125) return { part: 2, num: n }; }
  const m = RE_TOR.exec(s);
  if (m) { const n = numeral(m[1]); if (n > 0 && n <= 286) return { part: 1, num: n }; }
  return null;
}

/** Series name inside a folder name: "תורה א - שערי שלום" -> "שערי שלום", "תורה ז" -> "". */
export function seriesLabel(folder: string): string {
  const s = folder.trim();
  const m = /^(?:ליקוטי\s+מוהר["״'׳]*ן\s+)?(?:תניינא|תנינא|תנינה|תורה)(?:\s+תורה)?\s+[א-ת][א-ת'"׳״]*\s*(?:[-–|:]\s*)?(.*)$/.exec(s);
  return (m ? m[1] : s).trim();
}

export type SubGroup = { label: string; list: ClassSummary[] };
export type TorahGroup = { id: string; part: 0 | 1 | 2; num: number; title: string; subs: SubGroup[]; count: number; ms: number };

/**
 * Likutei Moharan: one group per Torah (from the class title, else its folder), part I then Tinyana by number,
 * "otras" last; inside, one subgroup per series (the folder's name without the Torah), classes by number.
 */
export function groupByTorah(list: ClassSummary[]): TorahGroup[] {
  const groups = new Map<string, TorahGroup & { subMap: Map<string, SubGroup & { sort: string }> }>();
  for (const c of list) {
    const chain = c.folders ?? [];
    const ref = parseTorah(c.title) ?? chain.map((f) => parseTorah(f.name)).find(Boolean) ?? null;
    const id = ref ? `${ref.part}-${ref.num}` : "otras";
    let g = groups.get(id);
    if (!g) {
      const title = !ref ? "אחרות" : ref.part === 2 ? `תניינא ${toHebNum(ref.num)}` : `תורה ${toHebNum(ref.num)}`;
      g = { id, part: ref ? ref.part : 0, num: ref?.num ?? 0, title, subs: [], count: 0, ms: 0, subMap: new Map() };
      groups.set(id, g);
    }
    const label = chain.length ? [seriesLabel(chain[0].name), ...chain.slice(1).map((f) => f.name.trim())].filter(Boolean).join(" · ") : "";
    let sub = g.subMap.get(label);
    if (!sub) { sub = { label, list: [], sort: c.folderSort ?? "" }; g.subMap.set(label, sub); }
    if ((c.folderSort ?? "") < sub.sort) sub.sort = c.folderSort ?? "";
    sub.list.push(c); g.count++; g.ms += c.durationMs;
  }
  const rank = (g: TorahGroup) => (g.part === 0 ? 3e6 : g.part * 1e6 + g.num);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b)).map(({ subMap, ...g }) => {
    const subs = [...subMap.values()].sort((a, b) => (a.label === "" ? -1 : b.label === "" ? 1 : 0) || a.sort.localeCompare(b.sort) || a.label.localeCompare(b.label, "he"));
    subs.forEach((s) => s.list.sort(byOrd));
    return { ...g, subs: subs.map(({ label, list }) => ({ label, list })) };
  });
}

/** True when most classes of a series name a Torah (Likutei Moharan-like series). */
export function looksLikeTorot(list: ClassSummary[]): boolean {
  if (!list.length) return false;
  const n = list.filter((c) => parseTorah(c.title) || (c.folders ?? []).some((f) => parseTorah(f.name))).length;
  return n / list.length >= 0.6;
}

/** Plain text match for the in-page filter (title, daf, number, summary, tags, folder names). */
export function matches(c: ClassSummary, q: string): boolean {
  const t = q.trim().toLowerCase().replace(QUOTES, "");
  if (!t) return true;
  const hay = [c.title, c.dafLabel, ordText(c), c.summary, ...c.tags, ...(c.folders ?? []).map((f) => f.name)].join(" ").toLowerCase().replace(QUOTES, "");
  return t.split(/\s+/).every((w) => hay.includes(w));
}

/** Inside a Torah group the title need not repeat it: "ליקוטי מוהר״ן תורה א - אשרי העם" -> "אשרי העם". */
export function torahTitle(t: string): string {
  const r = t.replace(/^(?:ליקוטי\s+מוהר["״'׳]*ן\s+)?(?:(?:תניינא|תנינא)\s+(?:תורה\s+)?|תורה\s+)[א-ת][א-ת'"׳״]{0,5}\s*[-–|:]\s*/, "").trim();
  return r || t;
}
