import type { MetadataRoute } from "next";

/**
 * Web app manifest — what makes DevilX installable as a phone/desktop
 * app ("Add to Home Screen" / "Install app"). Served at
 * /manifest.webmanifest and linked automatically by Next.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "DevilX Connect",
    short_name: "DevilX",
    description: "WhatsApp CRM — shared inbox, contacts, broadcasts and automations.",
    // Agents mostly open the app to answer chats.
    start_url: "/inbox",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0b0b0f",
    theme_color: "#0b0b0f",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Inbox", url: "/inbox", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Contacts", url: "/contacts", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Broadcasts", url: "/broadcasts", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
