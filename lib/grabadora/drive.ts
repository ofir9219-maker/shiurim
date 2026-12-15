// Grabadora -> Google Drive: copy the finished audio (from R2) into a Drive folder, as the site's Drive account.
import { accessToken } from "../ingest/drive";
import { fetchRetry, okJson } from "../ingest/http";
import type { Rec } from "./store";

const API = "https://www.googleapis.com/drive/v3";
async function auth(): Promise<Record<string, string>> { return { authorization: `Bearer ${await accessToken()}` }; }

export async function folderInfo(id: string): Promise<{ id: string; name: string; mimeType: string; parents?: string[] }> {
  const q = new URLSearchParams({ fields: "id,name,mimeType,parents", supportsAllDrives: "true" });
  return okJson(await fetchRetry(`${API}/files/${encodeURIComponent(id)}?${q}`, { headers: await auth() }), "drive folder");
}

/** Upload the recording's audio to <folderId> as <name>.m4a (resumable upload). Returns the Drive file id. */
export async function audioToDrive(r: Rec, folderId: string, name: string): Promise<{ id: string; name: string }> {
  if (!r.audioUrl) throw new Error("la grabación todavía no tiene el audio final");
  const f = await folderInfo(folderId);
  if (f.mimeType !== "application/vnd.google-apps.folder") throw new Error("el id no es una carpeta de Drive");
  const src = await fetchRetry(r.audioUrl, {});
  if (!src.ok) throw new Error(`no se pudo leer el audio (${src.status})`);
  const buf = Buffer.from(await src.arrayBuffer());
  const fileName = /\.(m4a|mp3)$/i.test(name) ? name : `${name}.m4a`;
  const init = await fetchRetry(`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name`, {
    method: "POST",
    headers: { ...(await auth()), "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "audio/mp4", "x-upload-content-length": String(buf.length) },
    body: JSON.stringify({ name: fileName, parents: [folderId], mimeType: "audio/mp4" }),
  });
  if (!init.ok) throw new Error(`drive no aceptó la subida (${init.status}): ${(await init.text()).slice(0, 200)}`);
  const loc = init.headers.get("location"); if (!loc) throw new Error("drive no devolvió la dirección de subida");
  const put = await fetchRetry(loc, { method: "PUT", headers: { "content-type": "audio/mp4", "content-length": String(buf.length) }, body: buf });
  return okJson<{ id: string; name: string }>(put, "drive upload");
}
