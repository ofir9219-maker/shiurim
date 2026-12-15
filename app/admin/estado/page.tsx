"use client";
import { useCallback, useEffect, useState } from "react";
import AdminGate from "@/components/admin/AdminGate";
import AdminTabs from "@/components/admin/AdminTabs";

type Item = {
  id: string; name: string; order: string; state: string; status: string; attempts: number; error?: string; newName?: string; needsReview?: boolean; dafNote?: string;
  nextAttemptAt?: number; cost: { falMinutes: number; promptTokens: number; completionTokens: number }; log: { at: string; msg: string }[]; createdAt: string; updatedAt: string;
};
type Status = {
  drive: { connected: boolean; email: string | null; oauthConfigured: boolean; folderId: string };
  config: { pollMinutes: number; model: string; effort: string; storageDir: string; enabled: boolean; env: Record<string, boolean> };
  scheduler: { started: boolean; running: string | null; checking: boolean; nextPollAt: number; lastPoll: { at: string; ok: boolean; files: number; newFiles: number; error?: string } | null; waitingStable: number };
  totals: { falMinutes: number; promptTokens: number; completionTokens: number; usd: number };
  items: Item[];
};
const when = (s?: string | number) => (s ? new Date(s).toLocaleString("es", { dateStyle: "short", timeStyle: "short" }) : "—");
const STATE: Record<string, string> = { running: "En curso", done: "Lista", failed: "Falló" };

