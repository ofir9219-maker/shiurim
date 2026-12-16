// Files of a recording that the iPad can view and download: what Claude Duet attached (PDF, mareh mekomot,
// transcripción…), the audio and video it saved to Drive, and the AssemblyAI transcript. Served through the site
// (its Drive access), only for Drive ids that belong to that recording.
import type { Rec, RecFileKind } from "./store";

export type FileV = { key: string; label: string; name: string; kind: RecFileKind | "audio" | "video" | "asr" };
const LABEL: Record<string, string> = { pdf: "PDF", maamar: "Maamar", mareh: "Mareh mekomot", transcripcion: "Transcripción", otro: "Archivo", audio: "Audio", video: "Video", asr: "Transcripción automática" };

export function recFiles(r: Rec, hasTranscript: boolean): FileV[] {
  const out: FileV[] = [];
  for (const f of r.files ?? []) out.push({ key: f.driveId, label: LABEL[f.kind] ?? "Archivo", name: f.name, kind: f.kind });
  if (r.driveFileId) out.push({ key: r.driveFileId, label: LABEL.audio, name: r.driveName ?? "audio.m4a", kind: "audio" });
  (r.video?.driveIds ?? []).forEach((id, i) => out.push({ key: id, label: (r.video?.driveIds?.length ?? 0) > 1 ? `Video ${i + 1}` : LABEL.video, name: r.video?.driveNames?.[i] ?? "video.mp4", kind: "video" }));
  if (hasTranscript && !(r.files ?? []).some((f) => f.kind === "transcripcion")) out.push({ key: "t", label: LABEL.asr, name: `${(r.title || r.id).replace(/[\\/:*?"<>|]/g, " ").trim()}.txt`, kind: "asr" });
  return out;
}
export const ownsDriveId = (r: Rec, id: string) => (r.files ?? []).some((f) => f.driveId === id) || r.driveFileId === id || (r.video?.driveIds ?? []).includes(id);
