import { notFound } from "next/navigation"
import { InstallerAccess } from "./access"
import { release } from "@/server/release"
export const dynamic = "force-dynamic"
export default function Install() {
  if (!release()) notFound()
  return <InstallerAccess />
}
