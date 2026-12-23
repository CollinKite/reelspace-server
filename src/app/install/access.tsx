"use client"
import Link from "next/link"
import { useEffect, useState } from "react"
import { call, errorText } from "@/lib/client"
import { Busy, Logo } from "@/components/common"

export function InstallerAccess() {
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    call("installer", {}, controller.signal)
      .then(({ url }) => {
        if (controller.signal.aborted) return
        if (!url || !/^\/install\/[A-Za-z0-9_-]{32,80}$/.test(url))
          throw Error("The private installer is unavailable.")
        window.location.replace(url)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorText(e))
      })
    return () => controller.abort()
  }, [])
  return (
    <main className="document">
      <Link href="/">
        <Logo />
      </Link>
      <h1>Install Reelspace</h1>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <Link href="/">Return to Reelspace</Link>
        </>
      ) : (
        <Busy label="Checking owner access" />
      )}
    </main>
  )
}
