"use client";
import AdminGate from "@/components/admin/AdminGate";
import AdminTabs from "@/components/admin/AdminTabs";
import ZonePanel from "@/components/admin/ZonePanel";

export default function Page() {
  return (
    <AdminGate title="Administración">
      <div className="dc">
        <AdminTabs active="zona" />
        <h1>Zona IA</h1>
        <p className="lead ad-lead">Para las series que usan «Zona IA» después de transcribir: una IA externa toma los textos de esta cola, los corrige y los devuelve. Aquí copias su enlace y ves qué falta.</p>
        <ZonePanel />
      </div>
    </AdminGate>
  );
}
