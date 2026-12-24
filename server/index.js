// server/index.js
//
// Run with: npm install && npm start
// Then open http://localhost:3000

const path = require('path');
const zlib = require('zlib');
const express = require('express');
const { WebSocketServer } = require('ws');

const sonos = require('./sonos');
const localLibrary = require('./localLibrary');
const localScanner = require('./localScanner');
const localBrowse = require('./localBrowse');
const plexPlaylists = require('./plexPlaylists');
const localPlaylists = require('./localPlaylists');
const transcoder = require('./transcoder');
const artProxy = require('./artProxy');
const thumbs = require('./thumbs');
const debugLog = require('./debugLog');

const PORT = process.env.PORT || 3000;
// Surfaced in /api/config and the boot log so "which build is this
// panel actually running" is always answerable in one request.
// eslint-disable-next-line global-require
const PKG_VERSION = require('../package.json').version;
// User-selectable accent color (hex). Drives the UI accent (buttons,
// highlights, borders) and the idle screensaver's color-cycle animation --
// see public/js/theme.js for how it's applied client-side.
const THEME_COLOR = process.env.THEME_COLOR || '#e8a33d';

// How long with no touch/click before the screensaver kicks in. Default
// matches what felt right for a wall-mounted panel that's glanced at
// occasionally, not actively used continuously.
const SCREENSAVER_TIMEOUT_SECONDS = Number(process.env.SCREENSAVER_TIMEOUT_SECONDS) || 600;

// Up to three extra tabs alongside the built-in Sonos tab, each pointing
// at another local dashboard/app (Hubitat, Home Assistant, etc.) shown in
// an iframe. Only _URL is required to make a tab appear -- _TITLE,
// _COLOR, and _ICON are all optional (title falls back to a generic
// label, color falls back to THEME_COLOR, icon is simply omitted if
// blank). A tab is skipped entirely if its URL isn't set.
function buildExtraTabs() {
  const tabs = [];
  for (const n of [2, 3, 4]) {
    const url = process.env[`TAB${n}_URL`];
    if (!url) continue;
    tabs.push({
      id: `tab${n}`,
      title: process.env[`TAB${n}_TITLE`] || `Tab ${n}`,
      color: process.env[`TAB${n}_COLOR`] || THEME_COLOR,
      icon: process.env[`TAB${n}_ICON`] || '',
      url
    });
  }
  return tabs;
}

// Now a SAFETY-NET cadence rather than the primary update mechanism --
// see sonos.js's attachDeviceEventListeners/attachTopologyListener for
// the real-time push updates that handle the common case instantly.
// Still runs regularly because the push path can fail silently (a dead
// UPnP subscription -- see ensureSubscribed in sonos.js for the
// self-heal) and because only a full poll notices a room coming back
// online. The poll reads live values, so 15 s also bounds how long a
// room can look wrong if its events stop.
const POLL_INTERVAL_MS = 15000;

// Lets route handlers push an update immediately (e.g. right after an
// optimistic topology patch) instead of waiting for the next scheduled
// poll tick. Set once main() creates the real broadcast function.
let broadcastNow = null;
let scheduleInUsePushHook = null; // set in main(); lets routes nudge the in-use push

// After a room/volume/transport action, a couple of CONFIRMING polls of
// just the room(s) involved -- not a burst. This used to re-query the
// targeted rooms every 150 ms for 5 s, but with events attached the
// library answers volume/mute/state from its event cache, so those ~33
// polls per tap mostly re-read what the events had already pushed (and
// each one could wake every screen). Events are the primary path now;
// these two polls only exist to catch the case where the event never
// comes (a dead subscription, a speaker that ignored the command):
//   - 1 s after the first action (not pushed back by further taps, so a
//     long slider drag still gets checked about once a second),
//   - 3 s after the LAST action (pushed back by every tap, so the final
//     settled state is always confirmed once the user lets go).
// Passing null instead of room names asks for full polls at the same
// points (topology-changing actions; currently unused, since grouping
// relies on ZonesChanged -- see /api/sonos/group).
const SONOS_CONFIRM_POLLS = [
  { delayMs: 1000, restartOnTrigger: false },
  { delayMs: 3000, restartOnTrigger: true }
];
const confirmPollTimers = new Map(); // delayMs -> { timer, targets: Set | null (full) }
let runConfirmPoll = null; // set in main(), where broadcastRooms lives
// Name kept from the burst era so every action route's call stays as is.
function triggerSonosFastPoll(targetRoomNames) {
  SONOS_CONFIRM_POLLS.forEach(({ delayMs, restartOnTrigger }) => {
    let entry = confirmPollTimers.get(delayMs);
    if (entry) {
      // Accumulate rather than overwrite -- adjusting two rooms in quick
      // succession should get both confirmed. A full poll wins.
      if (!targetRoomNames) entry.targets = null;
      else if (entry.targets) targetRoomNames.forEach((name) => entry.targets.add(name));
      if (!restartOnTrigger) return;
      clearTimeout(entry.timer);
    } else {
      entry = { targets: targetRoomNames ? new Set(targetRoomNames) : null };
      confirmPollTimers.set(delayMs, entry);
    }
    entry.timer = setTimeout(() => {
      confirmPollTimers.delete(delayMs);
      if (runConfirmPoll) runConfirmPoll(entry.targets);
    }, delayMs);
  });
}

// Four digits, which is what the keypad on the panel can enter.
const PASSCODE = String(process.env.PASSCODE || '').trim();
if (PASSCODE && !/^\d{4}$/.test(PASSCODE)) {
  debugLog.warn('server', 'PASSCODE is not exactly 4 digits, so no code entered on the panel can match it. Change it in the container settings.');
}

const app = express();
app.disable('x-powered-by');

// A page of another website, open in a browser in the house, must not be
// able to press buttons here. Browsers say where a request comes from;
// scripts and home automation hubs don't send these headers and pass. A
// request with a JSON body from another site never gets this far (the
// browser asks permission first, which nobody here gives).
function fromAnotherSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'cross-site';
  const { origin } = req.headers;
  if (!origin || req.is('application/json')) return false;
  try {
    const { host } = new URL(origin);
    return host !== req.headers.host && host !== req.headers['x-forwarded-host'];
  } catch (err) {
    return true; // "null": a sandboxed page or a file
  }
}
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && fromAnotherSite(req)) {
    return res.status(403).json({ error: 'Request from another website refused' });
  }
  return next();
});

app.use(express.json());

