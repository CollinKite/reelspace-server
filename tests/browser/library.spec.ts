import { test, expect, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"

async function load(page: Page) {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "The Last Orbit" })).toBeVisible()
}
async function nav(page: Page, label: string) {
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: new RegExp(label, "i") })
    .click()
}
async function switchDemo(page: Page, role: "user" | "admin") {
  await page.getByRole("button", { name: /Account menu/ }).click()
  await page.getByRole("menuitem", { name: "Switch to " + role + " demo" }).click()
  await expect(
    page.getByRole("button", { name: role === "admin" ? /Account menu, AM/ : /Account menu, JC/ }),
  ).toBeVisible()
}
async function noOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)
}
async function noAccessibilityErrors(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze()
  expect(
    violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
    "WCAG checks",
  ).toEqual([])
}

test("browse, select a movie profile, request, approve, finish, and move to shared", async ({ page }) => {
  await load(page)
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: "Request", exact: true }).click()
  await expect(dialog).toContainText("12.4 GB")
  await dialog.getByLabel(/Radarr profile/).selectOption("3")
  await expect(dialog).toContainText("5 GB")
  await dialog.getByRole("button", { name: "Request movie" }).click()
  await expect(dialog).toHaveCount(0)
  await nav(page, "Requests")
  const row = page.getByRole("article").filter({ hasText: "The Last Orbit" })
  await expect(row).toContainText("Awaiting approval")
  await expect(row).toContainText("HD-720p")
  for (const name of ["Approve", "Finish import", "Request removal", "Move to shared"]) {
    await row.getByRole("button", { name, exact: true }).click()
    await dialog.getByRole("button", { name, exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  await expect(row).toContainText("Shared library")
  await nav(page, "My storage")
  await expect(page.getByRole("heading", { name: "91.3 GB free" })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("heading", { name: "91.3 GB free" })).toBeVisible()
})
test("a mobile user can bookmark at capacity, reclaim a reservation and spend it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await load(page)
  await switchDemo(page, "user")
  await expect(page.getByRole("button", { name: /People/ })).toHaveCount(0)
  await page.getByRole("button", { name: "Request", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("isn’t enough room")
  await expect(dialog.getByRole("button", { name: "Request movie" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Save for later" }).click()
  await expect(dialog.getByRole("button", { name: "Remove from saved" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await dialog.getByRole("button", { name: "Manage storage" }).click()
  await expect(page.getByRole("heading", { name: "0.1 GB free" })).toBeVisible()
  await page.getByRole("button", { name: "Cancel request", exact: true }).click()
  await dialog.getByRole("button", { name: "Cancel request", exact: true }).click()
  await expect(page.getByRole("heading", { name: "9 GB free" })).toBeVisible()
  await nav(page, "Discover")
  await page.locator(".poster").filter({ hasText: "Pip" }).first().click()
  await expect(dialog.getByRole("combobox")).toHaveCount(0)
  await dialog.getByRole("button", { name: "Request movie" }).click()
  await expect(dialog).toHaveCount(0)
  await nav(page, "Requests")
  const pip = page.getByRole("article").filter({ hasText: "Pip" })
  await expect(pip).toContainText("Awaiting approval")
  await expect(pip.getByRole("button", { name: "Approve" })).toHaveCount(0)
  await page.goto("/#people")
  await expect(page.getByRole("heading", { name: "The Last Orbit" })).toBeVisible()
  await expect(page.getByText("Add member")).toHaveCount(0)
  await noOverflow(page)
})
test("an admin can enable auto-approval and a member can track their own download and import", async ({
  page,
}) => {
  await load(page)
  await nav(page, "People")
  const jamie = page.getByRole("button", { name: /Jamie Chen/ })
  await jamie.click()
  const sheet = page.getByRole("dialog")
  const preference = sheet.getByRole("switch", { name: "Auto-approve requests" })
  await expect(preference).not.toBeChecked()
  await sheet.getByRole("spinbutton").fill("150")
  await preference.click()
  await sheet.getByRole("button", { name: "Save changes" }).click()
  await expect(jamie).toContainText("Auto-approval on")
  await switchDemo(page, "user")
  await nav(page, "Discover")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Request", exact: true }).click()
  await expect(sheet).toContainText("Auto-approval is on")
  await sheet.getByRole("button", { name: "Request movie" }).click()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole("button", { name: "Track", exact: true }).click()
  const row = page.getByRole("article").filter({ hasText: "The Last Orbit" })
  await expect(row).toBeFocused()
  await expect(row.getByRole("progressbar")).toBeInViewport()
  await row.locator(".entry-info").click()
  await sheet.getByRole("button", { name: "View requests" }).click()
  await expect(row).toBeFocused()
  await expect(row.getByRole("progressbar")).toBeInViewport()
  await expect(row).toContainText("Auto-approved")
  await expect(row).toContainText("Downloading")
  await expect(row.getByRole("progressbar", { name: "Download progress" })).toHaveAttribute(
    "aria-valuenow",
    "64",
  )
  await expect(row.getByRole("button", { name: "Finish import" })).toHaveCount(0)
  await expect(page.getByRole("article").filter({ hasText: "Salt" })).toContainText("Awaiting approval")
  await noOverflow(page)
  await noAccessibilityErrors(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await noOverflow(page)
  await page.setViewportSize({ width: 1100, height: 900 })
  await switchDemo(page, "admin")
  await nav(page, "Requests")
  await row.getByRole("button", { name: "Finish import" }).click()
  await sheet.getByRole("button", { name: "Finish import" }).click()
  await expect(row).toContainText("Import complete")
  await expect(row.locator('[aria-current="step"]')).toHaveText("Done")
  await expect(row.getByRole("progressbar")).toHaveCount(0)
  await nav(page, "People")
  await jamie.click()
  await expect(preference).toBeChecked()
  await preference.click()
  await sheet.getByRole("button", { name: "Save changes" }).click()
  await expect(jamie).not.toContainText("Auto-approval on")
})
test("return from details using Escape, Back or Forward and retain search and keyboard focus", async ({
  page,
}) => {
  await load(page)
  await page.keyboard.press("/")
  const search = page.getByRole("searchbox", { name: "Search movies and TV" })
  await expect(search).toBeFocused()
  await search.fill("empire")
  const poster = page.locator(".poster").filter({ hasText: "Empire of Dust" })
  await poster.focus()
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(poster).toBeFocused()
  await expect(search).toHaveValue("empire")
  await poster.click()
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(search).toHaveValue("empire")
  await page.goForward()
  await expect(dialog).toBeVisible()
  await page.goBack()
  await nav(page, "My storage")
  await page.goBack()
  await expect(search).toHaveValue("empire")
  await expect(poster).toBeVisible()
  expect(page.url()).not.toContain("empire")
})
test("request disjoint seasons while resizing and prevent overlapping claims", async ({ page }) => {
  await page.setViewportSize({ width: 466, height: 678 })
  await load(page)
  const poster = page.locator(".poster").filter({ hasText: "Empire of Dust" })
  const dialog = page.getByRole("dialog")
  await poster.click()
  const seasons = dialog.getByRole("checkbox")
  await expect(seasons.nth(0)).toBeChecked()
  await seasons.nth(1).click()
  await page.setViewportSize({ width: 951, height: 669 })
  await expect(seasons.nth(1)).toBeChecked()
  await expect(dialog).toContainText("52.3 GB")
  await seasons.nth(1).click()
  await dialog.getByRole("button", { name: "Request seasons" }).click()
  await expect(dialog).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await poster.click()
  await expect(seasons.nth(0)).toBeDisabled()
  await expect(seasons.nth(1)).toBeChecked()
  await expect(dialog.getByRole("combobox")).toHaveCount(0)
  await dialog.getByRole("button", { name: "Request seasons" }).click()
  await expect(dialog).toHaveCount(0)
  await nav(page, "Requests")
  await expect(page.getByRole("article").filter({ hasText: "Empire of Dust" })).toHaveCount(2)
})
test("an admin can switch to a fitting profile before requesting all seasons", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 })
  await load(page)
  await page.locator(".poster").filter({ hasText: "Empire of Dust" }).click()
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("button", { name: "Select all" }).click()
  await sheet.getByLabel(/Sonarr profile/).selectOption("5")
  await expect(sheet.getByRole("button", { name: "Request seasons" })).toHaveCount(0)
  await expect(sheet).toContainText("242.7 GB")
  await sheet.getByRole("button", { name: /Use HD-1080p.*85 GB/ }).click()
  await expect(sheet.getByLabel(/Sonarr profile/)).toHaveValue("4")
  await expect(sheet).toContainText("6.3 GB")
  await sheet.getByRole("button", { name: "Request seasons" }).click()
  await expect(sheet).toHaveCount(0)
  await nav(page, "My storage")
  await expect(page.getByRole("heading", { name: "6.3 GB free" })).toBeVisible()
})
test("long Plex names and custom profiles fit a compact member editor and media sheet", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const name = "Alex" + "Hernandez".repeat(8)
  await page.route("**/api/v1/demo", async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.state.users[1].name = name
    for (const p of body.state.profiles) p.name = "SuperResolutionUltraHighDefinition" + "Q".repeat(60)
    await route.fulfill({ response, json: body })
  })
  await load(page)
  const sheet = page.getByRole("dialog")
  async function sheetFits() {
    await expect(sheet).toBeVisible()
    await expect
      .poll(async () => sheet.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1)
    await noOverflow(page)
  }
  await page.getByRole("button", { name: "Request", exact: true }).click()
  await sheetFits()
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
  await nav(page, "People")
  await noOverflow(page)
  await page.getByRole("button", { name: new RegExp(name) }).click()
  await sheetFits()
  await sheet.getByLabel("Role").selectOption("admin")
  await sheetFits()
  await expect(sheet.getByRole("button", { name: "Save changes" })).toBeDisabled()
  await sheet.getByRole("checkbox").click()
  await expect(sheet.getByRole("button", { name: "Save changes" })).toBeEnabled()
  await sheet.getByRole("switch", { name: /Pause/ }).click()
  await expect(sheet.getByRole("combobox")).toHaveCount(0)
  await sheet.getByRole("button", { name: "Pause access" }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByText("Paused", { exact: true })).toBeVisible()
})
test("mobile profile units stay readable and a previous notice never covers the next editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await load(page)
  await nav(page, "People")
  const sheet = page.getByRole("dialog")
  await page.getByRole("button", { name: "Add member" }).click()
  const film = sheet.getByLabel(/Radarr movies/)
  await film.selectOption("5")
  const tv = sheet.getByLabel(/Sonarr TV/)
  await tv.selectOption("3")
  for (const select of [film, tv]) {
    await expect(select.locator("option:checked")).toContainText("GB/h")
    const bounds = await select.boundingBox()
    expect(bounds?.width).toBeGreaterThan(260)
  }
  await sheet.getByRole("button", { name: "Add member" }).click()
  await expect(sheet).toHaveCount(0)
  await page.getByRole("button", { name: /Taylor Martin/ }).click()
  await expect(sheet).toBeVisible()
  await expect(page.locator("[data-sonner-toaster]:visible")).toHaveCount(0)
  await sheet.getByRole("button", { name: "Save changes" }).click()
  await expect(sheet).toHaveCount(0)
})
test("a user can return one season and leave the other seasons in place", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await load(page)
  await switchDemo(page, "user")
  await nav(page, "My storage")
  const sheet = page.getByRole("dialog")
  const show = page.getByRole("article").filter({ hasText: "The Ward" })
  await show.getByRole("button", { name: "Request removal" }).click()
  const send = sheet.getByRole("button", { name: "Request removal" })
  await expect(send).toBeDisabled()
  await sheet.getByRole("checkbox", { name: /Season 2/ }).click()
  await expect(sheet).toContainText("45.5 GB would be released")
  await noAccessibilityErrors(page)
  await send.click()
  await expect(sheet).toHaveCount(0)
  await expect(show).toHaveCount(2)
  await expect(page.getByRole("heading", { name: "0.1 GB free" })).toBeVisible()
  await expect(show.filter({ hasText: "Season 1" })).toContainText("Available")
  await expect(show.filter({ hasText: "Season 2" })).toContainText("Removal requested")
  await show.filter({ hasText: "Season 2" }).locator(".entry-info").click()
  await expect(sheet.getByText("Season 1 · Available", { exact: true })).toBeVisible()
  await expect(sheet.getByText("Season 2 · Available · Removal requested", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
  await switchDemo(page, "admin")
  await nav(page, "Requests")
  await show.filter({ hasText: "Season 2" }).getByRole("button", { name: "Confirm removal" }).click()
  await expect(sheet).toContainText("Season 2")
  await expect(sheet).toContainText("Jamie Chen")
  await sheet.getByRole("button", { name: "Confirm removal" }).click()
  await expect(sheet).toHaveCount(0)
  await switchDemo(page, "user")
  await nav(page, "My storage")
  await expect(page.getByRole("heading", { name: "45.6 GB free" })).toBeVisible()
  await expect(show).toHaveCount(1)
  await expect(show).toContainText("Season 1")
})
test("admin add, package limits, invite and revoke", async ({ page }) => {
  await load(page)
  await nav(page, "People")
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: "Add member" }).click()
  await dialog.getByLabel(/Storage limit/).fill("1100")
  await dialog.getByRole("button", { name: "Add member" }).click()
  await expect(dialog).toContainText("available for this member")
  await dialog.getByLabel(/Storage limit/).fill("60")
  await dialog.getByLabel(/Radarr movies/).selectOption("3")
  await dialog.getByRole("button", { name: "Add member" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText("Taylor Martin", { exact: false })).toBeVisible()
  await page.getByRole("button", { name: "Add member" }).click()
  await dialog.getByRole("tab", { name: "Invite link" }).click()
  await dialog.getByLabel(/Plex email/).fill("care@example.org")
  await dialog.getByLabel(/Storage limit/).fill("100")
  await dialog.getByRole("button", { name: "Create link" }).click()
  await expect(dialog.getByLabel("Invitation link")).toHaveValue(/#join=[\w-]{43}$/)
  await dialog.getByRole("button", { name: "Done" }).click()
  await expect(page.getByText(/660 GB allocated/)).toBeVisible()
  await page.getByRole("button", { name: "Revoke" }).click()
  await dialog.getByRole("button", { name: "Revoke invitation" }).click()
  await expect(page.getByText(/560 GB allocated/)).toBeVisible()
})
test("ask for more storage and review it through the admin queue", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 767 })
  await load(page)
  await switchDemo(page, "user")
  await nav(page, "My storage")
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: /Ask for more storage/ }).click()
  await dialog.getByLabel(/New total limit/).fill("130")
  await dialog.getByLabel(/Message/).fill("Season finale")
  await dialog.getByRole("button", { name: "Send request" }).click()
  await expect(page.getByText("Storage request sent")).toBeVisible()
  await switchDemo(page, "admin")
  await nav(page, "People")
  await expect(page.getByText(/Season finale/)).toBeVisible()
  await noOverflow(page)
  await page.getByRole("button", { name: "Grant space" }).click()
  await dialog.getByRole("button", { name: "Grant space" }).click()
  await expect(dialog).toHaveCount(0)
  await switchDemo(page, "user")
  await nav(page, "My storage")
  await expect(page.getByText("Limit increased")).toBeVisible()
  await expect(page.getByRole("heading", { name: "30.1 GB free" })).toBeVisible()
  await page.getByRole("button", { name: "Dismiss", exact: true }).click()
  await expect(page.getByRole("button", { name: /Ask for more storage/ })).toBeVisible()
})

