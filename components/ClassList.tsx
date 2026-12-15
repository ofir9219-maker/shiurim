"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { cleanTitle, fmtTime, type ClassSummary } from "./format";
import { usePlayer } from "./player/PlayerProvider";
import { IconPause, IconPlay, IconSearch, IconSpark } from "./icons";
import { groupByDaf, groupByTorah, looksLikeTorot, matches, ordText, sortByClass, torahTitle, type TorahGroup } from "./classGroups";

export type SeriesHero = { slug: string; title: string; description: string };
export type SeriesTab = { slug: string; title: string; count: number };
type Saved = { classId: string; positionMs: number };

const hrs = (ms: number) => { const h = ms / 3.6e6; return h >= 1 ? `${Math.round(h)} h` : `${Math.max(1, Math.round(ms / 6e4))} min`; };
const nClases = (n: number) => `${n} ${n === 1 ? "clase" : "clases"}`;

/** One class: the row that opens the class page, and a play button. */
const Row = memo(function Row({ c, showDaf = true, inTorah = false }: { c: ClassSummary; showDaf?: boolean; inTorah?: boolean }) {
  const p = usePlayer();
  const isCur = p.current?.classId === c.id;
  const playing = isCur && p.playing;
  return (
    <li className={`cl-row${isCur ? " cur" : ""}`}>
      <Link href={`/shiur/${c.id}`} className="cl-main" dir="rtl">
        <span className="cl-num" aria-label={`Clase ${ordText(c)}`}>{ordText(c)}</span>
        <span className="cl-body">
          <span className="cl-title" lang="he">{inTorah ? torahTitle(cleanTitle(c.title)) : cleanTitle(c.title)}</span>
          <span className="cl-meta">
            {showDaf && c.dafLabel && <span className="cl-daf" lang="he">{c.dafLabel}</span>}
            <span className="cl-dur" dir="ltr">{fmtTime(c.durationMs)}</span>
            {!c.hasTranscript && <span className="cl-pending" dir="ltr">Transcripción en proceso</span>}
          </span>
          {c.hasTranscript && c.summary && <span className="cl-sum" dir="ltr">{c.summary}</span>}
        </span>
      </Link>
      <button type="button" className="cl-play" onClick={() => (isCur ? p.toggle() : p.playAt(c.id, 0))} aria-label={playing ? "Pausar" : `Escuchar la clase ${ordText(c)}`}>
        {playing ? <IconPause /> : <IconPlay />}
      </button>
    </li>
  );
});

const Rows = ({ list, showDaf = true, inTorah = false }: { list: ClassSummary[]; showDaf?: boolean; inTorah?: boolean }) => (
  <ul className="cl-list">{list.map((c) => <Row key={c.id} c={c} showDaf={showDaf} inTorah={inTorah} />)}</ul>
);

/** A collapsible group (a Torah, or a folder of another series). */
function Group({ id, title, sub, count, ms, open, onToggle, children }: { id: string; title: string; sub?: string; count: number; ms: number; open: boolean; onToggle: (id: string) => void; children: ReactNode }) {
  return (
    <section className={`cl-group${open ? " open" : ""}`} id={`g-${id}`}>
      <button type="button" className="cl-group-head" onClick={() => onToggle(id)} aria-expanded={open} aria-controls={`gb-${id}`}>
        <span className="cl-group-name">
          <span className="cl-group-title" dir="rtl" lang="he">{title}</span>
          {sub && <span className="cl-group-sub">{sub}</span>}
        </span>
        <span className="cl-group-count">{nClases(count)} · {hrs(ms)}</span>
        <svg className="cl-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && <div className="cl-group-body" id={`gb-${id}`}>{children}</div>}
    </section>
  );
}

const PART: Record<number, string> = { 1: "Likutei Moharán · Parte I", 2: "Tinyana · Parte II", 0: "Otras clases" };
const subName = (g: TorahGroup) => (g.part === 0 ? "" : g.part === 2 ? `Tinyana ${g.num}` : `Torá ${g.num}`);

