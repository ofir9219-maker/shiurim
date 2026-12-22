// Service worker for /grabadora: keeps the page and its scripts on the iPad so the recorder opens with no internet.
// The API is never cached (recordings go through the upload queue in IndexedDB).
export const dynamic = "force-static";

const SW = `
const CACHE = "grabadora-v2";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", (e) => {
  const req = e.request; const u = new URL(req.url);
  if (req.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  if (u.pathname.startsWith("/_next/static/") || u.pathname.startsWith("/grabadora/") && /\\.(png|webmanifest)$/.test(u.pathname)) {
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(req); if (hit) return hit;
      const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res;
    }));
    return;
  }
  if (req.mode === "navigate" && (u.pathname === "/grabadora" || u.pathname.startsWith("/grabadora/"))) {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      try { const res = await fetch(req); if (res.ok) c.put("/grabadora", res.clone()); return res; }
      catch { return (await c.match("/grabadora")) || Response.error(); }
    })());
  }
});
`;

export function GET() {
  return new Response(SW, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/grabadora" } });
}