test("WCAG scans on admin pages, modal, phone storage and request screens", async ({ page }) => {
  test.setTimeout(120000)
  await load(page)
  await noAccessibilityErrors(page)
  await page.getByRole("button", { name: "Request", exact: true }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await noAccessibilityErrors(page)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await nav(page, "People")
  await noAccessibilityErrors(page)
  await page.getByRole("button", { name: "Add member" }).click()
  await expect(page.getByRole("dialog").getByRole("combobox").first()).toBeVisible()
  await noAccessibilityErrors(page)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const screen of ["Requests", "My storage"]) {
    await nav(page, screen)
    await noAccessibilityErrors(page)
  }
})
test("touch-only user sees the correct balance when a confirmation response is lost", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:3420",
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    viewport: { width: 393, height: 852 },
    reducedMotion: "reduce",
  })
  const page = await context.newPage()
  try {
    await load(page)
    await page.route(
      "**/api/v1/request",
      async (route) => {
        expect((await route.fetch()).status()).toBe(200)
        await route.abort("failed")
      },
      { times: 1 },
    )
    const sheet = page.getByRole("dialog")
    await page.getByRole("button", { name: "Request", exact: true }).tap()
    const reconciled = page.waitForResponse((r) => r.url().endsWith("/api/v1/state") && r.status() === 200)
    await sheet.getByRole("button", { name: "Request movie" }).tap()
    await reconciled
    await expect(sheet).toContainText("Awaiting approval")
    await expect(sheet.getByRole("button", { name: "Request movie" })).toHaveCount(0)
    await page.reload()
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "My storage" }).tap()
    await expect(page.getByRole("heading", { name: "78.9 GB free" })).toBeVisible()
    await expect(page.getByRole("article").filter({ hasText: "The Last Orbit" })).toHaveCount(1)
    await noOverflow(page)
  } finally {
    await context.close()
  }
})
test("layout fits phones, tablets, compact windows and desktop without sideways page scroll", async ({
  page,
}) => {
  test.setTimeout(90000)
  await load(page)
  for (const [width, height] of [
    [320, 608],
    [375, 667],
    [466, 678],
    [669, 951],
    [951, 669],
    [768, 1024],
    [1024, 768],
    [1366, 1024],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height })
    for (const screen of ["My storage", "Requests", "People", "Discover"]) {
      await nav(page, screen)
      await noOverflow(page)
    }
    await page.getByRole("button", { name: "Request", exact: true }).click()
    const box = await page.getByRole("dialog").boundingBox()
    expect(box?.width).toBeLessThanOrEqual(width)
    expect(box?.height).toBeLessThanOrEqual(height)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
  }
})