// Lists of 200 songs are mostly the same words over and over; packed they
// are about a tenth of the size, which a tablet on weak Wi-Fi notices.
const GZIP_MIN_CHARS = 2048;
app.use((req, res, next) => {
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
  res.json = (body) => {
    const text = JSON.stringify(body, artProxy.jsonReplacer);
    res.type('json');
    if (!text || text.length < GZIP_MIN_CHARS) return res.send(text);
    zlib.gzip(text, { level: 4 }, (err, packed) => {
      if (res.headersSent) return;
      if (err) { res.send(text); return; }
      res.setHeader('Content-Encoding', 'gzip');
      res.vary('Accept-Encoding');
      res.send(packed);
    });
    return res;
  };
  return next();
});
// Every albumArtUrl in every JSON response that points at a speaker is
// rewritten to /api/art?u=... here, at serialization time -- see
// artProxy.jsonReplacer for why this happens on the way out rather than
// where the URLs are produced (the originals must keep reaching the
// speakers in DIDL metadata).
app.set('json replacer', artProxy.jsonReplacer);
// no-cache here means "revalidate every time", NOT "don't cache":
// browsers still keep the files but send a conditional request on each
// load, and the ETag turns unchanged files into ~1ms 304s on the LAN.
// Without this, express.static serves no Cache-Control at all and
// browsers fall back to heuristic caching -- which is exactly how a
// wall tablet kept running week-old sonosView.js after a container
// update and rendered the new Local Library source as an empty
// streaming service (found the hard way in v0.5.0 testing).
// /phone always opens the phone layout and /panel always the wall-panel
// one (plain / picks by screen size) -- same page either way; the inline
// script at the top of index.html reads the path. No trailing slash, so
// the page's relative css/ and js/ links still resolve from the root.
app.get(['/phone', '/panel'], (req, res) => {
  // These also match with a slash at the end, where those links don't work.
  if (req.path.endsWith('/')) return res.redirect(301, req.path.replace(/\/+$/, ''));
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.use(express.static(path.join(__dirname, '..', 'public'), {
  etag: true,
  lastModified: true,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-cache');
  }
}));

// ---------------------------------------------------------------------
// Crash safety net #1: wrap every async route handler. Without this, a
// rejected promise inside a route (e.g. a UPnP call failing) becomes an
// unhandled rejection, and Node's default behavior is to terminate the
// whole process. This is exactly what took the server down previously --
// one speaker returning a UPnP error mid-session killed the app for
// everyone, not just that one request.
// ---------------------------------------------------------------------
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((err) => {
      debugLog.error('server', `Route ${req.method} ${req.path} failed: ${err.message}`);
      if (!res.headersSent) {
        res.status(500).json({ error: err.message });
      }
    }).finally(() => {
      // Second half of the now-playing cache drop (see the /api
      // middleware below): the action has really finished now.
      if (changesNowPlaying(req)) sonos.invalidateNowPlaying(null);
    });
  };
}

// Crash safety net #2: catch anything that still slips through (e.g. an
// error thrown outside of a request, like inside the poll loop's own
// bugs). Logs and keeps running rather than taking the whole panel down --
// for a device mounted outside, "stay alive and log the problem" beats
// "crash and require someone to go reboot it."
process.on('unhandledRejection', (reason) => {
  debugLog.error('server', `Unhandled rejection: ${(reason && (reason.stack || reason.message)) || reason}`);
});
process.on('uncaughtException', (err) => {
  debugLog.error('server', `Uncaught exception: ${(err && err.stack) || err}`);
});

// Clean stop (docker stop / container update / Ctrl+C): unsubscribe from
// the speakers first -- otherwise each restart leaves a full set of
// orphaned event subscriptions behind for 30 minutes (see sonos.shutdown).
// Also matters because node runs as PID 1 in the container, where an
// unhandled SIGTERM is ignored and Docker waits 10 s before killing it.
let shuttingDown = false;
async function gracefulExit(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  debugLog.info('server', `${signal} received, shutting down`);
  // Docker kills it after 10 s; a speaker that doesn't answer mustn't use
  // that up before the database is closed.
  await Promise.race([
    sonos.shutdown().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 6000))
  ]);
  try {
    const db = localScanner.getDatabase();
    if (db) db.close();
  } catch (err) { /* a scan is writing; the database copes */ }
  process.exit(0);
}
process.once('SIGTERM', () => gracefulExit('SIGTERM'));
process.once('SIGINT', () => gracefulExit('SIGINT'));

// ---------------- App config ----------------
// Single endpoint the client fetches once at boot -- color, screensaver
// timing, and extra tabs all come from here rather than separate calls.

app.get('/api/config', (req, res) => {
  res.json({
    version: PKG_VERSION,
    color: THEME_COLOR,
    passcodeEnabled: Boolean(PASSCODE),
    sonosSystem: String(process.env.SONOS_SYSTEM || 's2').toLowerCase() === 's1' ? 's1' : 's2',
    screensaverTimeoutMs: SCREENSAVER_TIMEOUT_SECONDS * 1000,
    tabs: buildExtraTabs()
  });
});

// ---------------- Sonos routes ----------------

// Now-playing lookups are shared and briefly cached (see
// getNowPlayingShared in sonos.js), so anything that can change playback
// has to drop that cache -- otherwise the refresh a screen does right
// after e.g. toggling shuffle could be answered with the pre-toggle
// state. Not every action route triggers a fast poll (shuffle, repeat,
// crossfade, sleep timer don't), hence one catch-all here instead of a
// line in each route. Every room is dropped, not just the one in the URL:
// grouping changes what the members show, and Local Library plays live
// under /api/local. Dropped before the action runs here, and again once
// it has finished in asyncHandler (so a lookup that started mid-action
// isn't reused even if the screen disconnected before the answer).
// Volume/EQ/passcode requests are exempt: they don't change anything the
// now-playing payload shows, and a slider drag sends a stream of them.
const NOW_PLAYING_NEUTRAL_POST = /\/(volume|group-volume|group-volume\/snapshot|mute|group-mute|bass|treble|loudness|verify-passcode)$/;
function changesNowPlaying(req) {
  return req.method !== 'GET' && req.originalUrl.startsWith('/api/') && !NOW_PLAYING_NEUTRAL_POST.test(req.path);
}
app.use('/api', (req, res, next) => {
  if (changesNowPlaying(req)) sonos.invalidateNowPlaying(null);
  next();
});

// Answered from what the events and the 15 s poll last reported: asking every
// speaker made each page load wait for the slowest one. ?fresh=1 asks anyway.
app.get('/api/sonos/rooms', asyncHandler(async (req, res) => {
  let rooms = req.query.fresh === '1' ? [] : sonos.getLastKnownRooms();
  if (rooms.length === 0 && !sonos.isSearching()) rooms = await sonos.getRooms();
  res.json({ rooms, mock: sonos.isMock(), searching: sonos.isSearching() });
}));

// The refresh button on the room list: re-check which speakers are in the
// household (added / removed since startup) without restarting the
// container, then poll everyone and push the new room list to all
// screens.
app.post('/api/sonos/rescan-speakers', asyncHandler(async (req, res) => {
  const result = await sonos.rescanSpeakers();
  const rooms = await sonos.getRooms();
  if (broadcastNow) broadcastNow();
  res.json({ ...result, rooms, mock: sonos.isMock() });
}));

// The refresh button on the Sources panel: fresh favorites and playlists
// (the Local Library rescan is its own route, /api/local/rescan).
app.post('/api/sonos/refresh-sources', asyncHandler(async (req, res) => {
  res.json(await sonos.refreshMusicSources());
}));

app.get('/api/sonos/nowplaying/:room', asyncHandler(async (req, res) => {
  const track = await sonos.getNowPlayingShared(req.params.room);
  res.json(track);
}));

