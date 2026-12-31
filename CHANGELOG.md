# Sonos Panel — what's new

The plain-words list of what each release added or fixed. Newest first. Everything the panel can do today is in
[FEATURES.md](FEATURES.md).

## 0.25.2 · Dec 31, 2026

Lighter on the tablets and the server; nothing looks or works differently.

- **Covers load at a fitting size:** the now-playing cover, Full Screen and
  the screensaver share one 640-pixel copy instead of each loading the
  full-size file (some are 3000 pixels and tens of megabytes once opened).
  The background colour is read from a small copy
- **The rings screensaver is drawn by the graphics chip,** not redrawn by
  the processor every frame all night
- **Under the screensaver, the page isn't drawn at all,** and Full Screen's
  clock and record stop updating until it wakes
- **A screen that's off or hidden** no longer asks for the song every
  10 seconds; it catches up as soon as it's shown
- Smaller things: the clock is worked out once a minute, the play button
  is drawn only when it changes
- **Server:** Docker's health check no longer starts a second Node every
  minute, memory pools are capped (`MALLOC_ARENA_MAX=2`), covers are no
  longer hashed on every request, and the music folder check is kept for
  5 seconds instead of asked on every song

## 0.25.1 · Dec 30, 2026

- **A smoother record:** it now turns once every 6 seconds instead of every
  1.8, so the label moves in small steps instead of jumps on a slow tablet.
  It still speeds up when a song starts and coasts to a stop on pause
- **Less for the tablet to draw while the record turns,** from Skypane's
  lighter version of it: the blurred background is solid and exactly screen
  size, the tonearm's layer is cut to the arm, and the progress bar moves
  without redrawing what's around it

## 0.25.0 · Dec 30, 2026

- **A record player for Full Screen and the screensaver:** a turning record
  with the album cover as its label and the needle on the grooves while it
  plays; it coasts to a stop on pause. The blurred cover fills the screen
  behind it, with the clock and date in the corner. Made to stay smooth on
  older wall tablets
- **Tap the record for the big cover,** and again for the record. Each
  screen remembers which one you picked
- **Full Screen** keeps its title, progress bar and buttons beside the
  record. **The screensaver** shows the room, song, artist and album, and
  still shows the rings when nothing plays. A tap wakes it as before
- The record player's design comes from Skypane's music screensaver

## 0.24.15 · Dec 30, 2026

- **Play state always matches the speaker:** the panel now asks the
  speaker whether it's playing each time it shows a room, instead of
  waiting for the speaker's own update. A pause or play from Hubitat or
  another app could show the old state for up to 15 seconds when that
  update came late or never came

## 0.24.14 · Dec 28, 2026

- **Play buttons show on older tablets:** previous, play/pause, next and
  full screen are now drawn icons instead of text symbols, which older
  Android tablets (Android 5, Chrome 95) had no font for and showed blank.
  Also fixed in the phone's mini player

## 0.24.13 · Dec 25, 2026
Everything found in a full recheck of the code and the screens.

- **Jump to any point in a song:** tap or drag the progress bar. Previous on
  the first song of a list starts it again instead of giving an error
- **Search finds it however it's typed:** curly or straight apostrophes,
  accents and capitals no longer matter ("dont stop", "beyonce", "deja vu"),
  and artist and song can be typed together ("queen bohemian"). An artist or
  album spelled in two such ways is now one entry
- **Saved groups** move only their own rooms, so other rooms play on, and
  still work when the first room is switched off
- **Leave the group:** the leading room can be taken out from Group Rooms
  while the others play on
- **Moved songs** are followed in more cases: files moved while a scan runs,
  or copied first and deleted later (from the first scan at least 12 hours
  after the one that missed them). Speaker queues, Sonos playlists and Plex
  playlists follow them too
- **Back** returns to where you were in a long list
- **The playing dot** also marks Local and Plex playlists
- **Messages** in a list show wherever you have scrolled to
- **Screens:** long titles fit in full screen, small upright tablets have a
  progress bar again, phones show whole song names and more rooms when held
  sideways, room volume sliders are longer on wide screens, and the buttons
  when renaming a playlist sit side by side
- **Screensaver** no longer covers another tab while you use it, and
  `SCREENSAVER_TIMEOUT_SECONDS=0` turns it off
- **Scans** that remove many songs no longer hold up the panel, and covers
  no folder has used for a year are cleaned up. Some replaced covers show sooner
- **Theme Color** is a field in the Unraid template
- What was called Network Music Library or Local Music Library is now
  **Local Library** everywhere

## 0.24.12 · Dec 25, 2026
- Songs stay in Local Playlists when their file moves and the album name
  changes at the same time, as a tag clean-up does

## 0.24.11 · Dec 24, 2026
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

## 0.24.10 · Dec 23, 2026
- Rooms in a paused group no longer show the "playing" dot
- Room names stay readable in a narrow window

## 0.24.9 · Dec 23, 2026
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

## 0.24.8 · Dec 22, 2026
- **Converted copies are cleared at every start**: the copies made of
  files Sonos can't play no longer stay in the appdata folder for good.
  Songs that still need one are converted again when played
