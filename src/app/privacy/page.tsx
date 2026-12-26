import Link from "next/link"
import { Logo } from "@/components/common"
export const dynamic = "force-dynamic"
export const metadata = { title: "Privacy · Reelspace" }
export default function Privacy() {
  return (
    <main className="document">
      <Link href="/">
        <Logo />
      </Link>
      <h1>Privacy</h1>
      <p>
        Reelspace is a client for a media server you choose. The person who runs that server controls its
        data. Only use a server you trust.
      </p>
      <h2>Signing in</h2>
      <p>
        Plex handles your sign-in. Reelspace uses the returned Plex token to check your account once, then
        discards it. It stores your Plex ID and display name on the selected server. An invitation also uses
        your Plex email to match the intended recipient. Pending access requests are visible to server admins.
      </p>
      <h2>What stays on your server</h2>
      <p>
        The server keeps your role, storage allowance, assigned profiles, saved titles, requests, selected
        seasons, size estimates, import status and measured sizes. Admins can see member requests and manage
        allocations. They can read your storage request message and reply. Other members see shared
        availability without the requester’s name.
      </p>
      <h2>Library history</h2>
      <p>
        With Plex inventory connected, administrators can review the server’s movie and episode history,
        viewer display names, dates and playback progress, including for people without a Reelspace account.
        Reelspace reads this information on demand from Plex. It does not save a second copy of viewer
        history. Plex controls its own history and retention.
      </p>
      <p>
        Active members can see the shared library and a list of removed titles with dates and sizes. Removed
        title records remain on the server so members can request them again. They contain no viewer or
        requester names. Only admins see older records imported from Radarr or Sonarr, review dates and
        protection choices.
      </p>
      <p>
        Invitations store the recipient’s email until redemption, revocation or expiry after seven days.
        Sessions expire after fourteen days. The server prunes expired records and its audit events older than
        ninety days at startup and during use. Short-lived sign-in and rate-limit records help protect the
        service. Session credentials are stored as hashes on the server.
      </p>
      <h2>Connections and device storage</h2>
      <p>
        Searches go to Overseerr or directly to TMDB, depending on your server settings. Approved requests can
        be sent to Overseerr, Radarr or Sonarr. Posters and backdrops load from TMDB, which receives your
        network address. Plex, TMDB and your server operator may keep their own records. Reelspace includes no
        advertising or third-party analytics.
      </p>
      <p>
        This server refreshes or clears cached catalog details and artwork links after 60 days. Saved choices,
        library records, ownership, request history and storage balances remain separate. A title may show a
        temporary label while its details are unavailable. The web client requests remote artwork without
        saving it to the browser’s HTTP cache.
      </p>
      <p>
        The website uses a session cookie, a random sign-in identifier and temporary sign-in data. The Apple
        app stores the server address and a random identifier locally and protects its session credential in
        the Keychain. Your server uses this identifier to generate a server-specific client ID for Plex. The
        offline preview uses fictional data.
      </p>
      <h2>Removing your data</h2>
      <p>
        Open Account and choose Delete account to clear your server profile, bookmarks, sessions, pending
        requests and linked activity. Imported media and existing external requests stay with the server
        without your Reelspace account attached. Deleting Reelspace data does not delete your Plex account,
        the operator’s backups or third-party records.
      </p>
      <p>
        Contact the person who invited you for help with access, backups or server records. You can also
        remove Reelspace in{" "}
        <a href="https://app.plex.tv/desktop/#!/settings/devices/all">Plex Authorized Devices</a>.
      </p>
      <footer>
        <Link href="/">Back to Reelspace</Link>
        <a href="/support">Help and support</a>
      </footer>
    </main>
  )
}
