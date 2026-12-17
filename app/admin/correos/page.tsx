"use client";
import { useCallback, useEffect, useState } from "react";
import AdminGate from "@/components/admin/AdminGate";
import AdminTabs from "@/components/admin/AdminTabs";
import type { Listas } from "@/lib/correo/listas";

type State = { listas: Listas; series: { folderId: string; name: string }[]; configurado: boolean };
const box: React.CSSProperties = { background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 12, padding: 16, marginBottom: 16 };
const area: React.CSSProperties = { width: "100%", minHeight: 70, fontFamily: "inherit", fontSize: 14, padding: 8, borderRadius: 8, border: "1px solid var(--line)", background: "var(--bg)", color: "inherit" };
async function post<T = Record<string, unknown>>(body: object): Promise<T> {
  const r = await fetch("/api/admin/correos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j as T;
}

function Panel() {
  const [st, setSt] = useState<State | null>(null);
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const [general, setGeneral] = useState(""); const [series, setSeries] = useState<Record<string, string>>({});
  const [auto, setAuto] = useState(true); const [firma, setFirma] = useState("Ofir");
  const load = useCallback(async () => {
    const r = await fetch("/api/admin/correos", { cache: "no-store" }); if (!r.ok) return;
    const j = (await r.json()) as State; setSt(j);
    setGeneral(j.listas.general.join("\n")); setAuto(j.listas.auto); setFirma(j.listas.firma || "Ofir");
    setSeries(Object.fromEntries(j.series.map((s) => [s.folderId, (j.listas.series[s.folderId] ?? []).join("\n")])));
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<string>) => { setBusy(true); setMsg(""); try { setMsg(await fn()); } catch (e) { setMsg("Error: " + (e as Error).message); } finally { setBusy(false); } };
  const guardar = () => run(async () => { await post({ action: "guardar", general, series, auto, firma }); await load(); return "Listas guardadas. Desde ahora el sitio manda el correo de cada clase a estas direcciones."; });
  const prueba = () => run(async () => { const r = await post<{ de: string | null }>({ action: "prueba" }); return `Prueba enviada${r.de ? ` a ${r.de}` : ""}. Revisa tu bandeja.`; });

  if (!st) return <div><AdminTabs active="correos" /><p className="muted">Cargando…</p></div>;
  const conLista = st.series.filter((s) => (series[s.folderId] ?? "").trim());
  const sinLista = st.series.filter((s) => !(series[s.folderId] ?? "").trim());
  const fila = (s: { folderId: string; name: string }) => (
    <label key={s.folderId} style={{ display: "block", marginBottom: 12 }}>
      <strong dir="auto">{s.name}</strong>
      <textarea style={area} value={series[s.folderId] ?? ""} placeholder="Vacío = usa la lista general" onChange={(e) => setSeries({ ...series, [s.folderId]: e.target.value })} />
    </label>
  );
  return (
    <div>
      <AdminTabs active="correos" />
      <h1 className="page-title">Correos de las clases</h1>
      {msg && <p role="status" style={{ ...box, borderColor: msg.startsWith("Error") ? "var(--danger)" : "var(--gold)" }}>{msg}</p>}

      <section style={box}>
        <h2 style={{ marginTop: 0 }}>Cómo sale el correo</h2>
        <p style={{ fontSize: 14 }}>{st.configurado ? "El correo del sitio está configurado: sale desde tu Gmail con el script de Google." : "Falta configurar el correo: pon CORREO_WEBHOOK y CORREO_SECRETO en las variables de Railway (servicio del sitio)."}</p>
        <p className="muted" style={{ fontSize: 14 }}>Cada clase lleva el Maamar en PDF y el מראה מקומות adjuntos, con sus enlaces de Drive, y el audio como copia más liviana (o solo por enlace si pesa demasiado). Nunca lleva la transcripción.</p>
        <button className="btn-ghost btn-sm" disabled={busy || !st.configurado} onClick={prueba}>Mandarme una prueba</button>
        {!st.listas.confirmadas && <p className="dc-err" style={{ marginTop: 12 }}>Todavía no se manda nada: revisa las listas de abajo y pulsa «Guardar listas».</p>}
      </section>

      <section style={box}>
        <h2 style={{ marginTop: 0 }}>A quién se manda</h2>
        <p className="muted" style={{ fontSize: 14 }}>Una dirección por renglón (o separadas por comas). Una serie sin lista propia usa la lista general.</p>
        <label style={{ display: "block", marginBottom: 16 }}>
          <strong>Lista general (todas las demás series)</strong>
          <textarea style={area} value={general} onChange={(e) => setGeneral(e.target.value)} />
        </label>
        {conLista.map(fila)}
        {sinLista.length > 0 && (
          <details>
            <summary style={{ cursor: "pointer", marginBottom: 12 }}>Dar lista propia a otra serie ({sinLista.length})</summary>
            {sinLista.map(fila)}
          </details>
        )}
        <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "12px 0" }}>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          Mandarlo solo cuando la clase queda lista (si lo apagas, se manda con el botón «Enviar correo» de la grabadora)
        </label>
        <label style={{ display: "block", marginBottom: 12 }}>
          Firma <input value={firma} onChange={(e) => setFirma(e.target.value)} style={{ ...area, minHeight: 0, width: 200 }} />
        </label>
        <button className="btn btn-sm" disabled={busy} onClick={guardar}>Guardar listas</button>
      </section>
    </div>
  );
}

export default function CorreosPage() {
  return <div style={{ maxWidth: 980, margin: "0 auto", padding: "8px var(--gutter) 120px", color: "var(--text)" }}><AdminGate title="Administración"><Panel /></AdminGate></div>;
}