function Estado() {
  const [st, setSt] = useState<Status | null>(null);
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null); const [showDone, setShowDone] = useState(false);
  const load = useCallback(async () => { const r = await fetch("/api/admin/status", { cache: "no-store" }); if (r.ok) setSt(await r.json()); }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, [load]);
  const post = async (url: string, body?: object) => {
    setBusy(true);
    try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }); const j = await r.json(); setMsg(r.ok ? (j.files !== undefined ? `Revisión hecha: ${j.files} audios, ${j.newFiles} nuevos.` : "Hecho.") : j.error); await load(); }
    finally { setBusy(false); }
  };
  if (!st) return <div className="dc"><AdminTabs active="estado" /><div className="skeleton" style={{ height: 160 }} /></div>;
  const e = st.config.env;
  const active = st.items.filter((i) => i.status !== "done");
  const done = st.items.filter((i) => i.status === "done");
  const list = showDone ? [...active, ...done] : active;
  const lp = st.scheduler.lastPoll;
  return (
    <div className="dc">
      <AdminTabs active="estado" />
      <h1>Cola y costos</h1>
      <p className="lead ad-lead">Lo que se está transcribiendo ahora, la revisión automática de Drive y cuánto se ha gastado.</p>
      {msg && <p role="status" className="ad-note" onClick={() => setMsg("")}>{msg}</p>}

      <div className="ad-stats">
        <div className="ad-stat"><b>{active.length}</b><span>en cola o en curso</span></div>
        <div className="ad-stat"><b>{done.length}</b><span>clases listas</span></div>
        <div className="ad-stat"><b>${Math.round(st.totals.usd)}</b><span>dólares gastados (aprox.)</span></div>
      </div>

      <section className="card ad-sec">
        <h2>Revisión automática de Drive</h2>
        <p>Cada <b>{st.config.pollMinutes} min</b> se revisan las carpetas que se sincronizan solas. {st.config.enabled ? (st.scheduler.started ? "" : "La revisión aún no arrancó.") : "Ahora está desactivada (INGEST_ENABLED=0)."}</p>
        <p className="muted">Última revisión: {when(lp?.at)} {lp && (lp.ok ? `· ${lp.files} audios vistos, ${lp.newFiles} nuevos` : `· error: ${lp.error}`)} · próxima: {when(st.scheduler.nextPollAt)}{st.scheduler.waitingStable ? ` · ${st.scheduler.waitingStable} archivo(s) esperando que termine la subida` : ""}</p>
        <div className="dc-bar"><button className="btn btn-sm" disabled={busy || !st.drive.connected} onClick={() => post("/api/admin/check")}>{busy ? "Revisando…" : "Revisar ahora"}</button></div>
      </section>

      <section className="card ad-sec">
        <div className="dc-bar" style={{ marginBottom: 6 }}><h2 className="grow" style={{ margin: 0 }}>{showDone ? `Todas las clases (${st.items.length})` : `En cola o en curso (${active.length})`}</h2>
          {done.length > 0 && <button className="btn-ghost btn btn-sm" onClick={() => setShowDone(!showDone)}>{showDone ? "Ver solo las pendientes" : done.length === 1 ? "Ver también la lista" : `Ver también las ${done.length} listas`}</button>}</div>
        {!list.length && <p className="muted">No hay nada en cola. Para transcribir, ve a «Transcribir y series».</p>}
        <ul className="dc-list">{list.map((it) => (
          <li key={it.id} className="ad-item">
            <div className="ad-item-top">
              <b dir="auto" className="ad-iname">{(it.newName || it.name).replace(/\.(m4a|mp3|wav|aac|ogg|opus|flac|mp4|m4v|mov|webm|amr|3gp)$/i, "")}</b>
              <span className="badge" data-s={it.status === "failed" ? "error" : it.status === "done" ? "polished" : "queued"}>{STATE[it.status] ?? (it.nextAttemptAt ? `En cola · reintento ${when(it.nextAttemptAt)}` : "En cola")}</span>
            </div>
            {it.needsReview && <p className="dc-err">Revisar: más del 20% inaudible.</p>}
            {it.error && <p className="dc-err">{it.error}</p>}
            {it.dafNote && <p className="muted">Nota de daf: {it.dafNote}</p>}
            <p className="ad-meta">{it.cost.falMinutes.toFixed(1)} min transcritos · actualizada {when(it.updatedAt)}</p>
            <div className="dc-bar" style={{ margin: 0 }}>
              <button className="btn-ghost btn btn-sm" onClick={() => setOpen(open === it.id ? null : it.id)}>{open === it.id ? "Ocultar detalle" : "Ver detalle"}</button>
              {it.status !== "done" && it.status !== "running" && <button className="btn btn-sm" disabled={busy} onClick={() => post("/api/admin/retry", { id: it.id })}>Reintentar</button>}
            </div>
            {open === it.id && <pre className="dc-log" dir="auto">{it.log.map((l) => `${new Date(l.at).toLocaleTimeString("es")}  ${l.msg}`).join("\n")}</pre>}
          </li>))}</ul>
      </section>

      <section className="card ad-sec">
        <h2>Costos acumulados</h2>
        <p>Transcripción: <b>{st.totals.falMinutes.toFixed(1)} min</b> · OpenAI: {st.totals.promptTokens.toLocaleString("es")} tokens de entrada / {st.totals.completionTokens.toLocaleString("es")} de salida · total aprox. <b>US$ {st.totals.usd.toFixed(2)}</b></p>
        <p className="ad-meta">Sin embeddings; precios por defecto, ajustables con FAL_USD_PER_MIN y POLISH_USD_PER_M_IN/OUT.</p>
      </section>

      <section className="card ad-sec">
        <h2>Conexiones</h2>
        <p>Google Drive: <b>{st.drive.connected ? `conectado${st.drive.email ? ` (${st.drive.email})` : ""}` : "no conectado"}</b></p>
        <div className="dc-bar">{st.drive.oauthConfigured ? <a href="/api/admin/google/start" className="btn-ghost btn btn-sm">{st.drive.connected ? "Reconectar Google Drive" : "Conectar Google Drive"}</a> : <em>Faltan GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET</em>}</div>
        <p className="ad-meta">Claves: Fal {e.FAL_KEY ? "✔" : "✘"} · AssemblyAI {e.ASSEMBLYAI_API_KEY ? "✔" : "✘"} · OpenAI {e.OPENAI_API_KEY ? "✔" : "✘"} · R2 {e.R2 ? "✔" : "✘"} · modelo {st.config.model} ({st.config.effort})</p>
      </section>
    </div>
  );
}
export default function Page() { return <AdminGate title="Administración"><Estado /></AdminGate>; }
