// Correos de las clases: listas por serie, armado del correo y envío por el sitio (con Drive y Gmail simulados).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Mensaje } from "../lib/correo/enviar";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "correo-test-"));
process.env.STORAGE_DIR = path.join(tmp, "storage");
process.env.WORK_DIR = path.join(tmp, "work");
delete process.env.CORREO_WEBHOOK; delete process.env.CORREO_SECRETO;
process.env.CORREO_LISTAS = JSON.stringify({ general: ["dueno@example.com", "Gabi@Example.com"], series: { "ברכות שר לשמחה": ["dueno@example.com", "isaac@example.com"] } });

const listas = await import("../lib/correo/listas");
const clase = await import("../lib/correo/clase");
const enviar = await import("../lib/correo/enviar");
const store = await import("../lib/grabadora/store");
const { BERAJOT_FOLDER_ID, upsertCollection } = await import("../lib/center/collections");

test("parseLista limpia, baja a minúsculas, quita repetidos y separa las malas", () => {
  const r = listas.parseLista("a@x.com, A@X.com\nb@y.org  no-es-correo; c@z.mx");
  assert.deepEqual(r.ok, ["a@x.com", "b@y.org", "c@z.mx"]);
  assert.deepEqual(r.malas, ["no-es-correo"]);
});

test("nombre, tasa del audio y texto del correo", () => {
  assert.deepEqual(clase.partesDelNombre("97. ברכות יג ע׳׳ב - וגנו אפרקיד"), { n: "97", temas: "וגנו אפרקיד" });
  assert.deepEqual(clase.partesDelNombre("algo suelto"), {});
  assert.equal(clase.kbpsPara(60 * 60_000, 17 * 1024 * 1024), 32);   // 1 h cabe a 32 kbps
  assert.equal(clase.kbpsPara(4 * 60 * 60_000, 17 * 1024 * 1024), null); // 4 h no cabe ni a 16
  const t = clase.cuerpo({ titulo: "97. ברכות יג ע׳׳ב - וגנו אפרקיד", resumen: "Puntos: X y Y.",
    enlaces: [{ etiqueta: "Audio", url: "https://a" }, { etiqueta: "Maamar", url: "https://m" }] });
  assert.equal(t, "97. ברכות יג ע׳׳ב - וגנו אפרקיד\n\nPuntos: X y Y.\n\nAudio: https://a\nMaamar: https://m");
});

test("la siembra no está confirmada; guardar con una dirección mala no guarda nada", () => {
  const s = listas.getListas();
  assert.equal(s.confirmadas, false);
  assert.deepEqual(s.series[BERAJOT_FOLDER_ID], ["dueno@example.com", "isaac@example.com"]);
  assert.deepEqual(s.general, ["dueno@example.com", "gabi@example.com"]);
  const bad = listas.saveListas({ general: "x@y.com, roto", series: {} });
  assert.deepEqual(bad.malas, ["roto"]);
  assert.equal(listas.getListas().confirmadas, false);
});

const id = "g20261217abcdef01";
const SUB = "subcarpetaDeBerajot";
function fakeDeps(log: { compartir: string[]; mandados: Mensaje[]; fallar?: boolean }) {
  return {
    dueño: () => "dueno@example.com",
    parents: async (x: string) => (x === SUB ? [BERAJOT_FOLDER_ID] : []),
    bajar: async (x: string) => Buffer.from(`pdf-${x}`),
    compartir: async (fid: string, email: string) => { log.compartir.push(`${fid}>${email}`); },
    achicar: async () => Buffer.alloc(1000),
    mandar: async (m: Mensaje) => { if (log.fallar) throw new Error("Gmail no lo mandó: cuota"); log.mandados.push(m); return { ok: true as const }; },
    token: async () => "t",
  };
}

test("no manda nada sin listas confirmadas ni sin configurar el correo", async () => {
  const r = store.createRec("audio/mp4", undefined, id);
  store.patchRec(r.id, { status: "procesada", folderId: SUB, resumen: "Mini resumen de la clase.", driveFileId: "AUDIO", driveName: "97. ברכות יג ע׳׳ב - וגנו אפרקיד.m4a", durationMs: 50 * 60_000,
    files: [{ kind: "transcripcion", name: "97.md", driveId: "TXT" }, { kind: "mareh", name: "מראה מקומות 97.pdf", driveId: "MAREH" }, { kind: "pdf", name: "97.pdf", driveId: "PDF" }] });
  await assert.rejects(clase.enviarCorreoClase(id, { deps: fakeDeps({ compartir: [], mandados: [] }) }), /no está configurado/);
  process.env.CORREO_WEBHOOK = "https://script.google.com/macros/s/X/exec";
  const log = { compartir: [] as string[], mandados: [] as Mensaje[] };
  const c = await clase.enviarCorreoClase(id, { deps: fakeDeps(log) });
  assert.equal(c.estado, "error"); assert.match(c.error!, /no están confirmadas/);
  assert.equal(log.mandados.length, 0);
});

