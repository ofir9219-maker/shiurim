import { htmlClase, ICONO_PDF } from "@/lib/correo/plantilla";
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/admin-auth";
import { listCollections } from "@/lib/center/collections";
import { correoConfigurado, mandar } from "@/lib/correo/enviar";
import { getListas, saveListas } from "@/lib/correo/listas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const no = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });

export async function GET() {
  if (!(await isAdmin())) return no();
  const series = listCollections().map((c) => ({ folderId: c.folderId, name: c.name })).sort((a, b) => a.name.localeCompare(b.name));
  return NextResponse.json({ listas: getListas(), series, configurado: correoConfigurado() });
}

export async function POST(req: Request) {
  if (!(await isAdmin())) return no();
  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  try {
    if (b.action === "guardar") {
      const r = saveListas({ general: b.general, series: b.series, nombres: b.nombres, auto: b.auto });
      if (r.malas.length) return NextResponse.json({ error: `Estas direcciones no parecen correos: ${r.malas.join(", ")}. No se guardó nada.` }, { status: 400 });
      return NextResponse.json({ ok: true, listas: r.listas });
    }
    if (b.action === "prueba") {
      if (!correoConfigurado()) return NextResponse.json({ error: "Falta poner CORREO_WEBHOOK en Railway." }, { status: 400 });
      // Prueba: el script de Google la manda solo a la cuenta dueña del script, nunca a las listas.
      const html = htmlClase({ serie: "ברכות שר לשמחה", titulo: "Prueba del correo de ofirsegal.app", puntos: ["Si te llegó este correo, el sitio ya puede mandar los correos de las clases.", "Así se verá cada clase, con sus puntos y sus botones."], urlPdf: "https://drive.google.com", urlAudio: "https://drive.google.com" });
      const r = await mandar({ prueba: true, para: [], asunto: "Prueba del correo de ofirsegal.app", texto: "Si te llegó este correo, el sitio ya puede mandar los correos de las clases.", html, imagenes: [ICONO_PDF] });
      return NextResponse.json({ ok: true, de: r.de ?? null });
    }
    return NextResponse.json({ error: "acción desconocida" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
