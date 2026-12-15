import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";

// Own home-screen app: its own name, icon and manifest (start_url /grabadora), separate from the Berajot site.
export const metadata: Metadata = {
  title: { absolute: "Grabadora" },
  robots: { index: false, follow: false },
  manifest: "/grabadora/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Grabadora", statusBarStyle: "default" },
  applicationName: "Grabadora",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#15223f" };
export default function GrabadoraLayout({ children }: { children: ReactNode }) { return children; }
