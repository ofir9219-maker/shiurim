// Series whose transcripts go in a "transcripciones" subfolder (default: Berajot and Likute; env TRANSCRIPTS_SUBFOLDER_ROOTS = comma-separated folder ids),
// and the one-time move of the transcripts already in those series.
import * as drive from "../ingest/drive";
import { BERAJOT_FOLDER_ID } from "./collections";
import { ancestorPath, invalidateChildren } from "./jobs";
import { LIKUTE_FOLDER_ID, TRANSCRIPTS_FOLDER, isTranscriptFile, isTranscriptsFolder } from "./transcripts-folder";

export const transcriptsRoots = (): string[] =>
  (process.env.TRANSCRIPTS_SUBFOLDER_ROOTS ?? `${process.env.DRIVE_FOLDER_ID || BERAJOT_FOLDER_ID},${LIKUTE_FOLDER_ID}`).split(",").map((s) => s.trim()).filter(Boolean);

/** True when the audio folder is (inside) one of those series. */
export async function usesTranscriptsFolder(folderId: string): Promise<boolean> {
  const roots = new Set(transcriptsRoots());
  if (roots.has(folderId)) return true;
  try { return (await ancestorPath(folderId)).some((id) => roots.has(id)); } catch { return false; }
}

/** Moves every .md/.txt transcript of those series into the "transcripciones" subfolder of its folder (created when missing). Safe to run again. */
export async function moveTranscriptsToSubfolders(log: (m: string) => void, match: (name: string) => boolean = isTranscriptFile): Promise<{ moved: number; folders: number; failed: number }> {
  let moved = 0, folders = 0, failed = 0;
  for (const root of transcriptsRoots()) {
    const stack = [root];
    for (let guard = 0; stack.length && guard < 3000; guard++) {
      const cur = stack.pop()!;
      const kids = await drive.listChildren(cur);
      for (const k of kids) if (drive.isFolder(k) && !isTranscriptsFolder(k)) stack.push(k.id);
      const files = kids.filter((k) => !drive.isFolder(k) && match(k.name));
      if (!files.length) continue;
      const sub = kids.find(isTranscriptsFolder)?.id ?? (await drive.ensureChildFolder(cur, TRANSCRIPTS_FOLDER));
      folders++;
      for (const f of files) {
        try { await drive.moveFile(f.id, sub, cur); moved++; } catch (e) { failed++; log(`transcripciones: no se pudo mover «${f.name}»: ${(e as Error).message}`); }
      }
      invalidateChildren(cur); invalidateChildren(sub);
    }
  }
  return { moved, folders, failed };
}
