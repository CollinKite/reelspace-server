import type { MetadataRoute } from "next"
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Reelspace",
    short_name: "Reelspace",
    start_url: "/",
    display: "standalone",
    theme_color: "#0d0d12",
    background_color: "#0d0d12",
    icons: [192, 512].map((n) => ({
      src: "/icons/icon-" + n + ".png",
      sizes: n + "x" + n,
      type: "image/png",
      purpose: "any",
    })),
  }
}
