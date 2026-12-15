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
  }
}
