import { listClasses, rowToClass } from "../lib/db";
import { audioUrlFor } from "../lib/audio";
import { publishedSeries, type Series } from "../lib/series";
import ClassList from "./ClassList";
import type { ClassSummary } from "./format";

const LEAD: Record<string, string> = {
  berajot: "Masejet Berajot, clase por clase. Cada una con su audio y la transcripción sincronizada.",
  likute: "Clases sobre Likutei Moharán, agrupadas por Torá. Abre una Torá para ver sus clases.",
};

/** The class list of one series, with tabs to switch to the other series (the home page and /c/[slug]). */
export default async function SeriesView({ series }: { series: Series }) {
  const rows = listClasses({ collection: series.slug });
  const classes = (await Promise.all(rows.map(async (r) => rowToClass(r, await audioUrlFor(r.id, r.r2_key))))) as ClassSummary[];
  const tabs = publishedSeries().map((s) => ({ slug: s.slug, title: s.title, count: s.count }));
  return <ClassList classes={classes} tabs={tabs} series={{ slug: series.slug, title: series.title, description: series.description || LEAD[series.slug] || "" }} />;
}
