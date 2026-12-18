"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import PdfViewer, { pdfViewerCss } from "./PdfViewer";
import { chunksOf, dropRecording, keyOf, putChunk, unsentChunks } from "./idb";
import { compose, locate, pieceAt, type Piece, type TakeRef, type TLTake } from "@/lib/grabadora/timeline";

type TakeV = { n: number; chunks: number; bytes: number; discarded: boolean; ended: boolean };
type FileV = { key: string; label: string; name: string; kind: string };
type RecV = { files?: FileV[]; id: string; title?: string; createdAt: string; status: string; durationMs?: number; error?: string; takes: TakeV[]; audioUrl?: string; folderName?: string; driveName?: string; nota?: string; busy: boolean; correo?: CorreoV; correoFalta?: string; video?: { quality: string; drive?: string; bytes: number } };
type CorreoV = { estado: "enviando" | "enviado" | "error"; enviadoAt?: string; para?: string[]; lista?: string; audio?: "adjunto" | "enlace"; noCompartido?: string[]; error?: string };
/** The recording in progress. Lives in localStorage so it survives a closed app; its audio lives in IndexedDB. */
type Cur = { id: string; mime: string; take: number; seq: number; startedAt: string; takes: TLTake[]; peaks: number[]; video?: Quality };
type Quality = "480" | "720" | "1080";
type Op = { id: string; title?: string };
type Mode = "loading" | "login" | "idle" | "recording" | "paused";

const SLICE_MS = 5_000;
const PEAK_MS = 80;            // one waveform bar per 80 ms
const PX_PER_PEAK = 5;          // ~62 px per second
/** Video quality: size per hour (approx.) and the bitrate asked of the iPad. */
const QUALITIES: Record<Quality, { label: string; w: number; h: number; bps: number; perHour: string }> = {
  "480": { label: "Baja (480p)", w: 854, h: 480, bps: 1_000_000, perHour: "≈ 450 MB por hora" },
  "720": { label: "Media (720p)", w: 1280, h: 720, bps: 2_500_000, perHour: "≈ 1.1 GB por hora" },
  "1080": { label: "Alta (1080p)", w: 1920, h: 1080, bps: 5_000_000, perHour: "≈ 2.2 GB por hora" },
};
const PREFS_KEY = "grabadora:prefs";
/** Camera choice and zoom per camera, kept between visits. */
const CAM_KEY = "grabadora:cam";
type Facing = "user" | "environment";
type CamPrefs = { facing?: Facing; zoom?: Partial<Record<Facing, number>> };
type Range = { min: number; max: number; step: number };
/** What the camera lets the page change (Safari on iPad: zoom on both cameras, light on the back one). */
type CamCaps = { zoom?: Range; torch?: boolean; focus?: Range; focusModes?: string[] };
const ZOOM_MAX = 5; // more than this is only a blurry crop
const ZOOM_STEPS = [1, 1.5, 2, 3];
const fmtZoom = (z: number) => `${(Math.round(z * 10) / 10).toString().replace(".", ",")}×`;
const fmtBytes = (b: number) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;
const HIDDEN_KEY = "grabadora:hidden";
const CUR_KEY = "grabadora:current", OPS_KEY = "grabadora:ops", AUTH_KEY = "grabadora:auth", LIST_KEY = "grabadora:list";
const STATUS: Record<string, string> = { grabando: "Sin terminar", subiendo: "Subiendo audio", transcribiendo: "Transcribiendo", lista: "Lista, esperando a Claude", error: "Error", procesada: "Procesada" };
const fmt = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h ? h + ":" : ""}${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };
const fmtTenths = (ms: number) => `${fmt(ms)},${Math.floor(Math.max(0, ms) / 100) % 10}`;
const when = (iso: string) => new Date(iso).toLocaleString("es-MX", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const ls = { get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } }, set(k: string, v: unknown) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } } };
const loadCur = (): Cur | null => {
  const c = ls.get<(Cur & { elapsedMs?: number }) | null>(CUR_KEY, null);
  if (!c) return null;
  if (!Array.isArray(c.takes)) c.takes = [{ n: c.take, durMs: c.elapsedMs ?? 0 }]; // saved by the first version of the page
  if (!Array.isArray(c.peaks)) c.peaks = [];
  c.mime ||= "audio/mp4";
  return c;
};
const saveCur = (c: Cur | null) => ls.set(CUR_KEY, c ? { ...c, peaks: c.peaks.map((p) => Math.round(p * 99) / 99) } : null);
const newId = () => { const d = new Date(); const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`; const r = new Uint8Array(4); crypto.getRandomValues(r); return `g${ymd}${[...r].map((b) => b.toString(16).padStart(2, "0")).join("")}`; };
function pickMime(video = false): string {
  if (typeof MediaRecorder === "undefined") return "";
  if (video) { for (const m of ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp8,opus", "video/webm"]) if (MediaRecorder.isTypeSupported(m)) return m; return ""; }
  for (const m of ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm"]) if (MediaRecorder.isTypeSupported(m)) return m;
  return "";
}
async function api(path: string, body?: unknown, method = "POST") {
  const r = await fetch(`/api/grabadora/${path}`, method === "GET" ? { cache: "no-store" } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Error ${r.status}`), { status: r.status });
  return j;
}
const pieceEnd = (p: Piece) => p.t0 + (p.src1 - p.src0);

function CorreoLine({ r }: { r: RecV }) {
  const c = r.correo;
  if (!c) return r.correoFalta ? <div className="grab-muted small">Correo: falta, porque {r.correoFalta}.</div> : null;
  if (c.estado === "enviando") return <div className="grab-muted small">Mandando el correo…</div>;
  const sent = c.enviadoAt ? `Correo enviado ${when(c.enviadoAt)} a ${c.para?.length ?? 0} (${c.lista === "general" ? "lista general" : c.lista}), audio ${c.audio === "adjunto" ? "adjunto" : "por enlace"}.` : "";
  return (<>
    {sent && <div className="grab-muted small">{sent}{c.noCompartido?.length ? ` No se pudo compartir en Drive con: ${c.noCompartido.join(", ")}.` : ""}</div>}
    {c.estado === "error" && <div className="small grab-err">No salió el correo: {c.error ?? "error desconocido"}.</div>}
  </>);
}

