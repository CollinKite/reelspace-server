import { test, expect, type Browser, type Page } from "@playwright/test"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { promisify } from "node:util"
import AxeBuilder from "@axe-core/playwright"
const origin = "http://127.0.0.1:3421"

const defaultOrigin = origin
async function openClient(browser: Browser, role: string, width = 1350, origin = defaultOrigin) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width, height: width < 600 ? 844 : 1000 },
    reducedMotion: "reduce",
  })
  const page = await context.newPage()
  await page.addInitScript(
    ({ host, role }) => {
      if (location.origin === host) localStorage.setItem("device", "reelspace-test-device-" + role)
    },
    { host: origin, role },
  )
  // Simulate the identity provider in the browser without sending a PIN to Plex.
  await page.route("https://app.plex.tv/**", async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: '<script>const params=new URLSearchParams(location.hash.slice(2)); if(params.get("code").startsWith("example-"))location.replace(params.get("forwardUrl"))</script>',
    })
  })
  await page.route("https://image.tmdb.org/**", (route) =>
    route.fulfill({
      path: "public/art/orbit-wide.jpg",
      contentType: "image/jpeg",
      headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=31919000" },
    }),
  )
  return page
}
async function login(page: Page, url = "/", returnTo = "/") {
  await page.goto(url)
  const origin = new URL(page.url()).origin
  const sign = page.getByRole("button", { name: "Continue with Plex" })
  await expect(sign).toBeVisible()
  const finished = page.waitForResponse((res) => res.url() === origin + "/api/v1/plex-finish")
  await sign.click()
  const response = await finished
  const data = await response.json()
  expect(response.status(), data.error).toBe(200)
  expect(data.token).toBeUndefined()
  const cookie = (await page.context().cookies(origin)).find((c) => c.name === "reelspace")
  expect(cookie?.httpOnly).toBe(true)
  expect(cookie?.sameSite).toBe("Lax")
  await expect(page).toHaveURL(origin + returnTo)
  expect(
    await page.evaluate(
      () => localStorage.getItem("reelspace-signin") || sessionStorage.getItem("reelspace-signin"),
    ),
  ).toBeNull()
  return data.state
}
async function nav(page: Page, label: string) {
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: new RegExp(label) })
    .click()
}
async function visit(page: Page, fragment: string) {
  await page.goto("/")
  await page.reload()
  await nav(page, fragment)
}

test("catalog artwork is displayed without accepting a year of persistent caching", async ({ browser }) => {
  const page = await openClient(browser, "admin")
  try {
    await page.addInitScript(() => {
      const original = window.fetch
      window.fetch = (url, init) => {
        if (new URL(url instanceof Request ? url.url : url, location.href).host === "image.tmdb.org") {
          const request = new Request(url, init)
          if (request.cache !== "no-store" || request.credentials !== "omit" || request.redirect !== "error")
            return Promise.reject(new Error("Unsafe catalog artwork request"))
        }
        return original(url, init)
      }
    })
    const art = page.waitForRequest("https://image.tmdb.org/**")
    await login(page)
    expect((await art).resourceType()).toBe("fetch")
    for (const selector of [".hero-art img", ".art img"]) {
      const image = page.locator(selector).first()
      await expect(image).toHaveAttribute("src", /^blob:/)
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    }
  } finally {
    await page.context().close()
  }
})

