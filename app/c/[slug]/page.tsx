import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { seriesBySlug } from "../../../lib/series";
import SeriesView from "../../../components/SeriesView";

export const dynamic = "force-dynamic";
type P = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const s = seriesBySlug((await params).slug);
  if (!s) return {};
  return s.slug === "berajot" ? { title: { absolute: "ברכות שר לשמחה — Shiurim de Berajot" } } : { title: s.title, description: s.description || undefined };
}

/** One published series: its classes. */
export default async function SeriesPage({ params }: P) {
  const series = seriesBySlug((await params).slug);
  if (!series) notFound();
  return <SeriesView series={series} />;
}
