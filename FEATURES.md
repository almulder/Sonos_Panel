# Sonos Panel - features

[Back to the README](README.md) · [What's new](CHANGELOG.md)

Everything Sonos Panel can do as of version 0.25.0 (December 30, 2026).

Sonos Panel is a touchscreen web app for running a whole-house Sonos system from wall tablets and phones. It runs as one container on your own server (or straight on a Windows PC), talks to the speakers directly on your network with no cloud, and streams your own music files to them. This is the full list of what is in it today.

## At a glance

- **Runs at home** - One Docker container (Unraid template included), or Node.js on an always-on Windows PC. No cloud, no account.
- **Wall panels and phones** - A touch layout for tablets, a portrait layout for phones, and installs as a full-screen app. Works on older tablets too, back to Android 5 with Chrome 95.
- **Every room, live** - All rooms with volume, play state and grouping, updated the moment anything changes, from any app.
- **Groups like the official app** - Group Rooms dialog, Party Mode and saved group presets.
- **Full playback and queue control** - Shuffle, repeat, crossfade, sleep timer, EQ, and a queue you can reorder, trim and save.
- **Favorites on the right account** - Favorites grouped by service, with separate lists for each login of a service.
- **Your own music, no Sonos limit** - The Local Library streams your files to the speakers, past Sonos's 65,000-song index limit.
- **Files Sonos can't play still play** - Hi-res, DSD, Opus, APE and WavPack are converted on the fly.
- **Playlists with no limit** - Local Playlists stored on the panel, plus your Plex playlists and the Sonos playlists on the speakers.
- **S1 or S2** - Works with either Sonos generation, one per container.
- **Extras** - Passcode lock, a record player for Full Screen and the screensaver, and up to 3 extra tabs for other dashboards.

## Install and updates

- **One container** - A single Docker container with host networking (needed for speaker discovery).
- **Unraid template** - A ready-made template with a fixed IP on br0; full walkthrough in [UNRAID_SETUP.md](UNRAID_SETUP.md).
- **Windows, no Docker** - Runs directly on any always-on Windows PC with Node.js 20 or newer, with a start file and keep-running steps.
- **Releases and test builds** - `:latest` changes only with releases; `:dev` is built from the `develop` branch for trying work in progress.
- **"New version available" banner** - After an update, open screens show a bar to reload; it never reloads by itself. An update also loads the next time the screensaver starts.
- **Health check** - Docker can see when the panel stops answering (a light check, no second program started). A new version is started once as a test before it's published.
- **Version in view** - The running version shows in the lower-left corner.
- **Clean shutdown** - The server drops its speaker subscriptions when it stops, so restarts leave nothing behind.

## Sonos systems and speakers

- **S1 and S2** - `SONOS_SYSTEM` picks `s2` (default) or `s1`; speakers of the other generation are left out automatically. Run two containers to cover both.
- **Finds speakers by itself** - Speaker discovery on your network, and it keeps looking if none answer at start.
- **Speaker refresh button** - Re-checks which speakers are in the system without a restart; new ones appear, missing ones are marked as not responding.
- **New addresses** - Speakers are found again when they all get new IP addresses.
- **Live updates** - Speakers' own change announcements keep every screen current, with a full check every 90 seconds and automatic re-subscribing when a speaker stops sending them.
- **Steady room list** - A room only shows as disconnected after two failed checks in a row, never while it's still sending updates.
- **Demo mode** - `SONOS_DEMO=1` shows example rooms without looking for speakers.

## Rooms and groups

- **Room list** - Every room, tap to control; grouped rooms show under their group's lead room.
- **Playing dot** - An amber dot marks rooms that are playing, also on the sources they're playing.
- **Group Rooms dialog** - Tap the group icon on a room and tick who joins; the tapped room leads. Party Mode puts every room together.
- **Saved groups** - Save a group as a preset and recall it with one tap.
- **Opens on its room** - Each tablet or phone reopens on the room it showed last; `/?room=Kitchen` always opens on that room.
- **Readable when narrow** - Room names stay readable in a narrow window.

## Playing and volume

- **Play controls** - Play/pause, next and previous; the button flips at once on tap and always shows what the speaker is doing, also after a pause or play from another app. Tap or drag the progress bar to jump in a song.
- **Shuffle, repeat and crossfade** - Repeat off, all or one.
- **Volume** - Per room, or a group master that keeps each room's share. Drag anywhere on a bar, or tap to go 5 up or down; scrolling past a room doesn't change it.
- **No sudden loud volume** - Switching to a grouped room shows that group's level at once.
- **EQ** - Bass, treble and loudness per speaker.
- **Sleep timer** - Per room.
- **Full Screen record player** - The Full Screen button shows a slowly turning record with the cover as its label, the blurred cover behind it, the clock and date, and the title, progress bar and buttons beside it. Tap the record for the big cover and again for the record; each screen remembers the pick. Tap anywhere else to go back.
- **Now playing** - Cover, song, artist and the exact source, such as `Pandora - Juicy M Radio - Albert's Favorites`.
- **Up Next** - The next song under the progress bar for queues and playlists (S2 systems).
- **Artwork fallback** - The song's cover, then the station's art, then the service's icon.
- **Cleaner info** - Raw stream addresses and file paths are hidden in favor of the source name.
- **Album art glow** - A blurred copy of the cover glows around it and tints the background.
- **Problems are shown** - When a speaker doesn't answer or an action fails, the panel says so.

## Queue

- **Full queue** - View, jump to a song, remove, drag to reorder, clear, and save the queue as a playlist.
- **Opens at the playing song** - However long the queue is.
- **Safe edits** - Removing, moving or picking a song checks it's still the same song first.
- **Keeps up** - The Queue tab updates while a long playlist is still loading.
- **Big lists** - Tapping a song in a list of more than 200 queues the whole list (up to 5,000 songs) around it; playback starts at once and the rest is added in the background.
- **Stops when replaced** - A long playlist stops loading when you start something else in the Sonos app.

## Sources

- **Favorites** - Your Sonos Favorites, grouped by service with proper logos.
- **Several logins of one service** - Each account gets its own list ("Albert's Playlists", "Family's Playlists"), with names you can edit on the panel.
- **Sonos Playlists** - The playlists stored on the speakers, every song listed however long.
- **Line-In** - Line-in sources on the speakers.
- **Music service directory** - All 135 Sonos services with names and icons in one editable file, `public/icons/music_services.js`; add or rename one with no code changes.
- **Sources refresh button** - Re-reads Favorites, Playlists and Plex playlists and rescans the library, then says what was added or removed.
- **Refreshes don't block** - Only the refresh button shows it's busy; everything else keeps working.

## Local Playlists

- **Stored on the panel** - `playlists.db` in the data folder, kept apart from the library index, with no song limit.
- **Make and edit** - New playlist, rename, delete, add songs from anywhere with **+**, take songs out with **x**.
- **Save the queue** - Save queue as playlist makes a Local Playlist.
- **Needs a Music Path** - Local Playlists and Save queue are part of the Local Library, also for streaming songs.
- **Copy a Plex playlist** - Even a 300,000-song one, in one go.
- **Play and Shuffle** - Shuffle starts on a random song and turns shuffle on.
- **Follows moved files** - Songs stay in a playlist when their file moves or is renamed, also when the album name changes at the same time. So do Plex playlists, and songs in speaker queues and Sonos playlists.
- **Large playlists** - Open quickly and don't freeze the panel.

## Local Library

- **Your own files** - Point the Music Path at a folder (local or a network share) and the panel indexes it and streams to the speakers itself.
- **No Sonos index limit** - Built and tested on a 360,000-song library.
- **Browse** - Artists, Albums, Songs, Genres, Composers, Folders and Recently Added, with an artist's "All Songs".
- **Search** - One search across artists, albums and songs. Type artist and song together; accents, capitals and kinds of apostrophe don't matter.
- **Letter buckets** - Ignore "The" and accents.
- **Folders** - Albums in "CD 1" and "CD 2" folders can be queued as one album.
- **Shuffle on artists and genres** - Plays a random mix of all their songs.
- **Covers** - From folder images or embedded tags, cached and self-healing; multi-disc albums use the cover from the folder above. Covers load small and only when in view; now playing, Full Screen and the screensaver share one 640-pixel copy.
- **Fast lists** - "Load more" adds to a list instead of drawing it again; albums and artists open quickly in big libraries.
- **Scanner** - The first scan takes minutes; later scans only read changed files. Scheduled rescans with `RESCAN_SCHEDULE`. No scan at a restart if the last one was under 6 hours ago.
- **Safe scans** - A missing share, or a scan that finds far less music than before, changes nothing and says so; passing disk problems don't drop songs.
- **Format check** - Every file is checked against what the chosen Sonos generation can play.

## Converting files Sonos can't play

- **Converted when played** - Hi-res FLAC and ALAC (88.2 to 192 kHz, 32-bit), 24-bit WAV and AIFF, WMA Lossless, Opus, DSD, APE and WavPack become FLAC (up to 24-bit/48 kHz on S2, 16-bit on S1).
- **Ready ahead of time** - Songs are converted as soon as they're queued, the next 5 are kept ready, and songs a speaker is waiting for go first.
- **Your files are never changed** - Converted copies go in the appdata folder, capped by `TRANSCODE_CACHE_GB` (5 GB) and cleared at every start.
- **Old links still play** - Queues made before a file was converted for good still play it.
- **Can be turned off** - `TRANSCODE=off` skips those files instead and lists them with the reason.

## Plex playlists

- **Your Plex playlists** - With `PLEX_URL` and `PLEX_TOKEN`, Plex music playlists (smart ones too) show under Local Library and in their own **Plex** source.
- **Played from your files** - Each Plex song is matched to the same file in the Music Path, by path or by artist, album, title and length.
- **Several Plex folders** - `PLEX_PATH_PREFIX` takes several folders separated by `;`.
- **Plex is the master copy** - Edit in Plex; the panel re-reads playlists at start and on the Sources refresh button, and only the ones Plex reports as changed.

## Phone version

- **Made for a portrait phone** - Bottom tabs for Playing, Rooms and Music, a mini player and a volume bar on every screen. `/phone` and `/panel` force one layout.
- **Install as an app** - A banner offers to add it to the home screen ("Sonos Panel"), with the one-time Chrome setting for http addresses.
- **Full screen** - From the home-screen icon, also when Chrome opens it as a browser tab; a "Tap anywhere for full screen" hint where needed.

## Panel extras

- **Passcode lock** - An optional 4-digit code (`PASSCODE`) for structural changes: playlists, account names and groups. Playback, volume and the queue stay open for guests. Re-locks after 60 seconds; waits a minute after 5 wrong codes.
- **Screensaver** - After `SCREENSAVER_TIMEOUT_SECONDS` (10 minutes, 0 for never; an hour with an extra tab open): the record player with the room, song, artist and album, the clock and the blurred cover behind it, or color-cycling rings when nothing plays. The touch that wakes it doesn't press what's under it. While it shows, the page under it isn't drawn.
- **Extra tabs** - Up to 3 tabs beside Sonos, each embedding another page on your network (Home Assistant, Hubitat, cameras), with their own title, icon and color.
- **Pull down to refresh** - Drag down from the top edge to reload, with no browser bars needed.
- **Theme color** - `THEME_COLOR` sets the highlight color; on Unraid it's the Theme Color field.
- **Visible scrollbars** - Thin scrollbars in the panel's colors on every list.
- **Reconnects by itself** - After the server or Wi-Fi was away.

## What it deliberately doesn't do

- **Streaming catalogs** - It doesn't search Spotify, Apple Music or Pandora; favorite things in the official app once and the panel plays them.
- **System setup** - Alarms, Trueplay, stereo pairs and surround, firmware updates and voice stay with the official app.
- **Both generations in one container** - Run two containers instead.
