import type { Metadata, Viewport } from "next"
import "@fontsource-variable/manrope"
import "@fontsource-variable/dm-sans"
import "./globals.css"
export const metadata: Metadata = {
  title: "Reelspace",
  description: "Discover movies and series, request them for your shared library and manage your storage.",
  appleWebApp: { capable: true, title: "Reelspace", statusBarStyle: "black-translucent" },
  icons: { icon: "/icons/icon-64.png", apple: "/icons/icon-180.png" },
}
export const viewport: Viewport = {
  themeColor: "#0d0d12",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  )
}
