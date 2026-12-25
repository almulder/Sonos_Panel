# Sonos Panel

A touchscreen-friendly web app for controlling a whole-house Sonos
system. Runs as a single Docker container -- built Docker-first and
geared toward **Unraid** (a ready-made template is included), though
any Docker host works. No server? It also runs directly on an
always-on Windows PC -- see
[Running on Windows](#running-on-windows-no-docker-no-server-needed). Installs as a fullscreen app on Android/iOS
home screens (PWA): point any number of cheap tablets at it and use
them as wall-mounted control panels around the house.

Built and battle-tested against a real 9-room household with a
160,000-track music library.

## S1 and S2 support

The panel works with **both Sonos generations** -- current **S2**
systems and legacy **S1** (firmware 11.x) systems -- but **one
container controls one generation, never both**. S1 and S2 hardware
on the same network run as two entirely separate Sonos households
that cannot group or play together; that is a Sonos platform rule,
not a panel limitation.

- The **Sonos System** template variable (`SONOS_SYSTEM`) picks the
  generation: `s2` (default) or `s1`. Devices of the other generation
  on the same LAN are detected (via each speaker's reported software
  generation) and excluded from the room list automatically.
- **Want to control both systems?** Install the container **twice**
  -- separate fixed IPs, separate appdata paths, one set to `s2` and
  one to `s1`. Two panels, two households, no crosstalk.
- Differences in what each generation can play are handled by the
  Local Music Library scanner automatically -- see the format table
  below.
- On S1, the "Up Next" line under the progress bar is disabled: it
  relies on S2-verified queue behavior under shuffle that S1 firmware
  has not been confirmed to share. Everything else works identically.

## Features

- Every room in the system, tap to control; grouped rooms expand
  under their group head
- **Group Rooms dialog** mimicking the official app: tap the group
  icon on any room, check who joins -- the tapped room is always the
  group coordinator. Party Mode included. Saved group presets for
  one-tap recall
- Play/pause/skip, seek, volume (per-room or ratio-preserving group
  master), per-speaker EQ (bass/treble/loudness), sleep timers
- **Shuffle, Repeat (off / all / one), and Crossfade** buttons
- **Full queue management**: view, jump, remove, drag-to-reorder,
  clear, and save the queue as a playlist; live-updating via speaker
  events
- Browse and play **Favorites** (grouped by service with proper
  logos), **Local Playlists** (the panel's own playlists, stored on the
  panel with no song limit -- create, rename, delete, add/remove
  songs), and **Line-In** sources
- **Multi-account services**: households with several logins of one
  service (three Pandora accounts, say) get a user list per service
  ("Albert's Playlists", "Family's Playlists" -- names editable on
  the panel), so nobody interrupts anyone else's stream by grabbing a
  station from the wrong login
- **Music service directory** (`public/icons/music_services.js`): all
  135 Sonos-supported services with display names and icons, fully
  user-editable -- no code changes needed to add or rename a service
  (see "Adding a music service" below)
- **Network Music Library**: browse and stream your own music files
  straight from the server to the speakers -- no Sonos 65,000-song
  index limit. Artists / Albums / Songs / Genres / Composers /
  Folders / Recently Added, unified search across everything,
  letter buckets that ignore "The" and accents, artist "All Songs",
  fully self-healing album art
- "Up Next" line under the progress bar during queue/playlist
  playback (S2 systems)
- **Passcode lock** (optional): a 4-digit code gates structural
  changes -- deleting/renaming playlists, editing account names,
  adding tracks to playlists, and any group add/edit/apply -- behind
  an onscreen keypad. Playback and queue stay open for guests.
  Unlocked panels re-lock after 60 seconds without a touch
- **Pull down to refresh**: drag down from the top edge of the screen
  to reload the panel -- no browser chrome needed on kiosk tablets
- Album art, track/artist, and source info while playing; ambient
  screensaver (bouncing now-playing, or color-cycling rings when
  idle)
- Up to 3 extra tabs alongside Sonos, each embedding another local
  dashboard (Hubitat, Home Assistant, anything on your LAN)

### Updated: v0.16.0 - Oct 08, 2026

- **Source line shows exactly which favorite is playing**: instead of
  just "Pandora" or "iHeartRadio", the line under the room name reads
  `Pandora - Juicy M Radio` or `iHeartRadio - Seether`. When a service
  has more than one login in the household, the account is added too:
  `Pandora - Juicy M Radio - Albert's Favorites`
- **"Playing now" markers on the source screens**: an amber dot (the
  same one used on room rows) appears in front of any service,
  account, favorite, and Sonos playlist that a room is playing right
  now -- hover it to see which room. Handy in a multi-person home for
  spotting an account that's already in use before picking a station
  and cutting someone off. Markers update live on every open screen as
  music starts and stops, without a refresh, so nobody's place on
  screen is reset
- **Artwork fallback**: when a source doesn't send cover art, the panel
  uses the best available image in this order: the song's cover, then
  the station/favorite's artwork, then the music service's icon
- **Cleaner now-playing info**: when a source (TuneIn and other raw
  streams) reports a long stream address or file path instead of real
  song info, it's hidden and the source name shows instead
- **Incompatible-file protection during playback**: files the scanner
  marked incompatible are left out when a playlist or queue is built,
  skipped over with next/previous, and removed from the live queue
  (never from the saved playlist) when they come up next, so one
  unplayable file no longer stops everything. Each skip is written to
  the log with the reason

### Updated: v0.16.1 - Oct 08, 2026

- **Rename and delete playlists from the list**: each playlist on the
  Playlists screen has a pencil, like renaming a service account.
  Editing offers Save, Cancel and Delete, and Delete asks "Are you sure
  you want to delete ...?" with Yes / No. Still behind the passcode
  lock when one is set
- **"New version available" banner**: after the container is updated,
  screens that were already open show an amber bar -- tap it to reload
  with fresh files (same as Shift+F5). It never reloads by itself, so
  nobody loses their place. It relies on the version number in
  `package.json`, so bump it with each release

### Updated: v0.17.0 - Oct 25, 2026

Speed release, aimed at slow wall panels (measured on an Android 14
PoE panel whose CPU is ~13x slower than a laptop):

- **Play/pause responds instantly**: the button flips on tap instead of
  waiting 3-5 s for the speaker (streams like Pandora sit in a
  "transitioning" state for several seconds after a play). If the
  speaker refuses, the button flips back with the usual message. Next
  shows the upcoming song right away for playlists and queues, and
  switching rooms paints immediately from what the panel last saw
- **Far fewer requests per tap**: the server now pushes the new
  now-playing info (and group volume) over the live connection instead
  of every screen asking the speakers again -- one play used to cause
  6-9 now-playing lookups per screen, now it's about one. Duplicate
  room-list updates are no longer sent, and the 150 ms polling burst
  after every tap is replaced by two confirming checks
- **Album art loads at once**: art stored on the speakers is fetched
  once by the server, cached (memory plus up to 300 MB in the appdata
  folder, `artcache-remote/`) and shared by every screen, instead of
  each browser asking one speaker for dozens of images at the same time
  (which took 5+ s). Only images from your own speakers are proxied
- **Quicker skips and source taps**: next/previous answer about 0.7 s
  sooner, and starting a favorite skips waits that were only needed
  when something was already playing
- **Self-healing live updates**: if a speaker stops sending its change
  notifications (a known gap in the Sonos library after a reboot or a
  failed renewal), the server notices and re-subscribes instead of
  quietly going stale until a restart

### Updated: v0.18.0 - Oct 26, 2026

- **Now playing comes straight from the speakers' own announcements**:
  each speaker already broadcasts its play mode, crossfade, station or
  queue, sleep timer and next song whenever they change, and the server
  now keeps those instead of asking the speaker for each of them every
  time a screen refreshes. A now-playing update used to cost 5-7
  requests to the speaker; it's now 1-3 (just the song and its exact
  position), measured across all 16 rooms with identical results.
  Anything that looks out of date (a missed announcement, a speaker
  that was rebooted) falls back to asking the speaker the old way, and
  a full check runs every 90 seconds anyway