- **The size limit now always holds** (`TRANSCODE_CACHE_GB`, 5 GB unless
  you change it). Converting many songs at once could leave the folder
  over the limit

## 0.24.7 · Dec 22, 2026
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

## 0.24.6 · Dec 21, 2026
- **Long Sonos Playlists show every song**: opening a Sonos Playlist
  (on the speakers) now lists all of it. Before, only the first 200
  songs appeared

## 0.24.5 · Dec 19, 2026
- **Shuffle on a playlist or album really shuffles**: the Shuffle
  button at the top of a playlist or album now shuffles the whole list,
  starts on a random song and turns shuffle on. Before, it started at
  song 1 and played in order until you tapped shuffle in the play area

## 0.24.4 · Dec 19, 2026
- **Quieter log**: a room that won't report its sleep timer (UPnP
  error 800) is now noted once instead of on every refresh

## 0.24.3 · Dec 19, 2026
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

## 0.24.2 · Dec 2, 2026
- **"Tap anywhere for full screen"**: on some Android phones Chrome
  installs the panel as an app built for https only, and then opens it
  from the home screen as a normal browser tab (the panel runs on
  plain http). When that happens the phone app now shows a clear
  "Tap anywhere for full screen" message over the page; one tap goes
  full screen without also pressing whatever button was underneath.
  Phones that already open full screen never see it

## 0.24.1 · Dec 2, 2026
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

## 0.24.0 · Dec 2, 2026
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

## 0.23.1 · Nov 22, 2026
- **Plex source**: Plex playlists have their own **Plex** row (with
  the Plex icon) in Sources, right under Local Playlists. It opens the
  same list as Local Library -> Plex Playlists, with search, Play /
  Shuffle and **+** to copy a Plex playlist into a Local Playlist
- **Covers for multi-disc albums**: songs in "CD 01" / "Disc 2"
  folders now use the album's cover from the folder above when their
  own folder has none (often just a `discart.jpg`). Run a library
  rescan once to pick these up

## 0.23.0 · Nov 22, 2026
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

## 0.22.0 · Nov 22, 2026
- **Skipping works in big playlists**: tapping a song in a playlist,
  album, artist or genre with more than 200 songs used to play that one
  song alone, so there was nothing to skip to. Now the whole list (up to
  5,000 songs) is queued around it. Playback starts right away and the
  rest is added in the background. **Play** and **Shuffle** on big lists
  queue everything too, instead of stopping at 500
- **Deleting a playlist works the first time**: the list was read back
  from a speaker that hadn't caught up with the delete yet, so the
  playlist reappeared until it was deleted again

## 0.21.1 · Nov 18, 2026
- **Plex libraries with several folders**: a Plex music library that
  spans more than one folder no longer flips between them and logs
  each flip. Every matching folder is remembered, and
  `PLEX_PATH_PREFIX` now accepts several folders separated by `;`

## 0.21.0 · Nov 16, 2026
- **Hi-res and other unplayable files now play**: files the speakers
  can't take as-is -- 88.2/96/192 kHz or 32-bit FLAC and ALAC, 24-bit
  WAV and AIFF, WMA Lossless, Opus, DSD (`.dsf`/`.dff`), APE and
  WavPack -- are no longer skipped. They're indexed like everything
  else and converted to FLAC (up to 24-bit/48 kHz on S2, 16-bit on S1)
  the first time they're played, or as soon as they're queued. The
  converted copy is cached, so seeking and gapless playback work as
  normal. Needs ffmpeg, which the Docker image now includes (see
  [Converting files Sonos can't play](README.md#converting-files-sonos-cant-play))

## 0.20.0 · Nov 16, 2026
- **Plex playlists in the Local Library**: set `PLEX_URL` and
  `PLEX_TOKEN` and your Plex music playlists (smart playlists included)
  appear under Local Library -> **Plex Playlists**, with Play, Shuffle,
  queue and add-to-playlist like any album. Each Plex track is matched
  to the same file in your Music Path and streamed by the panel, so
  there's no Sonos index or playlist size limit. Plex stays the master
  copy -- edit playlists in Plex and the panel follows (see
  [Plex playlists](README.md#plex-playlists))

## 0.19.0 · Nov 1, 2026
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
  [Running on Unraid](README.md#running-on-unraid-recommended)); `:latest` only
  changes with releases like this one

## 0.18.2 · Oct 26, 2026
- **The Play button follows a song you start from a playlist or the
  Local Library**: the song started but the button kept showing Play
  for 4-8 seconds. Loading a new queue makes the speaker slow to
  announce that it's playing, and the panel was waiting for that
  announcement. It now asks the speaker directly when its last
  announcement looks out of date, and updates the screens as soon as
  the regular check-in sees the room playing (about 3 seconds after the
  tap in testing, down from up to 9)

## 0.18.1 · Oct 26, 2026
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

## 0.18.0 · Oct 26, 2026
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

## 0.17.0 · Oct 25, 2026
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

## 0.16.2 · Oct 9, 2026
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

## 0.16.1 · Oct 8, 2026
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

## 0.16.0 · Oct 8, 2026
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

## Before 0.16.0
- Earlier releases weren't written down here. The panel's features up to then are in [FEATURES.md](FEATURES.md).
