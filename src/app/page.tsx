import { Reelspace } from "@/components/reelspace"
export const dynamic = "force-dynamic"
export default function Home() {
  return <Reelspace live={process.env.REELSPACE_MODE === "live"} install={!!process.env.RELEASE_DIR} />
}