app.post('/api/sonos/room/:room/play', asyncHandler(async (req, res) => {
  await sonos.play(req.params.room);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/pause', asyncHandler(async (req, res) => {
  await sonos.pause(req.params.room);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/next', asyncHandler(async (req, res) => {
  await sonos.next(req.params.room);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/previous', asyncHandler(async (req, res) => {
  await sonos.previous(req.params.room);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/volume', asyncHandler(async (req, res) => {
  await sonos.setVolume(req.params.room, req.body.volume);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.get('/api/sonos/room/:room/group-volume', asyncHandler(async (req, res) => {
  const volume = await sonos.getGroupVolume(req.params.room);
  res.json({ volume });
}));

app.post('/api/sonos/room/:room/group-volume', asyncHandler(async (req, res) => {
  await sonos.setGroupVolume(req.params.room, req.body.volume);
  // Group volume affects every member of the bonded group, not just
  // the room that was tapped -- target all of them so they all refresh.
  triggerSonosFastPoll(sonos.getGroupMemberNames(req.params.room));
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/mute', asyncHandler(async (req, res) => {
  await sonos.setMute(req.params.room, req.body.muted);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/group-mute', asyncHandler(async (req, res) => {
  await sonos.setGroupMute(req.params.room, req.body.muted);
  triggerSonosFastPoll(sonos.getGroupMemberNames(req.params.room));
  res.json({ ok: true });
}));

app.post('/api/sonos/group', asyncHandler(async (req, res) => {
  const [coordinatorName] = req.body.rooms;
  const { succeeded, failed, dissolved } = await sonos.groupRooms(req.body.rooms);
  // Reflect the intended grouping immediately, rather than waiting on
  // Sonos's own join-settling time (which can genuinely take several
  // seconds) before the UI shows anything. Only the rooms that actually
  // joined get patched -- a room that failed (unplugged, unreachable)
  // shouldn't show as grouped when it isn't really. Rooms dissolved out
  // of a conflicting prior group (see resolveGroupConflicts) get
  // patched back to being their own coordinator, so that group doesn't
  // keep showing a member that's actually left.
  //
  // Deliberately NOT triggering a fast-poll burst here anymore: a burst
  // would re-check real topology every 500ms for the next 5 seconds,
  // and if a tick lands before Sonos has actually finished settling the
  // join, it reports genuinely-true-but-stale "not grouped yet" data
  // that overwrites this correct optimistic patch -- which is exactly
  // what caused the member room to visually revert until something
  // else forced a re-render. The real ZonesChanged event (see sonos.js)
  // now delivers genuine confirmation the moment Sonos actually
  // finishes, with the slow 15s baseline poll as an ultimate fallback
  // if that event is ever missed.
  dissolved.forEach((name) => sonos.patchCoordinatorOptimistically([name], name));
  if (succeeded.length > 0) {
    sonos.patchCoordinatorOptimistically([coordinatorName, ...succeeded], coordinatorName);
  }
  if ((succeeded.length > 0 || dissolved.length > 0) && broadcastNow) broadcastNow();
  res.json({ ok: true, succeeded, failed });
}));

app.post('/api/sonos/room/:room/ungroup', asyncHandler(async (req, res) => {
  const result = await sonos.ungroupRoom(req.params.room);
  // Ungrouping makes a room its own coordinator again -- reflected
  // locally regardless of whether the physical command actually
  // reached the device (see ungroupRoom in sonos.js: a disconnected
  // room can't receive the command, but the panel should still be able
  // to show it as ungrouped rather than getting stuck).
  sonos.patchCoordinatorOptimistically([req.params.room], req.params.room);
  if (broadcastNow) broadcastNow();
  res.json({ ok: true, reachable: result.reachable });
}));

// Exact-membership grouping for the Group Rooms dialog: the clicked
// room is the coordinator, checked rooms join it, unchecked current
// members leave -- and rooms in OTHER groups that weren't touched stay
// exactly where they are (unlike /api/sonos/group's dissolve-overlaps
// semantics, which suit the saved-group presets).
app.post('/api/sonos/room/:room/group-members', asyncHandler(async (req, res) => {
  const members = Array.isArray(req.body.members) ? req.body.members : [];
  const result = await sonos.setGroupMembers(req.params.room, members);
  if (broadcastNow) broadcastNow();
  res.json({ ok: true, ...result });
}));

// ---------------- Saved group presets ----------------
// Local equivalent of the official app's "Saved Groups" -- see the
// comment above these functions in sonos.js for why this couldn't just
// read Sonos's own saved groups (cloud-account-only, no local API).

app.get('/api/sonos/saved-groups', asyncHandler(async (req, res) => {
  res.json({ groups: sonos.getSavedGroups() });
}));

app.post('/api/sonos/saved-groups', asyncHandler(async (req, res) => {
  const { name, rooms } = req.body;
  if (!Array.isArray(rooms) || rooms.length < 2) {
    return res.status(400).json({ error: 'A saved group needs at least 2 rooms' });
  }
  const group = sonos.addSavedGroup(name, rooms);
  res.json({ group });
}));

app.delete('/api/sonos/saved-groups/:id', asyncHandler(async (req, res) => {
  sonos.deleteSavedGroup(req.params.id);
  res.json({ ok: true });
}));

app.put('/api/sonos/saved-groups/:id', asyncHandler(async (req, res) => {
  const { name, rooms } = req.body;
  if (!Array.isArray(rooms) || rooms.length < 2) {
    return res.status(400).json({ error: 'A saved group needs at least 2 rooms' });
  }
  const group = sonos.updateSavedGroup(req.params.id, name, rooms);
  if (!group) return res.status(404).json({ error: 'Saved group not found' });
  res.json({ group });
}));

app.get('/api/sonos/room/:room/source-groups', asyncHandler(async (req, res) => {
  const groups = await sonos.getSourceGroups(req.params.room);
  // Local Music Library pinned to the very top when the index exists --
  // it's the panel's own content, above even the Sonos Music Library.
  if (localBrowse.available()) {
    groups.unshift({ id: 'locallibrary', title: 'Local Library', browsable: true, isLocalLibraryRoot: true });
  }
  // Plex playlists get their own source, right after Local Playlists.
  let plexCount = 0;
  try {
    if (plexPlaylists.isEnabled()) plexCount = localBrowse.listPlexPlaylists(undefined, 0, 1).total;
  } catch (err) { /* no Plex tables yet */ }
  if (plexCount > 0) {
    const at = groups.findIndex((g) => g.isPlaylistRoot);
    groups.splice(at >= 0 ? at + 1 : groups.length, 0,
      { id: 'L:PLEXPLAYLISTS', title: 'Plex', browsable: true, isPlexPlaylistsRoot: true });
  }
  res.json({ groups });
}));

app.get('/api/sonos/room/:room/favorites-by-group', asyncHandler(async (req, res) => {
  const group = req.query.group;
  if (!group) return res.status(400).json({ error: 'Missing required query param: group' });
  const items = await sonos.getFavoritesByGroup(req.params.room, group, req.query.sn);
  res.json({ items });
}));

// Panel-side names for service account serials -- shown as the user
// list when a service has multiple logins.
app.get('/api/sonos/account-names', (req, res) => {
  res.json({ names: sonos.loadAccountNames() });
});
app.put('/api/sonos/account-names', asyncHandler(async (req, res) => {
  const { sn, name } = req.body;
  if (sn === undefined) return res.status(400).json({ error: 'Missing sn' });
  res.json({ names: sonos.setAccountName(sn, name) });
}));

app.get('/api/sonos/room/:room/playlists', asyncHandler(async (req, res) => {
  const items = await sonos.getPlaylists(req.params.room);
  res.json({ items });
}));

app.get('/api/sonos/room/:room/browse-container', asyncHandler(async (req, res) => {
  const containerId = req.query.id;
  if (!containerId) return res.status(400).json({ error: 'Missing required query param: id' });
  // start is optional -- omitted means page 0, so existing callers
  // (playlist track lists) are unaffected. total lets the browsing UI
  // know whether there's another page worth offering.
  const start = parseInt(req.query.start, 10) || 0;
  const { items, total, next } = await sonos.getContainerPage(req.params.room, containerId, start);
  res.json({ items, total, start, next });
}));

// ---------------- Sonos Playlist management ----------------
// See the comment block above these functions in sonos.js for why this
// only applies to Sonos Playlists (SQ:) and not Imported Playlists.

app.post('/api/sonos/playlists', asyncHandler(async (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'A playlist needs a name' });
  const playlist = await sonos.createSonosPlaylist(title);
  res.json({ playlist });
}));

// Rename a Sonos Playlist -- currentTitle rides along because Sonos's
// UpdateObject matches the existing tag value before applying the new.
app.put('/api/sonos/playlists/:id', asyncHandler(async (req, res) => {
  const newTitle = String(req.body.title || '').trim();
  const currentTitle = String(req.body.currentTitle || '').trim();
  if (!newTitle) return res.status(400).json({ error: 'A playlist needs a name' });
  await sonos.renameSonosPlaylist(req.params.id, currentTitle, newTitle);
  res.json({ ok: true });
}));

app.delete('/api/sonos/playlists/:id', asyncHandler(async (req, res) => {
  const ok = await sonos.deleteSonosPlaylist(req.params.id);
  res.json({ ok });
}));

// Accepts either a single track (uri) or a whole album/container
// (containerId) -- the UI offers "add to playlist" at both levels.
app.post('/api/sonos/playlists/:id/add', asyncHandler(async (req, res) => {
  const { uri, containerId, room, metadata, label } = req.body;
  if (containerId) {
    const result = await sonos.addContainerToPlaylist(room, req.params.id, containerId, label);
    return res.json(result);
  }
  if (!uri) return res.status(400).json({ error: 'Provide either uri or containerId' });
  const result = await sonos.addUriToPlaylist(req.params.id, uri, metadata);
  res.json(result);
}));

// Songs still being added to Sonos Playlists in the background.
app.get('/api/sonos/playlist-jobs', (req, res) => {
  res.json({ jobs: sonos.getPlaylistJobs() });
});

app.delete('/api/sonos/playlists/:id/track/:index', asyncHandler(async (req, res) => {
  const result = await sonos.removeTrackFromPlaylist(req.params.id, parseInt(req.params.index, 10), (req.body && req.body.uri) || undefined);
  res.json(result);
}));

// "Save queue as playlist" makes a Local Playlist from the room's queue.
app.post('/api/sonos/room/:room/save-queue', asyncHandler(async (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'A playlist needs a name' });
  const items = [];
  for (let start = 0; ;) {
    const q = await sonos.getQueue(req.params.room, start);
    items.push(...(q.items || []).filter((t) => t.uri));
    const next = q.next || start + (q.items || []).length;
    if (next <= start || next >= (q.total || 0)) break;
    start = next;
  }
  const playlist = localPlaylists.create(title);
  const result = localPlaylists.addItems(playlist.id, items);
  debugLog.info('playlists', `Saved the ${req.params.room} queue as Local Playlist "${title}" (${result.added} songs)`);
  res.json({ playlist, ...result });
}));

