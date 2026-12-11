import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "yolo: delegate it",
    short_name: "yolo",
    description: "Your AI personal execution agent.",
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f6f3fb",
    theme_color: "#e6defd",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
