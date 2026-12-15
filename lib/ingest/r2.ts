import fs from "node:fs";
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getR2Client, r2Bucket } from "../audio";
import { CT_BY_EXT } from "../r2-sync";
import path from "node:path";

/** Test hook: replace R2 with an in-memory/local implementation. */
export type R2Impl = { put(key: string, file: string, ct?: string): Promise<void>; size(key: string): Promise<number | null>; deletePrefix(prefix: string): Promise<void>;
  putBuf?(key: string, b: Buffer): Promise<void>; getBuf?(key: string): Promise<Buffer>; keys?(prefix: string): Promise<{ key: string; size: number }[]> };
let mock: R2Impl | null = null;
export const setR2Mock = (m: R2Impl | null) => { mock = m; };
export const r2Ready = () => !!mock || !!(getR2Client() && r2Bucket());
export const publicUrl = (key: string) => {
  const base = process.env.R2_PUBLIC_BASE_URL;
  if (!base) throw new Error("R2_PUBLIC_BASE_URL no configurada (Fal necesita una URL pública)");
  return `${base.replace(/\/$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
};
export async function r2Size(key: string): Promise<number | null> {
  if (mock) return mock.size(key);
  try { return (await getR2Client()!.send(new HeadObjectCommand({ Bucket: r2Bucket(), Key: key }))).ContentLength ?? null; } catch { return null; }
}
export async function r2Put(key: string, file: string, contentType?: string): Promise<void> {
  if (mock) return mock.put(key, file, contentType);
  const client = getR2Client(); if (!client) throw new Error("R2 no configurado");
  await new Upload({
    client, queueSize: 3, partSize: 16 * 1024 * 1024,
    params: { Bucket: r2Bucket(), Key: key, Body: fs.createReadStream(file), ContentType: contentType ?? CT_BY_EXT[path.extname(file).toLowerCase()] ?? "application/octet-stream" },
  }).done();
}
export async function r2DeletePrefix(prefix: string): Promise<void> {
  if (mock) return mock.deletePrefix(prefix);
  const client = getR2Client(); if (!client) return;
  for (let i = 0; i < 200; i++) { // 1000 keys per page
    const r = await client.send(new ListObjectsV2Command({ Bucket: r2Bucket(), Prefix: prefix }));
    const objs = (r.Contents ?? []).filter((o) => o.Key).map((o) => ({ Key: o.Key! }));
    if (!objs.length) return;
    await client.send(new DeleteObjectsCommand({ Bucket: r2Bucket(), Delete: { Objects: objs } }));
    if (!r.IsTruncated) return;
  }
}
export async function r2PutBuf(key: string, b: Buffer, contentType = "application/octet-stream"): Promise<void> {
  if (mock?.putBuf) return mock.putBuf(key, b);
  const client = getR2Client(); if (!client) throw new Error("R2 no configurado");
  await client.send(new PutObjectCommand({ Bucket: r2Bucket(), Key: key, Body: b, ContentType: contentType }));
}
export async function r2GetBuf(key: string): Promise<Buffer> {
  if (mock?.getBuf) return mock.getBuf(key);
  const client = getR2Client(); if (!client) throw new Error("R2 no configurado");
  const r = await client.send(new GetObjectCommand({ Bucket: r2Bucket(), Key: key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}
/** All keys under a prefix, sorted. */
export async function r2Keys(prefix: string): Promise<{ key: string; size: number }[]> {
  if (mock?.keys) return mock.keys(prefix);
  const client = getR2Client(); if (!client) return [];
  const out: { key: string; size: number }[] = []; let token: string | undefined;
  do {
    const r = await client.send(new ListObjectsV2Command({ Bucket: r2Bucket(), Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: o.Size ?? 0 });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out.sort((a, b) => a.key.localeCompare(b.key));
}