// ---------------- Local Playlists ----------------
// The panel's own playlists (localPlaylists.js). The Local Playlists
// screen also lists any Sonos playlists still on the speakers; Plex
// playlists have their own "Plex" source.
app.get('/api/playlists', asyncHandler(async (req, res) => {
  const local = localPlaylists.list();
  let sonosLists = [];
  if (req.query.room) {
    try { sonosLists = await sonos.getPlaylists(req.query.room); } catch (err) { /* speakers busy -- skip */ }
  }
  res.json({ enabled: localPlaylists.isEnabled(), local, sonos: sonosLists });
}));

app.post('/api/playlists', asyncHandler(async (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'A playlist needs a name' });
  res.json({ playlist: localPlaylists.create(title) });
}));

app.put('/api/playlists/:id', asyncHandler(async (req, res) => {
  const title = String(req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'A playlist needs a name' });
  res.json({ playlist: localPlaylists.rename(req.params.id, title) });
}));

app.delete('/api/playlists/:id', asyncHandler(async (req, res) => {
  res.json(localPlaylists.remove(req.params.id));
}));

// Add a song {uri, metadata} or a whole album/playlist {containerId}.
app.post('/api/playlists/:id/add', asyncHandler(async (req, res) => {
  const { uri, metadata, containerId, room, label } = req.body;
  const title = localPlaylists.getTitle(req.params.id);
  if (!title) return res.status(404).json({ error: 'That playlist no longer exists' });
  let result;
  if (containerId) {
    const cid = String(containerId);
    const sep = localBrowse.SEP;
    if (cid.startsWith(`L:PLEXPLAYLIST${sep}`)) {
      result = localPlaylists.addFromPlexPlaylist(req.params.id, cid.split(sep)[1]);
    } else if (cid.startsWith(`L:LOCALPLAYLIST${sep}`)) {
      result = localPlaylists.addFromLocalPlaylist(req.params.id, cid);
    } else if (localBrowse.selectionFor(cid)) {
      result = localPlaylists.addFromLibrary(req.params.id, localBrowse.selectionFor(cid));
    } else if (cid.startsWith('L:')) {
      const flat = localBrowse.flattenContainerId(cid);
      const items = [];
      for (let start = 0; ;) {
        const pg = await localBrowse.browsePage(flat, start, 200);
        items.push(...pg.items.filter((t) => !t.browsable && t.uri));
        start += pg.returned || pg.items.length;
        if (pg.items.length === 0 || start >= (pg.total || 0)) break;
      }
      result = localPlaylists.addItems(req.params.id, items);
    } else {
      const { tracks } = await sonos.collectContainerTracks(room, cid, 20000);
      result = localPlaylists.addItems(req.params.id, tracks);
    }
  } else if (uri) {
    result = localPlaylists.addItems(req.params.id, [{ uri, metadata, title: label }]);
  } else {
    return res.status(400).json({ error: 'Provide either uri or containerId' });
  }
  debugLog.info('playlists', `Added ${result.added} song${result.added === 1 ? '' : 's'} to Local Playlist "${title}"${result.skipped ? ` (${result.skipped} skipped)` : ''}`);
  res.json(result);
}));

app.delete('/api/playlists/:id/track/:index', asyncHandler(async (req, res) => {
  res.json(localPlaylists.removeAt(req.params.id, req.params.index, req.body && req.body.entry));
}));

app.get('/api/sonos/room/:room/music-library', asyncHandler(async (req, res) => {
  res.json({ categories: sonos.getMusicLibraryCategories() });
}));

app.get('/api/sonos/linein-rooms', asyncHandler(async (req, res) => {
  const rooms = await sonos.getLineInRooms();
  res.json({ rooms });
}));

