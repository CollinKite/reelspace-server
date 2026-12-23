import Link from "next/link"
import { Logo } from "@/components/common"
export const dynamic = "force-dynamic"
export const metadata = { title: "Help · Reelspace" }
export default function Support() {
  return (
    <main className="document">
      <Link href="/">
        <Logo />
      </Link>
      <h1>Help and support</h1>
      <h2>Signing in</h2>
      <p>
        Connect to the private network your server uses and open its Reelspace address. Select Continue with
        Plex. If you have an invitation, open it in the browser using the invited Plex account. You can then
        sign in from the Apple app with the same account. Otherwise, your first sign-in asks the admin to
        grant access.
      </p>
      <h2>Why can’t I request something?</h2>
      <p>
        Open My storage to see what’s used and reserved. Cancel an unapproved request for an immediate refund,
        or request removal of a stored title. A server admin confirms cleanup or takes over the cost. No one’s
        Plex files are deleted automatically.
      </p>
      <p>
        Members can choose Ask for more storage in My storage. Enter the new total and a short message. The
        current allowance stays in effect until an admin grants the increase in People.
      </p>
      <p>
        Titles already in the library or being processed do not need another request. For a series, select any
        remaining seasons. All seasons must use the same Sonarr profile. Ask your admin about profile
        mismatches or incomplete seasons. A series with no reliable TVDB match cannot be sent to Sonarr.
      </p>
      <p>
        <Link href="/support/requests">See request examples on a phone</Link>
      </p>
      <h2>Where is my download?</h2>
      <p>
        Select Track after a request, or open <Link href="/#requests">Requests</Link>. Downloads shows ongoing
        transfers. A percentage and time estimate appear when the download service supplies them. After the
        download finishes, the media service still has to import the files. Done means the import was
        verified. Plex may need another scan before it appears in your library.
      </p>
      <h2>Can I request a title that was removed?</h2>
      <p>
        Open <Link href="/#archive">Removed titles</Link> in Library. Choose the movie or season to check its
        current status. If the files are gone, a new request uses your current allowance and needs admin
        approval. An archived record keeps the dates and size. The service has to find the media again. A
        title that’s still monitored, in the queue or partly present may need an admin to check it.
      </p>
      <h2>How is space measured?</h2>
      <p>
        One GB is one billion bytes. The app estimates size using duration, episode count and the rate for
        your assigned quality profile. Actual sizes replace estimates after import. Upgrades can push you over
        your allowance, which pauses new requests until you make room.
      </p>
      <h2>For admins</h2>
      <p>
        In People, select a member and enable Auto-approve requests for future titles. It starts off for
        everyone. Storage limits, quality profiles and duplicate checks still apply. Existing requests and
        searches for removed files still need review. Pausing a member turns auto-approval off.
      </p>
      <p>
        Open People to approve access or create an invitation link. Servers with Overseerr can also add a
        member from the Plex directory. Plex library sharing is managed separately. Review the profile and
        available space before approving media. Use Sync library after changing external services. When
        delivery is uncertain, check the external queue before releasing a reservation.
      </p>
      <h2>How should I clean up the library?</h2>
      <p>
        Open <Link href="/#cleanup">Storage review</Link> as an admin. Start with{" "}
        <Link href="/#cleanup/played">Played movies · 90+ days</Link>. Select items to estimate the savings.
        Expand a row to review the import date, file count and Plex activity. Protect favorites or postpone a
        decision by 30 days. Watch history includes the plays, watch marks and resume points Plex has kept. A
        missing record doesn’t establish whether someone watched a file.
      </p>
      <p>
        Remove files in Plex or the media manager only after checking your backups. Disable monitoring for
        files you intend to retire. Reelspace checks the library while signed in. For a full removal it waits
        for two healthy scans at least 40 seconds apart and an empty, unmonitored or absent record in the
        media service. Changes may take longer to appear if the server is still scanning.
      </p>
      <h2>Still need help?</h2>
      <p>
        Contact the person who runs the server with the title, time and error text. Keep your sign-in links,
        session information and service keys private.
      </p>
      <h2>Credits</h2>
      <a href="https://www.themoviedb.org" rel="noreferrer">
        <img src="/tmdb.svg" alt="TMDB" width="116" height="15" />
      </a>
      <p>
        This product uses the TMDB API but is not endorsed or certified by TMDB. Reelspace is independent of
        Plex, Overseerr, Radarr and Sonarr.
      </p>
      <p>
        Popular US shows uses TMDB popularity and US streaming availability from{" "}
        <a href="https://www.justwatch.com/us" rel="noreferrer">
          JustWatch
        </a>
        . The list focuses on English-language US shows on Netflix, Apple TV, Prime Video, Hulu and Disney+.
        Search includes titles from other countries.
      </p>
      <footer>
        <Link href="/">Back to Reelspace</Link>
        <a href="/privacy">Privacy</a>
      </footer>
    </main>
  )
}
