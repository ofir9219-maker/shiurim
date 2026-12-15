"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { allChunks, delChunk, keyOf, putChunk } from "./idb";

type TakeV = { n: number; chunks: number; bytes: number; discarded: boolean; ended: boolean };
type RecV = { id: string; title?: string; createdAt: string; status: string; durationMs?: number; error?: string; takes: TakeV[]; audioUrl?: string; folderName?: string; driveName?: string; nota?: string; busy: boolean };
type Cur = { id: string; take: number; seq: number; startedAt: string; elapsedMs: number };
type Mode = "loading" | "login" | "idle" | "recording" | "paused" | "finishing";

const SLICE_MS = 10_000;
const CUR_KEY = "grabadora:current";
const STATUS: Record<string, string> = { grabando: "Sin terminar", subiendo: "Subiendo audio", transcribiendo: "Transcribiendo", lista: "Lista, esperando a Claude", error: "Error", procesada: "Procesada" };
const fmt = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h ? h + ":" : ""}${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };
const when = (iso: string) => new Date(iso).toLocaleString("es-MX", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const loadCur = (): Cur | null => { try { return JSON.parse(localStorage.getItem(CUR_KEY) || "null"); } catch { return null; } };
const saveCur = (c: Cur | null) => { if (c) localStorage.setItem(CUR_KEY, JSON.stringify(c)); else localStorage.removeItem(CUR_KEY); };
function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm"]) if (MediaRecorder.isTypeSupported(m)) return m;
  return "";
}
async function api(path: string, body?: unknown, method = "POST") {
  const r = await fetch(`/api/grabadora/${path}`, method === "GET" ? { cache: "no-store" } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Error ${r.status}`), { status: r.status });
  return j;
}

export default function Recorder() {
  const [mode, setMode] = useState<Mode>("loading");
  const [recs, setRecs] = useState<RecV[]>([]);
  const [msg, setMsg] = useState(""); const [warn, setWarn] = useState("");
  const [pw, setPw] = useState(""); const [title, setTitle] = useState("");
  const [elapsed, setElapsed] = useState(0); const [level, setLevel] = useState(0);
  const [pending, setPending] = useState(0); const [online, setOnline] = useState(true);
  const [orphan, setOrphan] = useState<Cur | null>(null); const [confirmReplace, setConfirmReplace] = useState(false);

  const cur = useRef<Cur | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const takeStart = useRef(0);
  const wake = useRef<WakeLockSentinel | null>(null);
  const uploading = useRef(false);
  const audioCtx = useRef<AudioContext | null>(null);
  const raf = useRef(0);
  const stopped = useRef<Promise<void> | null>(null);
  const lastTakeMs = useRef(0);

  const refresh = useCallback(async () => {
    try { const j = await api("list", undefined, "GET"); setRecs(j.recs); if (mode === "loading" || mode === "login") setMode("idle"); return true; }
    catch (e) { if ((e as { status?: number }).status === 401) setMode("login"); else setMsg((e as Error).message); return false; }
  }, [mode]);

  // Upload queue: oldest chunk first; a failed send stays in IndexedDB and is retried.
  const pump = useCallback(async () => {
    if (uploading.current) return; uploading.current = true;
    try {
      for (;;) {
        const all = await allChunks(); setPending(all.length);
        if (!all.length) break;
        const c = all[0];
        try {
          const r = await fetch(`/api/grabadora/chunk?id=${encodeURIComponent(c.id)}&take=${c.take}&seq=${c.seq}`, { method: "POST", body: c.blob });
          if (r.ok || r.status === 409) { await delChunk(c.key); setOnline(true); if (r.status === 409) console.warn("chunk rechazado", await r.text()); }
          else if (r.status === 401) { setMode("login"); break; }
          else throw new Error(String(r.status));
        } catch { setOnline(false); await new Promise((r) => setTimeout(r, 4000)); }
      }
    } finally { uploading.current = false; }
  }, []);

  const lockScreen = useCallback(async () => {
    try { if ("wakeLock" in navigator && !wake.current) { wake.current = await navigator.wakeLock.request("screen"); wake.current.addEventListener("release", () => { wake.current = null; }); } } catch { /* not supported */ }
  }, []);
  const unlockScreen = () => { void wake.current?.release(); wake.current = null; };

  const meter = (s: MediaStream) => {
    try {
      audioCtx.current?.close().catch(() => {});
      const ctx = new AudioContext(); audioCtx.current = ctx;
      const an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(s).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => { an.getByteTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v - 128)); setLevel(p / 128); raf.current = requestAnimationFrame(tick); };
      cancelAnimationFrame(raf.current); tick();
    } catch { /* meter is optional */ }
  };

  const getStream = async () => {
    if (stream.current && stream.current.getAudioTracks().some((t) => t.readyState === "live")) return stream.current;
    const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    s.getAudioTracks().forEach((t) => { t.onended = () => onMicLost(); });
    stream.current = s; meter(s); return s;
  };

  const onMicLost = () => {
    void stopTake().catch(() => {});
    stream.current = null;
    setWarn("El micrófono se detuvo. Toca «Seguir» para continuar; lo grabado ya está guardado.");
    setMode((m) => (m === "recording" ? "paused" : m));
  };

  const startTake = async () => {
    const c = cur.current!; const s = await getStream();
    const mime = pickMime();
    const r = new MediaRecorder(s, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 96000 });
    const take = c.take; let seq = 0;
    r.ondataavailable = (ev) => {
      if (!ev.data || !ev.data.size) return;
      const q = { key: keyOf(c.id, take, seq), id: c.id, take, seq, blob: ev.data }; seq += 1;
      c.seq = seq; saveCur(c);
      void putChunk(q).then(() => pump());
    };
    stopped.current = new Promise((res) => { r.onstop = () => res(); });
    r.onerror = () => onMicLost();
    rec.current = r; takeStart.current = Date.now();
    r.start(SLICE_MS); setMode("recording"); setWarn(""); void lockScreen();
  };

  const stopTake = async () => {
    const r = rec.current;
    if (r && r.state !== "inactive") { r.stop(); await stopped.current; }
    const wasRecording = !!r; rec.current = null;
    const c = cur.current; if (!c || !wasRecording) return;
    lastTakeMs.current = Date.now() - takeStart.current;
    c.elapsedMs += lastTakeMs.current; saveCur(c); setElapsed(c.elapsedMs);
    await api("end-take", { id: c.id, take: c.take }).catch(() => {});
  };

  // Buttons
  const onRecord = async () => {
    setMsg("");
    try {
      if (!pickMime() && typeof MediaRecorder === "undefined") throw new Error("Este navegador no puede grabar. Usa Safari actualizado.");
      await getStream();
      const j = await api("start", { mime: pickMime() || "audio/mp4", title });
      cur.current = { id: j.rec.id, take: 1, seq: 0, startedAt: new Date().toISOString(), elapsedMs: 0 }; saveCur(cur.current);
      setElapsed(0); await startTake();
    } catch (e) { setMsg((e as Error).name === "NotAllowedError" ? "Permite el micrófono para ofirsegal.app en los ajustes del iPad." : (e as Error).message); }
  };
  const onPause = async () => { await stopTake(); setMode("paused"); unlockScreen(); };
  const onResume = async () => {
    const c = cur.current; if (!c) return;
    try { c.take += 1; c.seq = 0; saveCur(c); await startTake(); } catch (e) { setMsg((e as Error).message); }
  };
  const onReplace = async () => {
    const c = cur.current; if (!c) return;
    if (!confirmReplace) { setConfirmReplace(true); setTimeout(() => setConfirmReplace(false), 5000); return; }
    setConfirmReplace(false);
    const last = c.take;
    // drop what is still queued for that take, then tell the server to leave it out
    for (const q of await allChunks()) if (q.id === c.id && q.take === last) await delChunk(q.key);
    try {
      const j = await api("discard-take", { id: c.id, take: last });
      const kept = (j.rec.takes as TakeV[]).filter((t) => !t.discarded);
      c.elapsedMs = Math.max(0, c.elapsedMs - lastTakeMs.current); setElapsed(c.elapsedMs);
      c.take += 1; c.seq = 0; saveCur(c);
      setMsg(kept.length ? "Último tramo borrado. Grabando de nuevo." : "Tramo borrado. Grabando de nuevo.");
      await startTake();
    } catch (e) { setMsg((e as Error).message); }
  };

  const onFinish = async () => {
    const c = cur.current; if (!c) return;
    setMode("finishing");
    if (rec.current) await stopTake();
    unlockScreen();
    // wait for the queue (up to 2 min) before telling the server
    const t0 = Date.now();
    for (;;) { await pump(); const left = (await allChunks()).filter((q) => q.id === c.id).length; if (!left || Date.now() - t0 > 120_000) break; await new Promise((r) => setTimeout(r, 2000)); }
    const left = (await allChunks()).filter((q) => q.id === c.id).length;
    if (left) { setMsg(`Faltan ${left} pedazos por subir. Revisa el internet y toca Terminar otra vez.`); setMode("paused"); return; }
    try {
      if (title.trim()) await api("title", { id: c.id, title });
      await api("finish", { id: c.id });
      stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; cancelAnimationFrame(raf.current); setLevel(0);
      cur.current = null; saveCur(null); setTitle(""); setElapsed(0);
      setMsg("Listo. El audio se está procesando y Claude lo clasificará."); setMode("idle"); void refresh();
    } catch (e) { setMsg((e as Error).message); setMode("paused"); }
  };

  const continueOrphan = async () => { if (!orphan) return; cur.current = { ...orphan, take: orphan.take + 1, seq: 0 }; saveCur(cur.current); setElapsed(orphan.elapsedMs); setOrphan(null); try { await startTake(); } catch (e) { setMsg((e as Error).message); setMode("paused"); } };
  const finishOrphan = async () => { if (!orphan) return; cur.current = orphan; setOrphan(null); await onFinish(); };
  const discardOrphan = async () => { if (!orphan) return; for (const q of await allChunks()) if (q.id === orphan.id) await delChunk(q.key); await api("delete", { id: orphan.id }).catch(() => {}); saveCur(null); setOrphan(null); void refresh(); };

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api("login", { password: pw }); setPw(""); setMsg(""); setMode("idle"); void refresh(); } catch (er) { setMsg((er as Error).message); }
  };

  // Start-up: list, resume the upload queue, detect an unfinished recording.
  useEffect(() => {
    void (async () => {
      const ok = await refresh(); if (!ok) return;
      void pump();
      const c = loadCur();
      if (c) {
        const j = await api(`get?id=${encodeURIComponent(c.id)}`, undefined, "GET").catch(() => null);
        if (j && j.rec.status === "grabando") setOrphan(c); else saveCur(null);
      }
    })();
    const on = () => { setOnline(true); void pump(); }; const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    const iv = setInterval(() => { void refresh(); }, 15000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(iv); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Clock + checks when the app comes back to the front.
  useEffect(() => {
    if (mode !== "recording") return;
    const iv = setInterval(() => setElapsed((cur.current?.elapsedMs ?? 0) + Date.now() - takeStart.current), 500);
    const vis = () => {
      if (document.visibilityState !== "visible") return;
      void lockScreen(); void pump();
      if (!rec.current || rec.current.state === "inactive" || !stream.current?.getAudioTracks().some((t) => t.readyState === "live")) onMicLost();
    };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(iv); document.removeEventListener("visibilitychange", vis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const active = mode === "recording" || mode === "paused" || mode === "finishing";
  return (
    <div className="grab">
      <style>{CSS}</style>
      <header className="grab-top">
        <span className="grab-brand">Grabadora</span>
        <span className={`grab-net ${online ? "" : "off"}`}>{online ? (pending ? `Subiendo ${pending}…` : "Todo guardado") : `Sin internet · ${pending} en espera`}</span>
      </header>

      {mode === "loading" && <p className="grab-muted">Cargando…</p>}

      {mode === "login" && (
        <form onSubmit={login} className="grab-card grab-login">
          <h1>Entrar</h1>
          <p className="grab-muted">Tu contraseña de admin de ofirsegal.app. Queda guardada en este iPad.</p>
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Contraseña" autoFocus aria-label="Contraseña" />
          <button className="grab-btn primary">Entrar</button>
        </form>
      )}

      {mode !== "loading" && mode !== "login" && (<>
        {orphan && !active && (
          <div className="grab-card grab-warn">
            <b>Hay una grabación sin terminar</b> ({fmt(orphan.elapsedMs)}, empezó {when(orphan.startedAt)}).
            <div className="grab-row">
              <button className="grab-btn primary" onClick={continueOrphan}>Seguir grabando</button>
              <button className="grab-btn" onClick={finishOrphan}>Terminar</button>
              <button className="grab-btn danger" onClick={discardOrphan}>Descartar</button>
            </div>
          </div>
        )}

        <section className="grab-main">
          <div className={`grab-clock ${mode === "recording" ? "on" : ""}`}>{fmt(elapsed)}</div>
          <div className="grab-meter" aria-hidden><i style={{ width: `${Math.min(100, level * 160)}%` }} /></div>
          <div className="grab-state">{mode === "recording" ? "Grabando" : mode === "paused" ? "En pausa" : mode === "finishing" ? "Guardando…" : "Lista para grabar"}</div>
          {warn && <p className="grab-alert" role="alert">{warn}</p>}

          {!active && (<>
            <input className="grab-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (opcional)" aria-label="Título" />
            <button className="grab-rec" onClick={onRecord} aria-label="Grabar"><span /></button>
          </>)}

          {mode === "recording" && (
            <div className="grab-row big">
              <button className="grab-btn" onClick={onPause}>Pausar</button>
              <button className="grab-btn primary" onClick={onFinish}>Terminar</button>
            </div>
          )}
          {mode === "paused" && (<>
            <div className="grab-row big">
              <button className="grab-btn primary" onClick={onResume}>{warn ? "Seguir" : "Reanudar"}</button>
              <button className="grab-btn" onClick={onFinish}>Terminar</button>
            </div>
            <div className="grab-row">
              <button className={`grab-btn ${confirmReplace ? "danger" : ""}`} onClick={onReplace}>{confirmReplace ? "Toca otra vez para borrar el último tramo" : "Reemplazar último tramo"}</button>
            </div>
            <input className="grab-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (opcional)" aria-label="Título" />
          </>)}
          {msg && <p className="grab-msg" role="status">{msg}</p>}
        </section>

        <section className="grab-list">
          <h2>Grabaciones</h2>
          {!recs.length && <p className="grab-muted">Todavía no hay grabaciones.</p>}
          {recs.map((r) => (
            <div key={r.id} className="grab-card">
              <div className="grab-row spread">
                <b>{r.title || when(r.createdAt)}</b>
                <span className={`grab-tag s-${r.status}`}>{STATUS[r.status] ?? r.status}</span>
              </div>
              <div className="grab-muted small">{when(r.createdAt)}{r.durationMs ? ` · ${fmt(r.durationMs)}` : ""}{r.folderName ? ` · ${r.folderName}` : ""}</div>
              {r.nota && <div className="small">{r.nota}</div>}
              {r.error && <div className="small grab-err">{r.error}</div>}
              {r.audioUrl && <audio controls preload="none" src={r.audioUrl} />}
              {r.status === "error" && !r.busy && <button className="grab-btn" onClick={() => api("retry", { id: r.id }).then(refresh).catch((e) => setMsg(e.message))}>Reintentar</button>}
            </div>
          ))}
        </section>
      </>)}
    </div>
  );
}

const CSS = `
.grab{position:fixed;inset:0;z-index:1000;overflow-y:auto;background:var(--bg,#f5efe0);color:var(--text,#232a3b);font-family:var(--font-ui,system-ui);padding:calc(env(safe-area-inset-top) + 12px) 16px calc(env(safe-area-inset-bottom) + 40px)}
.grab-top{display:flex;justify-content:space-between;align-items:center;max-width:720px;margin:0 auto 8px}
.grab-brand{font-family:var(--font-display,Georgia);font-size:1.6rem;font-weight:700;color:var(--ink,#15223f)}
.grab-net{font-size:.85rem;color:var(--muted,#5c5f6b)}.grab-net.off{color:var(--danger,#8e2f2f);font-weight:600}
.grab-main{max-width:720px;margin:0 auto;text-align:center;padding:24px 0 8px}
.grab-clock{font-size:clamp(3.5rem,14vw,6rem);font-variant-numeric:tabular-nums;font-weight:300;color:var(--ink,#15223f)}
.grab-clock.on{color:var(--danger,#8e2f2f)}
.grab-meter{height:8px;background:var(--line,#ddd);border-radius:99px;overflow:hidden;max-width:360px;margin:8px auto 6px}
.grab-meter i{display:block;height:100%;background:var(--gold,#a98532);transition:width .08s}
.grab-state{color:var(--muted,#5c5f6b);margin-bottom:18px}
.grab-rec{width:120px;height:120px;border-radius:50%;border:6px solid var(--ink,#15223f);background:transparent;display:grid;place-items:center;margin:18px auto;cursor:pointer}
.grab-rec span{width:78px;height:78px;border-radius:50%;background:#c0392b;display:block}
.grab-rec:active span{transform:scale(.94)}
.grab-row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin:10px 0}
.grab-row.big .grab-btn{min-width:150px;padding:18px 22px;font-size:1.15rem}
.grab-row.spread{justify-content:space-between;margin:0 0 4px}
.grab-btn{border:1px solid var(--line-strong,#bbb);background:var(--surface,#fff);color:var(--ink,#15223f);border-radius:12px;padding:12px 16px;font-size:1rem;cursor:pointer}
.grab-btn.primary{background:var(--ink,#15223f);color:var(--on-ink,#fff);border-color:var(--ink,#15223f)}
.grab-btn.danger{background:var(--danger,#8e2f2f);color:#fff;border-color:var(--danger,#8e2f2f)}
.grab-title{display:block;width:100%;max-width:420px;margin:10px auto;padding:12px;border-radius:10px;border:1px solid var(--line-strong,#bbb);background:var(--surface,#fff);color:var(--text,#222);font-size:1rem}
.grab-alert{background:var(--gold-soft,#f3e7c8);border:1px solid var(--gold-line,#d8c08a);border-radius:10px;padding:12px;max-width:520px;margin:10px auto;font-weight:600}
.grab-msg{max-width:520px;margin:12px auto;color:var(--ink,#15223f)}
.grab-list{max-width:720px;margin:28px auto 0}
.grab-list h2{font-family:var(--font-display,Georgia);font-size:1.4rem;color:var(--ink,#15223f);margin-bottom:8px}
.grab-card{background:var(--surface,#fff);border:1px solid var(--line,#ddd);border-radius:12px;padding:12px 14px;margin:10px 0}
.grab-card audio{width:100%;margin-top:8px}
.grab-warn{max-width:720px;margin:10px auto;border-color:var(--gold-line,#d8c08a)}
.grab-login{max-width:380px;margin:60px auto;display:grid;gap:10px}
.grab-login input{padding:12px;border-radius:10px;border:1px solid var(--line-strong,#bbb);background:var(--bg,#fff);color:var(--text,#222);font-size:1rem}
.grab-muted{color:var(--muted,#5c5f6b)}.small{font-size:.88rem}.grab-err{color:var(--danger,#8e2f2f)}
.grab-tag{font-size:.78rem;padding:3px 9px;border-radius:99px;background:var(--gold-soft,#eee);white-space:nowrap}
.grab-tag.s-error{background:var(--danger,#8e2f2f);color:#fff}.grab-tag.s-procesada{background:var(--ink,#15223f);color:var(--on-ink,#fff)}
`;
