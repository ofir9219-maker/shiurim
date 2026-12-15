export const dynamic = "force-static";
export function GET() {
  return new Response(JSON.stringify({
    name: "Grabadora de clases", short_name: "Grabadora", description: "Grabar clases para ofirsegal.app",
    id: "/grabadora", start_url: "/grabadora", scope: "/grabadora", display: "standalone",
    background_color: "#f5efe0", theme_color: "#15223f", lang: "es",
    icons: [
      { src: "/grabadora/apple-icon.png", sizes: "180x180", type: "image/png" },
      { src: "/grabadora/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  }), { headers: { "content-type": "application/manifest+json" } });
}