test("manda a la lista de la serie, con PDF y mareh adjuntos, sin la transcripción, y una sola vez", async () => {
  listas.saveListas({ general: "dueno@example.com\ngabi@example.com", series: { [BERAJOT_FOLDER_ID]: "dueno@example.com, isaac@example.com", carpetaPescador01: "dueno@example.com" }, nombres: { carpetaPescador01: "Perasha Pescador" }, auto: true });
  assert.equal(listas.getListas().confirmadas, true);
  const log = { compartir: [] as string[], mandados: [] as Mensaje[] };
  const c = await clase.enviarCorreoClase(id, { deps: fakeDeps(log) });
  assert.equal(c.estado, "enviado", c.error ?? "");
  assert.equal(log.mandados.length, 1);
  const m = log.mandados[0];
  assert.deepEqual(m.para, ["dueno@example.com", "isaac@example.com"]);
  assert.equal(m.asunto, "97. ברכות יג ע׳׳ב - וגנו אפרקיד");
  assert.deepEqual(m.adjuntos!.map((a) => a.nombre), ["97.pdf", "מראה מקומות 97.pdf", "97. ברכות יג ע׳׳ב - וגנו אפרקיד.mp3"]);
  assert.doesNotMatch(m.texto, /TXT|97\.md/);
  assert.match(m.texto, /Maamar: https:\/\/drive\.google\.com\/file\/d\/PDF\//);
  assert.match(m.texto, /מראה מקומות: https:\/\/drive\.google\.com\/file\/d\/MAREH\//);
  assert.match(m.texto, /^97\. ברכות יג ע׳׳ב - וגנו אפרקיד\n\nMini resumen de la clase\.\n\nAudio: /);
  assert.doesNotMatch(m.texto, /Hola|Ofir/);
  assert.match(m.html!, /שיעורים · ברכות שר לשמחה/);
  assert.match(m.html!, /drive\.google\.com\/file\/d\/PDF\/.*מאמר PDF/);
  assert.match(m.html!, /drive\.google\.com\/file\/d\/MAREH\//);
  assert.deepEqual(m.imagenes!.map((i) => i.cid), ["att0"]);
  // Se comparte con Isaac, no con el dueño, y nunca la transcripción.
  assert.deepEqual(log.compartir.sort(), ["AUDIO>isaac@example.com", "MAREH>isaac@example.com", "PDF>isaac@example.com"]);
  assert.equal(store.getRec(id)!.correo!.lista, "ברכות שר לשמחה");
  await assert.rejects(clase.enviarCorreoClase(id, { deps: fakeDeps(log) }), /ya salió/);
  assert.equal(log.mandados.length, 1);
});

test("un reenvío que falla guarda el error sin borrar que ya había salido", async () => {
  const log = { compartir: [] as string[], mandados: [] as Mensaje[], fallar: true };
  const c = await clase.enviarCorreoClase(id, { reenviar: true, deps: fakeDeps(log) });
  assert.equal(c.estado, "error"); assert.ok(c.enviadoAt); assert.equal(c.veces, 1);
  log.fallar = false;
  const d = await clase.enviarCorreoClase(id, { reenviar: true, deps: fakeDeps(log) });
  assert.equal(d.estado, "enviado"); assert.equal(d.veces, 2);
});

test("solo a Ofir: va como prueba al dueño, no comparte en Drive y no toca el estado del correo de la clase", async () => {
  const antes = store.getRec(id)!.correo;
  const log = { compartir: [] as string[], mandados: [] as Mensaje[] };
  const c = await clase.enviarCorreoClase(id, { soloOfir: true, deps: fakeDeps(log) });
  assert.equal(c.estado, "enviado", c.error ?? "");
  assert.equal(log.mandados.length, 1);
  assert.equal(log.mandados[0].prueba, true);
  assert.deepEqual(log.mandados[0].para, ["dueno@example.com"]);
  assert.deepEqual(log.compartir, []);
  assert.deepEqual(store.getRec(id)!.correo, antes);
  assert.equal(store.getRec(id)!.correoOfir!.estado, "enviado");
});

test("CORREO_A_OFIR manda una sola vez por id", async () => {
  const log = { compartir: [] as string[], mandados: [] as Mensaje[] };
  const c = await clase.enviarCorreoAOfirUnaVez(id, fakeDeps(log));
  assert.equal(c?.estado, "enviado");
  assert.equal(await clase.enviarCorreoAOfirUnaVez(id, fakeDeps(log)), null);
  assert.equal(log.mandados.length, 1); assert.equal(log.mandados[0].prueba, true);
  assert.equal((await clase.enviarCorreoAOfirUnaVez(`${id} 2`, fakeDeps(log)))?.estado, "enviado");
  assert.equal(await clase.enviarCorreoAOfirUnaVez(`${id}  2`, fakeDeps(log)), null);
  assert.equal(log.mandados.length, 2);
});

test("los emojis del HTML van como entidad para que Gmail no los rompa", () => {
  assert.equal(enviar.entidadesFueraDeBMP('<a>🎧 הקלטה</a>'), '<a>&#x1f3a7; הקלטה</a>');
  assert.equal(enviar.entidadesFueraDeBMP("מאמר — PDF ׳״"), "מאמר — PDF ׳״");
});

test("el encabezado lleva el nombre de la sidra, no la carpeta general", () => {
  const ber = { name: "ברכות שר לשמחה", folderId: "B" }, raiz = { name: "שיעורים", folderId: "R" };
  assert.equal(clase.sidraDelCorreo(ber, "שיעור 97", "ברכות שר לשמחה"), "ברכות שר לשמחה");
  assert.equal(clase.sidraDelCorreo(raiz, "ועדים יום שישי", "יסודות הלימוד"), "ועדים יום שישי");
  assert.equal(clase.sidraDelCorreo(null, undefined, "Perasha Pescador"), "Perasha Pescador");
});

test("el MP3 del correo lleva título y carpeta en ID3v2.3", () => {
  const a = clase.etiquetasAudio({ id: "x", driveName: "14. ברכות ה' ע''ב - אבא בנימין.m4a", folderName: "יסודות הלימוד" });
  assert.deepEqual(a, ["-id3v2_version", "3", "-write_id3v1", "0", "-metadata", "title=14. ברכות ה' ע''ב - אבא בנימין", "-metadata", "album=יסודות הלימוד"]);
});

test("otra serie sin lista propia usa la lista general", async () => {
  upsertCollection({ folderId: "carpetaPerekJelek", name: "פרק חלק" });
  const id2 = "g20261217abcdef02";
  store.createRec("audio/mp4", undefined, id2);
  store.patchRec(id2, { status: "procesada", folderId: "carpetaPerekJelek", driveFileId: "AUDIO2", driveName: "10. פרק חלק.m4a", durationMs: 4 * 60 * 60_000, files: [{ kind: "maamar", name: "10.pdf", driveId: "PDF2" }] });
  const log = { compartir: [] as string[], mandados: [] as Mensaje[] };
  const c = await clase.enviarCorreoClase(id2, { deps: fakeDeps(log) });
  assert.equal(c.estado, "enviado", c.error ?? "");
  assert.deepEqual(log.mandados[0].para, ["dueno@example.com", "gabi@example.com"]);
  assert.equal(c.audio, "enlace"); // 4 h no cabe: solo por enlace
  assert.match(log.mandados[0].texto, /Audio: https:\/\/drive\.google\.com\/file\/d\/AUDIO2\//);
});

test("sin PDF todavía no se puede mandar", () => {
  const r = store.createRec("audio/mp4", undefined, "g20261217abcdef03");
  assert.match(clase.faltaParaCorreo({ ...r, driveFileId: "A", files: [{ kind: "transcripcion", name: "t.md", driveId: "T" }] })!, /PDF/);
});

test("mandar() solo habla con Apps Script y avisa si el script responde mal", async () => {
  process.env.CORREO_WEBHOOK = "https://evil.example.com/hook";
  await assert.rejects(enviar.mandar({ para: ["a@x.com"], asunto: "a", texto: "b" }, (async () => new Response("{}")) as typeof fetch), /no es una dirección de Apps Script/);
  process.env.CORREO_WEBHOOK = "https://script.google.com/macros/s/X/exec";
  let enviado = "";
  const ok = await enviar.mandar({ para: ["a@x.com"], asunto: "a", texto: "b", adjuntos: [{ nombre: "x.pdf", tipo: "application/pdf", datos: Buffer.from("hola") }] },
    (async (_u: string, init: RequestInit) => { enviado = String(init.body); return new Response(JSON.stringify({ ok: true, de: "dueno@example.com" })); }) as typeof fetch);
  assert.equal(ok.de, "dueno@example.com");
  const j = JSON.parse(enviado); assert.ok(j.secreto.length >= 40); assert.equal(j.secreto, enviar.secretoCorreo());
  assert.ok(fs.existsSync(path.join(process.env.STORAGE_DIR!, "correo-secreto.json"))); assert.equal(j.adjuntos[0].base64, Buffer.from("hola").toString("base64"));
  await assert.rejects(enviar.mandar({ para: ["a@x.com"], asunto: "a", texto: "b" }, (async () => new Response("<html>login</html>", { status: 200 })) as typeof fetch), /no respondió bien/);
});

test("una carpeta que no es serie (Pescador) usa su propia lista", async () => {
  const id3 = "g20261217abcdef04";
  store.createRec("audio/mp4", undefined, id3);
  store.patchRec(id3, { status: "procesada", folderId: "carpetaPescador01", driveFileId: "AUDIO3", driveName: "Pescador Vayeshev.m4a", durationMs: 30 * 60_000, files: [{ kind: "pdf", name: "Vayeshev.pdf", driveId: "PDF3" }] });
  const log = { compartir: [] as string[], mandados: [] as Mensaje[] };
  const c = await clase.enviarCorreoClase(id3, { deps: fakeDeps(log) });
  assert.equal(c.estado, "enviado", c.error ?? "");
  assert.deepEqual(log.mandados[0].para, ["dueno@example.com"]);
  assert.equal(c.lista, "Perasha Pescador");
  assert.deepEqual(log.compartir, []); // solo al dueño: no se comparte nada
});

test("el correo lleva el diseño aprobado: serie, puntos, botones y el ícono en línea", async () => {
  const { htmlClase, puntosDe, ICONO_PDF } = await import("../lib/correo/plantilla");
  assert.deepEqual(puntosDe("- uno\n2. dos\n\n• tres <b>"), ["uno", "dos", "tres <b>"]);
  const h = htmlClase({ serie: "ברכות שר לשמחה", titulo: "97. ברכות", puntos: ["a <x>"], urlPdf: "https://p", urlAudio: "https://a", urlMareh: "https://m" });
  assert.match(h, /שיעורים · ברכות שר לשמחה/);
  assert.match(h, /a &lt;x&gt;/);
  assert.match(h, /href="https:\/\/p".*מאמר PDF/);
  assert.match(h, /מראה מקומות/);
  assert.match(h, /cid:att0/);
  assert.doesNotMatch(h, /ofirsegal\.app/);
  assert.doesNotMatch(htmlClase({ serie: "x", titulo: "t", puntos: [], urlPdf: "p", urlAudio: "a" }), /מראה מקומות|נקודות השיעור/);
  assert.equal(Buffer.from(ICONO_PDF.base64, "base64").subarray(1, 4).toString(), "PNG");
});

test("Claude puede ver y cambiar las listas con el conector, sin tocar si están confirmadas", async () => {
  const { callGrabadoraTool } = await import("../lib/grabadora/mcp-tools");
  const ver = await callGrabadoraTool("grabadora_correo_listas", {});
  assert.match(ver!.content[0].text, /ברכות שר לשמחה \(carpeta .+\): dueno@example\.com, isaac@example\.com/);
  const add = await callGrabadoraTool("grabadora_correo_cambiar_lista", { lista: "ברכות שר לשמחה", agregar: ["Nuevo@Example.com"], confirmar: true });
  assert.match(add!.content[0].text, /agregadas: nuevo@example\.com/);
  assert.ok(listas.getListas().series[BERAJOT_FOLDER_ID].includes("nuevo@example.com"));
  const mala = await callGrabadoraTool("grabadora_correo_cambiar_lista", { lista: "general", agregar: ["no-es-correo"], confirmar: true });
  assert.equal((mala as { isError?: boolean }).isError, true);
  const del = await callGrabadoraTool("grabadora_correo_cambiar_lista", { lista: "Perasha Pescador", quitar: ["dueno@example.com"], confirmar: true });
  assert.match(del!.content[0].text, /vacía: usa la general/);
  assert.equal(listas.getListas().series.carpetaPescador01, undefined);
  assert.equal(listas.getListas().confirmadas, true);
  const sin = await callGrabadoraTool("grabadora_correo_cambiar_lista", { lista: "general", agregar: ["x@y.com"] });
  assert.equal((sin as { isError?: boolean }).isError, true);
});
