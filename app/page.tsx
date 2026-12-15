import Link from "next/link";
import { redirect } from "next/navigation";
import { publishedSeries } from "../lib/series";
import SeriesView from "../components/SeriesView";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "ברכות שר לשמחה — Shiurim" } };

/** Home: the classes (Berajot first; tabs switch series). The AI chat lives at /preguntar. */
export default async function Home({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = (await searchParams).q;
  if (typeof q === "string" && q.trim()) {
    // Old links "/?q=..." went to the chat that used to be here.
    redirect(`/preguntar?q=${encodeURIComponent(q.trim().slice(0, 500))}`);
  }
  const all = publishedSeries();
  const first = all.find((s) => s.slug === "berajot") ?? all[0];
  if (!first) return <div className="state"><h2>No hay clases todavía</h2><p><Link href="/maamarim">Ver los maamarim</Link></p></div>;
  return <SeriesView series={first} />;
}
