import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** The series are now tabs on the home page. */
export default function SeriesIndex() { redirect("/"); }
