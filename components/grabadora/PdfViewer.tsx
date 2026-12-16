"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

/** Hebrew niqqud/te'amim and ASCII case are ignored when searching. */
const norm = (s: string) => s.replace(/[\u0591-\u05C7]/g, "").replace(/[״"]/g, '"').replace(/[׳']/g, "'").toLowerCase();

type Pdfjs = typeof import("pdfjs-dist");
let pdfjsP: Promise<Pdfjs> | null = null;
function loadPdfjs() {
  if (!pdfjsP)
    pdfjsP = import("pdfjs-dist/legacy/build/pdf.mjs").then((m) => {
      const lib = m as unknown as Pdfjs;
      lib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
      return lib;
    });
  return pdfjsP;
}

type PageState = { page: PDFPageProxy; w: number; h: number };
type Hit = { page: number; items: number[] };
type TL = { textDivs: HTMLElement[]; textContentItemsStr: string[]; cancel(): void };

const MAX_PX = 6_000_000; // iPad Safari runs out of canvas memory above this per page

export default function PdfViewer({ url, name, onClose, onDownload }: { url: string; name: string; onClose: () => void; onDownload?: () => void }) {
  const [full, setFull] = useState(false);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageState[]>([]);
  const [err, setErr] = useState("");
  const [zoom, setZoom] = useState(1); // 1 = page width fits the viewer
  const [fitW, setFitW] = useState(0);
  const [cur, setCur] = useState(1);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [hitAt, setHitAt] = useState(-1);
  const [searching, setSearching] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const wraps = useRef<(HTMLDivElement | null)[]>([]);
  const rendered = useRef<Map<number, { scale: number; tl?: TL; task?: { cancel(): void } }>>(new Map());
  const texts = useRef<Map<number, string[]>>(new Map());
  const visible = useRef<Set<number>>(new Set());

  // Load the document.
  useEffect(() => {
    let dead = false;
    let loaded: PDFDocumentProxy | null = null;
    (async () => {
      try {
        const lib = await loadPdfjs();
        const d = await lib.getDocument({ url, isEvalSupported: false }).promise;
        loaded = d;
        if (dead) return void d.destroy();
        const ps: PageState[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const page = await d.getPage(i);
          const v = page.getViewport({ scale: 1 });
          ps.push({ page, w: v.width, h: v.height });
        }
        if (dead) return;
        setDoc(d);
        setPages(ps);
      } catch (e) {
        if (!dead) setErr("No se pudo abrir el PDF. " + ((e as Error).message || ""));
      }
    })();
    return () => {
      dead = true;
      rendered.current.forEach((r) => { r.task?.cancel(); r.tl?.cancel(); });
      rendered.current.clear();
      texts.current.clear();
      void loaded?.destroy();
    };
  }, [url]);

  // Width available for a page.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setFitW(Math.max(200, el.clientWidth - 32));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [full, doc]);

  const scaleOf = useCallback((p: PageState) => (fitW / p.w) * zoom, [fitW, zoom]);

  const renderPage = useCallback(
    async (i: number) => {
      const p = pages[i];
      const wrap = wraps.current[i];
      if (!p || !wrap || !fitW) return;
      const scale = scaleOf(p);
      const old = rendered.current.get(i);
      if (old && Math.abs(old.scale - scale) < 0.001) return;
      old?.task?.cancel();
      old?.tl?.cancel();
      const entry: { scale: number; tl?: TL; task?: { cancel(): void } } = { scale };
      rendered.current.set(i, entry);
      const vp = p.page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PX / (vp.width * vp.height)));
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = `${vp.width}px`;
      canvas.style.height = `${vp.height}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const task = p.page.render({ canvasContext: ctx, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
      entry.task = task;
      try {
        await task.promise;
      } catch {
        return; // cancelled by a newer zoom
      }
      if (rendered.current.get(i) !== entry) return;
      const layer = document.createElement("div");
      layer.className = "textLayer";
      layer.style.setProperty("--scale-factor", String(scale));
      const lib = await loadPdfjs();
      const tl = new lib.TextLayer({ textContentSource: p.page.streamTextContent(), container: layer, viewport: vp }) as unknown as TL & { render(): Promise<void> };
      entry.tl = tl;
      wrap.querySelector(".pv-page-in")?.replaceChildren(canvas, layer);
      try {
        await tl.render();
      } catch {
        return;
      }
      if (rendered.current.get(i) !== entry) return;
      texts.current.set(i, tl.textContentItemsStr);
      paintHits();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pages, fitW, scaleOf],
  );

  // Render pages as they come near the screen; re-render visible ones on zoom.
  useEffect(() => {
    const root = scroller.current;
    if (!root || !pages.length) return;
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          const i = Number((e.target as HTMLElement).dataset.i);
          if (e.isIntersecting) {
            visible.current.add(i);
            void renderPage(i);
          } else visible.current.delete(i);
        }
      },
      { root, rootMargin: "800px 0px" },
    );
    wraps.current.forEach((w) => w && io.observe(w));
    visible.current.forEach((i) => void renderPage(i));
    return () => io.disconnect();
  }, [pages, renderPage]);

  // Keep the reading position when zooming.
  const setZoomKeep = (z: number) => {
    const el = scroller.current;
    const nz = Math.min(4, Math.max(0.4, Math.round(z * 100) / 100));
    if (!el) return setZoom(nz);
    const frac = el.scrollHeight ? el.scrollTop / el.scrollHeight : 0;
    setZoom(nz);
    requestAnimationFrame(() => (el.scrollTop = frac * el.scrollHeight));
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    wraps.current.forEach((w, i) => {
      if (w && w.offsetTop <= mid) n = i + 1;
    });
    setCur(n);
  };

  const goPage = (n: number) => {
    const w = wraps.current[Math.min(pages.length, Math.max(1, n)) - 1];
    w?.scrollIntoView({ block: "start" });
  };

  // ---- search ----
  const getTexts = async (i: number) => {
    const have = texts.current.get(i);
    if (have) return have;
    const tc = await pages[i].page.getTextContent();
    const strs = tc.items.map((it) => ("str" in it ? it.str : ""));
    return strs;
  };

  const runSearch = async () => {
    const needle = norm(q.trim());
    if (!needle || !pages.length) {
      setHits([]);
      setHitAt(-1);
      paintHits([], -1);
      return;
    }
    setSearching(true);
    const found: Hit[] = [];
    for (let i = 0; i < pages.length; i++) {
      const strs = await getTexts(i);
      // Join the page's text, remembering which item each character came from.
      let all = "";
      const owner: number[] = [];
      strs.forEach((s, k) => {
        const n = norm(s);
        all += n + " ";
        for (let c = 0; c <= n.length; c++) owner.push(k);
      });
      let from = 0;
      for (;;) {
        const at = all.indexOf(needle, from);
        if (at < 0) break;
        const items = new Set<number>();
        for (let c = at; c < at + needle.length; c++) items.add(owner[c]);
        found.push({ page: i, items: [...items] });
        from = at + needle.length;
      }
    }
    setSearching(false);
    setHits(found);
    const first = found.length ? 0 : -1;
    setHitAt(first);
    paintHits(found, first);
    if (first >= 0) jumpTo(found[first]);
  };

  const hitsRef = useRef<{ hits: Hit[]; at: number }>({ hits: [], at: -1 });
  function paintHits(h = hitsRef.current.hits, at = hitsRef.current.at) {
    hitsRef.current = { hits: h, at };
    rendered.current.forEach((r) => r.tl?.textDivs.forEach((d) => d.classList.remove("pv-hit", "pv-hit-on")));
    h.forEach((hit, k) => {
      const divs = rendered.current.get(hit.page)?.tl?.textDivs;
      if (!divs) return;
      hit.items.forEach((it) => divs[it]?.classList.add(k === at ? "pv-hit-on" : "pv-hit"));
    });
  }

  const jumpTo = (hit: Hit) => {
    const wrap = wraps.current[hit.page];
    if (!wrap) return;
    wrap.scrollIntoView({ block: "start" });
    // Once the page is drawn, bring the match itself into view.
    let tries = 0;
    const t = setInterval(() => {
      const div = rendered.current.get(hit.page)?.tl?.textDivs[hit.items[0]];
      if (div || ++tries > 30) {
        clearInterval(t);
        paintHits();
        div?.scrollIntoView({ block: "center" });
      }
    }, 100);
  };

  const step = (d: number) => {
    if (!hits.length) return;
    const n = (hitAt + d + hits.length) % hits.length;
    setHitAt(n);
    paintHits(hits, n);
    jumpTo(hits[n]);
  };

  // Escape closes full screen, then the viewer.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (full) setFull(false);
      else onClose();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [full, onClose]);

  return (
    <div className={`pv-back${full ? " full" : ""}`} role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pv-box">
        <div className="pv-bar">
          <b className="pv-name">{name}</b>
          <button className="grab-btn small-btn" onClick={() => setFull((f) => !f)}>{full ? "Salir de pantalla completa" : "Pantalla completa"}</button>
          {onDownload && <button className="grab-btn small-btn" onClick={onDownload}>Descargar</button>}
          <button className="grab-btn small-btn" onClick={onClose}>Cerrar</button>
        </div>
        <div className="pv-bar pv-tools">
          <span className="pv-group">
            <button className="grab-btn small-btn" aria-label="Página anterior" onClick={() => goPage(cur - 1)} disabled={cur <= 1}>▲</button>
            <span className="pv-num">{pages.length ? `${cur} / ${pages.length}` : "…"}</span>
            <button className="grab-btn small-btn" aria-label="Página siguiente" onClick={() => goPage(cur + 1)} disabled={cur >= pages.length}>▼</button>
          </span>
          <span className="pv-group">
            <button className="grab-btn small-btn" aria-label="Alejar" onClick={() => setZoomKeep(zoom / 1.2)}>−</button>
            <button className="grab-btn small-btn pv-num" onClick={() => setZoomKeep(1)} title="Ajustar al ancho">{Math.round(zoom * 100)}%</button>
            <button className="grab-btn small-btn" aria-label="Acercar" onClick={() => setZoomKeep(zoom * 1.2)}>+</button>
          </span>
          <form
            className="pv-group pv-search"
            onSubmit={(e) => {
              e.preventDefault();
              if (hits.length && norm(q.trim()) && hitsRef.current.hits === hits) step(1);
              else void runSearch();
            }}
          >
            <input
              type="search"
              dir="auto"
              placeholder="Buscar en el PDF"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setHits([]);
                setHitAt(-1);
                paintHits([], -1);
              }}
              enterKeyHint="search"
            />
            <span className="pv-num">{searching ? "…" : q.trim() && hitsRef.current.hits === hits && hitAt >= 0 ? `${hitAt + 1} / ${hits.length}` : q.trim() && !searching && hits.length === 0 && hitsRef.current.at === -1 && hitsRef.current.hits === hits ? "" : ""}</span>
            <button type="button" className="grab-btn small-btn" aria-label="Resultado anterior" onClick={() => step(-1)} disabled={!hits.length}>‹</button>
            <button type="button" className="grab-btn small-btn" aria-label="Resultado siguiente" onClick={() => step(1)} disabled={!hits.length}>›</button>
            <button type="submit" className="grab-btn small-btn">Buscar</button>
          </form>
        </div>
        <div className="pv-scroll" ref={scroller} onScroll={onScroll}>
          {err && <p className="grab-err">{err}</p>}
          {!err && !pages.length && <p className="grab-muted pv-wait">Cargando el PDF…</p>}
          {pages.map((p, i) => {
            const s = fitW ? scaleOf(p) : 0;
            return (
              <div
                key={i}
                data-i={i}
                className="pv-page"
                ref={(el) => {
                  wraps.current[i] = el;
                }}
                style={{ width: s ? p.w * s : undefined, height: s ? p.h * s : undefined }}
              >
                <div className="pv-page-in" />
              </div>
            );
          })}
        </div>
        {q.trim() && !searching && hitsRef.current.hits === hits && hits.length === 0 && hitAt === -1 && doc && (
          <p className="pv-none grab-muted">Sin resultados. Escribe y toca Buscar.</p>
        )}
      </div>
    </div>
  );
}

export const pdfViewerCss = `
.pv-back{position:fixed;inset:0;z-index:70;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:max(12px,env(safe-area-inset-top)) 12px max(12px,env(safe-area-inset-bottom))}
.pv-box{background:#fff;width:min(1100px,100%);height:100%;max-height:96vh;border-radius:14px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.35);position:relative}
.pv-back.full{padding:0;background:#fff}
.pv-back.full .pv-box{width:100%;max-height:none;border-radius:0;box-shadow:none;padding-top:env(safe-area-inset-top)}
.pv-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #e3e3e3;flex-wrap:wrap}
.pv-name{flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pv-tools{justify-content:center;background:#fafafa;padding:8px 14px}
.pv-group{display:inline-flex;align-items:center;gap:6px}
.pv-num{min-width:56px;text-align:center;font-variant-numeric:tabular-nums}
.pv-search input{width:min(260px,40vw);padding:7px 10px;border:1px solid #ccc;border-radius:8px;font-size:16px}
.pv-scroll{flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;background:#e9e9ec;padding:16px;display:flex;flex-direction:column;align-items:center;gap:16px}
.pv-page{position:relative;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.2);flex:none;margin:0 auto}
.pv-page-in{position:absolute;inset:0}
.pv-page canvas{display:block}
.pv-wait{margin:40px auto}
.pv-none{position:absolute;bottom:12px;left:0;right:0;text-align:center;margin:0;pointer-events:none}
.pv-scroll .textLayer{position:absolute;text-align:initial;inset:0;overflow:hidden;opacity:1;line-height:1;-webkit-text-size-adjust:none;text-size-adjust:none;transform-origin:0 0;z-index:0}
.pv-scroll .textLayer span,.pv-scroll .textLayer br{color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%}
.pv-scroll .textLayer span.markedContent{top:0;height:0}
.pv-scroll .textLayer ::selection{background:rgba(0,90,255,.25)}
.pv-scroll .textLayer .pv-hit{background:rgba(255,200,0,.45);border-radius:3px}
.pv-scroll .textLayer .pv-hit-on{background:rgba(255,120,0,.6);border-radius:3px}
`;
