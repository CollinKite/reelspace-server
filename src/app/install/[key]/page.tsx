import Link from "next/link"
import { notFound } from "next/navigation"
import { ArrowDownToLine, Smartphone } from "lucide-react"
import { release } from "@/server/release"

export const dynamic = "force-dynamic"
export const metadata = { title: "Install Reelspace", robots: { index: false, follow: false } }
export default async function Download({ params }: { params: Promise<{ key: string }> }) {
  const bundle = release((await params).key)
  if (!bundle) notFound()
  const { info, base } = bundle
  const link =
    "itms-services://?action=download-manifest&url=" +
    encodeURIComponent(base + "/manifest.plist?build=" + info.build)
  return (
    <main className="install-page">
      <article>
        <img src="/icons/icon-180.png" width={92} height={92} alt="" />
        <h1>Reelspace</h1>
        <p>
          Version {info.version} · Build {info.build} · {(info.size / 1e6).toFixed(1)} MB
        </p>
        <div>
          <a className="install-action" href={link}>
            <Smartphone size={20} />
            Install on this device
          </a>
          <a className="file-action" href={base + "/Reelspace.ipa?build=" + info.build} download>
            <ArrowDownToLine size={18} />
            Download signed IPA
          </a>
        </div>
        <h2>Install from Safari</h2>
        <ol>
          <li>
            Connect to your Tailscale network on a registered iPhone, Duo or iPad running iOS or iPadOS{" "}
            {info.minimum} or later.
          </li>
          <li>
            Choose Install on this device and confirm. Keep Tailscale connected until the icon finishes
            loading.
          </li>
          <li>
            Open Reelspace while connected to the internet for Apple’s first launch check, then continue with
            Plex.
          </li>
        </ol>
        <p className="hint">
          {info.signing === "ad-hoc" ? "Apple Distribution · Ad hoc" : "Apple Development"} · {info.devices}{" "}
          registered devices · Valid through {info.validUntil}. If installation fails, download the IPA on a
          Mac. Connect and unlock the registered device, then use Xcode or Apple Configurator to install it.
        </p>
        <footer>
          <Link href="/">Open web app</Link>
          <Link href="/support">Help</Link>
        </footer>
      </article>
    </main>
  )
}
