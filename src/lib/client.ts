import type { Catalog, Media, State, DirectoryItem, LibraryTitle, ReviewReport, RemovedUnit } from "./model"
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
  ) {
    super(message)
  }
}
export interface ResponseData {
  state?: State
  requestId?: string
  catalog?: Catalog
  library?: LibraryTitle[]
  stored?: LibraryTitle
  review?: ReviewReport
  archive?: RemovedUnit[]
  results?: Media[]
  media?: Media
  code?: string
  challenge?: string
  url?: string
  expires?: number
  waiting?: boolean
  directory?: DirectoryItem[]
}
// Cookies are shared by HTTPS ports on one host. The random client ID belongs
// to this exact origin. Keep the actual session credential in the HttpOnly cookie.
export function browserDevice() {
  try {
    let device = localStorage.getItem("device")
    if (!device || !/^[a-zA-Z0-9_-]{16,80}$/.test(device)) {
      device = crypto.randomUUID()
      localStorage.setItem("device", device)
    }
    return device
  } catch {
    throw new ApiError("Allow cookies and site data for Reelspace, then reload this page.", 0, "storage")
  }
}
export async function call(action: string, body: object = {}, signal?: AbortSignal): Promise<ResponseData> {
  let res: Response
  try {
    res = await fetch("/api/v1/" + action, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Reelspace": "web",
        "X-Reelspace-Device": browserDevice(),
      },
      cache: "no-store",
      signal: signal || AbortSignal.timeout(55_000),
      body: JSON.stringify(body),
    })
  } catch (error) {
    if (signal?.aborted || error instanceof ApiError) throw error
    throw new ApiError(
      "Can’t reach Reelspace. Check your server connection, then refresh to confirm the latest status.",
      0,
      "network",
    )
  }
  const data = await res.json().catch(() => null)
  if (!data || !res.ok)
    throw new ApiError(
      data?.error || "The server couldn’t complete that action.",
      res.status,
      data?.code || "error",
    )
  return data
}
export type Page =
  | "discover"
  | "library"
  | "cleanup"
  | "archive"
  | "requests"
  | "storage"
  | "people"
  | "saved"
  | "server"
  | "account"
  | "search"
export type Mutate = (action: string, body: object, message?: string) => Promise<ResponseData>
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong. Try again."
}
export function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s.slice(0, 1))
    .join("")
    .toUpperCase()
}
export function shortDate(time: number) {
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}