test("two real browser sessions from Plex onboarding to import, reviewed removal and revocation", async ({
  browser,
}) => {
  const admin = await openClient(browser, "admin")
  const member = await openClient(browser, "user", 390)
  try {
    const signed = await login(admin)
    expect(signed.me.owner).toBe(true)
    expect(signed.profiles.length).toBe(6)
    expect(signed.demo).toBe(false)
    for (const device of ["", "another-browser-9999"]) {
      const denied = await admin.context().request.post(origin + "/api/v1/state", {
        headers: { "X-Reelspace": "web", "X-Reelspace-Device": device, Origin: origin },
        data: {},
      })
      expect(denied.status()).toBe(401)
    }
    const authorized = await admin.context().request.post(origin + "/api/v1/state", {
      headers: { "X-Reelspace": "web", "X-Reelspace-Device": "reelspace-test-device-admin", Origin: origin },
      data: {},
    })
    expect(authorized.status()).toBe(200)
    await nav(admin, "People")
    await admin.getByRole("button", { name: "Add member" }).click()
    const dialog = admin.getByRole("dialog")
    await dialog.getByLabel(/Plex user in Overseerr/).selectOption("101")
    await dialog.getByLabel(/Storage limit/).fill("10")
    await dialog.getByRole("button", { name: "Add member" }).click()
    await expect(admin.getByRole("button", { name: /Alice Example/ })).toBeVisible()
    const session = await login(member)
    expect(session.me.role).toBe("user")
    expect(session.users).toBeUndefined()
    expect(session.server).toBeUndefined()
    const poster = member.locator(".poster").filter({ hasText: "First Light" })
    await poster.click()
    const sheet = member.getByRole("dialog")
    await expect(sheet).toContainText("10 GB")
    await sheet.getByRole("button", { name: "Request movie" }).click()
    await expect(sheet).toHaveCount(0)
    await member.locator(".poster").filter({ hasText: "Second Wind" }).click()
    await expect(sheet.getByRole("button", { name: "Manage storage" })).toBeVisible()
    await sheet.getByRole("button", { name: "Manage storage" }).click()
    await expect(member.getByRole("heading", { name: "0 GB free" })).toBeVisible()
    await visit(admin, "Requests")
    const row = admin.getByRole("article").filter({ hasText: "First Light" })
    await row.getByRole("button", { name: "Approve" }).click()
    await dialog.getByRole("button", { name: "Approve" }).click()
    await expect(row).toContainText("Processing")
    await admin.getByRole("button", { name: "Sync library" }).click()
    await expect(row).toContainText("Available")
    await member.reload()
    await expect(member.getByRole("heading", { name: "2 GB free" })).toBeVisible()
    await member.getByRole("button", { name: "Request removal" }).click()
    await sheet.getByRole("button", { name: "Request removal" }).click()
    await expect(member.getByText("Removal requested")).toBeVisible()
    await admin.reload()
    await row.getByRole("button", { name: "Verify removal" }).click()
    await dialog.getByRole("button", { name: "Verify removal" }).click()
    await expect(dialog.getByRole("alert")).toContainText("still exists")
    await dialog.getByRole("button", { name: "Go back" }).click()
    await row.getByRole("button", { name: "Move to shared" }).click()
    await dialog.getByRole("button", { name: "Move to shared" }).click()
    await expect(row).toContainText("Shared library")
    await member.reload()
    await expect(member.getByRole("heading", { name: "10 GB free" })).toBeVisible()
    await nav(admin, "People")
    await admin.getByRole("button", { name: /Alice Example/ }).click()
    await dialog.getByRole("switch", { name: /Pause/ }).click()
    await dialog.getByRole("button", { name: "Pause access" }).click()
    await expect(dialog).toHaveCount(0)
    await member.reload()
    await expect(member.getByRole("button", { name: "Continue with Plex" })).toBeVisible()
  } finally {
    await member.context().close()
    await admin.context().close()
  }
})
test("pending member redeems an email invitation with a new Plex sign-in in the same browser", async ({
  browser,
}) => {
  const admin = await openClient(browser, "admin")
  const newcomer = await openClient(browser, "bob", 375)
  try {
    const pending = await login(newcomer)
    expect(pending.me.access).toBe("pending")
    await expect(newcomer.getByRole("heading", { name: "Waiting for access" })).toBeVisible()
    await login(admin)
    await nav(admin, "People")
    await admin.getByRole("button", { name: "Add member" }).click()
    const dialog = admin.getByRole("dialog")
    await dialog.getByRole("tab", { name: "Invite link" }).click()
    await dialog.getByLabel(/Plex email/).fill("bob@example.test")
    await dialog.getByLabel(/Storage limit/).fill("15")
    await dialog.getByRole("button", { name: "Create link" }).click()
    const link = await dialog.getByLabel("Invitation link").inputValue()
    expect(link).toContain("/#join=")
    const joined = await login(newcomer, link)
    expect(joined.me.access).toBe("active")
    expect(joined.me.quota).toBe(15e9)
    await expect(newcomer.locator(".poster").first()).toBeVisible()
    await admin.reload()
    await expect(admin.getByRole("button", { name: /Bob Example.*15 GB/ })).toBeVisible()
    await expect(admin.getByText("Pending invitations")).toHaveCount(0)
  } finally {
    await admin.context().close()
    await newcomer.context().close()
  }
})
test("a browser with site data disabled gets a recoverable message before any sign-in", async ({
  browser,
}) => {
  for (const key of ["localStorage", "sessionStorage"]) {
    const context = await browser.newContext({ baseURL: origin })
    try {
      const page = await context.newPage()
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(error.name))
      let attempts = 0
      page.on("request", (req) => {
        if (req.url().endsWith("/plex-start")) attempts++
      })
      await page.addInitScript(
        (name) =>
          Object.defineProperty(window, name, {
            configurable: true,
            get: () => {
              throw new DOMException("Disabled", "SecurityError")
            },
          }),
        key,
      )
      await page.goto("/")
      const message = page.getByRole("main").getByRole("alert")
      await expect(message).toContainText("Allow cookies and site data")
      await page.getByRole("button", { name: "Continue with Plex" }).click()
      await expect(message).toContainText("Allow cookies and site data")
      expect(errors).toEqual([])
      expect(attempts).toBe(0)
    } finally {
      await context.close()
    }
  }
})
test("sign-out everywhere invalidates another browser session and preserves the same Plex account", async ({
  browser,
}) => {
  const one = await openClient(browser, "guest", 375)
  const two = await openClient(browser, "guest", 830)
  try {
    const a = await login(one)
    const b = await login(two)
    expect(a.me.id).toBe(b.me.id)
    await one.getByRole("button", { name: "Account", exact: true }).click()
    await one.getByRole("button", { name: "Sign out on all devices" }).click()
    const sheet = one.getByRole("dialog")
    await sheet.getByRole("button", { name: "Cancel" }).click()
    await two.reload()
    await expect(two.getByRole("heading", { name: "Waiting for access" })).toBeVisible()
    await one.getByRole("button", { name: "Sign out on all devices" }).click()
    await sheet.getByRole("button", { name: "Sign out everywhere" }).click()
    await expect(one.getByRole("button", { name: "Continue with Plex" })).toBeVisible()
    await two.reload()
    await expect(two.getByRole("button", { name: "Continue with Plex" })).toBeVisible()
    const next = await login(two)
    expect(next.me.id).toBe(a.me.id)
    await two.getByRole("button", { name: "Account", exact: true }).click()
    await two.getByRole("button", { name: "Delete account" }).click()
    const confirmation = two.getByRole("dialog")
    const remove = confirmation.getByRole("button", { name: "Delete account" })
    await expect(remove).toBeDisabled()
    await confirmation.getByLabel("Type DELETE to confirm").fill("DELETE")
    await remove.click()
    await expect(two.getByRole("button", { name: "Continue with Plex" })).toBeVisible()
    expect((await login(one)).me.id).not.toBe(a.me.id)
  } finally {
    await one.context().close()
    await two.context().close()
  }
})
test("HTTP boundaries reject cross-origin, browser-as-native, oversized, malformed and anonymous writes", async ({
  request,
}) => {
  const url = origin + "/api/v1/"
  const headers = { "X-Reelspace": "web", Origin: origin, "Content-Type": "application/json" }
  const cases: [string, Record<string, string>, string, number][] = [
    ["demo", headers, "{}", 403],
    ["state", headers, "{}", 401],
    ["state", { ...headers, Origin: "https://wrong.invalid" }, "{}", 403],
    ["session", { ...headers, "X-Reelspace": "native" }, "{}", 403],
    ["session", { ...headers, Authorization: "Bearer invalid" }, "{}", 403],
    ["session", { ...headers, "Content-Type": "text/plain" }, "{}", 415],
    ["session", headers, "?", 400],
    ["session", headers, " ".repeat(17000), 413],
    ["request", headers, "{}", 401],
    [
      "session",
      { "X-Reelspace": "native", "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
      "{}",
      403,
    ],
  ]
  for (const [action, h, data, expected] of cases) {
    const res = await request.post(url + action, { headers: h, data })
    expect(res.status(), action).toBe(expected)
    expect(res.headers()["cache-control"]).toContain("no-store")
    expect(await res.text()).not.toContain("seerr-test")
  }
  const main = await request.get(origin)
  expect(main.headers()["content-security-policy"]).toContain("frame-ancestors 'none'")
  expect(main.headers()["content-security-policy"]).not.toContain("unsafe-eval")
  expect(main.headers()["referrer-policy"]).toBe("no-referrer")
  expect(main.headers()["x-frame-options"]).toBe("DENY")
  expect((await request.get(url + "state")).status()).toBe(405)
  expect((await request.get(origin + "/install/invalid/Reelspace.ipa")).status()).toBe(404)
})
test("a standalone TMDB and Arr server handles an invited Plex member through discovery, approval and import", async ({
  browser,
}) => {
  const site = "http://127.0.0.1:3423"
  const admin = await openClient(browser, "admin", 1180, site)
  const member = await openClient(browser, "user", 390, site)
  try {
    const state = await login(admin)
    expect(state.server.services).toEqual(["Plex", "TMDB", "Radarr", "Sonarr"])
    await nav(admin, "People")
    await admin.getByRole("button", { name: "Add member" }).click()
    const form = admin.getByRole("dialog")
    await expect(form.getByRole("tab", { name: "Plex users" })).toHaveCount(0)
    await form.getByLabel(/Plex email/).fill("alice@example.test")
    await form.getByLabel(/Storage limit/).fill("10")
    await form.getByRole("button", { name: "Create link" }).click()
    const link = await form.getByLabel("Invitation link").inputValue()
    expect(link).toContain(site + "/#join=")
    const account = await login(member, link)
    expect(account.me.quota).toBe(10e9)
    await member.getByRole("button", { name: "Search", exact: true }).click()
    await member.getByRole("searchbox", { name: "Search movies and TV" }).fill("First")
    await member.locator(".poster").filter({ hasText: "First Light" }).click()
    const sheet = member.getByRole("dialog")
    await expect(sheet).toContainText("10 GB")
    await sheet.getByRole("button", { name: "Request movie" }).click()
    await expect(sheet).toHaveCount(0)
    await visit(admin, "Requests")
    const row = admin.getByRole("article").filter({ hasText: "First Light" })
    await row.getByRole("button", { name: "Approve" }).click()
    await form.getByRole("button", { name: "Approve" }).click()
    await expect(row).toContainText("Processing")
    await admin.getByRole("button", { name: "Sync library" }).click()
    await expect(row).toContainText("Available")
    await visit(member, "My storage")
    await expect(member.getByRole("heading", { name: "2 GB free" })).toBeVisible()
  } finally {
    await member.context().close()
    await admin.context().close()
  }
})
test("real Swift network client exercises the isolated Next.js routes", async () => {
  test.skip(
    process.platform !== "darwin" || !existsSync("ios/Package.swift"),
    "Requires the macOS client test project",
  )
  test.setTimeout(150000)
  const cmd = await promisify(execFile)("swift", ["test", "--package-path", "ios", "--jobs", "1"], {
    env: { ...process.env, REELSPACE_TEST_FIXTURE: "1" },
  })
  expect(cmd.stdout + cmd.stderr).toContain("0 failures")
  expect(cmd.stdout + cmd.stderr).toContain("testNativeTransportAndSessionLifecycle")
})

test("Plex inventory covers disk-only titles, free capacity, assignment and approved release", async ({
  browser,
}) => {
  const inventory = "http://127.0.0.1:3425"
  const admin = await openClient(browser, "admin", 1360, inventory)
  const member = await openClient(browser, "user", 390, inventory)
  try {
    const signed = await login(admin)
    expect(signed.library.movies).toBe(13)
    expect(signed.library.shows).toBe(12)
    expect(signed.server.capacity).toBe(85_000_000_000)
    expect(signed.server.allocated).toBe(40_000_000_000)
    await admin.getByRole("button", { name: "Browse library" }).click()
    await expect(admin.getByRole("heading", { name: "Library", exact: true })).toBeVisible()
    await expect(admin.locator(".library-grid .poster")).toHaveCount(25)
    const { violations } = await new AxeBuilder({ page: admin })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze()
    expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
    for (const width of [320, 375, 390, 744, 820, 850, 1000, 1132, 1250, 1400]) {
      await admin.setViewportSize({ width, height: 920 })
      expect(
        await admin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(1)
    }
    await admin.getByRole("combobox", { name: "Sort library" }).selectOption("size")
    await admin.getByLabel("Search library").fill("Burnout")
    await expect(admin.locator(".library-grid .poster")).toHaveCount(1)
    await admin.locator(".library-grid .poster").click()
    const dialog = admin.getByRole("dialog")
    await expect(dialog.getByText("12 GB on disk")).toBeVisible()
    await expect(dialog.getByRole("link", { name: /Open Plex/ })).toBeVisible()
    await expect(dialog.getByRole("button", { name: "Request movie" })).toHaveCount(0)
    await admin.keyboard.press("Escape")
    await admin.getByLabel("Search library").clear()
    await admin.getByText("On disk only", { exact: true }).click()
    await expect(admin.locator(".library-grid .poster")).toHaveCount(1)
    await admin.locator(".library-grid .poster").click()
    await expect(dialog).toContainText("no playable Plex copy")
    await expect(dialog.getByRole("link", { name: /Open Plex/ })).toHaveCount(0)
    await admin.keyboard.press("Escape")
    await admin.getByRole("button", { name: /free on the drive/ }).click()
    await expect(admin.getByRole("heading", { name: /Storage pool · 85 GB/ })).toBeVisible()
    await admin.getByText("Storage to review").click()
    await expect(admin.getByText(/possible incomplete copies/)).toBeVisible()
    await admin.getByRole("switch", { name: "Use available disk space" }).click()
    await admin.getByLabel(/Total storage/).fill("74")
    await admin.getByRole("button", { name: "Save", exact: true }).click()
    await expect(admin.getByRole("heading", { name: /Storage pool · 74 GB/ })).toBeVisible()
    await admin.getByRole("switch", { name: "Use available disk space" }).click()
    await admin.getByRole("button", { name: "Save", exact: true }).click()
    await expect(admin.getByRole("heading", { name: /Storage pool · 85 GB/ })).toBeVisible()
    await nav(admin, "People")
    await admin.getByRole("button", { name: "Add member" }).click()
    await dialog.getByLabel(/Plex user in Overseerr/).selectOption("101")
    await dialog.getByLabel(/Storage limit/).fill("5")
    await dialog.getByRole("button", { name: "Add member" }).click()
    await expect(admin.getByRole("button", { name: /Alice Example/ })).toBeVisible()
    const user = await login(member)
    expect(user.server).toBeUndefined()
    await nav(member, "Library")
    await member.getByLabel("Search library").fill("Burnout")
    await member.locator(".library-grid .poster").click()
    await expect(member.getByText("12 GB on disk")).toBeVisible()
    await expect(member.getByRole("button", { name: "Assign" })).toHaveCount(0)
    await member.getByRole("dialog").getByRole("button", { name: "Save for later" }).click()
    await expect(member.getByRole("dialog")).toContainText("Saved")
    await member.keyboard.press("Escape")
    await nav(admin, "Library")
    await admin.getByLabel("Search library").fill("Burnout")
    await admin.locator(".library-grid .poster").click()
    await dialog.getByRole("button", { name: "Assign", exact: true }).click()
    await dialog.getByLabel("Assign storage to").selectOption(user.me.id)
    await expect(dialog.getByRole("button", { name: "Assign 12 GB" })).toBeDisabled()
    await dialog.getByRole("checkbox", { name: /Raise Alice/ }).click()
    await dialog.getByRole("button", { name: "Assign 12 GB" }).click()
    await expect(dialog.getByRole("button", { name: "Assign 12 GB" })).toHaveCount(0)
    await admin.keyboard.press("Escape")
    await member.setViewportSize({ width: 320, height: 620 })
    await member.reload()
    await member.getByLabel("Search library").fill("Burnout")
    await member.locator(".library-grid .poster").click()
    const actions = member.locator(".existing .actions [data-slot=button]")
    await expect(actions).toHaveCount(3)
    for (const width of [320, 375, 390, 430]) {
      await member.setViewportSize({ width, height: 700 })
      await expect
        .poll(() =>
          actions.evaluateAll((nodes) =>
            nodes.every(
              (n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth,
            ),
          ),
        )
        .toBe(true)
    }
    await member.keyboard.press("Escape")
    await visit(member, "My storage")
    await expect(member.getByRole("heading", { name: "0 GB free" })).toBeVisible()
    await member.getByRole("button", { name: "Request removal" }).click()
    await member.getByRole("dialog").getByRole("button", { name: "Request removal" }).click()
    await expect(member.getByText("Removal requested")).toBeVisible()
    await visit(admin, "Requests")
    await admin.setViewportSize({ width: 360, height: 798 })
    await admin.getByRole("button", { name: "Verify removal" }).click()
    await expect(dialog.getByRole("heading", { name: "Verify removal?" })).toBeVisible()
    await expect(dialog).toContainText("never deletes files")
    await expect(dialog.getByRole("link", { name: "Open in Plex" })).toBeVisible()
    await dialog.getByRole("button", { name: "Verify removal" }).click()
    await expect(dialog).toContainText("still in Plex")
    await expect(dialog).toContainText("Move to shared")
    expect(await admin.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(
      1,
    )
    await dialog.getByRole("button", { name: "Go back" }).click()
    await admin.getByRole("button", { name: "Move to shared" }).click()
    await expect(dialog).toContainText("12 GB")
    await expect(dialog).toContainText("Free space on the drive stays the same.")
    await dialog.getByRole("button", { name: "Move to shared" }).click()
    await expect(dialog).toHaveCount(0)
    const kept = admin.getByRole("article").filter({ hasText: "Burnout" })
    await expect(kept).toContainText("Shared library")
    await expect(kept).not.toContainText("Removed")
    await member.reload()
    await expect(member.getByRole("heading", { name: "12 GB free" })).toBeVisible()
    await nav(member, "Library")
    await expect(member.locator(".library-grid .poster")).toHaveCount(25)
    await expect(member.getByText("Storage review")).toHaveCount(0)
    await member.getByRole("button", { name: "Removed titles" }).click()
    await expect(member.getByText("No removals recorded")).toBeVisible()
    await member.goto("/#cleanup")
    await expect(member.locator("main .discover")).toBeVisible()
    await expect(member.getByText(/Alex Sunshine|Mia Chen/)).toHaveCount(0)
    const status = await member.evaluate(
      async () =>
        (
          await fetch("/api/v1/review", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Reelspace": "web",
              "X-Reelspace-Device": localStorage.getItem("device")!,
            },
            body: "{}",
          })
        ).status,
    )
    expect(status).toBe(403)
  } finally {
    await admin.context().close()
    await member.context().close()
  }
})

test("an admin can release a personal assignment from My storage and keep the file on Plex", async ({
  browser,
}) => {
  const host = "http://127.0.0.1:3425"
  const page = await openClient(browser, "admin", 390, host)
  try {
    const { me } = await login(page)
    const headers = {
      "X-Reelspace": "web",
      "X-Reelspace-Device": "reelspace-test-device-admin",
      Origin: host,
    }
    const assigned = await page.context().request.post(host + "/api/v1/assign", {
      headers,
      data: { id: "movie-100", seasons: [], bytes: 12e9, person: me.id, revision: me.revision },
    })
    expect(assigned.status()).toBe(200)
    await page.goto("/#storage")
    await page.reload()
    const sheet = page.getByRole("dialog")
    const row = page.getByRole("article").filter({ hasText: "Burnout" })
    await expect(page.getByRole("heading", { name: "28 GB free" })).toBeVisible()
    await expect(row.getByRole("button", { name: "Move to shared" })).toBeVisible()
    await row.getByRole("button", { name: "Request removal" }).click()
    await sheet.getByRole("button", { name: "Request removal" }).click()
    await expect(row).toContainText("Verify removal checks for files you already deleted")
    await row.getByRole("button", { name: "Verify removal" }).click()
    await expect(sheet).toContainText("40 seconds")
    await expect(sheet.getByRole("link", { name: "Open in Plex" })).toHaveAttribute(
      "href",
      /^https:\/\/app\.plex\.tv\//,
    )
    for (const width of [320, 390, 466, 669, 951]) {
      await page.setViewportSize({ width, height: 760 })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
    }
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze()
    expect(violations.map((v) => v.id)).toEqual([])
    await sheet.getByRole("button", { name: "Go back" }).click()
    await row.getByRole("button", { name: "Move to shared" }).click()
    await expect(sheet).toContainText("return 12 GB to your allowance")
    await sheet.getByRole("button", { name: "Move to shared" }).click()
    await expect(page.getByRole("heading", { name: "40 GB free" })).toBeVisible()
    await expect(row).toHaveCount(0)
    const again = await page.context().request.post(host + "/api/v1/state", { headers, data: {} })
    const last = (await again.json()).state
    expect(last.availability["movie-100"]).toBe("available")
    expect(last.server.volume.free).toBe(110e9)
    expect(last.me.used).toBe(0)
  } finally {
    await page.context().close()
  }
})

test("two members see existing files and race for the same season without duplicate charges", async ({
  browser,
}) => {
  const base = "http://127.0.0.1:3428"
  const [admin, alice, bob] = await Promise.all(
    ["admin", "user", "bob"].map((r) => openClient(browser, r, 390, base)),
  )
  const output = process.env.REELSPACE_SCREENSHOTS
  const screenshot = async (page: Page, file: string) => {
    if (!output) return
    await page.evaluate(() => document.fonts.ready)
    await page
      .getByRole("dialog")
      .locator(".art img")
      .evaluateAll((images) => Promise.all(images.map((i) => (i as HTMLImageElement).decode())))
    await page.screenshot({ path: output + "/" + file + ".png", animations: "disabled" })
  }
  const call = async (page: Page, role: string, action: string, data: object = {}) => {
    const result = await page.context().request.post(base + "/api/v1/" + action, {
      headers: { "X-Reelspace": "web", "X-Reelspace-Device": "reelspace-test-device-" + role, Origin: base },
      data,
    })
    expect(result.status()).toBe(200)
    return (await result.json()).state
  }
  const dialog = (p: Page) => p.getByRole("dialog")
  const clickTitle = async (p: Page, title: string) => {
    await p.locator(".poster").filter({ hasText: title }).first().click()
    await expect(dialog(p).getByText("Checking availability")).toHaveCount(0)
    await expect(dialog(p).getByRole("heading", { name: title })).toBeVisible()
  }
  const send = (p: Page) => dialog(p).getByRole("button", { name: "Request seasons" }).click()
  try {
    for (const page of [admin, alice, bob]) {
      await page.route("https://image.tmdb.org/**", (route) => {
        const file = new URL(route.request().url()).pathname.split("/").at(-1)
        const allowed = [
          "empire.jpg",
          "drifters.jpg",
          "riptide.jpg",
          "pines.jpg",
          "marmalade.jpg",
          "company.jpg",
        ]
        return route.fulfill({
          path: "public/art/" + (file && allowed.includes(file) ? file : "orbit.jpg"),
          contentType: "image/jpeg",
          headers: { "Access-Control-Allow-Origin": "*" },
        })
      })
    }
    await login(admin)
    for (const plexId of ["101", "102"])
      await call(admin, "admin", "add", { plexId, quota: 20, movieProfile: 4, tvProfile: 4 })
    await Promise.all([login(alice), login(bob)])
    await nav(alice, "Library")
    await clickTitle(alice, "The Tall Pines")
    await expect(dialog(alice)).toContainText("Available on Plex")
    await expect(dialog(alice).getByRole("link", { name: /Open Plex/ })).toBeVisible()
    await expect(dialog(alice).getByRole("button", { name: /Request movie/ })).toHaveCount(0)
    await screenshot(alice, "available-movie")
    await alice.keyboard.press("Escape")
    await clickTitle(alice, "Marmalade")
    await expect(dialog(alice)).toContainText("Available on Plex")
    await expect(dialog(alice).getByRole("button", { name: "Request seasons" })).toHaveCount(0)
    await screenshot(alice, "available-show")
    await alice.keyboard.press("Escape")
    await clickTitle(alice, "Riptide")
    await expect(dialog(alice).getByRole("checkbox", { name: /Season 1/ })).toBeDisabled()
    await expect(dialog(alice).getByRole("checkbox", { name: /Season 2/ })).toBeChecked()
    await screenshot(alice, "missing-season")
    await alice.keyboard.press("Escape")
    await nav(alice, "Discover")
    await Promise.all([clickTitle(alice, "Empire of Dust"), clickTitle(bob, "Empire of Dust")])
    // Deliberately hold both network requests until the clients have submitted
    // the same pending selection. The real HTTP server and SQLite decide the winner.
    let ready = 0
    let go!: () => void
    const barrier = new Promise<void>((resolve) => {
      go = resolve
    })
    for (const page of [alice, bob])
      await page.route(
        "**/api/v1/request",
        async (route) => {
          if (++ready === 2) go()
          await barrier
          await route.continue()
        },
        { times: 1 },
      )
    const responses = Promise.all(
      [alice, bob].map((p) => p.waitForResponse((r) => r.url().endsWith("/api/v1/request"))),
    )
    await Promise.all([send(alice), send(bob)])
    const pair = await responses
    expect(pair.map((r) => r.status()).sort()).toEqual([200, 409])
    const runnerUp = pair[0].ok() ? bob : alice
    const runnerRole = runnerUp === bob ? "bob" : "user"
    const conflict = dialog(runnerUp).locator(".claim-notice")
    await expect(conflict).toContainText("Season 1 was just requested")
    await expect(conflict).toContainText("No extra space was reserved")
    await expect(dialog(runnerUp).getByRole("checkbox", { name: /Season 1/ })).toBeDisabled()
    await expect(dialog(runnerUp).getByRole("checkbox", { name: /Season 1/ })).not.toBeChecked()
    await expect(dialog(runnerUp).getByRole("button", { name: "Request seasons" })).toBeDisabled()
    await screenshot(runnerUp, "same-season")
    const after = await call(admin, "admin", "state")
    expect(after.entries).toHaveLength(1)
    expect(after.server.reserved).toBe(7_000_000_000)
    expect((await call(runnerUp, runnerRole, "state")).me.reserved).toBe(0)
    await dialog(runnerUp)
      .getByRole("checkbox", { name: /Season 2/ })
      .click()
    await expect(dialog(runnerUp).locator(".quote")).toContainText("5.3 GB")
    await screenshot(runnerUp, "different-season")
    await send(runnerUp)
    await expect(dialog(runnerUp)).toHaveCount(0)
    const end = await call(admin, "admin", "state")
    expect(end.entries).toHaveLength(2)
    expect(new Set(end.entries.map((e: { ownerId: string }) => e.ownerId)).size).toBe(2)
    expect(end.server.reserved).toBe(12_300_000_000)
    expect((await call(runnerUp, runnerRole, "state")).entries[0].seasons).toEqual([2])
  } finally {
    await Promise.all([admin, alice, bob].map((p) => p.context().close()))
  }
})

test("an archived movie offers only the required quota increase and a separately approved new search", async ({
  browser,
}) => {
  const admin = await openClient(browser, "admin", 390, "http://127.0.0.1:3432")
  try {
    const initial = await login(admin, "/#archive", "/#archive")
    expect(initial.me.quota).toBe(40e9)
    const title = admin.getByRole("button", { name: /First Light/ })
    await expect(title).toContainText("Admin only")
    await expect(title).toContainText("Earlier Radarr")
    await title.click()
    const sheet = admin.getByRole("dialog")
    const raise = sheet.getByRole("button", { name: "Raise my limit to 72 GB" })
    await expect(raise).toBeVisible()
    await expect(sheet).toContainText(/Use 32 GB of unassigned storage/)
    await expect(sheet).toContainText("13 GB for others")
    await expect(sheet).toContainText("new Radarr search")
    await expect(sheet.getByRole("button", { name: "Request again" })).toHaveCount(0)
    await admin.setViewportSize({ width: 320, height: 720 })
    const { violations } = await new AxeBuilder({ page: admin })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze()
    expect(violations.map((v) => v.id)).toEqual([])
    const edit = admin.waitForResponse((r) => r.url().endsWith("/api/v1/member"))
    await raise.click()
    const updated = (await (await edit).json()).state
    expect(updated.me.quota).toBe(72e9)
    expect(updated.me.reserved).toBe(0)
    expect(updated.entries).toHaveLength(0)
    await sheet.getByRole("button", { name: "Request again" }).click()
    await expect(sheet).toHaveCount(0)
    await visit(admin, "Requests")
    const row = admin.getByRole("article").filter({ hasText: "First Light" })
    await row.getByRole("button", { name: "Approve" }).click()
    await expect(sheet).toContainText("Search Radarr once")
    await sheet.getByRole("button", { name: "Approve" }).click()
    await expect(row).toContainText("Processing")
    await admin.goto("/#archive")
    await title.click()
    await expect(sheet.getByRole("button", { name: "Request again" })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "View requests" })).toBeVisible()
  } finally {
    await admin.context().close()
  }
})