// Passcode verification -- the code lives only in the PASSCODE container
// variable. It keeps guests from changing things by accident, and is checked
// on the panel's screens only. Five wrong codes from one device make it wait
// a minute.
const PASSCODE_TRIES = 5;
const PASSCODE_WAIT_MS = 60 * 1000;
const passcodeMisses = new Map(); // address -> { count, until }
app.post('/api/panel/verify-passcode', (req, res) => {
  const code = String((req.body && req.body.code) || '').trim();
  if (!PASSCODE) return res.json({ ok: true });
  const who = req.ip;
  const now = Date.now();
  passcodeMisses.forEach((m, key) => { if (m.until <= now) passcodeMisses.delete(key); });
  const miss = passcodeMisses.get(who) || { count: 0, until: 0 };
  if (miss.count >= PASSCODE_TRIES) {
    return res.status(429).json({ ok: false, retryAfterSeconds: Math.ceil((miss.until - now) / 1000) });
  }
  if (code === PASSCODE) {
    passcodeMisses.delete(who);
    return res.json({ ok: true });
  }
  passcodeMisses.set(who, { count: miss.count + 1, until: now + PASSCODE_WAIT_MS });
  return setTimeout(() => res.json({ ok: false }), 400);
});

app.post('/api/sonos/room/:room/play-item', asyncHandler(async (req, res) => {
  // Troubleshooting trail: the raw service name Sonos reports for
  // whatever just played, plus the normalized music_services.js key it
  // needs. If a source shows the wrong name/icon in the panel, this
  // line in the Docker log is the answer.
  const rawLabel = req.body.serviceLabel;
  const key = String(rawLabel || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  debugLog.info('sonos', `Play source: "${rawLabel || '(no service label)'}" | music_services.js key: "${key}" | uri scheme: ${String(req.body.uri || '').split(':')[0]}`);
  await sonos.playItem(req.params.room, req.body.uri, req.body.metadata);
  triggerSonosFastPoll([req.params.room]);
  setTimeout(() => { if (scheduleInUsePushHook) scheduleInUsePushHook(); }, 1500);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/play-playlist-track', asyncHandler(async (req, res) => {
  const { playlistId, playlistTitle, uri } = req.body;
  const shuffle = req.body.shuffle === true;
  // Shuffling needs no song to start from.
  if (!playlistId || (!uri && !shuffle)) {
    return res.status(400).json({ error: 'Missing required fields: playlistId, uri' });
  }
  // index = the song's position in the container, so big playlists can be
  // queued from there without reading the whole list first.
  const index = Number.isInteger(req.body.index) ? req.body.index : undefined;
  await sonos.playPlaylistTrack(req.params.room, playlistId, playlistTitle, uri, index, { shuffle });
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/play-linein', asyncHandler(async (req, res) => {
  // :room is the TARGET room (who starts playing -- the one you had
  // focused). sourceRoom is whose physical line-in input to relay; if
  // omitted, defaults to the target room itself (the simple "activate my
  // own line-in" case).
  const sourceRoom = req.body.sourceRoom || req.params.room;
  debugLog.info('server', `play-linein request: target=${req.params.room} body.sourceRoom=${req.body.sourceRoom} resolved sourceRoom=${sourceRoom}`);
  await sonos.playLineInFrom(req.params.room, sourceRoom);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/playmode', asyncHandler(async (req, res) => {
  await sonos.setPlayMode(req.params.room, req.body.mode);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

// Repeat cycle: off -> all -> one. Rides the same play-mode string as
// shuffle, so it's available exactly where shuffle is (queue-backed
// playback, which includes playlists).
app.post('/api/sonos/room/:room/repeat', asyncHandler(async (req, res) => {
  await sonos.setRepeat(req.params.room, req.body.mode);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/shuffle', asyncHandler(async (req, res) => {
  await sonos.setShuffle(req.params.room, req.body.enabled);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/crossfade', asyncHandler(async (req, res) => {
  await sonos.setCrossfade(req.params.room, req.body.enabled);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/sleeptimer', asyncHandler(async (req, res) => {
  await sonos.setSleepTimer(req.params.room, req.body.minutes);
  res.json({ ok: true });
}));

app.get('/api/sonos/room/:room/settings', asyncHandler(async (req, res) => {
  const settings = await sonos.getRoomSettings(req.params.room);
  res.json(settings);
}));

app.post('/api/sonos/room/:room/bass', asyncHandler(async (req, res) => {
  await sonos.setBass(req.params.room, req.body.value);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/treble', asyncHandler(async (req, res) => {
  await sonos.setTreble(req.params.room, req.body.value);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/loudness', asyncHandler(async (req, res) => {
  await sonos.setLoudness(req.params.room, req.body.enabled);
  res.json({ ok: true });
}));

// ---------------- Queue management ----------------
app.get('/api/sonos/room/:room/queue', asyncHandler(async (req, res) => {
  const start = parseInt(req.query.start, 10) || 0;
  res.json(await sonos.getQueue(req.params.room, start));
}));

// Add to queue: single track {uri, metadata} or a whole container
// {containerId} -- local L: albums, Sonos playlists, library albums all
// work, up to what a speaker's queue holds. mode: 'now' (insert after current + jump,
// keeps the rest of the queue), 'next', or 'end' (default).
app.post('/api/sonos/room/:room/queue/add', asyncHandler(async (req, res) => {
  const { mode, uri, metadata, containerId } = req.body;
  const m = ['now', 'next', 'end'].includes(mode) ? mode : 'end';
  const result = containerId
    ? await sonos.addContainerToQueue(req.params.room, containerId, m)
    : await sonos.addTracksToQueue(req.params.room, [{ uri, metadata }], m);
  if (m === 'now') triggerSonosFastPoll([req.params.room]);
  res.json(result);
}));

app.post('/api/sonos/room/:room/queue/remove', asyncHandler(async (req, res) => {
  const trackNo = parseInt(req.body.trackNo, 10);
  if (!trackNo || trackNo < 1) return res.status(400).json({ error: 'trackNo (1-based) required' });
  await sonos.removeQueueTrack(req.params.room, trackNo, req.body.uri);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/queue/move', asyncHandler(async (req, res) => {
  const from = parseInt(req.body.from, 10);
  const insertBefore = parseInt(req.body.insertBefore, 10);
  if (!from || !insertBefore) return res.status(400).json({ error: 'from and insertBefore (1-based) required' });
  await sonos.moveQueueTrack(req.params.room, from, insertBefore, req.body.uri);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/queue/clear', asyncHandler(async (req, res) => {
  await sonos.clearQueue(req.params.room);
  res.json({ ok: true });
}));

app.post('/api/sonos/room/:room/queue/jump', asyncHandler(async (req, res) => {
  const trackNo = parseInt(req.body.trackNo, 10);
  if (!trackNo || trackNo < 1) return res.status(400).json({ error: 'trackNo (1-based) required' });
  await sonos.jumpToQueueTrack(req.params.room, trackNo, req.body.uri);
  triggerSonosFastPoll([req.params.room]);
  res.json({ ok: true });
}));

// Called on group-slider grab so Sonos snapshots member ratios before
// the drag's SetGroupVolume stream (balance survives a trip to zero).
app.post('/api/sonos/room/:room/group-volume/snapshot', asyncHandler(async (req, res) => {
  await sonos.snapshotGroupVolume(req.params.room);
  res.json({ ok: true });
}));

// ---------------- Local Music Library ----------------
// See server/localLibrary.js for the why. /stream/ is the permanent audio
// address format: speaker queues and Sonos playlists keep it for years.

app.get('/api/local/status', (req, res) => {
  const enabled = localLibrary.isEnabled();
  res.json({
    enabled,
    musicDir: localLibrary.MUSIC_DIR,
    streamBase: enabled ? localLibrary.getPublicBaseUrl() : null,
    publicBaseUrlSource: process.env.PUBLIC_BASE_URL ? 'env' : 'auto-detect',
    scanner: localScanner.getStatus(),
    plex: plexPlaylists.getStatus(),
    transcode: transcoder.getStatus()
  });
});

// Re-read the playlists from Plex now (the Sources refresh button calls
// this after the library rescan). A sync already running is joined rather
// than started twice. With ?wait=0 it answers at once and the caller
// follows /api/local/status: a big library takes longer than a browser
// request should be left hanging.
app.post('/api/local/plex-sync', asyncHandler(async (req, res) => {
  if (!plexPlaylists.isEnabled()) {
    return res.status(503).json({ ok: false, error: 'Plex playlists are not enabled' });
  }
  const running = plexPlaylists.sync('manual'); // never rejects
  if (req.query.wait === '0') return res.status(202).json({ ok: true, started: true });
  const result = await running;
  res.status(result.ok ? 200 : 502).json(result);
}));

// Category roots for the Local Music Library browse UI -- same shape
// as the Sonos music-library categories endpoint the client already
// renders. Room-independent (the index lives on the panel).
app.get('/api/local/library-categories', (req, res) => {
  res.json({ categories: localBrowse.getCategories() });
});

// Kick off a rescan on demand. Returns immediately; watch progress via
// /api/local/status or the 'local:scan' WebSocket broadcasts.
app.post('/api/local/rescan', (req, res) => {
  const result = localScanner.startScan('manual');
  res.status(result.ok ? 200 : (result.alreadyScanning ? 409 : 503)).json(result);
});

// The incompatible list with reasons (the plain-text file in appdata
// has the paths only, one per line, as specified).
app.get('/api/local/incompatible', (req, res) => {
  if (!localScanner.isAvailable()) {
    return res.status(503).json({ error: 'Library index is not available' });
  }
  res.json({ files: localScanner.getIncompatibleList() });
});

// The actual audio endpoint the SPEAKERS fetch from. res.sendFile
// handles HTTP Range requests (partial content) automatically, which
// Sonos requires for seeking within a track. Content-Type comes from
// our own explicit map (see localLibrary.js) rather than a generic
// mime lookup, passed via options.headers which Express applies last.
app.get('/stream/*', (req, res) => {
  if (!localLibrary.isEnabled()) {
    return res.status(503).json({ error: 'Local Music Library is not enabled' });
  }
  const rel = req.params[0] || '';
  const abs = localLibrary.resolveSafe(rel);
  if (!abs || !localLibrary.isAudioFile(abs)) {
    return res.status(404).json({ error: 'Not found' });
  }
  const badReason = localScanner.getIncompatibleReason(rel);
  if (badReason) {
    debugLog.warn('stream', `Speaker requested a file the scanner marked incompatible: "${rel}" -- ${badReason}. Sonos will likely refuse or skip it.`);
  }
  sendLibraryFile(res, abs, rel);
});

function sendLibraryFile(res, abs, rel) {
  res.sendFile(abs, {
    dotfiles: 'deny',
    headers: { 'Content-Type': localLibrary.contentTypeFor(abs) }
  }, (err) => {
    if (err && err.code !== 'ECONNABORTED' && err.message !== 'Request aborted') {
      debugLog.warn('stream', `Streaming "${rel}" failed: ${err.message}`);
    }
    if (err && !res.headersSent) {
      res.status(err.statusCode === 404 || err.code === 'ENOENT' ? 404 : 500).end();
    }
  });
}

// Files Sonos can't play natively (v0.21.0, see transcoder.js): the URL
// is /transcode/<library path>.flac. The first request converts the
// file into the cache (the speaker waits a few seconds); after that, and
// for anything converted ahead when it was queued, it's an ordinary
// file send with Range support, so seeking works as usual.
function transcodeJobForRel(rel) {
  const abs = localLibrary.resolveSafe(rel);
  if (!abs || !localLibrary.isAudioFile(abs)) return null;
  const target = localScanner.getTranscodeTarget(rel);
  return target ? { abs, rel, target } : null;
}

transcoder.setUriResolver((uri) => {
  const m = /\/transcode\/(.+)\.flac(?:\?.*)?$/.exec(uri);
  if (!m) return null;
  let rel;
  try { rel = decodeURIComponent(m[1]); } catch (err) { return null; }
  return transcodeJobForRel(rel) || transcodeJobForRel(flacTwinOf(rel));
});

// Speaker queues and saved Sonos Playlists keep the /transcode/ address a
// song had when it was added. Once the file no longer needs converting
// (converted in place, or replaced by a .flac of the same name) that
// address must still play, or the speaker skips the song without a word.
// Returns the path to send as it is, or null.
function flacTwinOf(rel) {
  return rel.replace(/\.[^./]+$/, '.flac');
}
function nativeFileForRel(rel) {
  return [rel, flacTwinOf(rel)].find((r) => localScanner.playsNatively(r)) || null;
}

app.get('/transcode/*', asyncHandler(async (req, res) => {
  if (!localLibrary.isEnabled()) {
    return res.status(503).json({ error: 'Local Music Library is not enabled' });
  }
  const raw = req.params[0] || '';
  if (!raw.endsWith('.flac')) return res.status(404).json({ error: 'Not found' });
  const rel = raw.slice(0, -'.flac'.length);
  const native = nativeFileForRel(rel);
  if (native) {
    const abs = localLibrary.resolveSafe(native);
    if (!abs || !localLibrary.isAudioFile(abs)) return res.status(404).json({ error: 'Not found' });
    return sendLibraryFile(res, abs, native);
  }
  if (!transcoder.isEnabled()) {
    return res.status(503).json({ error: 'Transcoding is not enabled' });
  }
  const job = transcodeJobForRel(rel) || transcodeJobForRel(flacTwinOf(rel));
  if (!job) return res.status(404).json({ error: 'Not found' });
  let file;
  try {
    file = await transcoder.getConverted(job.abs, job.target, job.rel, true);
  } catch (err) {
    debugLog.warn('transcode', `Could not convert "${rel}" for a speaker: ${err.message}`);
    return res.status(500).json({ error: 'Conversion failed' });
  }
  // The speaker may have given up while it converted; the file stays
  // cached for its retry.
  if (res.writableEnded || (req.socket && req.socket.destroyed)) return;
  res.sendFile(file, {
    dotfiles: 'deny',
    headers: { 'Content-Type': 'audio/flac' }
  }, (err) => {
    if (err && err.code !== 'ECONNABORTED' && err.message !== 'Request aborted') {
      debugLog.warn('transcode', `Sending converted "${rel}" failed: ${err.message}`);
    }
    if (err && !res.headersSent) res.status(500).end();
  });
}));

// Extracted embedded covers, cached by the scanner under appdata.
// Filenames are strictly <sha1>.<ext>, validated here, so there is no
// path to traverse.
app.get('/art/embedded/:file', (req, res) => {
  const file = req.params.file;
  if (!/^[a-f0-9]{40}\.(jpg|jpeg|png|gif|webp)$/.test(file)) {
    return res.status(404).json({ error: 'Not found' });
  }
  const abs = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'artcache', file);
  return sendPicture(req, res, abs);
});

// Kept by the browser for an hour, then checked (a few bytes when nothing
// changed): the name stays the same when an album gets another cover.
// ?w=160 sends a small copy, see thumbs.js.
async function sendPicture(req, res, abs, type) {
  const small = await thumbs.forFile(abs, thumbs.widthOf(req.query));
  const headers = { 'Cache-Control': 'public, max-age=3600' };
  if (type && !small) headers['Content-Type'] = type;
  // The library may have dot-folders in its own path; what may be asked for
  // was checked by the caller.
  res.sendFile(small || abs, { dotfiles: 'allow', headers }, (err) => {
    if (err && !res.headersSent) {
      if (small) {
        thumbs.forget(small);
        if (type) res.setHeader('Content-Type', type); else res.removeHeader('Content-Type');
        res.sendFile(abs, { dotfiles: 'allow' }, (e) => { if (e && !res.headersSent) res.status(404).end(); });
        return;
      }
      res.removeHeader('Cache-Control');
      res.status(err.statusCode === 404 || err.code === 'ENOENT' ? 404 : 500).end();
    }
  });
}

// Album art endpoint -- same path rules as /stream/ but images only,
// so the two routes can't be used to reach each other's file types.
// Art is fetched by the speakers/app repeatedly, hence the cache header.
app.get('/art/*', (req, res) => {
  if (!localLibrary.isEnabled()) {
    return res.status(503).json({ error: 'Local Music Library is not enabled' });
  }
  const abs = localLibrary.resolveSafe(req.params[0] || '');
  if (!abs || !localLibrary.isImageFile(abs)) {
    return res.status(404).json({ error: 'Not found' });
  }
  return sendPicture(req, res, abs, localLibrary.imageContentTypeFor(abs));
});

// Speaker album art, proxied and cached (see artProxy.js). Only known
// speakers on :1400 art paths -- anything else is a 400.
app.get('/api/art', (req, res) => { artProxy.handleRequest(req, res); });
app.get('/api/art-stats', (req, res) => res.json(artProxy.getStats()));

// ---------------- Boot ----------------

async function main() {
  artProxy.configure({
    hostsProvider: sonos.getDeviceHosts,
    dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data')
  });
  localLibrary.logStartupState();
  // Before the scanner: whether ffmpeg is there decides which files it
  // indexes.
  if (localLibrary.isEnabled()) transcoder.init();
  thumbs.init();
  // Plex playlists are matched against the index. The startup scan and a
  // manual one (Sources refresh) re-sync them -- that's also how the first
  // sync after boot happens. A scheduled scan doesn't (v0.24.3); if it
  // added or removed files it only flags the library as changed, so the
  // next sync matches every playlist again.
  let lastScanState = 'idle';
  const scannerReady = localScanner.init({
    onProgress: (progress) => {
      // broadcast is defined a few lines down; guard for the tiny
      // window before it exists (init itself doesn't emit).
      if (typeof broadcastScan === 'function') broadcastScan(progress);
      const finished = lastScanState !== 'idle' && progress.state === 'idle';
      lastScanState = progress.state;
      if (finished && plexPlaylists.isEnabled()) {
        // After a failed scan lastScan is still the one before it. Files it
        // had already added stay, so the library counts as changed.
        const last = progress.failed ? { reason: progress.reason } : (progress.lastScan || {});
        if (progress.failed || (last.tracksAdded || 0) + (last.tracksRemoved || 0) > 0) plexPlaylists.markLibraryChanged();
        // A failed scan is no reason to read the playlists again, except
        // after a start, when they haven't been read yet.
        if (last.reason !== 'scheduled' && (!progress.failed || last.reason === 'startup')) {
          plexPlaylists.sync(last.reason ? `after ${last.reason} scan` : 'after scan').catch(() => {});
        }
      }
    }
  });
  plexPlaylists.init(scannerReady ? localScanner.getDatabase() : null);
  plexPlaylists.onSynced((result) => { if (result.changed) localScanner.bumpLibraryVersion(); });
  localPlaylists.init(scannerReady ? localScanner.getDatabase() : null, {
    trackItem: localBrowse.trackItem,
    artUrl: localBrowse.artUrl,
    libraryVersion: localScanner.getLibraryVersion
  });

  const server = app.listen(PORT, () => {
    debugLog.info('server', `Sonos Panel v${PKG_VERSION} listening on http://localhost:${PORT}`);
  });
  server.on('error', (err) => {
    debugLog.error('server', err.code === 'EADDRINUSE'
      ? `Port ${PORT} is already used by something else. Set PORT to a free one.`
      : `The web server can't start: ${err.message}`);
    process.exit(1);
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ req }) => req.headers['sec-fetch-site'] !== 'cross-site'
  });
  wss.on('error', () => {}); // the web server's own errors, handled above

  let lastInUseJson = null;
  const statusNow = () => ({ sonosMock: sonos.isMock(), sonosSearching: sonos.isSearching() });
  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {}); // a dropped connection; 'close' follows
    ws.send(JSON.stringify({ type: 'hello', ...statusNow(), version: PKG_VERSION }));
    // The rooms straight away, so a screen that was cut off is right again
    // without waiting for the next change.
    const rooms = sonos.getLastKnownRooms();
    if (rooms.length > 0) ws.send(JSON.stringify({ type: 'sonos:rooms', rooms }));
    if (lastInUseJson) ws.send(JSON.stringify({ type: 'sonos:sources-inuse', items: JSON.parse(lastInUseJson) }));
  });

  // Something to hear every 15 s, so a screen can tell a quiet house from a
  // dead connection. Screens that went away without a word are dropped.
  setInterval(() => {
    broadcast({ type: 'heartbeat' });
    wss.clients.forEach((ws) => {
      if (!ws.isAlive) { ws.terminate(); return; }
      ws.isAlive = false;
      ws.ping();
    });
  }, 15000);

  // Which music sources (service / account / favorite) are being played
  // right now. Pushed to every open screen only when it CHANGES, so the
  // browse screens can move their dots in place -- no refetch, no
  // re-render, nothing that could reset what someone is in the middle of.
  let inUsePending = false;
  async function pushSourcesInUse() {
    try {
      const items = await sonos.getSourcesInUse(true);
      const json = JSON.stringify(items);
      if (json === lastInUseJson) return;
      lastInUseJson = json;
      broadcast({ type: 'sonos:sources-inuse', items });
    } catch (err) {
      debugLog.warn('server', `sources-in-use push failed: ${err.message}`);
    }
  }
  function scheduleInUsePush() {
    if (inUsePending) return;
    inUsePending = true;
    setTimeout(() => { inUsePending = false; pushSourcesInUse(); }, 700);
  }
  scheduleInUsePushHook = scheduleInUsePush;
  setInterval(scheduleInUsePush, 5000); // safety net for changes made outside the panel

  function broadcast(payload) {
    // Same art-URL rewrite res.json() applies (see artProxy.jsonReplacer)
    // -- pushed now-playing carries albumArtUrl too.
    const msg = JSON.stringify(payload, artProxy.jsonReplacer);
    wss.clients.forEach((client) => {
      if (client.readyState === client.OPEN) client.send(msg);
    });
  }

  // Events, confirming polls and the 15 s poll all re-send the room
  // list, usually unchanged -- and each copy woke every
  // screen up to parse it (the slow wall panel included). Identical lists
  // are now skipped, except one every ROOMS_RESEND_MS so screens still get
  // a regular heartbeat (they use it as a safety-net now-playing resync).
  const ROOMS_RESEND_MS = 10000;
  let lastRoomsMsg = null;
  let lastRoomsSentAt = 0;
  function broadcastRooms(rooms) {
    const msg = JSON.stringify({ type: 'sonos:rooms', rooms });
    if (msg === lastRoomsMsg && Date.now() - lastRoomsSentAt < ROOMS_RESEND_MS) return;
    lastRoomsMsg = msg;
    lastRoomsSentAt = Date.now();
    wss.clients.forEach((client) => {
      if (client.readyState === client.OPEN) client.send(msg);
    });
  }

  // Scanner progress -> clients. Sent per batch commit plus on scan
  // start/finish, so a library tab can show live scan progress.
  function broadcastScan(progress) {
    broadcast({ type: 'local:scan', ...progress });
  }
  // Startup rescan: every start brings the index up to date with the folder,
  // unless a scan has only just finished (see shouldScanAtStartup). The Plex
  // playlists are read once either way: after the scan, or right now.
  if (scannerReady) {
    if (localScanner.shouldScanAtStartup()) {
      localScanner.startScan('startup');
    } else {
      debugLog.info('scanner', 'The library was scanned less than 6 hours ago -- no scan at this start');
      if (plexPlaylists.isEnabled()) plexPlaylists.sync('startup').catch(() => {});
    }
  }

  // Live change events -> clients: queue edits (from anywhere,
  // including the phone app) and favorites/playlists changes.
  sonos.setQueueChangedCallback((room) => broadcast({ type: 'queue:changed', room: room || null }));
  sonos.setLibraryChangedCallback((what) => broadcast({ type: 'library:changed', ...what }));

  // Real-time push updates from sonos.js (PlayState/Volume/Muted/topology
  // events) call this the instant something changes, independent of
  // the poll loop below.
  sonos.onLiveUpdate((rooms) => {
    broadcastRooms(rooms);
    scheduleInUsePush();
  });

  // Now-playing changes are pushed WITH the new now-playing payload, so
  // screens render it straight away instead of every one of them asking
  // the speaker again (that fan-out was 6-9 lookups per play, per
  // screen). A play/skip fires a run of AVTransport events within a
  // second (TRANSITIONING -> PLAYING, new metadata), so they're debounced
  // per room and looked up once, through the same shared lookup the
  // /nowplaying route uses. If the lookup fails the bare signal still goes
  // out and screens fall back to fetching, exactly as before. (The group
  // volume signal below stays a bare "go re-check".)
  //
  // Only group COORDINATORS get the lookup: every member speaker mirrors
  // the coordinator's transport and fires its own events, so a play on a
  // whole-house group would otherwise mean one full lookup per speaker,
  // all at once, while they're transitioning. Members get the bare
  // signal, and only a screen actually focused on one fetches it.
  const NOWPLAYING_PUSH_DEBOUNCE_MS = 250;
  const NOWPLAYING_PUSH_MAX_WAIT_MS = 1000; // a steady event stream can't hold the push back forever
  const nowPlayingPushTimers = new Map(); // room -> { timer, firstAt }
  async function pushNowPlaying(room) {
    nowPlayingPushTimers.delete(room);
    // Nobody to tell: skip the speaker round trip. Except when some songs
    // need converting -- this lookup is also what gets the next ones ready.
    if (wss.clients.size === 0 && !localScanner.getStatus().counts?.transcoded) return;
    let track;
    if (sonos.coordinatorNameFor(room) === room) {
      try {
        track = await sonos.getNowPlayingShared(room);
      } catch (err) {
        track = undefined;
      }
    }
    broadcast(track ? { type: 'sonos:nowplaying-changed', room, track } : { type: 'sonos:nowplaying-changed', room });
  }
  sonos.onNowPlayingChanged((room) => {
    scheduleInUsePush();
    const pending = nowPlayingPushTimers.get(room);
    const firstAt = pending ? pending.firstAt : Date.now();
    if (pending) clearTimeout(pending.timer);
    const delay = Math.max(0, Math.min(NOWPLAYING_PUSH_DEBOUNCE_MS, firstAt + NOWPLAYING_PUSH_MAX_WAIT_MS - Date.now()));
    nowPlayingPushTimers.set(room, { firstAt, timer: setTimeout(() => pushNowPlaying(room), delay) });
  });
  // The group volume event now carries the new level (parsed from the
  // coordinator's GroupRenderingControl NOTIFY), so a grouped screen sets
  // its slider straight from this instead of GETting /group-volume. When
  // the body had no usable GroupVolume it goes out as the old bare
  // "go re-check" signal (room still named, so screens can ignore it).
  sonos.onGroupVolumeChanged((room, groupVolume) => {
    broadcast(groupVolume
      ? { type: 'sonos:groupvolume-changed', room, volume: groupVolume.volume, muted: groupVolume.muted }
      : { type: 'sonos:groupvolume-changed', room });
  });

  // Lets route handlers (see the optimistic patch in /api/sonos/group
  // and .../ungroup) push the current cached room list immediately,
  // rather than waiting for the next scheduled poll tick to pick it up.
  broadcastNow = () => {
    broadcastRooms(sonos.getLastKnownRooms());
  };

  // ONE full-poll timer. There used to be two (a recursive scheduler
  // that could stay in targeted-burst mode indefinitely during active
  // use, plus an independent safety-net interval added because of that).
  // The guarantee the second one existed for still holds, more simply:
  // this interval is never displaced or postponed by actions (confirming
  // polls are separate one-shot timers), so every room -- including one
  // that just reconnected and isn't part of anything being targeted --
  // gets a fresh reachability check at least every POLL_INTERVAL_MS.
  // Overlapping full polls share one in-flight run instead of stacking
  // up behind a slow/unreachable speaker's timeouts.
  let fullPollInFlight = null;
  function runFullPoll(label) {
    if (!fullPollInFlight) {
      fullPollInFlight = (async () => {
        try {
          broadcastRooms(await sonos.getRooms());
          scheduleInUsePush();
        } catch (err) {
          debugLog.warn('server', `${label} (sonos) error: ${err.message}`);
        } finally {
          fullPollInFlight = null;
        }
      })();
    }
    return fullPollInFlight;
  }
  setInterval(() => runFullPoll('full poll'), POLL_INTERVAL_MS);

  runConfirmPoll = async (targets) => {
    if (!targets) return runFullPoll('confirming full poll');
    try {
      broadcastRooms(await sonos.getRoomsTargeted([...targets]));
      scheduleInUsePush();
    } catch (err) {
      debugLog.warn('server', `confirming poll (sonos) error: ${err.message}`);
    }
  };

  // The speakers are looked for while the panel is already up; songs that
  // are playing from here keep getting their data meanwhile. Also called
  // when speakers turn up later, after a power cut.
  const speakersKnown = () => {
    broadcast({ type: 'sonos:status', ...statusNow() });
    runFullPoll('startup poll');
    // Background art warm-up, after the favorites/playlists metadata
    // warm-up it reads from. Low priority and two at a time on one
    // speaker; anything a screen asks for meanwhile jumps the queue.
    if (!sonos.isMock()) {
      sonos.getWarmArtUrls()
        .then((urls) => artProxy.warm(urls))
        .catch((err) => debugLog.warn('art', `Art warm-up failed: ${err.message}`));
    }
  };
  sonos.onSpeakersFound(speakersKnown);
  debugLog.info('server', 'Looking for the Sonos speakers...');
  await sonos.init();
  if (sonos.isMock()) speakersKnown(); // demo rooms
}

main().catch((err) => {
  debugLog.error('server', `Fatal startup error: ${err.stack || err.message}`);
  process.exit(1);
});
