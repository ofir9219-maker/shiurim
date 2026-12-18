export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { setupProxy } = await import("./lib/proxy");
    setupProxy();
    const { startBackgroundUpload } = await import("./lib/r2-sync");
    startBackgroundUpload();
    const { startIngest } = await import("./lib/ingest/scheduler");
    startIngest();
    const { resumeAll } = await import("./lib/grabadora/process");
    setTimeout(() => { try { resumeAll(); } catch { /* grabadora: retried from the page */ } }, 15_000);
    // CORREO_A_OFIR=<id de grabación>: al arrancar, manda una vez el correo de esa clase solo a Ofir (para cuando el
    // conector todavía no ofrece grabadora_correo_a_ofir). No se repite para el mismo id.
    const unaVez = process.env.CORREO_A_OFIR?.trim();
    if (unaVez) setTimeout(async () => {
      try {
        const { enviarCorreoAOfirUnaVez } = await import("./lib/correo/clase");
        await enviarCorreoAOfirUnaVez(unaVez);
      } catch (e) { console.error("correo a Ofir:", (e as Error).message); }
    }, 20_000);
  }
}
