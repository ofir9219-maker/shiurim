import { accessToken } from "../ingest/drive";

const API = "https://www.googleapis.com/drive/v3";

/**
 * Delete (trash or permanently) a Drive file that the site itself created. Refuses folders and any file the
 * site's Drive app did not create (isAppAuthorized false), so it can't touch Ofir's own files.
 */
export async function borrarArchivoDelSitio(fileId: string, definitivo: boolean): Promise<{ name: string; definitivo: boolean }> {
  const tok = await accessToken();
  const m = await fetch(`${API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name,mimeType,isAppAuthorized,trashed`, { headers: { authorization: `Bearer ${tok}` } });
  if (!m.ok) throw new Error(`no encuentro ese archivo (${m.status})`);
  const f = (await m.json()) as { id: string; name: string; mimeType: string; isAppAuthorized?: boolean; trashed?: boolean };
  if (f.mimeType === "application/vnd.google-apps.folder") throw new Error("es una carpeta; solo borro archivos");
  if (!f.isAppAuthorized) throw new Error(`«${f.name}» no lo subió el sitio; no lo toco`);
  const url = `${API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`;
  const r = definitivo
    ? await fetch(url, { method: "DELETE", headers: { authorization: `Bearer ${tok}` } })
    : await fetch(url + "&fields=id", { method: "PATCH", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify({ trashed: true }) });
  if (!r.ok) throw new Error(`Drive respondió ${r.status}`);
  return { name: f.name, definitivo };
}
