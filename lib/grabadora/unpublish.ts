import fs from "node:fs";
import { accessToken } from "../ingest/drive";
import { clearArtifacts } from "../ingest/artifacts";
import { reindex } from "../ingest/pipeline";
import { r2DeletePrefix } from "../ingest/r2";
import { scheduler } from "../ingest/scheduler";
import { dataPath, repoInventory, storageInventory, writeJson } from "../storage";

const API = "https://www.googleapis.com/drive/v3";

async function trash(id: string): Promise<boolean> {
  const r = await fetch(`${API}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id`, {
    method: "PATCH", headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" }, body: JSON.stringify({ trashed: true }),
  });
  return r.ok;
}

/**
 * Take a class that the ingest pipeline added off the site: its audio, .md and .json go to the Drive trash
 * (recoverable for 30 days), it leaves the site's inventory and search DB, and its R2 audio is deleted.
 * Classes from the repo's own inventory are refused.
 */
export async function unpublishClass(audioId: string, log: (m: string) => void = () => {}) {
  if (repoInventory().some((x) => x.id === audioId)) throw new Error("esa clase viene del catálogo fijo del sitio; no se quita desde aquí");
  const inv = storageInventory();
  const entry = inv.find((x) => x.id === audioId);
  const s = scheduler();
  const it = s.state.items[audioId];
  if (!entry && !it) throw new Error("no encuentro una clase con ese id de audio");

  const ids = [audioId, it?.mdId, it?.jsonId, entry?.mdId].filter((x): x is string => !!x);
  const trashed: string[] = [];
  for (const id of [...new Set(ids)]) if (await trash(id).catch(() => false)) trashed.push(id);

  const r2Key = it?.r2Key ?? entry?.r2Key;
  if (r2Key) await r2DeletePrefix(r2Key).catch(() => {});

  if (entry) writeJson(dataPath("inventory.json"), inv.filter((x) => x.id !== audioId));
  clearArtifacts(audioId);
  try { fs.rmSync(dataPath("polished", `${audioId}.json`), { force: true }); } catch { /* ignore */ }
  if (it) { delete s.state.items[audioId]; s.persist(); }

  await reindex(log);
  log(`clase quitada del sitio: ${it?.title ?? entry?.mdName ?? audioId} (${trashed.length} archivo(s) a la papelera de Drive)`);
  return { title: it?.title ?? entry?.mdName ?? audioId, trashed: trashed.length, r2: !!r2Key };
}
