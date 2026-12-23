import { checkSetup, ownerId, setupConfig } from "./setup-lib"

async function run() {
  if (process.argv[2] === "owner-id") {
    if (!process.stdout.isTTY) throw Error("Run owner-id in a private interactive terminal.")
    try {
      const id = await ownerId((url) => {
        console.log(
          "Open this temporary link in your own browser and sign in as the intended owner. Keep it private.",
        )
        console.log(url)
      })
      console.log("Copy this line into your private .env file. No Reelspace settings have changed.")
      console.log("PLEX_OWNER_ID=" + id)
    } catch {
      throw Error("Could not finish sign-in. Verify your Plex account and try owner-id again.")
    }
  } else if (["config", "check"].includes(process.argv[2])) {
    const config = setupConfig(process.env)
    console.log(
      "Configuration parsed. Live requests are " +
        (process.env.ENABLE_REQUESTS === "true" ? "enabled." : "disabled."),
    )
    if (process.argv[2] === "check") await checkSetup(config, console.log)
  } else {
    throw Error("Use owner-id, config or check.")
  }
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
