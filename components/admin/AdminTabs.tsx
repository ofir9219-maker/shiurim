"use client";
import Link from "next/link";

const TABS = [
  { key: "carpetas", href: "/admin", label: "Transcribir" },
  { key: "estado", href: "/admin/estado", label: "Cola y costos" },
  { key: "zona", href: "/admin/zona-ia", label: "Zona IA" },
  { key: "maamarim", href: "/admin/maamarim", label: "Maamarim" },
  { key: "correos", href: "/admin/correos", label: "Correos" },
] as const;

/** One admin area: the same tabs on every admin page, plus links back to the site and to sign out. */
export default function AdminTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  const out = async () => { await fetch("/api/admin/logout", { method: "POST" }); location.reload(); };
  return (
    <div className="ad-top">
      <div className="ad-head">
        <span className="eyebrow">Administración</span>
        <span className="ad-links"><Link href="/">Ver el sitio</Link><button type="button" onClick={out}>Salir</button></span>
      </div>
      <nav className="ad-tabs" aria-label="Secciones de administración">
        {TABS.map((t) => <Link key={t.key} href={t.href} className={t.key === active ? "on" : ""} aria-current={t.key === active ? "page" : undefined}>{t.label}</Link>)}
      </nav>
    </div>
  );
}
