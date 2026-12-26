"use client"
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react"
import {
  Film,
  LoaderCircle,
  TriangleAlert,
  ChevronRight,
  Bookmark,
  Check,
  Clock3,
  CircleCheck,
  ChevronDown,
} from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog"
import { Button } from "./ui/button"
import { Badge } from "./ui/badge"
import { Progress } from "./ui/progress"
import {
  describeSize,
  remaining,
  statusNames,
  type Status,
  type Media,
  type Person,
  type Entry,
  type State,
  statusFor,
} from "@/lib/model"
import { errorText, type Mutate } from "@/lib/client"

export function Logo() {
  return (
    <span className="brand">
      <img src="/mark.svg" alt="" width="36" height="35" />
      Reelspace
    </span>
  )
}
export function Busy({ label = "Loading" }: { label?: string }) {
  return (
    <span className="busy" role="status">
      <LoaderCircle className="animate-spin" size={20} />
      <span>{label}</span>
    </span>
  )
}
export function ErrorLine({ text }: { text: string }) {
  return text ? (
    <p className="error-line" role="alert">
      <TriangleAlert size={17} aria-hidden />
      {text}
    </p>
  ) : null
}
export function Empty({
  title,
  children,
  action,
  icon,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
  icon?: ReactNode
}) {
  return (
    <section className="empty">
      {icon || <Film />}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </section>
  )
}
type ArtworkProps = {
  src: string
  className?: string
  loading?: "lazy" | "eager"
  fetchPriority?: "high" | "low" | "auto"
  onError: () => void
}

export function Artwork(props: ArtworkProps) {
  if (/^\/art\/[\w-]+\.(?:jpg|png|webp)$/i.test(props.src)) return <img {...props} alt="" />
  // Reset immediately when a carousel or recycled row switches titles.
  return <RemoteArtwork key={props.src} {...props} />
}

function RemoteArtwork({ src, onError, ...props }: ArtworkProps) {
  const target = useRef<HTMLImageElement>(null)
  const [url, setURL] = useState<string>()
  const failed = useEffectEvent(onError)
  const lazy = props.loading === "lazy"
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let objectURL: string | undefined
    let observer: IntersectionObserver | undefined

    async function load() {
      try {
        if (!/^https:\/\/image\.tmdb\.org\/t\/p\/(?:w500|w1280)\/[\w-]+\.(?:jpg|png|webp)$/i.test(src))
          throw new Error("Invalid artwork URL")
        // A direct <img> would let the CDN persist this file for a year.
        const response = await fetch(src, {
          signal,
          cache: "no-store",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: "error",
        })
        const limit = 12 * 1024 * 1024
        if (
          !response.ok ||
          !/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(response.headers.get("content-type") ?? "") ||
          Number(response.headers.get("content-length")) > limit
        ) {
          await response.body?.cancel()
          throw new Error("Invalid artwork response")
        }
        const image = await response.blob()
        if (signal.aborted) return
        if (!image.size || image.size > limit) throw new Error("Invalid artwork size")
        objectURL = URL.createObjectURL(image)
        setURL(objectURL)
      } catch {
        if (!signal.aborted) failed()
      }
    }

    if (lazy && target.current && "IntersectionObserver" in window) {
      observer = new IntersectionObserver(
        (entries) => {
          if (!signal.aborted && entries.some((entry) => entry.isIntersecting)) {
            observer?.disconnect()
            void load()
          }
        },
        { rootMargin: "320px" },
      )
      observer.observe(target.current)
    } else void load()
    return () => {
      observer?.disconnect()
      controller.abort()
      if (objectURL) URL.revokeObjectURL(objectURL)
    }
  }, [src, lazy])
  return <img {...props} ref={target} src={url} alt="" onError={onError} />
}