test("admin watch history, non-destructive estimates, persistent protection and a keyboard service selector", async ({
  browser,
}) => {
  const admin = await openClient(browser, "admin", 951, "http://127.0.0.1:3425")
  try {
    await login(admin)
    await admin.setViewportSize({ width: 951, height: 669 })
    const shelf = admin.getByRole("region", { name: "Popular US shows" })
    await expect(shelf.locator(".poster")).toHaveCount(2)
    await expect(shelf.getByRole("radio")).toHaveCount(6)
    await shelf.getByRole("radio", { name: "Netflix" }).click()
    await admin.keyboard.press("ArrowRight")
    await expect(shelf.getByRole("radio", { name: "Apple TV" })).toBeChecked()
    await expect(shelf.locator(".poster")).toHaveCount(1)
    await expect(shelf.locator(".poster")).toContainText("The Valley 2")
    await expect(admin.locator(".hero-art img")).toHaveCSS("object-position", /0%$/)
    await admin.getByRole("button", { name: "Browse library" }).click()
    await admin.getByRole("button", { name: "Storage review" }).click()
    await expect(admin.getByRole("heading", { name: "Storage review" })).toBeVisible()
    await admin.getByLabel("Filter files to review").selectOption("played")
    await expect(admin.locator(".review-item")).toHaveCount(1)
    await expect(admin.locator(".review-count")).toContainText("1 result · Up to")
    await expect(admin).toHaveURL(/#cleanup\/played$/)
    await admin.reload()
    await expect(admin.getByLabel("Filter files to review")).toHaveValue("played")
    await expect(admin.locator(".review-item")).toHaveCount(1)
    await admin.setViewportSize({ width: 390, height: 844 })
    await expect(admin.locator(".review-item").first()).toBeInViewport({ ratio: 0.9 })
    const rule = admin.locator(".review-rules")
    await rule.locator("summary").click()
    await expect(rule).toContainText("New imports or activity restart the clock")
    await rule.locator("summary").click()
    await admin.setViewportSize({ width: 951, height: 669 })
    await admin.getByLabel("Filter files to review").selectOption("all")
    await admin.getByRole("radio", { name: "All files" }).click()
    await admin.getByRole("checkbox").first().click()
    await expect(admin.locator(".review-estimate")).toContainText("1 selected")
    await expect(admin.locator(".review-estimate")).toContainText("free")
    const picked = admin.locator(".review-item.picked")
    const title = await picked.locator(".review-copy strong").innerText()
    await picked.locator(".review-details").click()
    await picked.getByRole("button", { name: "Protect", exact: true }).click()
    await expect(admin.locator(".review-item.picked")).toHaveCount(0)
    await admin.reload()
    await admin.getByRole("radio", { name: "Protected", exact: true }).click()
    const saved = admin.getByRole("article", { name: title, exact: true })
    await saved.locator(".review-details").click()
    await saved.getByRole("button", { name: "Remove protection" }).click()
    await expect(saved).toHaveCount(0)
    await admin.getByRole("radio", { name: "To review", exact: true }).click()
    await admin.getByRole("article", { name: title, exact: true }).locator(".review-details").click()
    await admin.setViewportSize({ width: 320, height: 720 })
    // Simulate the short scroll offset retained across a fold. The masthead
    // used to cover the Sync button after resizing.
    await admin.evaluate(() => window.scrollTo(0, 61))
    const sync = admin.getByRole("button", { name: "Sync library" })
    await expect(sync).toBeInViewport({ ratio: 1 })
    expect(
      await sync.evaluate((button) => {
        const r = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      }),
    ).toBeTruthy()
    await admin.locator("main .review-back").focus()
    // WebKit on this Mac uses Option-Tab to include buttons in keyboard navigation.
    const nextButton = browser.browserType().name() === "webkit" ? "Alt+Tab" : "Tab"
    await admin.keyboard.press(nextButton)
    await expect(sync).toBeFocused()
    const { violations } = await new AxeBuilder({ page: admin })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
      .analyze()
    expect(violations.map((v) => [v.id, v.nodes.slice(0, 2).map((n) => n.target)])).toEqual([])
    await admin.getByRole("radio", { name: "Watch history" }).click()
    await expect(admin.locator(".log-line")).toHaveCount(5)
    await expect(admin.locator(".log-line").first()).toBeInViewport({ ratio: 0.9 })
    await expect(admin).toHaveURL(/#cleanup\/history$/)
    await admin.reload()
    await expect(admin.getByRole("heading", { name: "Watch history" })).toBeVisible()
    await expect(admin.locator(".review-summary")).toHaveCount(0)
    const type = admin.getByLabel("Filter activity")
    await type.selectOption("watched")
    await expect(admin.locator(".log-line")).toHaveCount(3)
    await type.selectOption("marked")
    await expect(admin.locator(".log-line")).toContainText("Marked watched")
    await type.selectOption("resume")
    await expect(admin.locator(".log-line")).toHaveCount(1)
    await expect(admin.locator(".log-line")).toContainText("43%")
    await admin.getByLabel("Select viewer").selectOption("Mia Chen")
    await expect(admin.getByText("No matching history")).toBeVisible()
    await type.selectOption("")
    await admin.getByLabel("Select viewer").selectOption("Alex Sunshine")
    await expect(admin.locator(".log-line")).toHaveCount(2)
    await admin.getByLabel("Find a viewer or title").fill("Burnout")
    await expect(admin.locator(".review-count")).toContainText("1 record ·")
    await expect(admin.locator(".log-line")).toContainText("43%")
    for (const width of [320, 390, 669, 951, 1360]) {
      await admin.setViewportSize({ width, height: 820 })
      expect(
        await admin.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
    }
  } finally {
    await admin.context().close()
  }
})
