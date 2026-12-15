import { redirect } from "next/navigation";
// The transcription center now lives at /admin.
export default function Page() { redirect("/admin"); }
