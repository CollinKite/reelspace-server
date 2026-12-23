import Link from "next/link"
import { Logo } from "@/components/common"
import { RequestExamples } from "./examples"
export const dynamic = "force-dynamic"
export const metadata = { title: "How requests work · Reelspace", robots: { index: false, follow: false } }
export default function RequestsHelp() {
  return (
    <main className="document examples">
      <Link href="/">
        <Logo />
      </Link>
      <h1>How requests work</h1>
      <p>
        See how shared movies, separate seasons and simultaneous requests look on a phone. These screenshots
        use fictional titles and test accounts.
      </p>
      <RequestExamples />
      <footer>
        <Link href="/">Open Reelspace</Link>
        <Link href="/support">Help and support</Link>
      </footer>
    </main>
  )
}
