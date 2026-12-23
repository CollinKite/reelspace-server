import { Logo } from "@/components/common"
export const dynamic = "force-dynamic"
export default function Complete() {
  return (
    <main className="document">
      <Logo />
      <h1>Return to Reelspace</h1>
      <p>Close this window to finish checking your Plex account in the app.</p>
      <a href="reelspace://plex-complete">Open Reelspace</a>
    </main>
  )
}