export function Art({
  media,
  className = "",
  eager = false,
}: {
  media: Media
  className?: string
  eager?: boolean
}) {
  const [bad, setBad] = useState("")
  return (
    <span className={"art " + className}>
      {media.poster && bad !== media.poster ? (
        <Artwork
          src={media.poster}
          loading={eager ? "eager" : "lazy"}
          onError={() => setBad(media.poster!)}
        />
      ) : (
        <span className="poster-fallback" aria-hidden="true">
          <Film />
          <span>{media.title}</span>
        </span>
      )}
    </span>
  )
}
export function StatusTag({ status, label }: { status: Status; label?: string }) {
  return (
    <Badge variant="outline" className={"status " + status}>
      {["shared", "ready"].includes(status) ? (
        <CircleCheck />
      ) : status === "attention" ? (
        <TriangleAlert />
      ) : ["pending", "sending", "queued", "removal"].includes(status) ? (
        <Clock3 />
      ) : null}
      {label ?? statusNames[status]}
    </Badge>
  )
}
export function PageHead({
  title,
  children,
  action,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action}
    </header>
  )
}
export function Meter({ person, compact = false }: { person: Person; compact?: boolean }) {
  const percent = person.quota ? (100 * (person.used + person.reserved)) / person.quota : 0
  const used = person.quota ? (100 * person.used) / person.quota : 0
  return (
    <div className={"meter " + (compact ? "compact " : "") + (percent >= 100 ? "full" : "")}>
      <Progress
        value={Math.min(100, percent)}
        aria-label={"Quota used by " + person.name}
        aria-valuetext={describeSize(person.used + person.reserved) + " of " + describeSize(person.quota)}
      />
      <span className="meter-used" style={{ width: Math.min(100, used) + "%" }} />
    </div>
  )
}
export function StorageLine({ person }: { person: Person }) {
  const free = remaining(person)
  return (
    <div className="storage-line">
      <div>
        <strong>
          {describeSize(Math.abs(free))} {free >= 0 ? "free" : "over"}
        </strong>
        <span>of {describeSize(person.quota)}</span>
      </div>
      <Meter person={person} compact />
    </div>
  )
}
export function Modal({
  title,
  subtitle,
  onClose,
  children,
  extra = "",
}: {
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  extra?: string
}) {
  const [origin] = useState(() => (typeof document !== "undefined" ? document.activeElement : null))
  const [row] = useState(() => origin?.closest("article"))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        className={"modal " + extra}
        onCloseAutoFocus={(event) => {
          // A direct jump from a title to its request can finish before the
          // dialog's deferred restore. Keep the user's chosen destination.
          if (document.activeElement?.matches("article.entry")) {
            event.preventDefault()
            return
          }
          const target =
            origin instanceof HTMLElement &&
            origin.isConnected &&
            origin !== document.body &&
            !origin.matches(":disabled")
              ? origin
              : row?.isConnected
                ? row.querySelector<HTMLElement>(".entry-info")
                : document.getElementById("main-content")
          if (target) {
            event.preventDefault()
            target.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className={subtitle ? "" : "sr-only"}>{subtitle || title}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}
export function SelectField({
  label,
  value,
  onChange,
  children,
  disabled,
}: {
  label: string
  value: string | number
  onChange: (v: string) => void
  children: ReactNode
  disabled?: boolean
}) {
  return (
    <label className="field">
      {label}
      <span className="select-wrap">
        <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {children}
        </select>
        <ChevronDown size={16} />
      </span>
    </label>
  )
}
export function SaveButton({
  media,
  state,
  mutate,
  compact = false,
}: {
  media: Media
  state: State
  mutate: Mutate
  compact?: boolean
}) {
  const saved = state.saved.some((m) => m.id === media.id)
  const [busy, setBusy] = useState(false)
  const label = saved ? "Remove from saved" : "Save for later"
  return (
    <Button
      disabled={busy}
      variant="secondary"
      title={label}
      aria-label={label}
      aria-pressed={saved}
      className={"save-button " + (compact ? "round" : "")}
      onClick={async () => {
        setBusy(true)
        try {
          await mutate(
            "save",
            { id: media.id, saved: !saved },
            saved ? "Removed from saved" : "Saved for later",
          )
        } catch (e) {
          toast.error(errorText(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      <Bookmark fill={saved ? "currentColor" : "none"} />
      {!compact && (saved ? "Saved" : "Save")}
    </Button>
  )
}
export function titleStatus(media: Media, state: State) {
  if (media.diskFormat || state.diskFormats?.[media.id]) return "On disk"
  const status = statusFor(media, state)
  return status === "available"
    ? "Available"
    : status === "partial"
      ? "Partly available"
      : status === "requested"
        ? "Requested"
        : undefined
}
export function MiniEntry({
  entry,
  onOpen,
  children,
}: {
  entry: Entry
  onOpen: (media: Media) => void
  children: ReactNode
}) {
  return (
    <button className="list-item" onClick={() => onOpen(entry.media)}>
      <Art media={entry.media} />
      <span className="list-copy">
        <strong>{entry.media.title}</strong>
        {children}
      </span>
      <ChevronRight size={18} />
    </button>
  )
}
export function Availability({ media, state }: { media: Media; state: State }) {
  const status = titleStatus(media, state)
  return status ? (
    <span className={"availability " + (status === "Available" ? "available" : "")} title={status}>
      {status === "Available" ? <Check /> : <Clock3 />}
      <span className="sr-only">{status}</span>
    </span>
  ) : null
}