### Updated: v0.19.0 - Nov 01, 2026

- **Refresh speakers without restarting**: a refresh button at the far
  right of the room list's Groups row re-checks which speakers are in
  your Sonos system (it asks a speaker for the system's member list, so
  it's almost instant). Speakers added since the panel started appear;
  ones that stop answering are listed as not responding, and dropped if
  they're still missing on the next refresh. If the panel started while
  it couldn't find any speakers (showing demo rooms), the button finds them
- **Refresh music sources without restarting**: a refresh button beside
  Sources / Queue re-reads your Sonos Favorites and Playlists and, if a
  Local Library is set up, rescans its folder, then says how many
  favorites, playlists and tracks were added or removed
- **Refreshes don't get in the way**: while one runs, only its button
  shows it -- it spins (with the scan's percentage for a library rescan)
  and can't be pressed again, and everything else keeps working. The
  result appears over that panel until you tap OK, and each check is
  written to the container log ("Speaker re-check ...", "Music sources
  refresh ...")
- **Album art glows in its own colours**: a blurred copy of the cover
  glows around it, edge by edge, and the background takes on the cover's
  colour -- the whole screen in full-screen view and on the now-playing
  screensaver, and the now-playing card on the main screen
- **No empty tab bar**: with no extra tabs configured, the tab bar is
  hidden and the Sonos screen and volume slider use the full height
  (pull-to-refresh then arms only from the very top edge)
- **Room list header stays put**: the Groups row (with the speaker
  refresh button) no longer scrolls away with the rooms
- **Scrollbars you can see**: every scrolling list shows a thin scrollbar
  in the panel's colours, so longer lists read as scrollable (Chrome on
  Windows 11 and Android hid them until you scrolled)
- **Smoother screensaver**: the bouncing now-playing block moves on the
  GPU, so it stays smooth with the new glow on lower-powered tablets
- **Developer builds**: work in progress is published as a separate
  `:dev` image from the `develop` branch (see
  [Running on Unraid](#running-on-unraid-recommended)); `:latest` only
  changes with releases like this one

### Updated: v0.20.0 - Nov 16, 2026

- **Plex playlists in the Local Library**: set `PLEX_URL` and
  `PLEX_TOKEN` and your Plex music playlists (smart playlists included)
  appear under Local Library -> **Plex Playlists**, with Play, Shuffle,
  queue and add-to-playlist like any album. Each Plex track is matched
  to the same file in your Music Path and streamed by the panel, so
  there's no Sonos index or playlist size limit. Plex stays the master
  copy -- edit playlists in Plex and the panel follows (see
  [Plex playlists](#plex-playlists))

### Updated: v0.21.0 - Nov 16, 2026

- **Hi-res and other unplayable files now play**: files the speakers
  can't take as-is -- 88.2/96/192 kHz or 32-bit FLAC and ALAC, 24-bit
  WAV and AIFF, WMA Lossless, Opus, DSD (`.dsf`/`.dff`), APE and
  WavPack -- are no longer skipped. They're indexed like everything
  else and converted to FLAC (up to 24-bit/48 kHz on S2, 16-bit on S1)
  the first time they're played, or as soon as they're queued. The
  converted copy is cached, so seeking and gapless playback work as
  normal. Needs ffmpeg, which the Docker image now includes (see
  [Converting files Sonos can't play](#converting-files-sonos-cant-play))

### Updated: v0.24.12 - Dec 25, 2026

- Songs stay in Local Playlists when their file moves and the album name
  changes at the same time, as a tag clean-up does

### Updated: v0.24.11 - Dec 24, 2026

Fixes from another check of the whole panel.

- **No sudden loud volume** when you switch to a grouped room: the big
  slider shows that group's level at once, not the last room's
- **A long playlist stops loading** when you start something else in the
  Sonos app, instead of adding its songs to the new queue. Take the lead
  room out of a group and the rest of the playlist goes with the others
- **Albums in "CD 1" and "CD 2" folders** can be queued from Folders, and
  artists, genres and composers of the Sonos Music Library can be played
- **Songs aren't lost from the library** when a disk or share has a passing
  problem during a scan, and moved songs stay in Local Playlists even if
  the scan was cut short
- **Very large Local Playlists** open faster and no longer freeze the panel
  when many of their songs are moved
- **Songs that need converting** are done first when a speaker is waiting
- **The Queue tab** keeps up while a long playlist is loading
- **Speakers**: found again by themselves when they all get new addresses.
  Changes made in the Sonos app keep coming in when one speaker is off
- Saving a group keeps the name you typed, and saves it only once

### Updated: v0.24.10 - Dec 23, 2026

- Rooms in a paused group no longer show the "playing" dot
- Room names stay readable in a narrow window

### Updated: v0.24.9 - Dec 23, 2026

A large clean-up after a full review of the code.

- **Quick taps do what you meant**: tapping two songs in a row plays the
  second one, and a double tap no longer starts a song twice. Removing,
  moving or picking a song in the queue checks that it's still the same
  song first, so a queue that just changed can't lose the wrong one
- **The queue opens at the song that's playing**, however long the list
  is, and shows your change at once
- **Volume bars are harder to bump**: drag from anywhere on the bar, or
  tap it to go 5 up or down. Scrolling past a room no longer changes its
  volume
- **Long lists are quicker**: "Load more" adds to the list instead of
  drawing it again, and covers are loaded small and only when they're
  in view
- **Problems are shown**: when a speaker doesn't answer or an action
  fails, the panel says so instead of doing nothing
- **Each tablet remembers its room**, and an address like
  `http://<panel>/?room=Kitchen` always opens on that room
- **Reconnects by itself** after the server or Wi-Fi was away, and loads
  an update the next time the screensaver starts. The touch that wakes
  the screen no longer presses what's under it
- **No speakers found at start**: the panel keeps looking by itself
- **Restarts are lighter**: no library scan if the last one was less
  than 6 hours ago
- **Container**: a health check and updated packages.
  A new version is started once as a test before it's published

### Updated: v0.24.8 - Dec 22, 2026

- **Converted copies are cleared at every start**: the copies made of
  files Sonos can't play no longer stay in the appdata folder for good.
  Songs that still need one are converted again when played
- **The size limit now always holds** (`TRANSCODE_CACHE_GB`, 5 GB unless
  you change it). Converting many songs at once could leave the folder
  over the limit

### Updated: v0.24.7 - Dec 22, 2026

- **Converted songs no longer skipped**: queues and playlists filled
  before a file was converted for good still play it. Before, the
  speaker silently skipped those songs
- **Shuffle works on artists and genres**: it now plays a random mix of
  all their songs with shuffle on. Before, it played in order and
  turned shuffle off
- **Tapping a song far down a long Sonos Playlist** starts that song
  instead of the first one
- **No more freeze after a library scan**: the panel stopped responding
  for up to 20 seconds at the end of every scan
- **Albums and artists open faster** in big libraries. The first start
  after updating takes a few seconds longer, once
- **Sources refresh** no longer reports Plex Playlists as failed when
  they just take longer than a minute
- **A missing music share no longer empties the library**: a scan that
  finds no music, or far less than before, changes nothing and says so
- **Safer library links**: a crafted address can no longer reach the
  library database

### Updated: v0.24.6 - Dec 21, 2026

- **Long Sonos Playlists show every song**: opening a Sonos Playlist
  (on the speakers) now lists all of it. Before, only the first 200
  songs appeared

### Updated: v0.24.5 - Dec 19, 2026

- **Shuffle on a playlist or album really shuffles**: the Shuffle
  button at the top of a playlist or album now shuffles the whole list,
  starts on a random song and turns shuffle on. Before, it started at
  song 1 and played in order until you tapped shuffle in the play area

### Updated: v0.24.4 - Dec 19, 2026

- **Quieter log**: a room that won't report its sleep timer (UPnP
  error 800) is now noted once instead of on every refresh

### Updated: v0.24.3 - Dec 19, 2026

- **Fewer skipped tracks with big Plex libraries**: Plex playlists were
  re-read every 15 minutes and after every library scan. With hundreds
  of thousands of playlist songs, each run took about 90 seconds, and
  speakers lost touch with the panel and skipped tracks meanwhile. Plex
  playlists are now re-read only when the panel starts and when you tap
  the Sources refresh button
- **Only changed playlists are re-read**: a refresh skips every
  playlist Plex reports as unchanged since the last one, so it takes
  seconds instead of minutes. After a library scan finds new or
  removed files, the next refresh checks every playlist again. The
  matching also pauses regularly so music keeps streaming while it runs
- **Next 5 songs converted ahead**: songs the panel has to convert for
  Sonos were converted when queued, but only the first 50 of a long
  queue. Now, each time a song starts, the next 5 in the queue are
  converted if they aren't ready yet, so the speaker doesn't reach one
  mid-conversion and skip it

### Updated: v0.24.2 - Dec 02, 2026

- **"Tap anywhere for full screen"**: on some Android phones Chrome
  installs the panel as an app built for https only, and then opens it
  from the home screen as a normal browser tab (the panel runs on
  plain http). When that happens the phone app now shows a clear
  "Tap anywhere for full screen" message over the page; one tap goes
  full screen without also pressing whatever button was underneath.
  Phones that already open full screen never see it

### Updated: v0.24.1 - Dec 02, 2026

- **Phone app named "Sonos Panel"** (was "Sonos", easy to mix up with
  the official app). Remove an earlier install and install again to
  get the new name
- **Full screen from the home-screen icon even when Chrome opens it
  as a browser tab** (as it can for an http address): the first tap
  switches to full screen, hiding Chrome's bars and Android's status
  and navigation bars. After switching away and back, the next tap
  does it again
- **Install banner stops once installed**: it no longer keeps asking
  in the app or in the browser after the app has been opened from its
  icon

### Updated: v0.24.0 - Dec 02, 2026

- **Phone version**: open the panel's normal address on a phone and it
  switches to a layout made for a portrait phone screen. The bottom
  tabs are **Playing** (big cover, track info, play controls, sleep
  timer), **Rooms** (rooms, volumes, groups) and **Music** (Sources and
  Queue). A mini player shows what's on from Rooms and Music, and the
  volume bar runs along the bottom on every screen. Same features as
  the panel; the wall panel and tablets keep the current layout.
  `/phone` and `/panel` force one layout or the other
- **Install as an app**: on a phone, a banner offers to put the panel
  on the home screen so it opens full screen. iPhone: Share -> Add to
  Home Screen. Android Chrome only offers Install on https addresses,
  so on the panel's http address the banner lists the one-time Chrome
  setting that allows it
- **Volume bar shows the real level on load**: the main volume bar
  showed "--" until it was touched instead of the room's volume

### Updated: v0.23.1 - Nov 22, 2026

- **Plex source**: Plex playlists have their own **Plex** row (with
  the Plex icon) in Sources, right under Local Playlists. It opens the
  same list as Local Library -> Plex Playlists, with search, Play /
  Shuffle and **+** to copy a Plex playlist into a Local Playlist
- **Covers for multi-disc albums**: songs in "CD 01" / "Disc 2"
  folders now use the album's cover from the folder above when their
  own folder has none (often just a `discart.jpg`). Run a library
  rescan once to pick these up

### Updated: v0.23.0 - Nov 22, 2026

- **Local Playlists**: the panel now has its own playlists, stored on
  the panel (`playlists.db` in the data folder, kept apart from the
  library index so a rescan or rebuilt index never touches them).
  Sonos keeps its playlists on the speakers in a small store that
  fills up at a few thousand songs; Local Playlists have no limit.
  The **Local Playlists** source holds your Local Playlists (with
  **+ New playlist**, and a pencil on each to rename or delete), plus
  any Sonos playlists still on the speakers in their own section. Every **+ / Add to playlist** button, **New playlist**
  and **Save queue as playlist** now makes or fills a Local Playlist.
  Songs in a Local Playlist have an **x** to take them out. Playlists
  open with **Play** / **Shuffle** and **Load more**, and tapping a song
  queues the whole playlist so next/previous work. Adding a Plex
  playlist (even a 300,000-song one) copies it in one go

## Bug fixes

### Updated: v0.22.0 - Nov 22, 2026

- **Skipping works in big playlists**: tapping a song in a playlist,
  album, artist or genre with more than 200 songs used to play that one
  song alone, so there was nothing to skip to. Now the whole list (up to
  5,000 songs) is queued around it. Playback starts right away and the
  rest is added in the background. **Play** and **Shuffle** on big lists
  queue everything too, instead of stopping at 500
- **Deleting a playlist works the first time**: the list was read back
  from a speaker that hadn't caught up with the delete yet, so the
  playlist reappeared until it was deleted again

### Updated: v0.21.1 - Nov 18, 2026

- **Plex libraries with several folders**: a Plex music library that
  spans more than one folder no longer flips between them and logs
  each flip. Every matching folder is remembered, and
  `PLEX_PATH_PREFIX` now accepts several folders separated by `;`

### Updated: v0.18.2 - Oct 26, 2026

- **The Play button follows a song you start from a playlist or the
  Local Library**: the song started but the button kept showing Play
  for 4-8 seconds. Loading a new queue makes the speaker slow to
  announce that it's playing, and the panel was waiting for that
  announcement. It now asks the speaker directly when its last
  announcement looks out of date, and updates the screens as soon as
  the regular check-in sees the room playing (about 3 seconds after the
  tap in testing, down from up to 9)

### Updated: v0.18.1 - Oct 26, 2026

- **Tapping a song in a playlist plays that song again**: when a
  playlist was loaded into a room that was already playing from its
  queue, every song after the first went in backwards (1, 29, 28 ... 2),
  so the tapped song was usually a different one. The same reversal
  hit playing tracks from the Local Library and adding several songs
  to the end of the queue. Songs now always go in in order
- **Shuffled rooms start the song you tapped**: with shuffle on, the
  speaker numbers its queue in shuffled order, so starting a playlist
  at "song 2" landed on a random song. The panel now finds where the
  tapped song ended up
- **Renaming a playlist works again**: it failed with an error, as did
  the lookup of music-service account names used to label favorites
- **Starting a playlist, album or queue song is a little quicker**:
  switching a room to its queue asked the speaker for its hardware
  address every time and sent an extra Play before the real one (which
  could sound the previous song for a moment). The address is now
  remembered and the extra Play is gone

### Updated: v0.18.0 - Oct 26, 2026

- **Restarts no longer leave stale event subscriptions behind**: the
  server now unsubscribes from every speaker when it's stopped (every
  container update), and stops promptly instead of making Docker wait
  10 s and kill it. Leftover subscriptions measurably delayed a
  speaker's live updates to every screen until they expired (30 min)
- **A playing room no longer disappears from the room list after
  switching sources**: a speaker busy loading a new station (Pandora
  after a Plex track, for example) can take a few seconds to answer,
  and one slow answer used to mark the room disconnected and hide it
  until the next check. A room is now only treated as disconnected after
  two failed checks in a row, and never while it's still sending live
  updates
- Speakers are now told to drop subscriptions the server doesn't know
  (the Sonos library meant to, but a typo made it answer "OK"), so
  leftovers from a crash or a killed process clear themselves

### Updated: v0.17.0 - Oct 25, 2026

- **Some favorite and playlist artwork never loaded**: speaker art for
  a few items (some SoundCloud favorites, for example) came back as
  `http://<speaker>:1400images/...`, missing a slash, so no browser
  could load it. Fixed
- **Live updates could silently stop for a room**: after a speaker
  reboot or one failed renewal, the Sonos library could stop renewing
  that speaker's change notifications for good, leaving its volume and
  play state stale until the container was restarted. The panel now
  checks the subscriptions every 10 minutes (and whenever a room comes
  back online) and re-subscribes
- **Room list polling no longer trusts a frozen cache**: the regular
  15 s check now reads volume, mute and play state from the speakers
  themselves, so a room whose notifications died still shows the truth
- The quick re-check after a tap only ran if the tap happened to land
  within 5 s of a scheduled poll; it now always runs (once after 1 s,
  once 3 s after the last tap)
- A tap that Sonos refuses while a stream is still starting ("transition
  not available") no longer shows a failure when the music is in fact
  starting

### Updated: v0.16.2 - Oct 09, 2026

- **A failed play no longer throws you back to the home screen.** When
  Sonos refused a track or station, the panel treated it as a success
  and jumped back to the Sources list with nothing playing and no
  explanation. It now stays on the screen you were on and shows a
  message with the error Sonos reported. Reported by
  [@Valdean3](https://github.com/Valdean3)
  ([#2](https://github.com/almulder/Sonos_Panel/issues/2))
- Streaming-service items that Sonos refuses as a direct play (a Plex
  track answered with UPnP error 800, for example) are now retried
  through the queue, the way the official app plays them

### Updated: v0.16.0 - Oct 08, 2026

With thanks to everyone who reported them:

- **Playlists with incompatible files kicked you back to the home
  page** -- one track the speaker refused used to abort the whole
  playlist. Such tracks are now skipped and logged with the reason, and
  the rest of the playlist plays. Reported by
  [@Valdean3](https://github.com/Valdean3)
  ([#2](https://github.com/almulder/Sonos_Panel/issues/2))
- Newly added Pandora favorites (the kind Sonos saves as a queue
  container) failed to play with UPnP errors 714 / 701. They are now
  loaded into the queue the way the official app does it, and Play is
  retried while Pandora finishes loading
- Tapping a favorite more than once while it was still loading could
  start overlapping play requests and make it fail; requests for the
  same room now run one at a time
- Missing incompatible-file diagnostics: the log now says which track
  Sonos refused and why, and warns when a speaker requests a file the
  scanner marked incompatible
- Log noise: the favorite service labels and the "Up Next" lookups were
  printed over and over; they now only appear when something changes

## Quick start (Docker)

```bash
git clone https://github.com/almulder/Sonos_Panel.git
cd Sonos_Panel
docker compose up -d
```

Then open `http://<your-server-ip>:3000`.

**Important:** this only works with host networking (already set in
`docker-compose.yml`). Sonos discovery uses SSDP (UDP multicast) to
find speakers on the local network, which Docker's default bridge
network silently blocks -- the app will start fine and just never
find any speakers, with no obvious error pointing at why. Don't
switch this to bridge networking.

## Running on Unraid (recommended)

Full walkthrough in [`UNRAID_SETUP.md`](UNRAID_SETUP.md). The short
version:

1. **Docker tab -> Add Container**, using
   [`templates/sonos-panel.xml`](templates/sonos-panel.xml) from this
   repo (place it in
   `/boot/config/plugins/dockerMan/templates-user/`, or paste its
   fields manually)
2. **Network Type: Custom (br0)** with a **fixed IP** on the same
   subnet as your speakers (set br0 to **ipvlan** in Docker
   settings). The panel needs its own LAN address both for SSDP
   discovery/eventing and so speakers can stream Network Music
   Library audio back from it
3. Optionally set **Music Path** and the other template fields (see
   [Settings](#settings) below for what each one does), Apply, then
   open `http://<the-ip-you-chose>/`

To try work in progress before it's released, change the container's
Repository from `ghcr.io/almulder/sonos_panel:latest` to
`ghcr.io/almulder/sonos_panel:dev` (built from the `develop` branch; may
be less tested). Switch back to `:latest` to return to the release.


## Running on Windows (no Docker, no server needed)

If you don't have a NAS or home server, Sonos Panel runs directly on
any always-on Windows PC -- a cheap mini PC tucked behind the TV is
perfect. No Docker, no Unraid, no networking setup.

**Don't use Docker Desktop for this.** On Windows it runs containers
inside a virtual machine behind NAT, which blocks the speaker
discovery this app depends on. Running it directly, as below, avoids
the problem entirely.

### 1. Install Node.js

Download the **LTS** installer from
[nodejs.org](https://nodejs.org) and run it, accepting the defaults.
This is the engine the panel runs on. Node 20 or newer is required.

To check it worked, open Command Prompt and run `node -v` -- it
should print a version number like `v22.11.0` or higher.

### 2. Download Sonos Panel

Download this repository as a ZIP (green **Code** button at the top
of the GitHub page, then **Download ZIP**) and extract it to
`C:\Sonos_Panel`.

### 3. Install its components

Open the Start menu, type `cmd`, and open **Command Prompt**. Then
run these two lines:

```
cd C:\Sonos_Panel
npm install --omit=dev
```

This takes a minute or two and prints a lot of text. That's normal.

### 4. Create the start file

In `C:\Sonos_Panel`, create a new text file named `start-panel.bat`.
Copy everything below into it.

If you're updating an existing `start-panel.bat`, **delete everything
already in the file first.** The last line, `node server\index.js`,
is what actually starts the panel -- anything pasted below it never
runs, so a file with that line in the middle will silently ignore
every setting after it.

Lines starting with `rem` are notes and are ignored -- to switch a
setting on, delete the `rem ` from the front of its line and fill in
your value. Everything except the first four lines is optional.

```bat
@echo off
rem ===== Basic settings (leave these as they are unless noted) =====
set PORT=8080
set DATA_DIR=C:\Sonos_Panel\data
set TZ=America/Denver
rem Use s1 instead of s2 if you have a legacy Sonos system:
set SONOS_SYSTEM=s2

rem ===== Your music folder (optional) =====
rem Point this at your music to enable the Network Music Library.
rem Delete this line entirely if you don't have a music folder.
set MUSIC_DIR=D:\Music

rem ===== Passcode lock (optional) =====
rem Any 4 digits. Stops guests deleting playlists or changing groups.
rem Playback and the queue stay open to everyone.
rem set PASSCODE=1234

rem ===== Screensaver (optional) =====
rem Seconds of no touch before the screensaver starts. Default 600.
rem set SCREENSAVER_TIMEOUT_SECONDS=600

rem ===== Extra tab 2 (optional) =====
rem Embeds another page on your network as a second tab, such as a
rem Home Assistant or Hubitat dashboard. Only the URL is required --
rem the other three lines just change how the tab looks.
rem set TAB2_URL=http://192.168.1.50:8123
rem set TAB2_TITLE=Home
rem set TAB2_COLOR=#41bdf5
rem set TAB2_ICON=http://192.168.1.50:8123/static/icons/favicon-192x192.png

rem ===== Extra tab 3 (optional) =====
rem set TAB3_URL=http://192.168.1.60/dashboard
rem set TAB3_TITLE=Cameras
rem set TAB3_COLOR=#7ac943
rem set TAB3_ICON=

rem ===== Extra tab 4 (optional) =====
rem set TAB4_URL=http://192.168.1.70/hubitat/dashboard/1
rem set TAB4_TITLE=Lights
rem set TAB4_COLOR=
rem set TAB4_ICON=

node server\index.js
```

Things worth knowing:

- **Change `MUSIC_DIR`** to wherever your music actually lives, or
  delete that line if you don't have a music folder.
- **Change `TZ`** to your timezone if you're not in Mountain time
  (for example `America/New_York`, `America/Chicago`,
  `America/Los_Angeles`, `Europe/London`).
- **For the extra tabs, the `_URL` line is the only one that
  matters.** A tab appears as soon as its URL is set, and won't
  appear at all without it. Title, colour, and icon are optional
  decoration -- you can leave them commented out.
- **Don't put spaces around the `=`**, and don't add a trailing
  space after a value. `set PORT=8080` works; `set PORT = 8080`
  does not.
- **`node server\index.js` must be the last line, and appear only
  once.** It starts the panel; any `set` line below it is ignored.
- **Changes only take effect on restart.** After editing this file,
  close the panel's black window and double-click the file again.

### 5. Start it

Double-click `start-panel.bat`. A black window opens and stays open
-- that's the panel running; closing it stops the panel.

**The first time you run it, Windows will ask whether to allow
Node.js through the firewall. You must click Allow, with "Private
networks" checked.** If you miss this prompt, the panel will find
zero speakers. To fix it later, go to Windows Security > Firewall &
network protection > Allow an app through firewall, and make sure
Node.js is checked for Private.

Now open a browser to **http://localhost:8080** on that PC, or
`http://<that-pc's-IP>:8080` from a tablet or phone on the same
network.

### 6. Keep it running

Two settings matter on an always-on machine:

- **Stop it sleeping.** Settings > System > Power > Screen and sleep:
  set sleep to **Never**. A sleeping PC takes your wall panels down
  with it.
- **Start it automatically.** Press `Win+R`, type `shell:startup`,
  and put a shortcut to `start-panel.bat` in the folder that opens.
  The panel then starts whenever the PC boots. (For a tidier setup
  that runs invisibly in the background, install
  [NSSM](https://nssm.cc) and run `nssm install SonosPanel`.)

### Windows troubleshooting

**No speakers found.** Almost always the firewall prompt from step 5.
Confirm Node.js is allowed on Private networks. Also make sure the PC
is on the same network as the speakers, not a guest or IoT VLAN.

**Port 8080 already in use.** Change `set PORT=8080` in the .bat file
to another number, such as `8081`, and use that in the browser
address instead.

**`npm install` fails with a long error mentioning
`better-sqlite3`, `node-gyp`, or Visual Studio.** The panel uses one
component that ships as a prebuilt binary; if npm can't download the
right one, it tries to build it from source and fails without
Microsoft's C++ build tools installed.

First, run `node -v`. If it prints anything below `v20`, install a
current Node.js and try again.

Otherwise it's usually a failed download (the error contains
`socket hang up` or `ECONNRESET`). Try:

```
npm cache clean --force
npm install --omit=dev
```

Antivirus or VPN software sometimes blocks the binary download -- if
it keeps failing, pause that briefly and retry. As a last resort you
can install the "Desktop development with C++" workload from the
[Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/),
which lets it compile locally, but that's a large download and is
rarely necessary.

**Music files don't appear.** First check the panel can actually
read the folder: paste the `MUSIC_DIR` path into File Explorer's
address bar. If it doesn't open there, it won't work in the panel
either -- see
[Where your music can live](#where-your-music-can-live), especially
if your music is on another computer or a NAS. If the folder does
open, the files may be over the format limits -- without ffmpeg those
are skipped on purpose and listed with reasons in
`incompatible-files.txt` inside your `DATA_DIR` folder. Install ffmpeg
to have them converted instead (see
[Converting files Sonos can't play](#converting-files-sonos-cant-play)).

**Music is indexed but won't play through the speakers.** The
speakers fetch audio from the panel over the network, so they need to
be able to reach it. Confirm Node.js is allowed through Windows
Firewall on **Private** networks (step 5), and that the PC and the
speakers are on the same network. If it still fails, set
`PUBLIC_BASE_URL` explicitly, for example
`set PUBLIC_BASE_URL=http://192.168.1.25:8080`, using the PC's own
LAN address.


## Settings

All settings are optional except the music path (and only if you want
the Network Music Library). On Unraid these are template fields; on
Windows they are `set NAME=value` lines in `start-panel.bat`. The
name in the first column is the environment variable in both cases.

| Setting | Default | What it does |
| --- | --- | --- |
| `SONOS_SYSTEM` | `s2` | Which Sonos generation this instance controls: `s2` or `s1`. One per instance -- run two to cover both |
| `MUSIC_DIR` | (blank) | Folder of music files enabling the Network Music Library. On Unraid this is the **Music Path** field, mapped read-only |
| `PASSCODE` | (blank) | 4-digit code enabling the passcode lock. Blank = everything unlocked |
| `SCREENSAVER_TIMEOUT_SECONDS` | `600` | Idle seconds before the screensaver starts |
| `RESCAN_SCHEDULE` | (blank) | `daily@HH:MM` or `weekly@DAY@HH:MM` library rescans (a quick scan also runs at startup, unless the last one was less than 6 hours ago) |
| `TZ` | `America/Denver` | Timezone for the rescan schedule |
| `PORT` | `3000` | Port the panel listens on (the Unraid template uses `80`) |
| `PUBLIC_BASE_URL` | auto | URL the speakers use to stream from the panel. Auto-detected; only set it if local files won't play |
| `TRANSCODE` | on | Convert files Sonos can't play (hi-res, Opus, DSD...) when played. `off` skips them instead, as before v0.21.0. Needs ffmpeg -- see [Converting files Sonos can't play](#converting-files-sonos-cant-play) |
| `TRANSCODE_CACHE_GB` | `5` | Disk space for converted files, in the appdata folder. The least recently played are removed first, and all of them at every start |
| `PLEX_URL` | (blank) | Your Plex server, e.g. `http://10.1.10.25:32400`. With `PLEX_TOKEN`, shows your Plex playlists in the Local Library -- see [Plex playlists](#plex-playlists) |
| `PLEX_TOKEN` | (blank) | Your Plex token (X-Plex-Token) |
| `PLEX_PATH_PREFIX` | auto | The folder Plex sees as the root of your Music Path, e.g. `/data/music` -- several separated by `;` if your Plex library spans folders. Only set it if no Plex tracks are matched |
| `THEME_COLOR` | `#e8a33d` | The panel's highlight color |
| `SONOS_DEMO` | (blank) | `1` shows example rooms and never looks for speakers, for trying the panel out |
| `DATA_DIR` | `./data` | Where the library index, artwork cache, and saved settings live |
| `TAB2_URL`, `TAB3_URL`, `TAB4_URL` | (blank) | Each adds an extra tab embedding that URL. Optional `TAB2_TITLE` / `_ICON` / `_COLOR` etc. style them -- see [Extra tabs](#extra-tabs) |

### Opening the panel on one room

Each tablet or phone reopens on the room it showed last. To always
start on the same room, add it to the address, for example
`http://10.1.10.50/?room=Kitchen` (write a space as `%20`).

### The passcode lock

Set `PASSCODE` to any 4 digits and the panel asks for it before
anything structural: deleting or renaming playlists, adding or
removing playlist tracks, editing account names, and creating or
changing room groups. Playback, volume, and the queue stay open, so
guests can play whatever they like without rearranging your setup. An
onscreen keypad appears -- no keyboard needed on a tablet. Once
entered, the panel stays unlocked while it's being used and re-locks
after 60 seconds of no touches. Leave it blank to disable the lock
entirely. After 5 wrong codes the panel waits a minute before
the next try. The lock keeps guests from changing things by accident;
it isn't protection against someone on your network who means harm.

### The screensaver

`SCREENSAVER_TIMEOUT_SECONDS` sets how long the panel waits before
going ambient (default 600 = 10 minutes). While music is playing it
shows a slowly drifting now-playing display with album art; when idle
it shows animated colour-cycling rings. Touching the screen anywhere
brings the panel straight back.

### Extra tabs

The panel can show up to three extra tabs beside the Sonos one, each
embedding another page on your network -- a Home Assistant dashboard,
a Hubitat dashboard, a camera view, anything with a URL. This turns a
single wall tablet into a whole-house control panel instead of just a
music remote.

There are twelve variables in total: four for each of the three tabs,
named **TAB2_**, **TAB3_**, and **TAB4_** (there is no "Tab 1" -- that
slot is always Sonos itself).

| Variable | Required? | What it does |
| --- | --- | --- |
| `TAB2_URL` | **Required** | Full URL of the page to embed. **Tab 2 only appears if this is set** |
| `TAB2_TITLE` | Optional | Name on the tab. Defaults to "Tab 2" |
| `TAB2_ICON` | Optional | An emoji, or a full image URL, shown before the title |
| `TAB2_COLOR` | Optional | Hex colour for the tab's underline, e.g. `#41bdf5` |
| `TAB3_URL` | **Required** | Full URL to embed. **Tab 3 only appears if this is set** |
| `TAB3_TITLE` | Optional | Name on the tab. Defaults to "Tab 3" |
| `TAB3_ICON` | Optional | Emoji or image URL |
| `TAB3_COLOR` | Optional | Hex colour for the underline |
| `TAB4_URL` | **Required** | Full URL to embed. **Tab 4 only appears if this is set** |
| `TAB4_TITLE` | Optional | Name on the tab. Defaults to "Tab 4" |
| `TAB4_ICON` | Optional | Emoji or image URL |
| `TAB4_COLOR` | Optional | Hex colour for the underline |

**The URL is the only one that matters.** Set just `TAB2_URL` and you
get a working tab called "Tab 2" in the default colour with no icon.
The other three fields are pure decoration -- fill in the ones you
care about and leave the rest blank. You do not need to populate all
four fields for a tab to work.

Tabs also don't have to be used in order. Configuring only `TAB3_URL`
works fine, and leaving `TAB2_URL` blank simply means one fewer tab.

#### Example: one tab

```bat
set TAB2_TITLE=Home
set TAB2_URL=http://192.168.1.50:8123
```

#### Example: three tabs, with decoration

```bat
set TAB2_TITLE=Home
set TAB2_URL=http://192.168.1.50:8123
set TAB2_COLOR=#41bdf5
set TAB2_ICON=https://192.168.1.50:8123/static/icons/favicon-192x192.png

set TAB3_TITLE=Cameras
set TAB3_URL=http://192.168.1.60/dashboard
set TAB3_COLOR=#7ac943

set TAB4_TITLE=Lights
set TAB4_URL=http://192.168.1.70/hubitat/dashboard/1
```

A single emoji works as an icon too, and is the easiest option in the
Unraid template fields. In a Windows `.bat` file, though, emoji often
get mangled by the console's character encoding -- use an image URL
there instead, as above.

On Unraid, enter these same values in the **Tab 2 Title / Tab 2 URL /
Tab 2 Icon / Tab 2 Color** template fields. Tab 3 and Tab 4 live under
**Show more settings** in the container's edit screen.

#### If a tab doesn't appear

- **Nothing shows up at all.** The tab's `_URL` variable is almost
  certainly missing or empty -- that's the one field that creates the
  tab. Check for typos: it's `TAB2_URL`, not `TAB_2_URL` or `TAB2URL`.
- **You changed a setting and nothing happened.** On Windows, check
  that `node server\index.js` is the very last line of
  `start-panel.bat` and appears only once -- settings below it never
  run. Otherwise: the panel reads these once at startup. On Windows, close the black window and
  double-click `start-panel.bat` again. On Unraid, hit Apply on the
  container. Then refresh the browser.
- **On Unraid, the fields aren't in the container's edit screen.**
  Variables added to the template don't appear on a container that was
  created earlier. Remove the container (keeping appdata) and re-add
  it from the template, or use **Add another Path, Port, Variable**
  to add the variable by name manually.
- **The tab appears but the page inside is blank.** The site is
  refusing to be embedded. Most public websites (Google, and anything
  with strict security headers) block this deliberately and there's no
  way around it from this end. Home Assistant does it too by default:
  the fix is on the Home Assistant side, adding
  `use_x_frame_options: false` under `http:` in its `configuration.yaml`
  and restarting it. Hubitat dashboards embed without changes.


## Network Music Library

Point the Music Path at your files and the panel indexes them into a
local SQLite database and streams them straight to the speakers over
HTTP -- sidestepping the Sonos music-library index limit entirely.
Playlists, queueing, artwork, search, and shuffle/repeat all work
against local files exactly as they do for streaming sources.

### Where your music can live

The panel reads your music files itself and serves them to the
speakers over HTTP. The speakers never open your files directly, so
your music folder does **not** need to be shared for Sonos's benefit
-- but the panel does need to be able to read it.

**Music on the same machine as the panel.** Point `MUSIC_DIR` (or
Unraid's Music Path) straight at the folder and you're done. No
sharing, no permissions, nothing else to set up.

```bat
set MUSIC_DIR=D:\Music
```

**Music on another computer or a NAS.** The panel can only read it if
that folder is shared on the network and reachable from the machine
running the panel. Use the full network path rather than a mapped
drive letter:

```bat
set MUSIC_DIR=\\TOWER\Music
```

Mapped drive letters like `X:\` are tied to your logged-in Windows
session. They work while you're signed in, but disappear when the
panel runs as a service or starts at boot before you log in -- the
library then scans as empty with no obvious explanation. A full
`\\SERVER\Share` path always works.

On Unraid, mount the remote share on the **host** first (Unassigned
Devices plugin, giving you `/mnt/remotes/...`) and point Music Path
there.

#### Sharing a folder on Windows

Do this on the computer that holds the music, not the one running the
panel:

1. Right-click the music folder and choose **Properties**.
2. Open the **Sharing** tab and click **Advanced Sharing**.
3. Tick **Share this folder**. Note the **Share name** -- this
   becomes part of the path.
4. Click **Permissions** and make sure **Read** is allowed for the
   account you'll use (or **Everyone**, if it's a trusted home
   network).
5. Click **OK**, then **Apply**.
6. The Sharing tab now shows the **Network Path**, something like
   `\\DESKTOP-ABC\Music`. That's what goes in `MUSIC_DIR`.

Then, on the machine running the panel, paste that same path into
File Explorer's address bar and press Enter. If your music appears,
the panel can read it too. If Windows asks for credentials, tick
**Remember my credentials** so the panel isn't blocked later.

If the path doesn't open, check on the machine holding the music that
its network profile is set to **Private** (not Public), under
Settings > Network & internet, and that network discovery and file
sharing are turned on under **Advanced sharing settings**.

### What each system can play

The scanner checks every file against the limits of the generation
set in `SONOS_SYSTEM` and only indexes what the speakers can actually
play:

| Format | S2 limit | S1 limit |
| --- | --- | --- |
| MP3 / AAC / M4A / OGG | up to 320 kbps | up to 320 kbps |
| WMA | up to 355 kbps (no WMA Lossless) | up to 355 kbps (no WMA Lossless) |
| FLAC / ALAC | up to **24-bit** | up to **16-bit** |
| AIFF / WAV | up to 16-bit | up to 16-bit |
| All lossless | max 48 kHz sample rate | max 48 kHz sample rate |

Files over the limits (hi-res 88.2/96/192 kHz FLAC is the common
case) are **converted when played** -- see below. Without ffmpeg (or
with `TRANSCODE=off`) they're **skipped** instead, each listed with
its reason in `incompatible-files.txt` in the appdata folder, also
viewable at `/api/local/incompatible`. Files that can't be read at
all are always skipped.

### Converting files Sonos can't play

With ffmpeg available (it's built into the Docker image), files over
the limits above -- and formats Sonos doesn't play at all: WMA
Lossless, Opus, DSD (`.dsf`/`.dff`), APE (`.ape`) and WavPack
(`.wv`) -- appear in the library like any other track. When one is
played or queued, the panel converts it to FLAC:

- **Bit depth**: 24-bit on S2, 16-bit on S1 (lossy sources like Opus
  become 16-bit -- there's no more detail in them)
- **Sample rate**: 44.1 kHz for 88.2/176.4 kHz and DSD sources, 48 kHz
  for 96/192 kHz -- the clean 2:1 or 4:1 step
- **Your files are never changed** -- the converted copy goes in the
  appdata folder (`transcode/`), capped at `TRANSCODE_CACHE_GB`
  (default 5 GB); the least recently played copies are removed first,
  and the folder is emptied every time the panel starts

A typical song converts in a few seconds. Tracks are converted as soon
as they're queued, so by the time the speaker reaches them they're
usually ready; a track played straight away starts after that short
pause. Once converted, a track seeks and plays gaplessly like any
other. The container log notes each conversion (`[transcode]`).

Turning transcoding on or off is picked up by the next scan (every
container start runs one): previously skipped files are re-checked,
or converted ones are dropped again.

On Windows (no Docker), install ffmpeg and make sure `ffmpeg` runs
from a Command Prompt, or set `FFMPEG_PATH` to the full path of
`ffmpeg.exe`.

### The scanner

- First scan of a large library takes minutes (171k files indexed in
  ~17 at reference); every scan after that is incremental --
  unchanged files are skipped, so rescans take seconds
- Album art comes from folder images (`cover.jpg` etc.) or embedded
  tags, extracted once and cached. Art is fully **self-healing**:
  every scan re-verifies each folder -- added covers upgrade, deleted
  covers fall back, a wiped art cache regenerates, and re-tagged
  embedded covers refresh automatically

### Plex playlists

If Plex already manages your playlists, the panel can show them under
Local Library -> **Plex Playlists** and play them through the Local
Library -- no copying them into Sonos.

1. Find your Plex token: in Plex Web, open any track's **...** menu ->
   **Get Info** -> **View XML**; the address that opens ends in
   `X-Plex-Token=...`. That value is the token. Treat it like a
   password -- it's sent to your Plex server only, never logged.
2. Set `PLEX_URL` (e.g. `http://10.1.10.25:32400`) and `PLEX_TOKEN`,
   then restart the container.
3. After the startup scan, the playlists appear. The container log
   says how many tracks were matched (`Plex playlist sync: ...`).

**Plex must read the same music files as the panel's Music Path.**
The folder names can differ -- Plex might see
`/data/music/Artist/Album/01.flac` where the panel sees
`/music/Artist/Album/01.flac` -- and the difference is worked out
automatically, including a Plex library that spans several folders. A track whose path can't be matched falls back to its
artist, album and title (with the length as a tie-breaker); anything
still not found is skipped and counted, and the log names a few. If
nothing matches at all, set `PLEX_PATH_PREFIX` to the folder Plex
uses for your music.

Playlists are re-read when the panel starts and when you tap the
Sources refresh button (not on a timer, and not after `RESCAN_SCHEDULE`
scans). A refresh only re-reads the playlists Plex reports as changed,
unless a library scan found new or removed files since the last one.
After editing a playlist in Plex, tap refresh to see it. They're read-only in the panel: to change one,
edit it in Plex. As with any container, Play queues up to 5,000
songs.

## Adding a music service

Service names and icons live in one user-editable file:
`public/icons/music_services.js`, shipped with all 135 services Sonos
supports. Each entry is `key: 'Display Name'` -- the key is the
service's stream name lowercased with punctuation removed, and its
icon is simply `<key>.png` in the same folder. Matching is by prefix,
so one `pandora` entry covers "Pandora", "Pandora Playlist", and
"Pandora Station".

If a service ever shows up unmapped, the panel displays its **raw
stream name -- which is exactly the key you need to add**. The Docker
log also prints the raw name and ready-made key every time a source
plays (`Play source: ...`), and dumps every favorite's raw label at
startup. Add the line, drop in a PNG, refresh the browser. Done -- no
code, no rebuild.

## What it deliberately doesn't do

- **Browse streaming-service catalogs** (Spotify/Apple Music/Pandora
  search etc.) -- per-service cloud APIs, each with its own auth.
  Favorite things in the official app once; the panel plays all
  favorites, on the right account, forever after
- Alarms, TruePlay tuning, stereo-pair/surround setup, firmware
  updates, voice -- system-administration jobs for the official app
- Mix S1 and S2 in one container (two containers covers it)

## How it's built

Node.js + Express, one container, no cloud: everything is local
UPnP/SOAP against the speakers themselves (AVTransport,
RenderingControl, ContentDirectory, ZoneGroupTopology) with GENA
event subscriptions pushing real-time state to the browser over
WebSockets -- controls react instantly, whichever app made the
change. The web UI is plain HTML/CSS/JS, no framework, tuned for
touch.

Version and attribution appear in the lower-left corner of the panel.

## Contributing

Issues and PRs welcome at
[github.com/almulder/Sonos_Panel](https://github.com/almulder/Sonos_Panel).

## License

MIT