export default function ClassList({ classes, series, tabs = [] }: { classes: ClassSummary[]; series: SeriesHero; tabs?: SeriesTab[] }) {
  const router = useRouter();
  const p = usePlayer();
  const berajot = series.slug === "berajot";
  const torot = !berajot && (series.slug === "likute" || looksLikeTorot(classes));
  const [view, setView] = useState<"clase" | "daf">("clase");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<Saved | null>(null);

  useEffect(() => { if (new URLSearchParams(location.search).get("orden") === "daf") setView("daf"); }, []);
  const pickView = (v: "clase" | "daf") => {
    setView(v);
    const u = new URL(location.href); if (v === "daf") u.searchParams.set("orden", "daf"); else u.searchParams.delete("orden");
    history.replaceState(null, "", u);
  };
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem("shiurim:player") || "null");
      if (s && typeof s.classId === "string") setSaved({ classId: s.classId, positionMs: Number(s.positionMs) || 0 });
    } catch {}
  }, []);

  const shown = useMemo(() => (q.trim() ? classes.filter((c) => matches(c, q)) : classes), [classes, q]);
  const byClass = useMemo(() => sortByClass(shown), [shown]);
  const dafGroups = useMemo(() => (berajot && view === "daf" ? groupByDaf(shown) : []), [berajot, view, shown]);
  const torahGroups = useMemo(() => (torot ? groupByTorah(shown) : []), [torot, shown]);
  /** Other series with Drive folders: one collapsible group per top folder. */
  const folderGroups = useMemo(() => {
    if (berajot || torot || !classes.some((c) => c.folders?.length)) return [];
    const m = new Map<string, { id: string; title: string; sort: string; subs: Map<string, ClassSummary[]>; count: number; ms: number }>();
    for (const c of shown) {
      const [top, ...rest] = c.folders ?? []; const id = top?.id ?? "otras";
      const g = m.get(id) ?? { id, title: top?.name ?? "Otras clases", sort: c.folderSort ?? "~", subs: new Map(), count: 0, ms: 0 };
      const label = rest.map((f) => f.name).join(" · ");
      (g.subs.get(label) ?? g.subs.set(label, []).get(label)!).push(c);
      if ((c.folderSort ?? "~") < g.sort) g.sort = c.folderSort ?? "~";
      g.count++; g.ms += c.durationMs; m.set(id, g);
    }
    return [...m.values()].sort((a, b) => a.sort.localeCompare(b.sort));
  }, [berajot, torot, classes, shown]);
  const collapsible = torot || folderGroups.length > 0;
  const allIds = torot ? torahGroups.map((g) => g.id) : folderGroups.map((g) => g.id);
  const filtering = q.trim().length > 0;
  const isOpen = (id: string) => filtering || open.has(id);
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOpen = allIds.length > 0 && allIds.every((id) => open.has(id));

  const totalMs = classes.reduce((a, c) => a + c.durationMs, 0);
  const resume = saved ? classes.find((c) => c.id === saved.classId) : undefined;
  const live = resume && p.current?.classId === resume.id ? p.positionMs : saved?.positionMs ?? 0;
  const dur = resume ? (p.current?.classId === resume.id && p.durationMs ? p.durationMs : resume.durationMs) : 0;

  return (
    <div className="cl">
      {tabs.length > 1 && (
        <nav className="cl-tabs" aria-label="Series">
          {tabs.map((t) => (
            <Link key={t.slug} href={`/c/${t.slug}`} className={t.slug === series.slug ? "cl-tab on" : "cl-tab"} aria-current={t.slug === series.slug ? "page" : undefined}>
              <span dir="auto">{t.title}</span><small>{t.count}</small>
            </Link>
          ))}
        </nav>
      )}

      <header className="cl-head">
        <h1 className="cl-h1" dir="auto">{series.title}</h1>
        <p className="cl-stats">{nClases(classes.length)} · {hrs(totalMs)} de audio</p>
        {series.description && <p className="cl-lead">{series.description}</p>}
      </header>

      {resume && (
        <section className="cl-resume" aria-label="Continuar escuchando">
          <div className="cl-resume-body">
            <span className="cl-eyebrow">Continuar escuchando</span>
            <span className="cl-resume-title" dir="rtl" lang="he">{cleanTitle(resume.title)}</span>
            <span className="progress" aria-hidden="true"><i style={{ width: `${dur ? Math.min(100, (live / dur) * 100) : 0}%` }} /></span>
            <span className="cl-resume-meta">Clase {ordText(resume)} · {fmtTime(live)} de {fmtTime(dur)}</span>
          </div>
          <button className="btn" onClick={() => { p.playAt(resume.id, live); router.push(`/shiur/${resume.id}?t=${Math.floor(live / 1000)}`); }}>
            <IconPlay /> Continuar
          </button>
        </section>
      )}

      <div className="cl-bar">
        <label className="cl-find">
          <IconSearch aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={berajot ? "Buscar por título, daf o número" : "Buscar por título o Torá"} aria-label="Buscar en esta serie" enterKeyHint="search" />
        </label>
        {berajot && (
          <div className="cl-seg" role="group" aria-label="Ordenar">
            <button type="button" aria-pressed={view === "clase"} onClick={() => pickView("clase")}>Por clase</button>
            <button type="button" aria-pressed={view === "daf"} onClick={() => pickView("daf")}>Por daf</button>
          </div>
        )}
        {collapsible && !filtering && (
          <button type="button" className="cl-expand" onClick={() => setOpen(allOpen ? new Set() : new Set(allIds))}>{allOpen ? "Cerrar todo" : "Abrir todo"}</button>
        )}
      </div>

      {berajot && view === "daf" && dafGroups.length > 1 && !filtering && (
        <nav className="cl-jump" aria-label="Ir al daf">
          {dafGroups.map((g) => <a key={g.daf || "x"} href={`#daf-${g.daf || "x"}`} dir="rtl" lang="he">{g.daf || "—"}</a>)}
        </nav>
      )}

      {filtering && (
        <p className="cl-found">
          {shown.length ? `${nClases(shown.length)} con “${q.trim()}”.` : `Ninguna clase con “${q.trim()}”.`}{" "}
          <Link href={`/preguntar?q=${encodeURIComponent(q.trim())}`} className="cl-asklink"><IconSpark aria-hidden="true" />Preguntar sobre esto en todas las clases</Link>
        </p>
      )}

      {!filtering && shown.length === 0 && <div className="state"><h2>No hay clases todavía</h2><p>Cuando se publiquen, vas a encontrarlas acá.</p></div>}

      {/* Berajot by class number (default): one list, each row shows its daf. */}
      {berajot && view === "clase" && <Rows list={byClass} />}

      {/* Berajot by daf. */}
      {berajot && view === "daf" && dafGroups.map((g) => (
        <section key={g.daf || "x"} className="cl-daf-sec" id={`daf-${g.daf || "x"}`}>
          <h2 className="cl-h2"><span dir="rtl" lang="he">{g.daf ? `דף ${g.daf}` : "Sin daf"}</span><small>{nClases(g.list.length)}</small></h2>
          <Rows list={g.list} />
        </section>
      ))}

      {/* Likutei Moharan: Torot that open and close, with their series inside. */}
      {torot && torahGroups.map((g, i) => (
        <div key={g.id}>
          {(i === 0 || torahGroups[i - 1].part !== g.part) && <h2 className="cl-part">{PART[g.part]}</h2>}
          <Group id={g.id} title={g.title} sub={subName(g)} count={g.count} ms={g.ms} open={isOpen(g.id)} onToggle={toggle}>
            {g.subs.map((s) => (
              <div key={s.label || "_"} className="cl-sub">
                {(s.label || g.subs.length > 1) && <h3 className="cl-h3">{s.label ? <span dir="auto">{s.label}</span> : <span className="es">Clases</span>}<small>{nClases(s.list.length)}</small></h3>}
                <Rows list={s.list} showDaf={false} inTorah />
              </div>
            ))}
          </Group>
        </div>
      ))}

      {/* Any other series with folders. */}
      {folderGroups.map((g) => (
        <Group key={g.id} id={g.id} title={g.title} count={g.count} ms={g.ms} open={isOpen(g.id)} onToggle={toggle}>
          {[...g.subs.entries()].map(([label, list]) => (
            <div key={label || "_"} className="cl-sub">
              {label && <h3 className="cl-h3"><span dir="auto">{label}</span><small>{nClases(list.length)}</small></h3>}
              <Rows list={sortByClass(list)} />
            </div>
          ))}
        </Group>
      ))}

      {/* Any other series without folders: by class number. */}
      {!berajot && !collapsible && <Rows list={byClass} />}
    </div>
  );
}