export default function Recorder() {
  const [mode, setMode] = useState<Mode>("loading");
  const [recs, setRecs] = useState<RecV[]>([]);
  const [ask, setAsk] = useState<{ title: string; text: string; options: { label: string; danger?: boolean; run: () => unknown }[] } | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [kind, setKind] = useState<"audio" | "video">("audio"); const [quality, setQuality] = useState<Quality>("720");
  const [isVideo, setIsVideo] = useState(false); const [full, setFull] = useState(false);
  const preview = useRef<HTMLVideoElement | null>(null); const streamQ = useRef<Quality | undefined>(undefined);
  const [facing, setFacing] = useState<Facing>("user"); const facingRef = useRef<Facing>("user"); const streamFacing = useRef<Facing | undefined>(undefined);
  const [caps, setCaps] = useState<CamCaps | null>(null); const [zoom, setZoom] = useState(1); const [torch, setTorch] = useState(false);
  const [focusAuto, setFocusAuto] = useState(true); const [focusDist, setFocusDist] = useState(0);
  const pinch = useRef<{ d: number; z: number } | null>(null); const zoomWant = useRef<number | null>(null); const zoomBusy = useRef(false);
  const [msg, setMsg] = useState(""); const [warn, setWarn] = useState("");
  const [pw, setPw] = useState(""); const [title, setTitle] = useState("");
  const [pos, setPos] = useState(0); const [len, setLen] = useState(0);
  const [pending, setPending] = useState(0); const [waiting, setWaiting] = useState(0); const [online, setOnline] = useState(true);
  const [orphan, setOrphan] = useState<Cur | null>(null);
  const [playing, setPlaying] = useState(false);
  const [viewing, setViewing] = useState<{ url: string; type: "pdf" | "text" | "video" | "audio"; name: string; text?: string; dl?: () => void } | null>(null);

  const cur = useRef<Cur | null>(null);
  const playhead = useRef(0);
  const recBase = useRef(0);
  const liveTake = useRef<TLTake | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const takeStart = useRef(0);
  const wake = useRef<WakeLockSentinel | null>(null);
  const pumping = useRef(false); const pumpAgain = useRef(false);
  const audioCtx = useRef<AudioContext | null>(null);
  const level = useRef(0);
  const loud = useRef(-20);
  const lastPeak = useRef(-1);
  const raf = useRef(0);
  const stopped = useRef<Promise<void> | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const player = useRef<HTMLAudioElement | null>(null); const review = useRef<HTMLVideoElement | null>(null);
  const urls = useRef(new Map<string, string>());
  const playRaf = useRef(0);
  const drag = useRef<{ x: number; t: number } | null>(null);
  const puts = useRef(new Set<Promise<unknown>>());

  const syncClock = () => { const c = cur.current; setPos(playhead.current); setLen(c ? compose(c.takes).length : 0); };

  const refresh = useCallback(async () => {
    try {
      const j = await api("list", undefined, "GET");
      setRecs(j.recs); ls.set(LIST_KEY, j.recs); ls.set(AUTH_KEY, true); setOnline(true);
      setMode((m) => (m === "loading" || m === "login" ? "idle" : m)); return true;
    } catch (e) {
      if ((e as { status?: number }).status === 401) { ls.set(AUTH_KEY, null); setMode("login"); return false; }
      // No internet: if this iPad has signed in before, it can still record; everything uploads later.
      setOnline(false); setRecs(ls.get<RecV[]>(LIST_KEY, []));
      if (ls.get(AUTH_KEY, false)) { setMode((m) => (m === "loading" ? "idle" : m)); return true; }
      setMsg("Sin conexión. Entra una vez con internet para poder grabar sin él."); return false;
    }
  }, []);

  // Upload queue: oldest chunk first, then "finish" for recordings whose audio is all up.
  // Anything that fails stays on the iPad and is tried again later.
  const pump = useCallback(async (): Promise<void> => {
    if (pumping.current) { pumpAgain.current = true; return; }
    pumping.current = true;
    let retry = false;
    try {
      for (;;) {
        pumpAgain.current = false;
        const unsent = await unsentChunks(); const ops = ls.get<Op[]>(OPS_KEY, []);
        setPending(unsent.length); setWaiting(ops.length);
        if (unsent.length) {
          const c = unsent[0];
          const q = new URLSearchParams({ id: c.id, take: String(c.take), seq: String(c.seq), mime: c.mime || "audio/mp4" });
          if (c.rt) { q.set("rt", String(c.rt)); q.set("ro", String(Math.round(c.ro ?? 0))); }
          if (c.q) q.set("q", c.q);
          let r: Response;
          try { r = await fetch(`/api/grabadora/chunk?${q}`, { method: "POST", body: c.blob }); }
          catch { setOnline(false); retry = true; break; }
          if (r.status === 401) { setMode("login"); break; }
          if (!r.ok && r.status !== 409) { retry = true; break; }
          if (r.status === 409) console.warn("pedazo rechazado", await r.text());
          // Kept on the iPad (video too) so the recording on screen can be played back; dropped when it is finished or discarded.
          setOnline(true); await putChunk({ ...c, sent: true }); continue;
        }
        const op = ops.find(() => true);
        if (op) {
          try {
            if (op.title) await api("title", { id: op.id, title: op.title }).catch((e) => { if ((e as { status?: number }).status !== 404) throw e; });
            await api("finish", { id: op.id });
          } catch (e) {
            const st = (e as { status?: number }).status;
            if (st === undefined || st >= 500) { setOnline(st !== undefined); retry = true; break; }
            if (st === 401) { setMode("login"); break; }
            // 404/409: nothing on the server to finish (no audio ever arrived) — drop it.
          }
          ls.set(OPS_KEY, ls.get<Op[]>(OPS_KEY, []).filter((o) => o.id !== op.id));
          if (cur.current?.id !== op.id) await dropRecording(op.id);
          setOnline(true); void refresh(); continue;
        }
        if (!pumpAgain.current) break;
      }
    } finally { pumping.current = false; }
    if (retry) setTimeout(() => { void pump(); }, 5000);
  }, [refresh]);

  // Keep the screen on while recording. Wake Lock alone is not reliable on the iPad (it is dropped, or missing in
  // a home-screen app on older iPadOS), so a tiny muted video also plays in a loop: a playing video keeps it awake.
  const keepAwake = useRef<HTMLVideoElement | null>(null);
  const lockScreen = useCallback(async () => {
    try {
      let v = keepAwake.current;
      if (!v) {
        v = document.createElement("video");
        v.src = "/grabadora/despierta.mp4"; v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.setAttribute("muted", "");
        v.style.cssText = "position:fixed;width:1px;height:1px;opacity:0.01;pointer-events:none;bottom:0;left:0";
        document.body.appendChild(v); keepAwake.current = v;
      }
      if (v.paused) await v.play().catch(() => {});
    } catch { /* fallback only */ }
    try { if ("wakeLock" in navigator && !wake.current) { wake.current = await navigator.wakeLock.request("screen"); wake.current.addEventListener("release", () => { wake.current = null; }); } } catch { /* not supported */ }
  }, []);
  const unlockScreen = () => { void wake.current?.release(); wake.current = null; keepAwake.current?.pause(); };

  // Mic level -> meter and waveform bars at the playhead.
  const meter = (s: MediaStream) => {
    try {
      audioCtx.current?.close().catch(() => {});
      const ctx = new AudioContext(); audioCtx.current = ctx; void ctx.resume().catch(() => {});
      const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      const tick = () => {
        // Peak level in dB, scaled against the loudest recent speech (like Voice Memos): normal talking fills
        // most of the height, silence stays a small bar, whatever the iPad's microphone gain is.
        an.getFloatTimeDomainData(buf); let pk = 0; for (const v of buf) { const a = Math.abs(v); if (a > pk) pk = a; }
        const db = 20 * Math.log10(pk + 1e-9);
        loud.current = Math.max(db, loud.current - 0.02, -36);           // slowly forgets a loud moment
        const floor = loud.current - 32;                                  // 32 dB below the loudest = silence
        const target = Math.pow(Math.max(0, Math.min(1, (db - floor) / (loud.current - floor + 1))), 1.3) * 0.95;
        level.current = target > level.current ? target : level.current * 0.7 + target * 0.3;
        const c = cur.current;
        if (c && rec.current && rec.current.state === "recording") {
          const i = Math.floor((recBase.current + Date.now() - takeStart.current) / PEAK_MS);
          while (c.peaks.length < i) c.peaks.push(c.peaks[c.peaks.length - 1] ?? 0);
          if (i !== lastPeak.current) { c.peaks[i] = level.current; lastPeak.current = i; } else c.peaks[i] = Math.max(c.peaks[i] ?? 0, level.current);
        }
        raf.current = requestAnimationFrame(tick);
      };
      cancelAnimationFrame(raf.current); tick();
    } catch { /* meter is optional */ }
  };

  const getStream = async (q?: Quality) => {
    const s0 = stream.current;
    const wantVideo = !!q, hasVideo = !!s0?.getVideoTracks().length;
    if (s0 && wantVideo === hasVideo && (!wantVideo || (streamQ.current === q && streamFacing.current === facingRef.current)) && s0.getAudioTracks().some((t) => t.readyState === "live" && !t.muted) && (!wantVideo || s0.getVideoTracks().some((t) => t.readyState === "live"))) { showPreview(s0); return s0; }
    s0?.getTracks().forEach((t) => t.stop());
    const Q = q ? QUALITIES[q] : null;
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
      ...(Q ? { video: { facingMode: { ideal: facingRef.current }, width: { ideal: Q.w }, height: { ideal: Q.h }, frameRate: { ideal: 30 } } } : {}),
    });
    showPreview(s);
    streamFacing.current = Q ? facingRef.current : undefined;
    void setupCamera(s);
    s.getAudioTracks().forEach((t) => { t.onended = () => onMicLost(); });
    stream.current = s; streamQ.current = q; meter(s); return s;
  };

  const showPreview = (s: MediaStream) => {
    const v = preview.current; if (!v) return;
    if (s.getVideoTracks().length) { if (v.srcObject !== s) { v.srcObject = s; void v.play().catch(() => {}); } } else v.srcObject = null;
  };

  /** Read what this camera can change and put back the zoom he left last time. */
  const setupCamera = async (s: MediaStream) => {
    const t = s.getVideoTracks()[0];
    if (!t) { setCaps(null); return; }
    const c = (typeof t.getCapabilities === "function" ? t.getCapabilities() : {}) as Record<string, unknown>;
    const rng = (v: unknown): Range | undefined => {
      const r = v as { min?: number; max?: number; step?: number } | undefined;
      return r && typeof r.min === "number" && typeof r.max === "number" && r.max > r.min ? { min: r.min, max: r.max, step: r.step || 0.1 } : undefined;
    };
    const z = rng(c.zoom);
    const next: CamCaps = {
      zoom: z ? { ...z, max: Math.min(z.max, Math.max(z.min + 0.5, ZOOM_MAX)) } : undefined,
      torch: Array.isArray(c.torch) ? c.torch.includes(true) : c.torch === true,
      focus: rng(c.focusDistance),
      focusModes: Array.isArray(c.focusMode) ? (c.focusMode as string[]) : undefined,
    };
    setCaps(next); setTorch(false); setFocusAuto(true);
    if (next.focusModes?.includes("continuous")) await t.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
    if (next.focus) setFocusDist((t.getSettings() as { focusDistance?: number }).focusDistance ?? next.focus.min);
    const saved = ls.get<CamPrefs>(CAM_KEY, {}).zoom?.[facingRef.current];
    if (next.zoom) {
      const want = saved && saved >= next.zoom.min && saved <= next.zoom.max ? saved : next.zoom.min;
      setZoom(want); if (want !== ((t.getSettings() as { zoom?: number }).zoom ?? next.zoom.min)) applyZoom(want, false, t, next.zoom);
    } else setZoom(1);
  };

  /** Zoom the camera itself, so the recording is closer too (not only the picture on screen). Calls are queued so a slide stays smooth. */
  const applyZoom = (z: number, save = true, track?: MediaStreamTrack, range?: Range) => {
    const r = range ?? caps?.zoom ?? null; const t = track ?? stream.current?.getVideoTracks()[0];
    const v = r ? Math.min(r.max, Math.max(r.min, z)) : z;
    setZoom(v); zoomWant.current = v;
    if (save) { const p = ls.get<CamPrefs>(CAM_KEY, {}); ls.set(CAM_KEY, { ...p, zoom: { ...p.zoom, [facingRef.current]: v } }); }
    if (!t || zoomBusy.current) return;
    const run = async () => {
      zoomBusy.current = true;
      try {
        while (zoomWant.current != null) { const w = zoomWant.current; zoomWant.current = null; await t.applyConstraints({ advanced: [{ zoom: w } as MediaTrackConstraintSet] }).catch(() => {}); }
      } finally { zoomBusy.current = false; }
    };
    void run();
  };

  const switchCamera = () => {
    if (cur.current) return; // never in the middle of a recording
    const f: Facing = facingRef.current === "user" ? "environment" : "user";
    facingRef.current = f; setFacing(f); setCaps(null);
    ls.set(CAM_KEY, { ...ls.get<CamPrefs>(CAM_KEY, {}), facing: f });
    if (kind === "video") getStream(quality).catch((e) => setMsg((e as Error).message));
  };

  const setLight = (on: boolean) => {
    const t = stream.current?.getVideoTracks()[0]; if (!t) return;
    setTorch(on); void t.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).catch(() => setTorch(false));
  };

  const setFocus = (auto: boolean, d?: number) => {
    const t = stream.current?.getVideoTracks()[0]; if (!t) return;
    setFocusAuto(auto); if (d != null) setFocusDist(d);
    const c = auto ? { focusMode: "continuous" } : { focusMode: "manual", ...(d != null ? { focusDistance: d } : {}) };
    void t.applyConstraints({ advanced: [c as MediaTrackConstraintSet] }).catch(() => {});
  };

  /** Two fingers on the picture: pinch to zoom, like the Camera app. */
  const pinchDist = (e: React.TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  const onPinchStart = (e: React.TouchEvent) => { if (e.touches.length === 2 && caps?.zoom) pinch.current = { d: pinchDist(e), z: zoom }; };
  const onPinchMove = (e: React.TouchEvent) => { const p = pinch.current; if (!p || e.touches.length !== 2) return; applyZoom(Math.round(p.z * (pinchDist(e) / p.d) * 10) / 10); };
  const onPinchEnd = () => { pinch.current = null; };

  const onMicLost = () => {
    void stopTake().catch(() => {});
    stream.current = null;
    setWarn("El micrófono se detuvo. Lo grabado está guardado; toca Reanudar para seguir.");
    setMode((m) => (m === "recording" ? "paused" : m));
  };

  /** Start a take: appended at the end (ref null) or recorded over the timeline from the playhead (ref = that point). */
  const startTake = async (ref: TakeRef | null) => {
    void audioCtx.current?.resume().catch(() => {});
    const c = cur.current!; const s = await getStream(c.video);
    const r = new MediaRecorder(s, { ...(c.mime && MediaRecorder.isTypeSupported(c.mime) ? { mimeType: c.mime } : {}), audioBitsPerSecond: c.video ? 128000 : 96000, ...(c.video ? { videoBitsPerSecond: QUALITIES[c.video].bps } : {}) });
    const before = compose(c.takes).length;
    c.take += 1; c.seq = 0;
    const t: TLTake = { n: c.take, durMs: 0, ref }; c.takes.push(t); liveTake.current = t;
    recBase.current = ref ? playhead.current : before; playhead.current = recBase.current; lastPeak.current = -1;
    const take = c.take; let seq = 0;
    r.ondataavailable = (ev) => {
      if (!ev.data || !ev.data.size) return;
      const q = { key: keyOf(c.id, take, seq), id: c.id, take, seq, blob: ev.data, sent: false, mime: c.mime, ...(c.video ? { q: c.video } : {}), ...(ref ? { rt: ref.take, ro: ref.offsetMs } : {}) }; seq += 1;
      c.seq = seq; saveCur(c);
      const pr = putChunk(q).then(() => pump()).finally(() => puts.current.delete(pr)); puts.current.add(pr);
    };
    stopped.current = new Promise((res) => { r.onstop = () => res(); });
    r.onerror = () => onMicLost();
    rec.current = r; takeStart.current = Date.now();
    r.start(SLICE_MS); saveCur(c); setMode("recording"); setWarn(""); void lockScreen();
  };

  const stopTake = async (endAt?: number) => {
    const r = rec.current; const end = endAt ?? Date.now();
    if (r && r.state !== "inactive") { r.stop(); await stopped.current; }
    rec.current = null;
    const c = cur.current, t = liveTake.current; liveTake.current = null;
    if (!c || !t || !r) return;
    t.durMs = end - takeStart.current;
    playhead.current = recBase.current + t.durMs;
    saveCur(c); syncClock();
    api("end-take", { id: c.id, take: t.n }).catch(() => {});
  };

  // ---- playback (from the chunks kept on the iPad) ----
  const takeUrl = async (n: number): Promise<string | null> => {
    const c = cur.current; if (!c) return null;
    const k = `${c.id}:${n}`; const have = urls.current.get(k); if (have) return have;
    const parts = (await chunksOf(c.id)).filter((q) => q.take === n).sort((a, b) => a.seq - b.seq);
    if (!parts.length) return null;
    const u = URL.createObjectURL(new Blob(parts.map((p) => p.blob), { type: c.mime.split(";")[0] || "audio/mp4" }));
    urls.current.set(k, u); return u;
  };
  const freeUrls = () => { for (const u of urls.current.values()) URL.revokeObjectURL(u); urls.current.clear(); };
  const stopPlay = () => { cancelAnimationFrame(playRaf.current); player.current?.pause(); review.current?.pause(); setPlaying(false); };
  const playPiece = async (p: Piece) => {
    const u = await takeUrl(p.take);
    if (!u) { stopPlay(); setMsg("Esa parte ya no está en este iPad, no la puedo reproducir."); return; }
    const a: HTMLMediaElement | null = cur.current?.video ? review.current : (player.current ??= new Audio());
    if (!a) { stopPlay(); return; }
    if (a.src !== u) {
      a.src = u;
      await new Promise<void>((res) => { const done = () => { a.removeEventListener("loadedmetadata", done); res(); }; a.addEventListener("loadedmetadata", done); a.load(); setTimeout(done, 3000); });
    }
    a.currentTime = (p.src0 + Math.max(0, playhead.current - p.t0)) / 1000;
    try { await a.play(); } catch { stopPlay(); return; }
    const step = () => {
      const ms = a.currentTime * 1000;
      if (ms >= p.src1 - 20 || a.ended) {
        const c = cur.current; const next = c ? pieceAt(compose(c.takes).pieces, pieceEnd(p)) : null;
        playhead.current = pieceEnd(p);
        if (next) { void playPiece(next); return; }
        stopPlay(); syncClock(); return;
      }
      playhead.current = p.t0 + (ms - p.src0); setPos(playhead.current);
      playRaf.current = requestAnimationFrame(step);
    };
    setPlaying(true); playRaf.current = requestAnimationFrame(step);
  };
  const onPlay = async () => {
    const c = cur.current; if (!c) return;
    if (playing) { stopPlay(); syncClock(); return; }
    const { pieces, length } = compose(c.takes);
    if (playhead.current >= length - 100) playhead.current = 0;
    const p = pieceAt(pieces, playhead.current); if (p) await playPiece(p);
  };
  const seek = (t: number) => { const c = cur.current; if (!c) return; playhead.current = Math.max(0, Math.min(compose(c.takes).length, t)); setPos(playhead.current); };

  // ---- buttons ----
  const onRecord = async () => {
    setMsg("");
    try {
      if (typeof MediaRecorder === "undefined") throw new Error("Este navegador no puede grabar. Usa Safari actualizado.");
      const vq = kind === "video" ? quality : undefined;
      await getStream(vq);
      cur.current = { id: newId(), mime: pickMime(!!vq) || (vq ? "video/mp4" : "audio/mp4"), take: 0, seq: 0, startedAt: new Date().toISOString(), takes: [], peaks: [], ...(vq ? { video: vq } : {}) };
      setIsVideo(!!vq); playhead.current = 0; saveCur(cur.current); syncClock();
      api("start", { id: cur.current.id, mime: cur.current.mime, title, quality: vq }).catch(() => { /* offline: the first chunk creates it */ });
      await startTake(null);
    } catch (e) { setMsg((e as Error).name === "NotAllowedError" ? (kind === "video" ? "Permite la cámara y el micrófono para ofirsegal.app en los ajustes del iPad." : "Permite el micrófono para ofirsegal.app en los ajustes del iPad.") : (e as Error).message); }
  };
  const onPause = async () => { await stopTake(); setMode("paused"); unlockScreen(); };
  /** Voice Memos behaviour: at the end it continues; anywhere earlier it records over what follows. */
  const onContinue = async () => {
    const c = cur.current; if (!c) return;
    stopPlay(); setMsg("");
    const { pieces, length } = compose(c.takes);
    if (c.video) playhead.current = length; // video: always continues at the end (no replacing)
    const ref = !c.video && playhead.current < length - 150 ? locate(pieces, playhead.current) : null;
    try { await startTake(ref); } catch (e) { setMsg((e as Error).message); }
  };

  const onFinish = async () => {
    const c = cur.current; if (!c) return;
    stopPlay();
    if (rec.current) await stopTake();
    unlockScreen();
    await Promise.allSettled([...puts.current]); // the last piece must be on the iPad before "finish" is queued
    if (!c.takes.some((t) => t.durMs > 0)) { setMsg("No hay nada grabado."); return; }
    ls.set(OPS_KEY, [...ls.get<Op[]>(OPS_KEY, []).filter((o) => o.id !== c.id), { id: c.id, title: title.trim() || undefined }]);
    cur.current = null; saveCur(null); freeUrls(); setTitle(""); playhead.current = 0; syncClock(); setIsVideo(false); setKind("audio"); setFull(false);
    setMode("idle");
    setMsg(navigator.onLine ? "Guardada. Se termina de subir y Claude la clasificará." : "Guardada en el iPad. Sin internet: se sube sola cuando vuelva la conexión (abre la grabadora con internet).");
    void pump();
  };

  /** Throw away the recording on screen: its pieces on the iPad, the queued upload and what reached the server. */
  const discardCurrent = async () => {
    const c = cur.current; if (!c) return; const wasVideo = !!c.video;
    stopPlay(); if (rec.current) await stopTake().catch(() => {});
    unlockScreen(); await Promise.allSettled([...puts.current]);
    ls.set(OPS_KEY, ls.get<Op[]>(OPS_KEY, []).filter((o) => o.id !== c.id));
    await dropRecording(c.id); api("delete", { id: c.id }).catch(() => {});
    cur.current = null; saveCur(null); freeUrls(); setTitle(""); playhead.current = 0; syncClock(); setAsk(null); setIsVideo(false); setKind(wasVideo ? "video" : "audio");
    setMode("idle"); setMsg("Grabación descartada."); void pump(); void refresh();
  };
  const askDiscard = () => setAsk({
    title: "¿Descartar esta grabación?", text: "Se borra del iPad y del servidor. No se puede recuperar.",
    options: [{ label: "Descartar grabación", danger: true, run: discardCurrent }],
  });
  const hideRec = (id: string) => { ls.set(HIDDEN_KEY, [...new Set([...ls.get<string[]>(HIDDEN_KEY, []), id])]); setHidden(ls.get<string[]>(HIDDEN_KEY, [])); setAsk(null); };
  const deleteRec = async (r: RecV) => {
    setAsk(null);
    try {
      await api("delete", { id: r.id });
      ls.set(OPS_KEY, ls.get<Op[]>(OPS_KEY, []).filter((o) => o.id !== r.id)); await dropRecording(r.id);
      setMsg("Grabación borrada del servidor."); void refresh();
    } catch (e) { setMsg((e as Error).message); }
  };
  const sendMail = (r: RecV) => {
    const again = !!r.correo?.enviadoAt;
    if (again && !confirm("El correo de esta clase ya salió. ¿Mandarlo otra vez a la misma lista?")) return;
    void api("correo", { id: r.id, reenviar: again }).then(refresh).catch((e) => setMsg(e.message));
  };
  const askDelete = (r: RecV) => {
    const done = r.status === "procesada";
    setAsk({
      title: `¿De dónde borro "${r.title || when(r.createdAt)}"?`,
      text: done
        ? "Ya está procesada: lo que se guardó en Drive o se publicó en el sitio no se borra desde aquí. Para quitarlo de ahí, pídeselo a Claude."
        : "Si la borras del servidor, Claude ya no la va a procesar.",
      options: [
        { label: "Solo ocultarla en este iPad", run: () => hideRec(r.id) },
        { label: done ? "Borrarla de la bandeja del servidor" : "Borrarla del servidor (audio y transcripción)", danger: true, run: () => deleteRec(r) },
      ],
    });
  };

  const continueOrphan = async () => {
    if (!orphan) return; cur.current = orphan; setOrphan(null);
    setIsVideo(!!orphan.video); playhead.current = compose(orphan.takes).length; syncClock(); setMode("paused");
  };
  const finishOrphan = async () => { if (!orphan) return; cur.current = orphan; setOrphan(null); await onFinish(); };
  const discardOrphan = async () => {
    if (!orphan) return;
    await dropRecording(orphan.id); api("delete", { id: orphan.id }).catch(() => {});
    saveCur(null); setOrphan(null); void pump(); void refresh();
  };

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api("login", { password: pw }); ls.set(AUTH_KEY, true); setPw(""); setMsg(""); setMode("idle"); void refresh(); void pump(); } catch (er) { setMsg((er as Error).message); }
  };

  // Start-up: offline support, list, resume uploads, detect an unfinished recording.
  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/grabadora/sw.js", { scope: "/grabadora" }).catch(() => {});
    void (async () => {
      const ok = await refresh(); if (!ok) return;
      void pump();
      const c = loadCur();
      if (c) {
        const j = await api(`get?id=${encodeURIComponent(c.id)}`, undefined, "GET").catch((e) => ((e as { status?: number }).status === 404 ? { rec: null } : null));
        const queued = ls.get<Op[]>(OPS_KEY, []).some((o) => o.id === c.id);
        if (queued || (j && j.rec && j.rec.status !== "grabando")) saveCur(null);
        else if (c.takes.some((t) => t.durMs > 0)) setOrphan(c);
        else saveCur(null);
      }
    })();
    const on = () => { setOnline(true); void pump(); void refresh(); }; const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    const iv = setInterval(() => { void refresh(); void pump(); }, 20000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(iv); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the microphone between recordings (no new permission prompt); let it go when the app is in the background and idle.
  useEffect(() => {
    setHidden(ls.get<string[]>(HIDDEN_KEY, []));
    const pf = ls.get<{ kind?: "audio" | "video"; quality?: Quality }>(PREFS_KEY, {});
    if (pf.quality && QUALITIES[pf.quality]) setQuality(pf.quality); // always opens in audio mode
    const cp = ls.get<CamPrefs>(CAM_KEY, {});
    if (cp.facing === "user" || cp.facing === "environment") { facingRef.current = cp.facing; setFacing(cp.facing); }
    const away = () => {
      if (document.visibilityState === "visible" || cur.current) return;
      stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null;
      cancelAnimationFrame(raf.current); audioCtx.current?.close().catch(() => {}); audioCtx.current = null;
    };
    const wakeCtx = () => { void audioCtx.current?.resume().catch(() => {}); };
    document.addEventListener("visibilitychange", away); window.addEventListener("pointerdown", wakeCtx);
    return () => { document.removeEventListener("visibilitychange", away); window.removeEventListener("pointerdown", wakeCtx); };
  }, []);

  // Clock while recording + checks when the app comes back to the front.
  useEffect(() => {
    if (mode !== "recording") return;
    const iv = setInterval(() => {
      const t = liveTake.current; if (!t) return;
      t.durMs = Date.now() - takeStart.current; playhead.current = recBase.current + t.durMs; syncClock();
    }, 100);
    // The lock can be dropped without notice (a call, a notification, low power): ask for it again every few seconds.
    const keep = setInterval(() => { if (document.visibilityState === "visible" && (!wake.current || keepAwake.current?.paused)) void lockScreen(); }, 5000);
    const vis = () => {
      if (document.visibilityState !== "visible") {
        // The iPad stops the microphone of a web app when the screen goes off or another app opens:
        // close the take right now so what was said is saved and the timeline doesn't count the time away.
        const at = Date.now();
        void stopTake(at).catch(() => {});
        setWarn("La grabación se pausó al apagar la pantalla o salir de la app. Lo grabado está guardado; toca Reanudar para seguir.");
        setMode("paused"); return;
      }
      void lockScreen(); void pump();
      if (!rec.current || rec.current.state === "inactive" || !stream.current?.getAudioTracks().some((t) => t.readyState === "live")) onMicLost();
    };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(iv); clearInterval(keep); document.removeEventListener("visibilitychange", vis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Waveform: bars scroll past a fixed line in the middle, like Voice Memos.
  const active = mode === "recording" || mode === "paused";
  useEffect(() => { if (active && isVideo && stream.current) showPreview(stream.current); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [active, isVideo]);
  // Video mode before recording: show the camera so he can frame himself; recording starts only on the red button.
  const camIdle = !active && mode !== "loading" && mode !== "login" && kind === "video";
  useEffect(() => {
    if (!camIdle) {
      if (!active && kind === "audio" && stream.current?.getVideoTracks().length) { stream.current.getTracks().forEach((t) => t.stop()); stream.current = null; setCaps(null); }
      if (!active && kind === "audio") setFull(false);
      return;
    }
    const open = () => { if (document.visibilityState === "visible") getStream(quality).catch((e) => setMsg((e as Error).name === "NotAllowedError" ? "Permite la cámara y el micrófono para ofirsegal.app en los ajustes del iPad." : (e as Error).message)); };
    open(); document.addEventListener("visibilitychange", open);
    return () => document.removeEventListener("visibilitychange", open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camIdle, quality, active, kind]);
  useEffect(() => {
    if (!active) return;
    let id = 0; let colors: { ink: string; dim: string } | null = null;
    const draw = () => {
      const cv = canvas.current; const c = cur.current;
      if (cv && c) {
        const dpr = window.devicePixelRatio || 1; const w = cv.clientWidth, h = cv.clientHeight;
        if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const g = cv.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
        if (!colors) { const css = getComputedStyle(cv); colors = { ink: css.getPropertyValue("--wave").trim() || "#15223f", dim: css.getPropertyValue("--wave-dim").trim() || "#9aa0ad" }; }
        const { ink, dim } = colors; const red = "#c0392b";
        // While recording, move with the real clock on every frame (not only when the timer ticks), so it scrolls smoothly.
        const live = rec.current && rec.current.state === "recording" ? recBase.current + Date.now() - takeStart.current : null;
        const ph = live ?? playhead.current;
        const mid = w / 2, length = Math.max(compose(c.takes).length, live ?? 0), base = h - 18, top = 6, amp = base - top;
        // time marks every 5 s
        g.fillStyle = dim; g.font = "11px system-ui"; g.textAlign = "center";
        const first = Math.ceil((ph - (mid / PX_PER_PEAK) * PEAK_MS) / 5000) * 5000;
        for (let t = Math.max(0, first); t <= ph + (mid / PX_PER_PEAK) * PEAK_MS; t += 5000) {
          const x = mid + ((t - ph) / PEAK_MS) * PX_PER_PEAK; g.fillRect(x, base + 2, 1, 4); g.fillText(fmt(t), x, h - 2);
        }
        const i0 = Math.max(0, Math.floor((ph - (mid / PX_PER_PEAK) * PEAK_MS) / PEAK_MS)), i1 = Math.min(Math.ceil(length / PEAK_MS), Math.ceil((ph + (mid / PX_PER_PEAK) * PEAK_MS) / PEAK_MS));
        for (let i = i0; i < i1; i++) {
          const x = mid + ((i * PEAK_MS - ph) / PEAK_MS) * PX_PER_PEAK; const v = Math.max(0.03, c.peaks[i] ?? 0.03);
          const bh = Math.max(2, v * amp); g.fillStyle = i * PEAK_MS < ph ? ink : dim;
          const bw = PX_PER_PEAK - 2, y = top + (amp - bh) / 2;
          if (g.roundRect) { g.beginPath(); g.roundRect(x, y, bw, bh, bw / 2); g.fill(); } else g.fillRect(x, y, bw, bh);
        }
        g.fillStyle = red; g.fillRect(mid - 1, 0, 2, base); g.beginPath(); g.arc(mid, 3, 4, 0, Math.PI * 2); g.fill();
      }
      id = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [active]);

  // Video paused: show the recorded frame at the playhead (from the pieces kept on the iPad).
  useEffect(() => {
    if (mode !== "paused" || !isVideo || playing) return;
    const t = setTimeout(async () => {
      const c = cur.current, v = review.current; if (!c || !v) return;
      const p = pieceAt(compose(c.takes).pieces, Math.min(playhead.current, compose(c.takes).length - 50)); if (!p) return;
      const u = await takeUrl(p.take); if (!u) return;
      if (v.src !== u) { v.src = u; await new Promise<void>((res) => { const done = () => { v.removeEventListener("loadedmetadata", done); res(); }; v.addEventListener("loadedmetadata", done); v.load(); setTimeout(done, 3000); }); }
      try { v.currentTime = (p.src0 + Math.max(0, playhead.current - p.t0)) / 1000; } catch { /* not seekable yet */ }
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isVideo, pos, playing]);

  const onDown = (e: React.PointerEvent) => { if (mode !== "paused") return; stopPlay(); drag.current = { x: e.clientX, t: playhead.current }; (e.target as Element).setPointerCapture(e.pointerId); };
  const onMove = (e: React.PointerEvent) => { const d = drag.current; if (!d) return; seek(d.t - ((e.clientX - d.x) / PX_PER_PEAK) * PEAK_MS); };
  const onUp = () => { drag.current = null; syncClock(); };

  const atEnd = isVideo || pos >= len - 150;
  const fileUrl = (r: RecV, f: FileV, dl = false) => `/api/grabadora/archivo?id=${encodeURIComponent(r.id)}&k=${encodeURIComponent(f.key)}${dl ? "&dl=1" : ""}`;
  const fileType = (f: FileV): "pdf" | "text" | "video" | "audio" => f.kind === "video" ? "video" : f.kind === "audio" ? "audio" : f.kind === "asr" || /\.(md|txt)$/i.test(f.name) ? "text" : "pdf";
  const openFile = async (r: RecV, f: FileV) => {
    const type = fileType(f), url = fileUrl(r, f);
    if (type !== "text") { setViewing({ url, type, name: f.name, dl: () => void saveFile(r, f) }); return; }
    setViewing({ url, type, name: f.name, text: "Cargando…" });
    try { const res = await fetch(url); setViewing({ url, type, name: f.name, text: res.ok ? await res.text() : "No se pudo abrir." }); }
    catch { setViewing({ url, type, name: f.name, text: "Sin internet: no se pudo abrir." }); }
  };
  /** Download: the iPad's share sheet (Guardar en Archivos) when it can take the file, else a plain download. */
  const saveFile = async (r: RecV, f: FileV) => {
    const url = fileUrl(r, f, true);
    if (f.kind !== "video" && typeof navigator.canShare === "function") {
      try {
        setMsg(`Preparando ${f.name}…`);
        const res = await fetch(url); if (!res.ok) throw new Error("No se pudo descargar.");
        const blob = await res.blob();
        const file = new File([blob], f.name, { type: blob.type || "application/octet-stream" });
        setMsg("");
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: f.name }).catch(() => {}); return; }
      } catch (e) { setMsg((e as Error).message); return; }
    }
    const a = document.createElement("a"); a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
  };
  const savePrefs = (k: "audio" | "video", q: Quality) => { setKind(k); setQuality(q); ls.set(PREFS_KEY, { kind: k, quality: q }); };
  return (
    <div className="grab">
      <style>{CSS + pdfViewerCss}</style>
      <header className="grab-top">
        <span className="grab-brand">Grabadora</span>
        <span className={`grab-net ${online ? "" : "off"}`}>
          {!online ? `Sin internet · ${pending + waiting ? "se sube al volver" : "grabando en el iPad"}` : pending ? `Subiendo ${pending}…` : waiting ? "Terminando de subir…" : "Todo guardado"}
        </span>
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
            <b>Hay una grabación sin terminar</b> ({fmt(compose(orphan.takes).length)}, empezó {when(orphan.startedAt)}).
            <div className="grab-row">
              <button className="grab-btn primary" onClick={continueOrphan}>Abrir y seguir</button>
              <button className="grab-btn" onClick={finishOrphan}>Terminar</button>
              <button className="grab-btn danger" onClick={discardOrphan}>Descartar</button>
            </div>
          </div>
        )}

        <section className="grab-main">
          {((active && isVideo) || camIdle) && (
            <div className={`grab-cam ${full ? "full" : ""}`}>
              <div className="grab-view">
                <video ref={(v) => { preview.current = v; if (v && stream.current) showPreview(stream.current); }} className={`grab-preview ${facing === "environment" ? "rear" : ""}`} muted playsInline autoPlay style={{ display: mode === "paused" ? "none" : undefined }}
                  onTouchStart={onPinchStart} onTouchMove={onPinchMove} onTouchEnd={onPinchEnd} onTouchCancel={onPinchEnd} />
                {mode === "paused" && <video ref={review} className="grab-preview review" playsInline preload="auto" />}
                {mode !== "paused" && caps?.zoom && <span className="grab-zoomtag">{fmtZoom(zoom)}</span>}
              </div>
              {mode !== "paused" && (
                <div className={`grab-camctl ${full ? "on-full" : ""}`}>
                  {caps?.zoom && (<>
                    <div className="grab-zoomsteps" role="group" aria-label="Acercar">
                      {ZOOM_STEPS.filter((z) => z >= caps.zoom!.min - 0.01 && z <= caps.zoom!.max + 0.01).map((z) => (
                        <button key={z} className={Math.abs(zoom - z) < 0.05 ? "on" : ""} onClick={() => applyZoom(z)}>{fmtZoom(z)}</button>
                      ))}
                    </div>
                    <input className="grab-zoom" type="range" min={caps.zoom.min} max={caps.zoom.max} step={0.1} value={zoom} onChange={(e) => applyZoom(Number(e.target.value))} aria-label="Zoom" />
                  </>)}
                  <div className="grab-row tight">
                    {!active && <button className="grab-btn small-btn" onClick={switchCamera}>{facing === "user" ? "Usar cámara de atrás" : "Usar cámara de enfrente"}</button>}
                    {caps?.torch && <button className={`grab-btn small-btn ${torch ? "primary" : ""}`} onClick={() => setLight(!torch)}>{torch ? "Apagar luz" : "Prender luz"}</button>}
                    {caps?.focus && <button className={`grab-btn small-btn ${focusAuto ? "primary" : ""}`} onClick={() => setFocus(!focusAuto, focusAuto ? focusDist : undefined)}>{focusAuto ? "Enfoque automático" : "Enfoque a mano"}</button>}
                    {!full && <button className="grab-btn small-btn" onClick={() => setFull(true)}>Pantalla completa</button>}
                  </div>
                  {caps?.focus && !focusAuto && <input className="grab-zoom" type="range" min={caps.focus.min} max={caps.focus.max} step={caps.focus.step} value={focusDist} onChange={(e) => setFocus(false, Number(e.target.value))} aria-label="Enfoque" />}
                  {caps && !caps.zoom && <p className="grab-hint">Esta cámara no deja acercar desde la página.</p>}
                  {!full && !active && (caps?.zoom || facing === "user") && <p className="grab-hint">{caps?.zoom ? "Con dos dedos sobre la imagen también puedes acercar. " : ""}{facing === "user" ? "La cámara de atrás enfoca sola y se ve más nítida." : ""}</p>}
                </div>
              )}
              {mode === "paused" && !full && <button className="grab-btn small-btn" onClick={() => setFull(true)}>Pantalla completa</button>}
              {full && (
                <div className="grab-fsbar">
                  <span className={`grab-fsclock ${mode === "recording" ? "on" : ""}`}>{active ? fmtTenths(pos) : "00:00"}</span>
                  {!active && <button className="grab-rec mini" onClick={onRecord} aria-label="Grabar"><span /></button>}
                  {mode === "recording" && <button className="grab-big pause mini" onClick={onPause} aria-label="Pausar"><span /></button>}
                  {mode === "paused" && <button className="grab-btn" onClick={() => { stopPlay(); seek(playhead.current - 15000); }}>−15 s</button>}
                  {mode === "paused" && <button className="grab-btn" onClick={onPlay}>{playing ? "Detener" : "▶ Ver"}</button>}
                  {mode === "paused" && <button className="grab-big mini" onClick={onContinue} aria-label="Reanudar"><span /></button>}
                  {mode === "paused" && <button className="grab-btn primary" onClick={onFinish}>Terminar</button>}
                  <button className="grab-btn" onClick={() => setFull(false)}>Salir</button>
                </div>
              )}
            </div>
          )}
          {!active && (<>
            <div className="grab-clock">00:00</div>
            <div className="grab-state">Lista para grabar</div>
            {kind === "audio" && <button className="grab-btn small-btn" onClick={() => savePrefs("video", quality)}>Cambiar a video</button>}
            {kind === "video" && (<>
              <button className="grab-btn small-btn" onClick={() => savePrefs("audio", quality)}>Volver a solo audio</button><br />
              <div className="grab-seg" role="group" aria-label="Calidad del video">
                {(Object.keys(QUALITIES) as Quality[]).map((q) => <button key={q} className={quality === q ? "on" : ""} onClick={() => savePrefs("video", q)}>{QUALITIES[q].label}</button>)}
              </div>
              <p className="grab-hint">{QUALITIES[quality].perHour}. Se va subiendo mientras grabas y se guarda solo en tu Drive, no en el sitio.</p>
            </>)}
            <input className="grab-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (opcional)" aria-label="Título" />
            <button className="grab-rec" onClick={onRecord} aria-label="Grabar"><span /></button>
          </>)}

          {active && (<>
            <div className={`grab-clock ${mode === "recording" ? "on" : ""}`}>{fmtTenths(pos)}</div>
            <div className="grab-state">{mode === "recording" ? (liveTake.current?.ref ? "Reemplazando" : "Grabando") : playing ? "Reproduciendo" : `En pausa · dura ${fmt(len)}`}</div>
            <canvas ref={canvas} className={`grab-wave ${mode === "paused" ? "scrub" : ""}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
              aria-label="Línea de la grabación: desliza para ir a otro punto" />
            {mode === "paused" && <p className="grab-hint">{isVideo ? "Desliza la línea para ver lo grabado. Reanudar sigue grabando al final." : "Desliza la onda para ir a cualquier punto."}</p>}
            {warn && <p className="grab-alert" role="alert">{warn}</p>}

            {mode === "paused" && (
              <div className="grab-row">
                <button className="grab-btn" onClick={() => { stopPlay(); seek(playhead.current - 15000); }} aria-label="Atrás 15 segundos">−15 s</button>
                <button className="grab-btn" onClick={onPlay}>{playing ? "Detener" : isVideo ? "▶ Ver" : "▶ Escuchar"}</button>
                <button className="grab-btn" onClick={() => { stopPlay(); seek(playhead.current + 15000); }} aria-label="Adelante 15 segundos">+15 s</button>
              </div>
            )}

            <div className="grab-controls">
              {mode === "recording"
                ? <button className="grab-big pause" onClick={onPause} aria-label="Pausar"><span /></button>
                : <button className="grab-big" onClick={onContinue} aria-label={atEnd ? "Reanudar" : "Reemplazar"}><span /></button>}
              <div className="grab-biglabel">{mode === "recording" ? "Pausar" : atEnd ? "Reanudar" : "Reemplazar"}</div>
            </div>
            <div className="grab-row">
              <button className="grab-btn primary wide" onClick={onFinish}>Terminar</button>
            </div>
            <div className="grab-row"><button className="grab-btn ghost-danger" onClick={askDiscard}>Descartar grabación</button></div>
            {mode === "paused" && <input className="grab-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (opcional)" aria-label="Título" />}
          </>)}
          {msg && <p className="grab-msg" role="status">{msg}</p>}
        </section>

        <section className="grab-list">
          <h2>Grabaciones</h2>
          {waiting > 0 && <div className="grab-card grab-warn">{waiting === 1 ? "1 grabación guardada en el iPad" : `${waiting} grabaciones guardadas en el iPad`}, esperando subir.</div>}
          {!recs.length && !waiting && <p className="grab-muted">Todavía no hay grabaciones.</p>}
          {hidden.length > 0 && recs.some((r) => hidden.includes(r.id)) && <button className="grab-btn small-btn" onClick={() => { ls.set(HIDDEN_KEY, []); setHidden([]); }}>Mostrar ocultas</button>}
          {recs.filter((r) => !hidden.includes(r.id)).map((r) => (
            <div key={r.id} className="grab-card">
              <div className="grab-row spread">
                <b>{r.title || when(r.createdAt)}</b>
                <span className={`grab-tag s-${r.status}`}>{STATUS[r.status] ?? r.status}</span>
              </div>
              <div className="grab-muted small">{when(r.createdAt)}{r.durationMs ? ` · ${fmt(r.durationMs)}` : ""}{r.folderName ? ` · ${r.folderName}` : ""}</div>
              {r.video && <div className="small">Video {r.video.quality}p · {fmtBytes(r.video.bytes)}{r.video.drive === "lista" ? " · guardado en Drive" : r.video.drive === "subiendo" ? " · subiendo a Drive…" : r.video.drive === "error" ? " · no se pudo guardar en Drive, Claude lo reintenta" : " · se guarda en Drive al clasificarlo"}</div>}
              {r.nota && <div className="small">{r.nota}</div>}
              {r.error && <div className="small grab-err">{r.error}</div>}
              {r.audioUrl && <audio controls preload="none" src={r.audioUrl} />}
              {!!r.files?.length && (
                <div className="grab-files">
                  {r.files.map((f) => (
                    <div key={f.key} className="grab-file">
                      <span className="grab-file-name"><b>{f.label}</b><span className="grab-muted small">{f.name}</span></span>
                      <button className="grab-btn small-btn" onClick={() => void openFile(r, f)}>Ver</button>
                      <button className="grab-btn small-btn" onClick={() => void saveFile(r, f)}>Descargar</button>
                    </div>
                  ))}
                </div>
              )}
              {r.status === "procesada" && <CorreoLine r={r} />}
              <div className="grab-row left">
                {r.status === "procesada" && !r.correoFalta && r.correo?.estado !== "enviando" && <button className="grab-btn small-btn" onClick={() => sendMail(r)}>{r.correo?.enviadoAt ? "Reenviar correo" : "Enviar correo"}</button>}
                {r.status === "error" && !r.busy && <button className="grab-btn" onClick={() => api("retry", { id: r.id }).then(refresh).catch((e) => setMsg(e.message))}>Reintentar</button>}
                {!r.busy && r.status !== "subiendo" && r.status !== "transcribiendo" && <button className="grab-btn small-btn" onClick={() => askDelete(r)}>Borrar</button>}
              </div>
            </div>
          ))}
        </section>
      </>)}

      {viewing?.type === "pdf" && <PdfViewer url={viewing.url} name={viewing.name} onClose={() => setViewing(null)} onDownload={viewing.dl} />}
      {viewing && viewing.type !== "pdf" && (
        <div className="grab-viewer" role="dialog" aria-modal="true">
          <div className="grab-viewer-top">
            <b className="grab-viewer-name">{viewing.name}</b>
            <button className="grab-btn small-btn" onClick={() => setViewing(null)}>Cerrar</button>
          </div>
          <div className="grab-viewer-body">
            {viewing.type === "video" && <video src={viewing.url} controls playsInline autoPlay />}
            {viewing.type === "audio" && <audio src={viewing.url} controls autoPlay />}
            {viewing.type === "text" && <pre dir="auto">{viewing.text}</pre>}
          </div>
        </div>
      )}

      {ask && (
        <div className="grab-sheet" role="dialog" aria-modal="true" onClick={() => setAsk(null)}>
          <div className="grab-card grab-sheet-box" onClick={(e) => e.stopPropagation()}>
            <h3>{ask.title}</h3>
            <p className="grab-muted">{ask.text}</p>
            {ask.options.map((o) => <button key={o.label} className={`grab-btn wide ${o.danger ? "danger" : ""}`} onClick={() => void o.run()}>{o.label}</button>)}
            <button className="grab-btn wide" onClick={() => setAsk(null)}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}

const CSS = `
.grab{position:fixed;inset:0;z-index:1000;overflow-y:auto;background:var(--bg,#f5efe0);color:var(--text,#232a3b);font-family:var(--font-ui,system-ui);padding:calc(env(safe-area-inset-top) + 12px) 16px calc(env(safe-area-inset-bottom) + 40px);--wave:var(--ink,#15223f);--wave-dim:#a7abb6}
.grab-top{display:flex;justify-content:space-between;align-items:center;max-width:720px;margin:0 auto 8px}
.grab-brand{font-family:var(--font-display,Georgia);font-size:1.6rem;font-weight:700;color:var(--ink,#15223f)}
.grab-net{font-size:.85rem;color:var(--muted,#5c5f6b)}.grab-net.off{color:var(--danger,#8e2f2f);font-weight:600}
.grab-main{max-width:720px;margin:0 auto;text-align:center;padding:20px 0 8px}
.grab-clock{font-size:clamp(3rem,12vw,5rem);font-variant-numeric:tabular-nums;font-weight:300;color:var(--ink,#15223f)}
.grab-clock.on{color:var(--danger,#8e2f2f)}
.grab-state{color:var(--muted,#5c5f6b);margin-bottom:12px}
.grab-wave{display:block;width:100%;height:150px;margin:6px 0 2px;touch-action:none;border-top:1px solid var(--line,#ddd);border-bottom:1px solid var(--line,#ddd)}
.grab-wave.scrub{cursor:grab}
.grab-hint{font-size:.82rem;color:var(--muted,#5c5f6b);margin:4px 0 6px}
.grab-rec{width:120px;height:120px;border-radius:50%;border:6px solid var(--ink,#15223f);background:transparent;display:grid;place-items:center;margin:18px auto;cursor:pointer}
.grab-rec span{width:78px;height:78px;border-radius:50%;background:#c0392b;display:block}
.grab-rec:active span{transform:scale(.94)}
.grab-controls{margin:14px auto 4px;display:grid;justify-items:center;gap:6px}
.grab-big{width:96px;height:96px;border-radius:50%;border:5px solid var(--ink,#15223f);background:transparent;display:grid;place-items:center;cursor:pointer}
.grab-big span{width:62px;height:62px;border-radius:50%;background:#c0392b;display:block;transition:all .15s}
.grab-big.pause span{width:38px;height:38px;border-radius:8px}
.grab-biglabel{font-weight:600;color:var(--ink,#15223f)}
.grab-row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin:10px 0}
.grab-seg{display:inline-flex;border:1px solid var(--line-strong,#bbb);border-radius:12px;overflow:hidden;margin:6px 4px}
.grab-seg button{border:0;background:var(--surface,#fff);color:var(--ink,#15223f);padding:10px 14px;font-size:.95rem;cursor:pointer}
.grab-seg button+button{border-left:1px solid var(--line-strong,#bbb)}
.grab-seg button.on{background:var(--ink,#15223f);color:var(--on-ink,#fff)}
.grab-preview{width:100%;max-width:560px;max-height:62vh;height:auto;margin:0 auto 8px;border-radius:12px;background:#000;object-fit:contain;transform:scaleX(-1);display:block}
.grab-cam{text-align:center;margin-bottom:8px}
.grab-files{display:flex;flex-direction:column;gap:6px;margin-top:8px;border-top:1px solid rgba(0,0,0,.08);padding-top:8px}
.grab-file{display:flex;align-items:center;gap:8px}
.grab-file-name{flex:1;min-width:0;display:flex;flex-direction:column}
.grab-file-name .small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grab-viewer{position:fixed;inset:0;z-index:60;background:#fff;display:flex;flex-direction:column}
.grab-viewer-top{display:flex;align-items:center;gap:10px;padding:12px 16px;padding-top:calc(12px + env(safe-area-inset-top));border-bottom:1px solid #ddd}
.grab-viewer-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grab-viewer-body{flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;display:flex}
.grab-viewer-body iframe{flex:1;border:0;width:100%;height:100%}
.grab-viewer-body video{width:100%;max-height:100%;background:#000}
.grab-viewer-body audio{margin:24px auto}
.grab-viewer-body pre{white-space:pre-wrap;font:16px/1.6 inherit;font-family:inherit;padding:16px 20px;margin:0;width:100%}
.grab-preview.review,.grab-preview.rear{transform:none}
.grab-view{position:relative;max-width:560px;margin:0 auto}
.grab-view .grab-preview{touch-action:pan-x pan-y}
.grab-cam.full .grab-zoomtag{display:none}
.grab-zoomtag{position:absolute;top:10px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,.55);color:#fff;border-radius:999px;padding:3px 10px;font-size:.85rem;font-variant-numeric:tabular-nums;pointer-events:none}
.grab-camctl{max-width:560px;margin:0 auto 6px;display:grid;gap:6px;justify-items:center}
.grab-zoomsteps{display:inline-flex;gap:6px;background:rgba(0,0,0,.06);border-radius:999px;padding:4px}
.grab-zoomsteps button{border:0;background:transparent;color:var(--ink,#15223f);border-radius:999px;min-width:46px;height:36px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer}
.grab-zoomsteps button.on{background:var(--ink,#15223f);color:var(--on-ink,#fff)}
.grab-zoom{width:100%;max-width:420px;height:32px;accent-color:var(--ink,#15223f)}
.grab-row.tight{margin:2px 0;gap:8px}
.grab-camctl.on-full{position:absolute;top:0;left:0;right:0;max-width:none;margin:0;padding:calc(12px + env(safe-area-inset-top)) 16px 18px;background:linear-gradient(rgba(0,0,0,.6),transparent);z-index:2}
.grab-camctl.on-full .grab-zoomsteps{background:rgba(0,0,0,.45)}
.grab-camctl.on-full .grab-zoomsteps button{color:#fff}
.grab-camctl.on-full .grab-zoomsteps button.on{background:#fff;color:#000}
.grab-camctl.on-full .grab-zoom{accent-color:#fff}
.grab-camctl.on-full .grab-hint{color:#fff}
.grab-cam.full .grab-view{flex:1;max-width:none;width:100%;height:100%;margin:0;display:flex}
.grab-cam.full{position:fixed;inset:0;z-index:50;background:#000;margin:0;display:flex;flex-direction:column}
.grab-cam.full .grab-preview{flex:1;max-width:none;width:100%;height:100%;border-radius:0;aspect-ratio:auto;object-fit:contain;margin:0}
.grab-fsbar{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;gap:16px;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:linear-gradient(transparent,rgba(0,0,0,.65))}
.grab-fsclock{color:#fff;font-variant-numeric:tabular-nums;font-size:22px;min-width:84px}
.grab-fsclock.on{color:#ff6b5e}
.grab-rec.mini,.grab-big.mini{width:72px;height:72px;margin:0;border-color:#fff}
.grab-rec.mini span{width:50px;height:50px}
.grab-big.mini span{width:44px;height:44px}
.grab-big.pause.mini span{width:28px;height:28px}
.grab-row.left{justify-content:flex-start;margin:8px 0 0}
.grab-btn.small-btn{padding:7px 12px;font-size:.9rem}
.grab-btn.ghost-danger{background:transparent;border-color:transparent;color:var(--danger,#8e2f2f);font-weight:600}
.grab-sheet{position:fixed;inset:0;background:rgba(0,0,0,.4);display:grid;place-items:end center;padding:16px 16px calc(env(safe-area-inset-bottom) + 16px);z-index:1001}
.grab-sheet-box{width:100%;max-width:460px;display:grid;gap:10px;text-align:center}
.grab-sheet-box h3{margin:4px 0 0;color:var(--ink,#15223f)}
.grab-row.spread{justify-content:space-between;margin:0 0 4px}
.grab-btn{border:1px solid var(--line-strong,#bbb);background:var(--surface,#fff);color:var(--ink,#15223f);border-radius:12px;padding:12px 16px;font-size:1rem;cursor:pointer}
.grab-btn.primary{background:var(--ink,#15223f);color:var(--on-ink,#fff);border-color:var(--ink,#15223f)}
.grab-btn.wide{min-width:200px;padding:15px 22px;font-size:1.1rem}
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
