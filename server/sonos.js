// server/sonos.js
//
// Wraps the `sonos` npm package for discovery + control, with a mock
// fallback when no real devices are found.
//
// SOURCE BROWSING ARCHITECTURE (read this before touching browse-related
// code): Sonos speakers themselves proxy browsing into linked services
// (Spotify, Pandora, Amazon Music, etc.) over UPnP -- the ContentDirectory
// service's generic Browse action works the same way regardless of what
// you're browsing, you just need the right ObjectID. This module
// implements a GENERIC recursive browser (browseContainer) built on that
// primitive, which is what lets Favorites/Playlists/Radio support real
// nested folders exactly like the app, rather than a flat one-level list.
//
// What's solid and verified-by-reading-the-library-source:
//   - FV:2   = Sonos Favorites
//   - SQ:    = Sonos Playlists
//   - R:0/0  = Sonos Radio
//   - browseContainer() generically recurses into whatever containers
//     these (or their children) return
//
// What's honestly NOT supported: browsing into a specific third-party
// service (Amazon Music, Pandora, Spotify, etc.) the way the official app
// does. Sonos's local ListAvailableServices call was tried and confirmed
// (against a real household) to return the ENTIRE global catalog of
// 100+ possible services, not the handful actually linked to this
// account -- there's no reliable local-only way to filter that down.
// The official app's clean list comes from Sonos's cloud account data,
// which is a separate integration (registered developer app + OAuth).
// See the note above getSourceCategories() for the full story.

const { Sonos, AsyncDeviceDiscovery, Helpers, Services, Listener } = require('sonos');

// Control characters aren't allowed in XML at all: one in a song's tags had
// the speaker refuse the whole request.
const libraryEncodeXml = Helpers.EncodeXml;
// eslint-disable-next-line no-control-regex
Helpers.EncodeXml = (value) => libraryEncodeXml(typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '') : value);
const axios = require('axios');
// The sonos library makes its requests through this same axios instance and
// sets no timeout, so a command to a speaker that had dropped off Wi-Fi hung
// for minutes and then landed when it came back (several skips at once).
// Requests that pass their own timeout are unaffected.
axios.defaults.timeout = 10000;
// Some commands are real work for a speaker: a service playlist is loaded
// song by song, a queue of thousands has to be cleared or saved. Giving up on
// those while the speaker carries on would leave the room silent.
const SLOW_COMMANDS = {
  RemoveAllTracksFromQueue: 30000,
  RemoveTrackRangeFromQueue: 30000,
  ReorderTracksInQueue: 30000,
  ReorderTracksInSavedQueue: 30000,
  AddURIToSavedQueue: 30000,
  SaveQueue: 60000
};
function commandTimeout(soapAction, body) {
  const action = String(soapAction || '').replace(/"/g, '').split('#')[1];
  if (action === 'AddURIToQueue' && /<EnqueuedURI>x-rincon-(cp|play)[a-z]*(container|list)/i.test(String(body))) return 60000;
  return SLOW_COMMANDS[action] || null;
}
axios.interceptors.request.use((config) => {
  const ms = config.headers && commandTimeout(config.headers.SOAPAction, config.data);
  if (ms && config.timeout === axios.defaults.timeout) config.timeout = ms;
  return config;
});
const path = require('path');
const fs = require('fs');
const debugLog = require('./debugLog');
const localBrowse = require('./localBrowse');
const localScanner = require('./localScanner');
const artProxy = require('./artProxy');
const transcoder = require('./transcoder');

// Manual overrides that are more reliable than guessing at UPnP fields --
// see getLineInRooms() for why this exists. Missing/invalid config.json
// just means every override defaults to off, not a startup failure.
// DATA_DIR is configurable (defaults to ./data) specifically so this can
// be cleanly volume-mounted in Docker without also exposing the rest of
// the app's own code as a mount target.
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
let config = {};
try {
  // eslint-disable-next-line global-require, import/no-dynamic-require
  config = require(path.join(dataDir, 'config.json'));
} catch (err) {
  config = {};
}

const DISCOVERY_TIMEOUT_MS = 8000;

// Saved room-group presets -- the equivalent of the official Sonos app's
// "Saved Groups" feature, which turned out to be a cloud-account-only
// feature (nothing in the local UPnP API exposes it, confirmed against
// SoCo's fairly exhaustive feature set). This reimplements the same
// practical outcome locally: a name plus a list of room names, stored
// as a JSON file in dataDir so it survives container updates the same
// way config.json does. Applying one just calls the existing groupRooms
// with its stored room list -- no new grouping logic needed.
const savedGroupsPath = path.join(dataDir, 'saved-groups.json');
// Panel-side names for service account serials ("Albert's Playlists")
// -- the speakers' own account endpoint gave bare serials on current
// firmware, so naming lives here, editable from the panel.
const accountNamesPath = path.join(dataDir, 'account-names.json');
// Small JSON files in the data folder. Written to a temporary name and
// renamed, so a full disk or power cut can't leave half a file; a file that
// can't be read is kept as <name>.bad instead of being overwritten.
function readJsonFile(file, isValid, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') debugLog.warn('sonos', `Could not read ${path.basename(file)}: ${err.message}`);
    return fallback;
  }
  try {
    const data = JSON.parse(text);
    if (isValid(data)) return data;
  } catch (err) { /* handled below */ }
  debugLog.error('sonos', `${path.basename(file)} is damaged; keeping it as ${path.basename(file)}.bad and starting fresh`);
  try { fs.renameSync(file, `${file}.bad`); } catch (err) { /* leave it */ }
  return fallback;
}
function writeJsonFile(file, data) {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

let accountNames = null;
function loadAccountNames() {
  if (!accountNames) accountNames = readJsonFile(accountNamesPath, isPlainObject, {});
  return accountNames;
}
function setAccountName(sn, name) {
  loadAccountNames();
  accountNames[String(sn)] = String(name || '').trim();
  if (!accountNames[String(sn)]) delete accountNames[String(sn)];
  try {
    writeJsonFile(accountNamesPath, accountNames);
  } catch (err) {
    debugLog.warn('sonos', `setAccountName: could not persist: ${err.message}`);
  }
  return accountNames;
}
function accountLabelFor(sid, sn) {
  const names = loadAccountNames();
  if (names[String(sn)]) return names[String(sn)];
  const household = accountsCache.map || {};
  return household[`${Number(sid) * 256 + 7}:${sn}`] || `Account ${sn}`;
}
function loadSavedGroups() {
  return readJsonFile(savedGroupsPath, Array.isArray, []);
}
function writeSavedGroups(groups) {
  writeJsonFile(savedGroupsPath, groups);
}
function getSavedGroups() {
  return loadSavedGroups();
}
function addSavedGroup(name, roomNames) {
  const groups = loadSavedGroups();
  const group = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: (name || '').trim() || roomNames.join(' + '),
    rooms: roomNames
  };
  groups.push(group);
  writeSavedGroups(groups);
  return group;
}
function deleteSavedGroup(id) {
  writeSavedGroups(loadSavedGroups().filter((g) => g.id !== id));
}
function updateSavedGroup(id, name, roomNames) {
  const groups = loadSavedGroups();
  const group = groups.find((g) => g.id === id);
  if (!group) return null;
  group.name = (name || '').trim() || roomNames.join(' + ');
  group.rooms = roomNames;
  writeSavedGroups(groups);
  return group;
}

let usingMock = true;
// True until the first look for speakers has ended. The panel answers
// requests from the start now, and must not show the demo rooms meanwhile.
let searching = true;
let devicesByName = new Map();
let displayNameByKey = new Map();
let mockState = buildMockState();

// Cache of the last full getRooms() result, keyed by room name, plus the
// last known topology (roomName -> coordinatorName). Targeted polling
// (see getRoomsTargeted) reads/writes this so it can return a complete
// room list while only actually querying the devices that changed --
// everyone else's entry is just whatever the last full poll saw.
let lastRoomsByName = new Map();
let lastCoordinatorMap = {};

// Real-time push updates (see attachDeviceEventListeners/attachTopologyListener
// below) call this instead of waiting for the next poll tick to notice a
// change. index.js registers a callback here once at boot that broadcasts
// straight to connected clients.
let liveUpdateCallback = null;
function onLiveUpdate(callback) {
  liveUpdateCallback = callback;
}
function notifyLiveUpdate() {
  if (liveUpdateCallback) liveUpdateCallback(getLastKnownRooms());
}

// Two more lightweight signals, separate from the room-list update above --
// these don't carry new data themselves, they just tell index.js "go tell
// the client to re-fetch this," reusing the client's own existing
// refreshNowPlaying()/syncVolumeRailToFocusedRoom() rather than us trying
// to reconstruct their already-fairly-involved logic (source-line
// detection, Line-In relay lookups, etc.) a second time from a raw event
// payload. Cheap and safe even if the room isn't the one currently
// focused in the browser -- the client just checks and no-ops otherwise.
let nowPlayingChangedCallback = null;
function onNowPlayingChanged(callback) {
  nowPlayingChangedCallback = callback;
}
let groupVolumeChangedCallback = null;
function onGroupVolumeChanged(callback) {
  groupVolumeChangedCallback = callback;
}

function buildMockState() {
  return {
    rooms: [
      { name: 'Living Room', volume: 34, playing: true, muted: false, reachable: true, coordinator: 'Living Room' },
      { name: 'Kitchen', volume: 28, playing: true, muted: false, reachable: true, coordinator: 'Living Room' },
      { name: 'Patio', volume: 45, playing: false, muted: false, reachable: true, coordinator: 'Patio' },
      { name: 'Office', volume: 20, playing: false, muted: false, reachable: true, coordinator: 'Office' }
    ],
    nowPlaying: {
      'Living Room': {
        title: 'Nightswimmer', artist: 'Fixture Artist', album: 'Sample Sessions Radio',
        albumArtUrl: null, playing: true, position: 48, duration: 213, playMode: 'NORMAL',
        sourceLine: 'Pandora - Sample Sessions Radio'
      },
      Patio: {
        title: '', artist: 'CD Player', album: '', albumArtUrl: null, playing: true, position: 0, duration: 0, playMode: 'NORMAL',
        sourceLine: 'Line-In - Living Room', lineInDeviceName: 'CD Player'
      },
      Office: { title: '', artist: '', album: '', albumArtUrl: null, playing: false, position: 0, duration: 0, playMode: 'NORMAL', sourceLine: null }
    },
    // Mock browse tree, keyed by container id, so the UI's recursive
    // navigation is exercisable without real hardware.
    browse: {
      'FV:2': [
        { id: 'FV:2/mock-1', title: 'Morning Jazz (mock favorite)', albumArtUrl: null, browsable: false, uri: 'x-sonosapi-radio:ST%3a1?sid=236&flags=8300&sn=16', serviceLabel: 'Pandora' },
        { id: 'FV:2/mock-3', title: 'Wife Chill Mix (mock favorite)', albumArtUrl: null, browsable: false, uri: 'x-sonosapi-radio:ST%3a2?sid=236&flags=8300&sn=17', serviceLabel: 'Pandora Playlist' },
        { id: 'FV:2/mock-2', title: 'Classic Rock Radio (mock favorite)', albumArtUrl: null, browsable: false, uri: 'mock://fav2?sid=245&sn=1', serviceLabel: 'iHeartRadio' }
      ],
      'SQ:': [
        { id: 'SQ:mock-1', title: 'Road Trip Mix (mock playlist)', albumArtUrl: null, browsable: true, uri: null, serviceLabel: null }
      ],
      'SQ:mock-1': [
        { id: 'SQ:mock-1/t1', title: 'Mock Track One', albumArtUrl: null, browsable: false, uri: 'mock://track1', serviceLabel: 'Plex' }
      ],
      'R:0/0': [
        { id: 'R:0/0/mock-1', title: 'By Genre (mock)', albumArtUrl: null, browsable: true },
        { id: 'R:0/0/mock-2', title: '80s Hits Radio (mock)', albumArtUrl: null, browsable: false, uri: 'mock://radio1', serviceLabel: 'Sonos Radio' }
      ],
      'R:0/0/mock-1': [
        { id: 'R:0/0/mock-1/a', title: 'Rock (mock)', albumArtUrl: null, browsable: false, uri: 'mock://genre-rock', serviceLabel: 'Sonos Radio' }
      ]
    }
  };
}

async function getSoftwareGeneration(device, timeout = 4000) {
  try {
    const res = await axios.get(`http://${device.host}:1400/status/zp`, { timeout });
    const match = String(res.data).match(/<SWGen>(\d+)<\/SWGen>/i);
    return match ? parseInt(match[1], 10) : null; // null = couldn't determine
  } catch (err) {
    debugLog.warn('sonos', `Could not determine software generation for ${device.host}: ${err.message}`);
    return null;
  }
}

// Where the speakers were last time. Asking those directly finds the whole
// household in well under a second; the network search takes a fixed 8 s
// and is only needed when none of them answers.
function knownSpeakersFile() {
  return path.join(dataDir, `speakers-${SONOS_SYSTEM}.json`);
}
let savedSpeakersJson = null;
function rememberSpeakers() {
  if (usingMock) return;
  const list = [...devicesByName.values()].map((d) => ({ host: d.host, port: d.port }));
  const json = JSON.stringify(list);
  if (json === savedSpeakersJson) return;
  savedSpeakersJson = json;
  try {
    writeJsonFile(knownSpeakersFile(), list);
  } catch (err) {
    debugLog.warn('sonos', `Could not remember the speaker addresses: ${err.message}`);
  }
}

// One container controls ONE Sonos generation (v0.15.0, SONOS_SYSTEM
// variable, default s2): S1 and S2 hardware on the same LAN run as
// two entirely separate, non-merging households, and both answer the
// same SSDP search -- so devices of the OTHER generation are filtered
// out here via the community-documented /status/zp SWGen field
// BEFORE building the room list. To control both generations, run a
// second container with SONOS_SYSTEM flipped (separate IP + appdata).
// A device found by the search whose generation can't be determined
// (network hiccup, unexpected response format) is INCLUDED, since a
// silently-missing room is the worse failure; a remembered address that
// doesn't answer is simply not used.
async function keepWantedGeneration(devices, { mustAnswer }) {
  const wantedGen = SONOS_SYSTEM === 's1' ? 1 : 2;
  const gens = await Promise.all(devices.map((d) => getSoftwareGeneration(d, mustAnswer ? 2000 : 4000)));
  return devices.filter((device, i) => {
    if (gens[i] === null) return !mustAnswer;
    if (gens[i] === wantedGen) return true;
    debugLog.info('sonos', `Excluding S${gens[i]} device at ${device.host} (SWGen=${gens[i]}) -- this container is configured for S${wantedGen} (SONOS_SYSTEM=${SONOS_SYSTEM})`);
    return false;
  });
}

// The rooms in a topology answer: key -> member. The second speaker of a
// stereo pair and a Boost are listed as members too, marked Invisible, and
// a pair's two halves share one room name -- only the visible one is the room.
function visibleMembers(groups) {
  const members = new Map();
  for (const zone of groups || []) {
    for (const m of toArray(zone.ZoneGroupMember)) {
      if (!m || !m.ZoneName || String(m.Invisible) === '1') continue;
      const key = m.ZoneName.toLowerCase();
      if (!members.has(key)) members.set(key, m);
    }
  }
  return members;
}

// Asks the seeds for the household's topology, all at once, and merges the
// answers (which speaker answers can vary).
async function membersFromSeeds(seeds) {
  const answers = await Promise.all(seeds.map((d) => withTimeout(d.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups').catch((err) => {
    debugLog.warn('sonos', `getAllGroups() failed for ${d.host}: ${err.message}`);
    return [];
  })));
  const members = new Map();
  answers.forEach((groups) => visibleMembers(groups).forEach((m, key) => { if (!members.has(key)) members.set(key, m); }));
  return members;
}

function deviceFor(member) {
  const uri = new URL(member.Location);
  return new Sonos(uri.hostname, parseInt(uri.port, 10) || 1400);
}

let speakersFoundCallback = null;
function onSpeakersFound(cb) { speakersFoundCallback = cb; }

let initInFlight = null;
function init() {
  if (!initInFlight) initInFlight = doInit().finally(() => { initInFlight = null; });
  return initInFlight;
}

async function doInit() {
  const t0 = Date.now();
  try {
    if (process.env.SONOS_DEMO === '1') throw new Error('SONOS_DEMO=1 (demo rooms, no search)');
    const known = readJsonFile(knownSpeakersFile(), Array.isArray, [])
      .filter((h) => h && h.host).slice(0, 64).map((h) => new Sonos(h.host, h.port || 1400));
    let members = known.length > 0
      ? await membersFromSeeds((await keepWantedGeneration(known, { mustAnswer: true })).slice(0, 3))
      : new Map();
    if (members.size === 0) {
      const found = await new AsyncDeviceDiscovery().discoverMultiple({ timeout: DISCOVERY_TIMEOUT_MS });
      if (!found || found.length === 0) throw new Error('No Sonos devices found on network');
      const seeds = await keepWantedGeneration(found, { mustAnswer: false });
      if (seeds.length === 0) throw new Error(`No ${SONOS_SYSTEM.toUpperCase()} Sonos devices found (only other-generation device(s) responded). Check the SONOS_SYSTEM setting.`);
      members = await membersFromSeeds(seeds);
    }

    const byName = new Map();
    const names = new Map();
    members.forEach((member, key) => {
      try {
        byName.set(key, deviceFor(member));
        names.set(key, member.ZoneName);
      } catch (err) {
        debugLog.warn('sonos', `Could not construct device for zone member ${member.ZoneName}: ${err.message}`);
      }
    });
    if (byName.size === 0) throw new Error('Zone topology returned no usable devices');

    // Whatever was cached while on demo data is demo data.
    favoritesCache = { items: null, at: 0, refreshing: false };
    invalidatePlaylistsCache();
    containerItemsCache.clear();
    lastRoomsByName = new Map();
    lastCoordinatorMap = {};
    devicesByName = byName;
    displayNameByKey = names;
    usingMock = false;
    searching = false;
    debugLog.info('sonos', `Found ${devicesByName.size} speaker(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${[...displayNameByKey.values()].join(', ')}`);
    rememberSpeakers();

    // Real-time push updates for play state, volume, and topology --
    // see the comment above attachDeviceEventListeners for the full
    // reasoning.
    attachTopologyListener();
    attachAllDevices();
    startSubscriptionWatchdog();

    // Warm the Favorites and Playlists caches in the background so the
    // first real visit to Sources doesn't eat a fresh-fetch delay --
    // fire-and-forget, doesn't block startup or affect the
    // fallback-to-mock logic below.
    const anyRoomName = displayNameByKey.values().next().value;
    // Kept as one promise so the album-art warm-up (getWarmArtUrls)
    // can start right after, from the same freshly cached lists.
    startupWarmup = Promise.allSettled([getFavorites(anyRoomName), getPlaylists(anyRoomName)]);
    if (speakersFoundCallback) speakersFoundCallback();
  } catch (err) {
    usingMock = true;
    searching = false;
    debugLog.warn('sonos', `No speakers, showing DEMO rooms: ${err.message}`);
    keepLookingForSpeakers();
  }
}

// After a power cut the speakers can take longer to come up than the
// server. Keep looking until they answer.
const DEMO_RETRY_MS = 30 * 1000;
let demoRetryTimer = null;
function keepLookingForSpeakers() {
  if (demoRetryTimer || stopping || process.env.SONOS_DEMO === '1') return;
  demoRetryTimer = setTimeout(() => {
    demoRetryTimer = null;
    if (usingMock) init();
  }, DEMO_RETRY_MS);
}

// The first speaker to subscribe also carries the three household-wide
// subscriptions, but the library only knows there IS a first one after its
// subscribe has answered: attached all at once, every speaker took them and
// each grouping change arrived once per speaker. So one goes first.
async function attachAllDevices() {
  const entries = [...devicesByName.entries()];
  const attach = ([key, device]) => attachDeviceEventListeners(displayNameByKey.get(key) || key, device);
  attach(entries[0]);
  for (let i = 0; i < 30 && !(Listener._deviceSubscriptions || []).length; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  entries.slice(1).filter(([key, device]) => devicesByName.get(key) === device).forEach(attach);
}

// ---- Re-check speakers without a restart (the panel's refresh button) ----
// Any known speaker's topology lists every member of the household, so a
// speaker added in the Sonos app shows up here without SSDP, and one
// removed from the household drops out. Known speakers whose address
// moved are healed the same way the polls do. A server that came up with
// no speakers found (running on demo data -- seen once on a laptop when
// SSDP answered nothing at boot) runs the full startup discovery again.
// One run at a time: a second tap, or another screen, shares it.
let rescanInFlight = null;
function rescanSpeakers() {
  if (!rescanInFlight) rescanInFlight = doRescanSpeakers().finally(() => { rescanInFlight = null; });
  return rescanInFlight;
}

async function doRescanSpeakers() {
  // Always logged, start and outcome -- a check that found no changes used
  // to leave no trace, so there was no telling whether it had run.
  debugLog.info('sonos', `Speaker re-check requested (${usingMock ? 'running on demo data -- trying full discovery' : `${devicesByName.size} speaker(s) known`})`);
  if (usingMock) {
    await init();
    if (usingMock) {
      debugLog.warn('sonos', 'Speaker re-check: still no Sonos speakers found on the network');
      return { ok: false, error: 'No Sonos speakers answered on the network', added: [], removed: [], total: 0 };
    }
    debugLog.info('sonos', `Speaker re-check: left demo data, found ${devicesByName.size} speaker(s)`);
    return { ok: true, added: [...displayNameByKey.values()].sort(), removed: [], total: devicesByName.size, leftDemo: true };
  }
  // Whoever answers first: unplugged speakers mustn't hold the check up.
  let groups = await Promise.any(devicesByLiveness().map((d) => withTimeout(d.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups'))).catch(() => null);
  if (!groups) {
    debugLog.info('sonos', 'Speaker re-check: nobody answers at the known addresses, searching the network');
    groups = await searchForGroups();
  }
  if (!groups) {
    debugLog.warn('sonos', 'Speaker re-check: none of the known speakers answered');
    return { ok: false, error: 'None of the known speakers answered', added: [], removed: [], total: devicesByName.size };
  }

  const before = new Set(displayNameByKey.values());
  const members = visibleMembers(groups);
  absorbTopology(groups);
  const added = [...displayNameByKey.values()].filter((n) => !before.has(n));
  const removed = [...before].filter((n) => !devicesByName.has(n.toLowerCase())); // renamed rooms
  // Sonos also drops a speaker that's merely switched off or rebooting
  // from the topology, so one miss only reports it as not responding (it
  // stays known, hidden as unreachable, and comes back by itself when it
  // answers again). Missing on a second re-check as well, it's treated
  // as removed from the system and dropped.
  const notResponding = [];
  for (const [key, device] of [...devicesByName]) {
    if (members.has(key)) {
      missingOnLastRescan.delete(key);
      continue;
    }
    const name = displayNameByKey.get(key) || key;
    if (!missingOnLastRescan.has(key)) {
      missingOnLastRescan.add(key);
      notResponding.push(name);
      continue;
    }
    missingOnLastRescan.delete(key);
    devicesByName.delete(key);
    displayNameByKey.delete(key);
    lastRoomsByName.delete(name);
    await dropDeviceSubscriptions(device, name);
    removed.push(name);
  }
  rememberSpeakers();
  if (added.length || removed.length || notResponding.length) {
    debugLog.info('sonos', `Speaker re-check done: added ${added.join(', ') || 'none'}; not responding ${notResponding.join(', ') || 'none'}; removed ${removed.join(', ') || 'none'}; ${devicesByName.size} total`);
  } else {
    debugLog.info('sonos', `Speaker re-check done: no changes, ${devicesByName.size} speaker(s)`);
  }
  return { ok: true, added: added.sort(), removed: removed.sort(), notResponding: notResponding.sort(), total: devicesByName.size };
}
// The network search, for when every speaker got a new address (another
// router). One topology answer tells where they all are now.
async function searchForGroups() {
  const found = await new AsyncDeviceDiscovery().discoverMultiple({ timeout: DISCOVERY_TIMEOUT_MS }).catch(() => null);
  const seeds = await keepWantedGeneration(found || [], { mustAnswer: true });
  return Promise.any(seeds.map((d) => withTimeout(d.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups'))).catch(() => null);
}

// Not one speaker left for a while: look for them, now and then, without
// anyone having to press the button.
const ALL_GONE_SEARCH_AFTER_MS = 2 * 60 * 1000;
const ALL_GONE_SEARCH_EVERY_MS = 5 * 60 * 1000;
let allGoneSince = 0;
let allGoneSearchedAt = 0;
function searchWhenAllGone() {
  const devices = [...devicesByName.values()];
  if (usingMock || stopping || devices.length === 0 || devices.some((d) => lastReachable.get(d) !== false)) {
    allGoneSince = 0;
    return;
  }
  const now = Date.now();
  if (!allGoneSince) allGoneSince = now;
  if (now - allGoneSince < ALL_GONE_SEARCH_AFTER_MS || now - allGoneSearchedAt < ALL_GONE_SEARCH_EVERY_MS) return;
  allGoneSearchedAt = now;
  rescanSpeakers()
    .then((result) => (result.ok ? getRooms().then(() => notifyLiveUpdate()) : null))
    .catch((err) => debugLog.warn('sonos', `Search for the speakers failed: ${err.message}`));
}
const missingOnLastRescan = new Set(); // keys absent from the topology at the previous re-check

// A speaker gone from the household, or a connection replaced because its
// address changed: stop renewing its subscriptions and cancel them (best
// effort -- it's probably unplugged). Left alone while a resubscribe for it
// is under way, which would put its timer or subscription straight back.
// The library's first entry also carries the household-wide subscriptions;
// when that one goes, the next speaker in line takes them over at once.
async function dropDeviceSubscriptions(device, name) {
  const subs = Listener._deviceSubscriptions;
  if (!Array.isArray(subs)) return;
  const i = subs.findIndex((s) => s.device === device);
  if (i < 0 || subscriptionCheckInFlight.has(device) || (i === 0 && subs.length < 2)) return;
  const sub = subs[i];
  if (sub._renewTimer) clearInterval(sub._renewTimer);
  if (i === 0) subs.splice(0, 1);
  await Promise.allSettled(Object.keys(sub.subscriptions || {}).map((sid) =>
    withTimeout(sub.cancelSubscription(sid), DEVICE_CALL_TIMEOUT_MS, `unsubscribe ${sid} (${name})`)));
  if (subs.includes(sub)) subs.splice(subs.indexOf(sub), 1);
  if (i === 0 && subs[0]) ensureSubscribed(subs[0].device, 'the next speaker', 'taking over household events');
}

// The first speaker in the library's list also brings the news about the
// whole household (grouping, favorites, playlists). While it doesn't answer,
// the first one that does takes that over; it keeps its own events and goes
// to the back of the list. Connections that were replaced (a new address) and
// are still in the list go. Runs when a whole poll is in: one speaker at a
// time, each would pass it on to the next that is about to fail as well.
function keepHouseholdEventsAlive() {
  const subs = Listener._deviceSubscriptions;
  if (usingMock || stopping || !Array.isArray(subs) || !subs[0]) return;
  const first = subs[0];
  const current = new Set(devicesByName.values());
  const alive = (s) => current.has(s.device) && lastReachable.get(s.device) === true;
  if (!subs.some(alive)) return;
  subs.filter((s) => !current.has(s.device) && !subscriptionCheckInFlight.has(s.device)).forEach((s) => {
    if (s._renewTimer) clearInterval(s._renewTimer);
    subs.splice(subs.indexOf(s), 1);
    Object.keys(s.subscriptions).forEach((sid) => {
      withTimeout(s.cancelSubscription(sid), DEVICE_CALL_TIMEOUT_MS, `unsubscribe ${sid}`).catch(() => {});
    });
  });
  if (!current.has(subs[0].device) || lastReachable.get(subs[0].device) === false) {
    const old = subs[0];
    subs.unshift(...subs.splice(subs.findIndex(alive), 1));
    subs.splice(subs.indexOf(old), 1);
    subs.push(old);
    dropHouseholdSubscriptions(old);
  }
  if (subs[0] !== first) ensureSubscribed(subs[0].device, 'the next speaker', 'taking over household events');
}
function dropHouseholdSubscriptions(sub) {
  Object.keys(sub.subscriptions).filter((sid) => GLOBAL_EVENT_ENDPOINTS.includes(sub.subscriptions[sid].endpoint)).forEach((sid) => {
    withTimeout(sub.cancelSubscription(sid), DEVICE_CALL_TIMEOUT_MS, `unsubscribe ${sid}`).catch(() => {});
    delete sub.subscriptions[sid];
  });
}

// Sources refresh button: drop every cached browse list (favorites,
// playlists, their tracks, service browses) and read favorites and
// playlists fresh, so a favorite or playlist added in the Sonos app
// shows without waiting for the caches to age out.
// Each list comes back as { total, added, removed } against what the
// panel had cached before (added/removed are null when nothing was
// cached yet, so there's nothing to compare with).
// One run at a time (a second tap or screen shares it): two overlapping
// runs would see each other's half-cleared caches and report 0 favorites.
let sourcesRefreshInFlight = null;
function refreshMusicSources() {
  if (!sourcesRefreshInFlight) sourcesRefreshInFlight = doRefreshMusicSources().finally(() => { sourcesRefreshInFlight = null; });
  return sourcesRefreshInFlight;
}

async function doRefreshMusicSources() {
  if (usingMock) return { favorites: { total: 0, added: null, removed: null }, playlists: { total: 0, added: null, removed: null } };
  const roomName = anyRoom();
  const favoritesBefore = favoritesCache.items;
  const playlistsBefore = playlistsCache.items;
  invalidateContainerCache('');
  invalidatePlaylistsCache();
  // A read already out may have started before the change being looked for.
  if (favoritesCache.refreshing) await favoritesCache.refreshing.catch(() => {});
  favoritesCache = { items: null, at: 0, refreshing: false };
  debugLog.info('sonos', 'Music sources refresh requested (Favorites and Playlists)');
  const [favorites, playlists] = await Promise.all([refreshFavoritesCache(roomName), refreshPlaylistsCache(roomName)]);
  const result = { favorites: listDiff(favoritesBefore, favorites), playlists: listDiff(playlistsBefore, playlists) };
  const say = (d) => (d.added === null ? `${d.total}` : `${d.total} (+${d.added} / -${d.removed})`);
  debugLog.info('sonos', `Music sources refresh done: Favorites ${say(result.favorites)}, Playlists ${say(result.playlists)}`);
  return result;
}

function listDiff(before, after) {
  // By id (FV:2/12, SQ:3), so renaming a playlist isn't "1 added, 1 removed".
  const key = (item) => item.id || item.uri || item.title;
  if (!Array.isArray(before)) return { total: after.length, added: null, removed: null };
  const was = new Set(before.map(key));
  const now = new Set(after.map(key));
  return {
    total: after.length,
    added: [...now].filter((k) => !was.has(k)).length,
    removed: [...was].filter((k) => !now.has(k)).length
  };
}

function findDevice(roomName) {
  return devicesByName.get((roomName || '').toLowerCase()) || null;
}

// The speaker that plays for this room: its group's coordinator. Play,
// pause, skip, play mode, sleep timer, the queue and group volume all live
// there; a grouped member refuses them.
function controlDevice(roomName) {
  return findDevice(coordinatorNameFor(roomName)) || findDevice(roomName);
}

// Speakers for household-wide questions, the ones that answered last first.
function devicesByLiveness() {
  const rank = (d) => (lastReachable.get(d) === true ? 0 : (lastReachable.get(d) === false ? 2 : 1));
  return [...devicesByName.values()].sort((a, c) => rank(a) - rank(c));
}
function anyRoom() {
  const device = anyDevice();
  const entry = [...devicesByName.entries()].find(([, d]) => d === device);
  return entry ? displayNameByKey.get(entry[0]) : undefined;
}

// The art proxy only ever fetches from these (its SSRF allow-list), so
// it follows address changes healed by healDeviceAddressIfChanged.
function getDeviceHosts() {
  return [...devicesByName.values()].map((d) => d.host);
}

// Every art URL the Sources screens will show without further browsing:
// favorites, playlists, and each playlist's tracks. The playlist track
// lists are already in containerItemsCache from the startup warm-up
// (fetchPlaylistsFresh peeks every playlist), so this costs no extra
// speaker browsing when called right after it.
let startupWarmup = Promise.resolve();
async function getWarmArtUrls() {
  if (usingMock) return [];
  await startupWarmup;
  const roomName = anyRoom();
  const urls = [];
  const favorites = await getFavorites(roomName).catch(() => []);
  favorites.forEach((f) => urls.push(f.albumArtUrl));
  const playlists = await getPlaylists(roomName).catch(() => []);
  for (const pl of playlists) {
    urls.push(pl.albumArtUrl);
    const tracks = await getContainerPage(roomName, pl.id).then((p) => p.items).catch(() => []);
    tracks.forEach((t) => urls.push(t.albumArtUrl));
  }
  return urls.filter(Boolean);
}

// Real-time updates, in addition to (not instead of) the polling below --
// see the comments above POLL_INTERVAL_MS and triggerSonosFastPoll in
// index.js for how the two fit together. Short version: the
// `sonos` npm package already maintains its own UPnP event subscriptions
// per device once you attach a listener (it auto-subscribes on first
// .on() call, and auto-renews every 25 min internally) -- attaching to
// PlayState/Volume gets push notifications the instant a speaker's own
// state changes, no polling interval to tune at all for those two. This
// updates the cache directly from the event payload (no extra network
// call needed, unlike a poll) and pushes it out immediately.
//
// Known gaps, from reading the library's own source: a renewal failure
// can stop that device's renewals permanently, and a speaker reboot
// silently drops its subscriptions. ensureSubscribed (below) is the
// self-heal for both; polling stays in place as a safety net too (see
// POLL_INTERVAL_MS in index.js) and reads live values (readDeviceLive),
// so a dead subscription can't freeze the room list in the meantime.
// ---- Event-fed transport state ----
//
// A speaker's AVTransport NOTIFY carries nearly everything a now-playing
// lookup used to ask for with separate SOAP calls: play mode, crossfade,
// the transport URI + its metadata (favorite matching, queue check),
// the sleep-timer generation and the NEXT track (Up Next). Captured live
// on a Connect:Amp: the first NOTIFY after subscribing has every
// variable; later ones only what changed -- hence the merge. This keeps
// the latest value of each per device so getNowPlaying can skip 4-6
// round trips per lookup.
//
// Trusted only while it can be: (a) the full first NOTIFY has arrived,
// (b) nothing has contradicted it since (getNowPlaying cross-checks the
// track URI on every lookup; the 15 s live poll cross-checks the play
// state -- either marks it stale until the next event), and (c) the
// device drives its own transport (a grouped member mirrors
// x-rincon:<coordinator> and has no play mode of its own). Otherwise
// getNowPlaying falls back to asking the speaker, exactly as before.
const AV_EVENT_FIELDS = ['TransportState', 'CurrentPlayMode', 'CurrentCrossfadeMode', 'CurrentTrack', 'NumberOfTracks',
  'CurrentTrackURI', 'AVTransportURI', 'AVTransportURIMetaData', 'r:NextTrackURI', 'r:SleepTimerGeneration'];
const avStateByDevice = new WeakMap(); // device -> { fields, next, stale, seq, verifiedAt }
const EVENT_STATE_VERIFY_MS = 90 * 1000;

function mergeAvTransportEvent(device, data) {
  if (!data || typeof data !== 'object') return;
  const st = avStateByDevice.get(device) || { fields: {}, next: undefined, stale: false, seq: 0 };
  for (const key of AV_EVENT_FIELDS) {
    if (typeof data[key] === 'string') st.fields[key] = data[key];
  }
  // Present-but-empty means "no next track" (radio, end of queue); the
  // library only adds the parsed form when there is metadata.
  if (typeof data['r:NextTrackMetaData'] === 'string') st.next = data['r:NextTrackMetaDataParsed'] || null;
  // When the play state was last announced -- not lastEventAt, which queue
  // events bump nonstop during a playlist start (see readDeviceLive).
  if (typeof data.TransportState === 'string') st.transportStateAt = Date.now();
  if (!st.staleUntil || typeof data[st.staleUntil] === 'string') {
    st.stale = false;
    st.staleUntil = null;
  }
  st.seq++;
  avStateByDevice.set(device, st);
}

// (d) The library still holds a live AVTransport subscription for the
// device. Without one no further events will come, so whatever was last
// heard (play mode, crossfade, sleep timer...) can't be trusted to stay
// current -- a shuffle toggled from the phone app would go unseen.
function hasLiveAvSubscription(device) {
  if (device._isSubscribed === false) return false;
  const subs = Listener._deviceSubscriptions;
  if (!Array.isArray(subs)) return true; // library internals changed; don't block on it
  const sub = subs.find((s) => s.device === device);
  if (!sub || !sub.subscriptions) return false;
  return Object.values(sub.subscriptions).some((s) => s && s.endpoint === '/MediaRenderer/AVTransport/Event');
}

function eventTransportState(device) {
  const st = device && avStateByDevice.get(device);
  if (!st || st.stale) return null;
  const f = st.fields;
  if (f.TransportState === undefined || f.CurrentPlayMode === undefined || f.AVTransportURI === undefined) return null;
  if (f.AVTransportURI.startsWith('x-rincon:')) return null;
  if (!hasLiveAvSubscription(device)) return null;
  return st;
}

// The next lookup that would use the event state asks the full old way
// first and compares (the spot check in getNowPlaying).
function requireEventStateRecheck(device) {
  const st = avStateByDevice.get(device);
  if (st) st.verifiedAt = 0;
}

// untilField: only an event carrying this variable clears it -- for a
// stale play state, an unrelated event (queue length, next track) in the
// meantime says nothing about TransportState.
function markEventTransportStale(device, name, why, untilField) {
  const st = avStateByDevice.get(device);
  if (!st) return;
  if (st.stale) {
    // Already aside: an unrelated event would clear it while the play
    // state is still the old one, so take on the stricter condition.
    if (untilField && !st.staleUntil) st.staleUntil = untilField;
    return;
  }
  st.stale = true;
  st.staleUntil = untilField || null;
  debugLog.info('sonos', `Event transport state for ${name} set aside until the next event (${why})`);
}

// Remaining sleep time, per device: asked when the timer changes (each
// set or cancel bumps SleepTimerGeneration) and counted down locally in
// between -- but re-asked at least once a minute while a timer exists,
// since whether Sonos keeps counting while paused isn't confirmed.
// Generation "0" = no timer has been set since the speaker started.
// Some rooms answer GetRemainingSleepTimerDuration with UPnP error 800
// every time (seen on "Albert's Office"); it means no sleep timer can be
// read there, not that the room is down. Logged once per room, not on
// every poll.
const sleepTimer800Logged = new Set();
function warnSleepTimerFailed(roomName, err) {
  const msg = String(err && err.message || err);
  if (/<errorCode>800<\/errorCode>/.test(msg)) {
    if (sleepTimer800Logged.has(roomName)) return;
    sleepTimer800Logged.add(roomName);
    debugLog.warn('sonos', `${roomName} won't report its sleep timer (UPnP error 800); showing none there. Logged once.`);
    return;
  }
  debugLog.warn('sonos', `GetRemainingSleepTimerDuration() failed for ${roomName}: ${msg}`);
}

const SLEEP_TIMER_RECHECK_MS = 60 * 1000;
const sleepTimerByDevice = new WeakMap(); // device -> { gen, remaining, at }
async function sleepTimerFromEvents(device, ev, roomName) {
  const gen = ev.fields['r:SleepTimerGeneration'];
  const cached = sleepTimerByDevice.get(device);
  if (gen !== undefined && cached && cached.gen === gen && (cached.remaining === 0 || Date.now() - cached.at < SLEEP_TIMER_RECHECK_MS)) {
    return Math.max(0, Math.round(cached.remaining - (Date.now() - cached.at) / 1000));
  }
  if (gen === '0') {
    sleepTimerByDevice.set(device, { gen, remaining: 0, at: Date.now() });
    return 0;
  }
  try {
    const r = await device.avTransportService().GetRemainingSleepTimerDuration();
    const remaining = parseHmsToSeconds(r.RemainingSleepTimerDuration);
    if (gen !== undefined) sleepTimerByDevice.set(device, { gen, remaining, at: Date.now() });
    return remaining;
  } catch (err) {
    warnSleepTimerFailed(roomName, err);
    return 0;
  }
}

// 'transitioning' counts as playing: it is what a speaker reports while it
// loads the next song or buffers a station. Counted as paused, the playing
// dot and the Play button blinked at every track change.
function isPlayingState(state) {
  return state === 'playing' || state === 'transitioning';
}

// When each room-list value was last announced by the speaker itself, so a
// poll that was already out can tell which of its answers are older. Per
// value: a queue event says nothing about the volume.
const valueEventAt = new WeakMap(); // device -> { playing, volume, muted } in ms
function noteValueEvent(device, field) {
  const at = valueEventAt.get(device) || {};
  at[field] = Date.now();
  valueEventAt.set(device, at);
}

function attachDeviceEventListeners(name, device) {
  // A connection that has been replaced (new address) or dropped has no say.
  const current = () => findDevice(name) === device;
  device.on('PlayState', (state) => {
    if (!current()) return;
    noteValueEvent(device, 'playing');
    try {
      const playing = isPlayingState(state);
      const was = lastRoomsByName.get(name);
      if (was && was.playing === playing) return;
      invalidateNowPlaying(name);
      const existing = lastRoomsByName.get(name) || { name, volume: 0, playing: false, muted: false, reachable: true, coordinator: name };
      lastRoomsByName.set(name, { ...existing, playing });
      notifyLiveUpdate();
    } catch (err) {
      debugLog.warn('sonos', `Error handling PlayState event for ${name}: ${err.message}`);
    }
  });

  device.on('Volume', (volume) => {
    if (!current()) return;
    noteValueEvent(device, 'volume');
    try {
      const existing = lastRoomsByName.get(name) || { name, volume: 0, playing: false, muted: false, reachable: true, coordinator: name };
      lastRoomsByName.set(name, { ...existing, volume });
      notifyLiveUpdate();
    } catch (err) {
      debugLog.warn('sonos', `Error handling Volume event for ${name}: ${err.message}`);
    }
  });

  device.on('Muted', (muted) => {
    if (!current()) return;
    noteValueEvent(device, 'muted');
    try {
      const existing = lastRoomsByName.get(name) || { name, volume: 0, playing: false, muted: false, reachable: true, coordinator: name };
      lastRoomsByName.set(name, { ...existing, muted });
      notifyLiveUpdate();
    } catch (err) {
      debugLog.warn('sonos', `Error handling Muted event for ${name}: ${err.message}`);
    }
  });

  // Raw AVTransport covers more than just play/pause (which PlayState
  // above already handles) -- it also fires on track changes and on
  // shuffle/repeat (CurrentPlayMode) changes. Rather than trying to
  // reconstruct the full now-playing picture from this raw payload
  // (title/artist/art/source-line detection is already fairly involved
  // logic that getNowPlaying() owns), this just signals "something
  // changed for this room" and lets the client re-run its own existing
  // refreshNowPlaying() if that room happens to be the focused one --
  // cheap, safe, and avoids duplicating that logic a second time here.
  // The payload's transport fields ARE kept, though (see
  // mergeAvTransportEvent): getNowPlaying reads play mode, crossfade,
  // the transport URI and Up Next from them instead of asking again.
  device.on('AVTransport', (data) => {
    try {
      mergeAvTransportEvent(device, data);
      invalidateNowPlaying(name);
      if (nowPlayingChangedCallback) nowPlayingChangedCallback(name);
    } catch (err) {
      debugLog.warn('sonos', `Error handling AVTransport event for ${name}: ${err.message}`);
    }
  });

  // Group volume (the synced slider across a bonded group) is a
  // separate concept from each speaker's own individual volume above.
  // The library hands this event over unparsed, but the body is just
  // plain properties (GroupVolume/GroupMute/GroupVolumeChangeable -- see
  // parseGroupRenderingBody), so the new level is read straight out of
  // it and pushed to screens with the signal. That saves every screen a
  // GET /group-volume round trip per change, which during a group drag
  // was one per tick per screen. Only the group's coordinator speaks
  // for the group (members carry their own copy), so member events are
  // cached but not pushed.
  device.on('GroupRenderingControl', (body) => {
    try {
      const parsed = parseGroupRenderingBody(body);
      const previous = groupVolumeByRoom.get(name);
      const volume = parsed.volume !== null ? parsed.volume : (previous ? previous.volume : null);
      const muted = parsed.muted !== null ? parsed.muted : (previous ? previous.muted : false);
      groupVolumeChangeSeq++;
      if (volume !== null) groupVolumeByRoom.set(name, { volume, muted, at: Date.now(), fromEvent: true });
      if (coordinatorNameFor(name) !== name) return;
      if (groupVolumeChangedCallback) groupVolumeChangedCallback(name, volume !== null ? { volume, muted } : null);
    } catch (err) {
      debugLog.warn('sonos', `Error handling GroupRenderingControl event for ${name}: ${err.message}`);
    }
  });

  // Queue service events fire when THIS device's queue changes (adds,
  // removes, reorders -- from the panel, anyone else's phone, or the
  // speaker itself physically reordering Q:0 when shuffle toggles,
  // which S2 firmware does). Only meaningful when the device is a
  // coordinator, but attaching everywhere is harmless and grouping can
  // change at any time. NOTE the event name: the library's parser
  // emits 'QueueChanged' at device level ('Queue' is only its
  // global-routing name) -- v0.7.0-0.7.4 listened on 'Queue' and never
  // heard a single event.
  device.on('QueueChanged', () => {
    try {
      invalidateQueue(name);
      // A grouped member's own queue isn't what the group plays.
      if (queueChangedCallback && coordinatorNameFor(name) === name) queueChangedCallback(name);
    } catch (err) {
      debugLog.warn('sonos', `Error handling Queue event for ${name}: ${err.message}`);
    }
  });

  // Liveness bookkeeping for the subscription watchdog (see
  // ensureSubscribed). RenderingControl/AVTransport fire on every
  // NOTIFY, not just on the value changes the handlers above react to.
  ['AVTransport', 'RenderingControl', 'GroupRenderingControl', 'QueueChanged'].forEach((evt) => {
    device.on(evt, () => lastEventAt.set(device, Date.now()));
  });

  attachContentDirectoryListener();
}

// Last group volume seen per room (only meaningful for coordinators):
// { volume, muted, at, fromEvent }. Fed by GroupRenderingControl events
// and by real GetGroupVolume reads; dropped whenever the panel changes
// a volume or the topology moves (see invalidateGroupVolume).
const groupVolumeByRoom = new Map();
// How long a cached group volume answers GET /group-volume. Event-fed
// entries could arguably be trusted indefinitely (Sonos sends a NOTIFY
// on every group-volume change, including ones caused by a member's own
// volume moving), but a silently dead subscription would then freeze
// the slider -- so even those age out, just more slowly.
const GROUP_VOLUME_POLL_TTL_MS = 2000;
const GROUP_VOLUME_EVENT_TTL_MS = 30000;

// The GroupRenderingControl NOTIFY body as the library hands it over:
// xml2js (explicitArray: false) output of the <e:property> elements --
// an array of one-key objects when there are several properties, a
// single object when there's one. Values are strings. Anything missing
// or unparseable comes back null rather than throwing, so a firmware
// that drops a field just means "no new value" instead of a bogus 0.
function parseGroupRenderingBody(body) {
  const out = { volume: null, muted: null };
  const props = Array.isArray(body) ? body : [body];
  props.forEach((prop) => {
    if (!prop || typeof prop !== 'object') return;
    if (prop.GroupVolume !== undefined) {
      const v = parseInt(prop.GroupVolume, 10);
      if (Number.isFinite(v) && v >= 0 && v <= 100) out.volume = v;
    }
    if (prop.GroupMute !== undefined) {
      const m = String(prop.GroupMute).trim();
      if (m === '1' || m === '0') out.muted = m === '1';
    }
  });
  return out;
}

// Bumped on every group-volume event and invalidation, so a read that
// was already out when one happened knows not to cache its older answer.
let groupVolumeChangeSeq = 0;

function invalidateGroupVolume(roomName) {
  groupVolumeChangeSeq++;
  if (!roomName) {
    groupVolumeByRoom.clear();
    return;
  }
  groupVolumeByRoom.delete(roomName);
  groupVolumeByRoom.delete(coordinatorNameFor(roomName));
}

function cachedGroupVolume(roomName) {
  const entry = groupVolumeByRoom.get(roomName);
  if (!entry) return null;
  const ttl = entry.fromEvent ? GROUP_VOLUME_EVENT_TTL_MS : GROUP_VOLUME_POLL_TTL_MS;
  return Date.now() - entry.at < ttl ? entry : null;
}

// ---- Subscription watchdog ----
//
// The library's own renewal (adv-listener.js) has three holes, all
// confirmed in its source: (1) a renewal that fails with anything but
// EHOSTUNREACH clears the renewal interval for that device FOREVER;
// (2) a speaker reboot forgets our SIDs, and nothing notices until the
// next 25-min renewal gets a 412 and resubscribes; (3) a device that
// was unreachable when we first attached keeps _isSubscribed=true with
// no subscription behind it, so it's never retried at all. Each means
// a room whose live updates silently stop.
//
// A "no events for N minutes" timer can't tell those apart from a
// speaker that's just idle (Sonos sends nothing when nothing changes),
// so instead this re-runs the library's own renewal, on our schedule,
// whenever there's a reason to doubt the subscription:
//   - every SUBSCRIPTION_CHECK_MS for every reachable device (covers
//     the stopped-timer and reboot cases within that window -- the
//     same half-of-timeout cadence node-sonos-discovery uses),
//   - the moment a poll sees an unreachable device come back (a
//     reboot or power cycle, which is exactly when SIDs are lost),
//   - when a poll's live read disagrees with the library's event cache
//     and no event has arrived for a while (that cache is only written
//     by events, so a mismatch means they've stopped).
// renewSubscription() already falls back to a fresh SUBSCRIBE when the
// speaker rejects the old SID, so a renew covers the reboot case; what
// this adds is re-adding endpoints the library gave up on and
// restarting its renewal interval. That touches private members
// (_deviceSubscriptions, _isSubscribed, _startTimer) but calls only
// methods the library itself uses -- no monkey-patching. If a future
// version renames them this degrades to a logged warning, and the 15 s
// poll (which reads live values, see readDeviceLive) still keeps the
// room list correct.
const SUBSCRIPTION_CHECK_MS = 10 * 60 * 1000;
const SUBSCRIPTION_RETRY_COOLDOWN_MS = 30000;
// A live read disagreeing with the event cache only counts as evidence
// of a dead subscription once events have been quiet this long -- the
// event for the very change just read may still be in flight.
const EVENT_QUIET_FOR_MISMATCH_MS = 5000;
const DEVICE_EVENT_ENDPOINTS = [
  '/MediaRenderer/AVTransport/Event',
  '/MediaRenderer/RenderingControl/Event',
  '/MediaRenderer/GroupRenderingControl/Event',
  '/MediaRenderer/Queue/Event'
];
// The library puts the household-wide subscriptions on whichever device
// subscribed first (the first entry of _deviceSubscriptions).
const GLOBAL_EVENT_ENDPOINTS = [
  '/AlarmClock/Event',
  '/ZoneGroupTopology/Event',
  '/MediaServer/ContentDirectory/Event'
];
const lastEventAt = new WeakMap(); // device -> ms timestamp of last NOTIFY
const subscriptionCheckAt = new WeakMap(); // device -> last ensureSubscribed start
const subscriptionCheckInFlight = new WeakSet();
const checkAgain = new WeakMap(); // device -> why, asked for while a check was under way
const pendingSubscribeTo = new WeakMap(); // device -> in-flight Listener.subscribeTo

// Orphaned subscriptions. Speakers keep notifying a subscription until it
// expires (30 min) unless the subscriber answers an error; the library
// means to answer 404 for SIDs it doesn't know, but sets
// `resp.statuscode` (lowercase -- not the real property), so it answers
// 200 and the speaker carries on. Found the hard way: 22 left behind by
// exited test processes measurably delayed Albert's Office's events to
// every controller, the live panel included. This answers 412 for an
// unknown SID -- but only once the same SID has been unknown for a
// while, because a brand-new subscription's first NOTIFY can arrive a
// moment before the library has recorded its SID, and rejecting that
// would cancel a healthy subscription. For the same reason nothing is
// rejected while any device's subscribe is still under way: the library
// records a device's SIDs only after ALL its SUBSCRIBEs have answered.
const UNKNOWN_SID_GRACE_MS = 60 * 1000;
// Longer than a subscription's 30-min life, so an orphan that notifies
// only rarely (idle Queue/Alarm events) still gets its second strike.
const UNKNOWN_SID_FORGET_MS = 35 * 60 * 1000;
const UNKNOWN_SID_MAX = 2000;
const unknownSidFirstSeen = new Map(); // sid -> ms
let subscribeCallsInFlight = 0; // ensureSubscribed's own Listener.subscribeTo calls
function anySubscribeUnderWay(subs) {
  if (subscribeCallsInFlight > 0) return true;
  // The library's own first subscribe per device (started by device.on):
  // flagged subscribed but not yet in its list.
  for (const device of devicesByName.values()) {
    if (device._isSubscribed && !subs.some((s) => s.device === device)) return true;
  }
  return false;
}
if (Listener && typeof Listener._handleMessage === 'function') {
  const libraryHandleMessage = Listener._handleMessage.bind(Listener);
  Listener._handleMessage = function (req, resp, body) {
    const sid = req.headers && req.headers.sid;
    const isNotify = String(req.method).toUpperCase() === 'NOTIFY' && String(req.url).toLowerCase() === '/notify';
    const subs = Array.isArray(this._deviceSubscriptions) ? this._deviceSubscriptions : [];
    if (isNotify && sid && !subs.some((s) => s.hasSubscription(sid))) {
      const now = Date.now();
      for (const [k, t] of unknownSidFirstSeen) if (now - t > UNKNOWN_SID_FORGET_MS) unknownSidFirstSeen.delete(k);
      const first = unknownSidFirstSeen.get(sid);
      if (first === undefined) {
        if (unknownSidFirstSeen.size >= UNKNOWN_SID_MAX) unknownSidFirstSeen.delete(unknownSidFirstSeen.keys().next().value);
        unknownSidFirstSeen.set(sid, now);
      } else if (now - first > UNKNOWN_SID_GRACE_MS && !anySubscribeUnderWay(subs)) {
        unknownSidFirstSeen.delete(sid);
        resp.statusCode = 412; // Precondition Failed: the UPnP way to say "no such subscription"
        resp.end();
        return;
      }
    }
    return libraryHandleMessage(req, resp, body);
  };
}

// Called on SIGTERM/SIGINT (index.js): unsubscribe from every speaker so a
// restart -- every container update -- doesn't leave a full set of
// orphaned subscriptions behind for the next 30 minutes.
//
// Every SID is cancelled on its own, all in parallel, and all of them are
// waited for (up to the cap): the library's stopListener() gives up at
// the first speaker that refuses (a rebooted one answers 412 at once),
// and exiting then would cut the remaining UNSUBSCRIBEs off mid-flight.
let stopping = false; // no new subscription work once shutdown has begun
const SHUTDOWN_UNSUBSCRIBE_MS = 4000;
async function shutdown() {
  stopping = true;
  if (demoRetryTimer) clearTimeout(demoRetryTimer);
  if (usingMock || !Listener || typeof Listener.isListening !== 'function' || !Listener.isListening()) return;
  const subs = Array.isArray(Listener._deviceSubscriptions) ? Listener._deviceSubscriptions : [];
  const cancels = [];
  for (const sub of subs) {
    for (const sid of Object.keys(sub.subscriptions || {})) {
      cancels.push(withTimeout(sub.cancelSubscription(sid), SHUTDOWN_UNSUBSCRIBE_MS, `unsubscribe ${sid}`));
    }
  }
  const results = await Promise.allSettled(cancels);
  const failed = results.filter((r) => r.status === 'rejected').length;
  try { if (Listener._eventServer) Listener._eventServer.close(); } catch (err) { /* already closed */ }
  Listener._listening = false;
  debugLog.info('sonos', `Unsubscribed from speaker events (${results.length - failed} of ${results.length}; the rest were already gone or unreachable)`);
}
const RENEW_SETTLE_MS = 15000;

// More than one SID for the same endpoint (left over from an earlier race,
// or from the library re-adding in parallel) means every NOTIFY is
// handled twice. Keep the one renewed furthest into the future and
// unsubscribe the rest.
async function dropDuplicateSubscriptions(sub, name) {
  const byEndpoint = new Map();
  for (const [sid, s] of Object.entries(sub.subscriptions || {})) {
    if (!byEndpoint.has(s.endpoint)) byEndpoint.set(s.endpoint, []);
    byEndpoint.get(s.endpoint).push([sid, s]);
  }
  for (const [endpoint, list] of byEndpoint) {
    if (list.length < 2) continue;
    list.sort((a, b) => new Date(b[1].renew_at) - new Date(a[1].renew_at));
    for (const [sid] of list.slice(1)) {
      await withTimeout(sub.cancelSubscription(sid), DEVICE_CALL_TIMEOUT_MS, `unsubscribe ${endpoint} (${name})`)
        .catch(() => { delete sub.subscriptions[sid]; }); // gone on the speaker side anyway
    }
    debugLog.info('sonos', `Dropped ${list.length - 1} duplicate event subscription(s) for ${endpoint} on ${name}`);
  }
}

async function ensureSubscribed(device, name, reason) {
  if (usingMock || stopping || !device) return;
  const always = reason === 'came back online' || reason === 'taking over household events';
  if (subscriptionCheckInFlight.has(device)) {
    if (always) checkAgain.set(device, reason); // the one under way may have begun too early
    return;
  }
  const last = subscriptionCheckAt.get(device) || 0;
  if (reason !== 'periodic' && !always && Date.now() - last < SUBSCRIPTION_RETRY_COOLDOWN_MS) return;
  subscriptionCheckInFlight.add(device);
  subscriptionCheckAt.set(device, Date.now());
  try {
    const subs = Listener._deviceSubscriptions;
    if (!Array.isArray(subs)) throw new Error('library internals changed (no _deviceSubscriptions)');
    const sub = subs.find((s) => s.device === device);
    if (!sub) {
      // Hole (3): the first subscribeTo failed part-way, so the library
      // never kept the subscription but still thinks it's subscribed.
      // Clearing the flag lets subscribeTo run for real.
      // A subscribeTo that outlived its timeout last time may still land;
      // starting another on top would subscribe the device twice.
      if (pendingSubscribeTo.has(device)) return;
      debugLog.info('sonos', `Subscribing ${name} to events (${reason}; no live subscription found)`);
      device._isSubscribed = false;
      // Whatever was heard before is from a subscription that's gone. It's
      // kept (the fresh subscription's first NOTIFY is often dropped by the
      // library as "unknown SID", so a wipe could leave lookups on the slow
      // path for hours on a steady stream) but must pass a full spot check
      // before it's used again.
      requireEventStateRecheck(device);
      subscribeCallsInFlight++;
      const p = Listener.subscribeTo(device).finally(() => { pendingSubscribeTo.delete(device); subscribeCallsInFlight--; });
      pendingSubscribeTo.set(device, p);
      await withTimeout(p, DEVICE_CALL_TIMEOUT_MS * 2, `subscribeTo(${name})`);
      return;
    }
    // Renew whatever the library still has (a rejected SID becomes a
    // fresh SUBSCRIBE inside the library, in the background of that
    // renew's promise). Every renewal must have SETTLED before we look
    // for missing endpoints -- reading the list while a library re-add is
    // still in flight would add that endpoint a second time (two SIDs,
    // every event handled twice). If they don't all settle in time, leave
    // the reconcile to the next check rather than guess.
    if (sub !== subs[0]) dropHouseholdSubscriptions(sub); // from when it was first (see keepHouseholdEventsAlive)
    const renewals = Object.keys(sub.subscriptions).map((sid) => sub.renewSubscription(sid));
    const settled = await Promise.race([
      Promise.allSettled(renewals),
      new Promise((resolve) => setTimeout(() => resolve(null), RENEW_SETTLE_MS))
    ]);
    if (!settled) {
      debugLog.warn('sonos', `Event renewal for ${name} still running after ${RENEW_SETTLE_MS} ms; will reconcile on the next check`);
      return;
    }
    const failed = settled.filter((r) => r.status === 'rejected').length;
    if (failed > 0) debugLog.warn('sonos', `Event renewal for ${name}: ${failed} of ${settled.length} failed, re-adding what's missing`);
    await dropDuplicateSubscriptions(sub, name);
    const expected = sub === subs[0] ? GLOBAL_EVENT_ENDPOINTS.concat(DEVICE_EVENT_ENDPOINTS) : DEVICE_EVENT_ENDPOINTS;
    const have = new Set(Object.keys(sub.subscriptions).map((sid) => sub.subscriptions[sid].endpoint));
    const missing = expected.filter((ep) => !have.has(ep));
    // Same reasoning when the transport subscription itself is re-added.
    if (missing.includes('/MediaRenderer/AVTransport/Event')) requireEventStateRecheck(device);
    for (const ep of missing) {
      await withTimeout(sub.addSubscription(ep), DEVICE_CALL_TIMEOUT_MS, `subscribe ${ep} (${name})`);
    }
    // Hole (1): restart the library's 25-min renewal interval, which a
    // single odd failure may have cleared for good.
    if (typeof sub._startTimer === 'function') sub._startTimer();
    if (reason !== 'periodic' || missing.length > 0) {
      const quiet = lastEventAt.has(device) ? `${Math.round((Date.now() - lastEventAt.get(device)) / 1000)}s ago` : 'never';
      debugLog.info('sonos', `Event subscription for ${name} refreshed (${reason}; re-added ${missing.length} endpoint(s); last event ${quiet})`);
    }
  } catch (err) {
    debugLog.warn('sonos', `Event subscription check for ${name} failed (${reason}): ${err.message}`);
  } finally {
    subscriptionCheckInFlight.delete(device);
    const again = checkAgain.get(device);
    checkAgain.delete(device);
    if (again) ensureSubscribed(device, name, again);
  }
}

let subscriptionWatchdogStarted = false;
function startSubscriptionWatchdog() {
  if (subscriptionWatchdogStarted) return;
  subscriptionWatchdogStarted = true;
  setInterval(async () => {
    // One device at a time: ~4 tiny SUBSCRIBE requests each, nothing
    // here is urgent, and it keeps the burst off the speakers.
    for (const [key, device] of devicesByName.entries()) {
      const name = displayNameByKey.get(key) || key;
      const room = lastRoomsByName.get(name);
      if (room && room.reachable === false) continue; // the recovery path in readDeviceLive handles it
      await ensureSubscribed(device, name, 'periodic');
    }
  }, SUBSCRIPTION_CHECK_MS);
}

// Attached once, globally -- not per-device. The library subscribes to
// the household-wide ZoneGroupTopology service automatically the first
// time ANY device gets a .on() call (see attachDeviceEventListeners),
// so this doesn't need its own separate subscription step, just a
// listener for the event it produces.
let topologyListenerAttached = false;
function attachTopologyListener() {
  if (topologyListenerAttached) return;
  topologyListenerAttached = true;
  Listener.on('ZonesChanged', (zones) => {
    // The library emits 'ZonesChanged' for every ZoneGroupTopology
    // notification, not just ones that actually carry zone data (some
    // are about other topology-related things entirely) -- guard
    // against that rather than assuming zones is always a populated
    // array.
    if (!Array.isArray(zones) || zones.length === 0) return;
    try {
      const map = {};
      zones.forEach((zone) => {
        // zone.Name has a "+N" suffix for multi-member groups (e.g.
        // "Living Room + 2") -- not usable as the coordinator's actual
        // room name, which is what the rest of this app compares
        // against. Resolve the real name via matching the coordinator's
        // host/port against the member list instead.
        const coordinatorMember = zone.Members.find(
          (m) => m.host === zone.Coordinator.host && String(m.port) === String(zone.Coordinator.port)
        );
        const coordinatorName = coordinatorMember ? coordinatorMember.name : null;
        if (!coordinatorName) return;
        zone.Members.forEach((member) => {
          map[member.name] = coordinatorName;
        });
      });
      if (Object.keys(map).length === 0) return;

      topologySeq++;
      lastCoordinatorMap = map;
      // Membership changes move the group volume (it's derived from the
      // members' levels) and can change who the coordinator is.
      invalidateGroupVolume(null);
      lastRoomsByName.forEach((room, name) => {
        if (map[name]) lastRoomsByName.set(name, { ...room, coordinator: map[name] });
      });
      notifyLiveUpdate();
    } catch (err) {
      debugLog.warn('sonos', `Error handling ZonesChanged event: ${err.message}`);
    }
  });
}

async function guarded(actionLabel, fn) {
  try {
    return await fn();
  } catch (err) {
    const message = (err && err.message) || String(err);
    debugLog.error('sonos', `${actionLabel} failed: ${message}`);
    throw new Error(`${actionLabel} failed: ${message}`);
  }
}

// A genuinely unplugged/unreachable device doesn't reject a connection
// attempt quickly -- it just never responds, and without an explicit
// timeout the underlying TCP/HTTP call can hang for a very long time
// (OS-level default timeouts are commonly 60+ seconds, sometimes much
// longer) before ever throwing. Since the poll loop wraps every
// device's checks in Promise.all(), which only resolves once EVERY
// promise settles, one hung device was blocking the ENTIRE poll from
// ever completing -- explaining why the room list stopped updating
// (even a full page reload hangs on the same request) and why
// ungrouping a disconnected room got stuck (leaveGroup() on that same
// dead device hung forever, so the catch that was supposed to handle
// it never got a chance to run at all). This wraps any device call in
// a race against a short timeout so a dead device fails fast and
// predictably instead.
function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
// Which Sonos generation this container controls: 's2' (default) or
// 's1'. Affects discovery filtering, the local-library codec limits
// (see localScanner.js), and Up Next (S1's queue-reorder-under-shuffle
// behavior is unverified, so the line is suppressed there).
const SONOS_SYSTEM = String(process.env.SONOS_SYSTEM || 's2').toLowerCase() === 's1' ? 's1' : 's2';

const DEVICE_CALL_TIMEOUT_MS = 3000;

// Everything the client actually sees goes through here. Two jobs:
//
//   1. Drop rooms that aren't currently reachable. A disconnected
//      speaker shouldn't sit in the room list at all -- it can't be
//      controlled, and leaving it there was letting it get "stuck" in
//      groups with no way to clear it.
//
//   2. Detach survivors from a ghost coordinator. Sonos's own topology
//      keeps listing an unplugged speaker as a group member for a
//      while after it drops off, so a live room could still report
//      itself as grouped with a coordinator that no longer exists.
//      That's what caused a live room to snap back into a group right
//      after being ungrouped -- the next poll re-read the stale
//      topology and undid it. Any room whose coordinator isn't in the
//      surviving set becomes its own coordinator instead.
//
// NOTE: this filters only the OUTPUT. lastRoomsByName deliberately
// keeps its full set including unreachable rooms, since that's what
// lets a reconnecting room be noticed and come back automatically.
// A deliberate ungroup should stick, even if some other source
// briefly insists otherwise. Sonos's own topology keeps re-reporting a
// group for a while after a member leaves (especially when the group
// also contains a ghost/unplugged member), and there are three
// independent things that read that topology and write it back as
// truth -- the regular poll, the targeted poll, and the live
// ZonesChanged event. Rather than trying to guard each one separately,
// this records the intent for a few seconds and enforces it at the
// single point where rooms are handed to the client. Cleared early if
// the room is deliberately grouped again, so re-grouping is never
// blocked by it.
const UNGROUP_INTENT_MS = 10000;
const recentlyUngrouped = new Map(); // roomName -> expiry timestamp

function noteUngroupIntent(roomName) {
  recentlyUngrouped.set(roomName, Date.now() + UNGROUP_INTENT_MS);
}
function clearUngroupIntent(roomName) {
  recentlyUngrouped.delete(roomName);
}
function hasActiveUngroupIntent(roomName) {
  const expiry = recentlyUngrouped.get(roomName);
  if (!expiry) return false;
  if (Date.now() > expiry) {
    recentlyUngrouped.delete(roomName);
    return false;
  }
  return true;
}

function sanitizeRoomsForClient(rooms) {
  const live = rooms.filter((r) => r.reachable !== false);
  const byName = new Map(live.map((r) => [r.name, r]));
  return live.map((r) => {
    if (hasActiveUngroupIntent(r.name)) return { ...r, coordinator: r.name };
    const lead = byName.get(r.coordinator);
    if (!lead) return { ...r, coordinator: r.name };
    // A grouped speaker keeps reporting "playing" while its group is paused;
    // only the one leading the group knows.
    return lead === r || lead.playing === r.playing ? r : { ...r, playing: lead.playing };
  });
}

// One poll of one device, always over the network. Deliberately NOT
// device.getVolume()/getCurrentState()/getMuted(): from the 'sonos'
// library's source, all three short-circuit to the last EVENT value
// once a device is subscribed --
//   if (this._isSubscribed && this._volume) return this._volume
// -- so a poll built on them can't notice an offline device (it just
// re-reads the frozen cache), can't rescue a room whose subscription
// has silently died (the very case the safety-net poll exists for),
// and skips the cache for volume 0 / unmuted anyway (falsy). The raw
// service actions are real round trips every time. The GetVolume
// doubles as the reachability probe; mute and transport state are only
// asked of a device that answered it, so a dead speaker costs one
// timeout per poll instead of four.
//
// Also the watchdog's eyes (see ensureSubscribed): a device coming
// back from unreachable, or live values contradicting the library's
// event cache while events have been quiet, both trigger a resubscribe.
const lastReachable = new WeakMap(); // device -> reachable at the previous poll
// One slow answer isn't "unplugged": a speaker loading a new station
// (Pandora after a Plex track, hardware-observed) can take >3 s to answer
// anything -- three probes in a row timed out -- and the confirming polls
// land right in that window. The room then vanished from the list
// (unreachable rooms are filtered out) while still playing. So the rule is
// time, not a count (overlapping polls burn through any count in seconds):
// a room goes unreachable only when it has neither answered a probe nor
// sent an event for UNREACHABLE_AFTER_SILENT_MS. A speaker that has never
// answered at all (dead at startup) is unreachable straight away. Keyed by
// room name so a speaker that moved IP (new device object) keeps its
// history.
const UNREACHABLE_AFTER_SILENT_MS = 45 * 1000;
const lastProbeOkAt = new Map(); // room name -> ms
async function readDeviceLive(device, name) {
  const readStartedAt = Date.now();
  const previous = lastRoomsByName.get(name) || { volume: 0, playing: false, muted: false };
  let volume;
  try {
    volume = await withTimeout(device.renderingControlService().GetVolume(), DEVICE_CALL_TIMEOUT_MS, `reachability probe(${name})`);
    lastProbeOkAt.set(name, Date.now());
  } catch (err) {
    const lastSignOfLife = Math.max(lastProbeOkAt.get(name) || 0, lastEventAt.get(device) || 0);
    const graceLeft = lastSignOfLife > 0 && Date.now() - lastSignOfLife < UNREACHABLE_AFTER_SILENT_MS;
    debugLog.warn('sonos', `reachability probe failed for ${name}${graceLeft ? ` (alive ${Math.round((Date.now() - lastSignOfLife) / 1000)} s ago, not marking it disconnected yet)` : ''}: ${err.message}`);
    if (graceLeft && previous.reachable !== false) {
      return { volume: previous.volume, playing: previous.playing, muted: previous.muted, reachable: true };
    }
    lastReachable.set(device, false);
    return { volume: previous.volume, playing: previous.playing, muted: previous.muted, reachable: false };
  }
  const [muted, state] = await Promise.all([
    withTimeout(device.renderingControlService().GetMute(), DEVICE_CALL_TIMEOUT_MS, `GetMute(${name})`).catch((err) => {
      debugLog.warn('sonos', `GetMute() failed for ${name}: ${err.message}`);
      return previous.muted;
    }),
    withTimeout(device.avTransportService().GetTransportInfo(), DEVICE_CALL_TIMEOUT_MS, `GetTransportInfo(${name})`)
      .then((info) => Helpers.TranslateState(info.CurrentTransportState))
      .catch((err) => {
        debugLog.warn('sonos', `GetTransportInfo() failed for ${name}: ${err.message}`);
        return null;
      })
  ]);

  const cameBack = lastReachable.get(device) === false;
  lastReachable.set(device, true);
  if (cameBack) ensureSubscribed(device, name, 'came back online');
  const quiet = Date.now() - (lastEventAt.get(device) || 0) > EVENT_QUIET_FOR_MISMATCH_MS;
  // Only compare settled states: 'transitioning' legitimately differs
  // from the last event for a moment.
  const settled = state === 'playing' || state === 'paused' || state === 'stopped';
  const stale = (device._volume !== undefined && device._volume !== volume)
    || (device._mute !== undefined && device._mute !== muted)
    || (settled && device._state !== undefined && device._state !== state);
  if (quiet && stale) {
    ensureSubscribed(device, name, 'poll disagreed with event cache');
    // Seen and dealt with: left as it was, one missed event had this repeat
    // on every poll for hours. The library compares the next event with these.
    device._volume = volume;
    device._mute = muted;
    if (settled) device._state = state;
  }
  // The same evidence for the event-fed transport state getNowPlaying uses.
  // No quiet-period here, unlike the resubscribe above: a playlist start
  // keeps queue events flowing while the PLAYING event itself came 4-8 s
  // late (hardware-observed), so "quiet" never held and the Play button
  // sat on paused. Setting the event state aside is cheap (lookups ask
  // the speaker until an event carrying TransportState arrives), so a
  // settled live state wins straight away. Not when a play state was
  // announced while this read was out (a pause racing the poll): it's the newer
  // truth, and marking it would keep a quiet paused room off the event
  // path for hours. The raw state, not eventTransportState(), so a state
  // already set aside for another reason still gets the stricter rule.
  const st = avStateByDevice.get(device);
  if (settled && st && st.fields.TransportState !== undefined && (st.transportStateAt || 0) <= readStartedAt
    && Helpers.TranslateState(st.fields.TransportState) !== state) {
    markEventTransportStale(device, name, 'live play state differs', 'TransportState');
  }

  return { volume, playing: state ? isPlayingState(state) : previous.playing, muted, reachable: true };
}

// Bumped whenever the grouping is known to have changed, so a topology read
// that was already out when that happened doesn't undo it.
let topologySeq = 0;

async function getCoordinatorMap() {
  // Tries every device in turn (not just the first) so one unreachable
  // device doesn't take down topology lookups for everyone -- and each
  // attempt is timeout-protected so a genuinely dead device fails fast
  // rather than hanging the whole call.
  for (const device of devicesByLiveness()) {
    try {
      const seq = topologySeq;
      const groups = await withTimeout(device.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups');
      const map = absorbTopology(groups);
      if (seq !== topologySeq || Object.keys(map).length === 0) return lastCoordinatorMap;
      lastCoordinatorMap = map;
      let moved = false;
      lastRoomsByName.forEach((room, name) => {
        if (!map[name] || room.coordinator === map[name]) return;
        moved = true;
        lastRoomsByName.set(name, { ...room, coordinator: map[name] });
      });
      // The group volume is derived from its members' levels.
      if (moved) invalidateGroupVolume(null);
      return map;
    } catch (err) {
      debugLog.warn('sonos', `getAllGroups() failed on one device, trying another: ${err.message}`);
    }
  }
  // Every device timed out/failed -- fall back to the last known-good
  // topology rather than an empty map, which would incorrectly show
  // every room as ungrouped.
  return lastCoordinatorMap;
}

// Takes in one topology answer: speakers whose address moved, rooms that
// weren't there when the container started (switched off, or added since)
// or have a new name, and which UUID is which room. Returns
// { room -> its coordinator's room }.
function absorbTopology(groups) {
  const map = {};
  const now = Date.now();
  const members = visibleMembers(groups);
  for (const zone of groups) {
    const list = toArray(zone.ZoneGroupMember);
    const coordinator = list.find((m) => m.UUID === zone.Coordinator);
    for (const m of list) {
      if (!m.ZoneName) continue;
      uuidNameCache.set(m.UUID, { name: m.ZoneName, at: now });
      if (String(m.Invisible) !== '1') map[m.ZoneName] = coordinator ? coordinator.ZoneName : m.ZoneName;
    }
  }
  members.forEach((member, key) => {
    const known = devicesByName.get(key);
    const knownAs = displayNameByKey.get(key);
    // (Or it is a second room, called the same but for the capitals.)
    if (known && (knownAs === member.ZoneName || map[knownAs])) {
      healDeviceAddressIfChanged(member);
      return;
    }
    try {
      const device = deviceFor(member);
      if (known) { // only the capitals changed
        debugLog.info('sonos', `Room "${knownAs}" is now called "${member.ZoneName}"`);
        forgetRoom(key);
        dropDeviceSubscriptions(known, knownAs).catch(() => {});
      }
      for (const [oldKey, old] of devicesByName) {
        if (old.host !== device.host || members.has(oldKey)) continue;
        const oldName = displayNameByKey.get(oldKey) || oldKey;
        debugLog.info('sonos', `Room "${oldName}" is now called "${member.ZoneName}"`);
        forgetRoom(oldKey);
        dropDeviceSubscriptions(old, oldName).catch(() => {});
      }
      devicesByName.set(key, device);
      displayNameByKey.set(key, member.ZoneName);
      attachDeviceEventListeners(member.ZoneName, device);
      debugLog.info('sonos', `Speaker added: ${member.ZoneName} (${device.host})`);
    } catch (err) {
      debugLog.warn('sonos', `Could not add ${member.ZoneName}: ${err.message}`);
    }
  });
  rememberSpeakers();
  return map;
}

function forgetRoom(key) {
  lastRoomsByName.delete(displayNameByKey.get(key) || key);
  devicesByName.delete(key);
  displayNameByKey.delete(key);
}

// A room that's been unplugged and reconnected often comes back with a
// DIFFERENT IP address (a new DHCP lease, unless a reservation is set)
// -- meaning even once it's genuinely back online, our stored Sonos
// object (built once at startup with its OLD IP) keeps calling an
// address nothing is listening on anymore, so it never recovers no
// matter how many times it's polled. Every ZoneGroupMember entry
// carries its Location (a description.xml URL) as self-reported by
// Sonos's own topology service RIGHT NOW, which is always accurate
// regardless of what we cached at startup -- any successful topology
// fetch from ANY reachable device effectively tells us the current
// address of every OTHER device in the household too, so this checks
// for a mismatch and rebuilds the stored device object when one is
// found, self-healing the stale-IP case without needing a restart.
function healDeviceAddressIfChanged(member) {
  try {
    const key = (member.ZoneName || '').toLowerCase();
    const existing = devicesByName.get(key);
    if (!existing) return; // a room we've never known about -- not this function's job
    const uri = new URL(member.Location);
    const newHost = uri.hostname;
    const newPort = parseInt(uri.port, 10) || existing.port;
    if (existing.host === newHost && existing.port === newPort) return;
    debugLog.info('sonos', `${member.ZoneName} address changed: ${existing.host}:${existing.port} -> ${newHost}:${newPort} -- rebuilding device connection`);
    const fresh = new Sonos(newHost, newPort);
    devicesByName.set(key, fresh);
    attachDeviceEventListeners(member.ZoneName, fresh);
    dropDeviceSubscriptions(existing, member.ZoneName).catch(() => {});
  } catch (err) {
    debugLog.warn('sonos', `healDeviceAddressIfChanged failed for ${member.ZoneName}: ${err.message}`);
  }
}

// Every room name currently sharing a coordinator with roomName
// (including roomName itself) -- i.e. its whole bonded group. Used to
// decide which devices a group-volume/group-mute action needs to
// re-poll, without an extra topology fetch (reads the cached map from
// the last real getCoordinatorMap() call).
function getGroupMemberNames(roomName) {
  const coordinator = lastCoordinatorMap[roomName];
  if (!coordinator) return [roomName];
  return Object.keys(lastCoordinatorMap).filter((name) => lastCoordinatorMap[name] === coordinator);
}

// Speaker UUID <-> room name, filled from every topology answer (one arrives
// at least every 15 s), so Line-In needs no lookup of its own.
const uuidNameCache = new Map(); // uuid -> { name, at }
async function getDeviceUUID(roomName) {
  const wanted = String(roomName || '').toLowerCase();
  const find = () => [...uuidNameCache.entries()]
    .filter(([, v]) => v.name.toLowerCase() === wanted)
    .sort((x, y) => y[1].at - x[1].at).map(([uuid]) => uuid)[0] || null;
  // Fresh, and by the visible half of a stereo pair.
  for (const device of devicesByLiveness()) {
    try {
      const groups = await withTimeout(device.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups');
      const member = visibleMembers(groups).get(wanted);
      return member ? member.UUID : null;
    } catch (err) { /* try the next one */ }
  }
  return find();
}

async function getRoomNameByUUID(uuid) {
  if (!uuidNameCache.has(uuid)) await getCoordinatorMap();
  const cached = uuidNameCache.get(uuid);
  return cached ? cached.name : null;
}

// A poll lasts as long as its slowest speaker (seconds, with one
// unplugged). A Volume/PlayState event that lands while a device's read
// is still out is NEWER than that read -- merging the read over it would
// flip the screen back to the old value until the next event, which may
// never come. So each value the speaker announced after its read started
// wins over the read.
async function readDeviceLiveKeepingNewerEvents(device, name) {
  const startedAt = Date.now();
  const live = await readDeviceLive(device, name);
  const current = lastRoomsByName.get(name);
  const at = valueEventAt.get(device);
  if (!current || !at || live.reachable === false) return live;
  for (const field of ['playing', 'volume', 'muted']) {
    if ((at[field] || 0) >= startedAt) live[field] = current[field];
  }
  return live;
}

// Reads one speaker and stores its row straight away, against the grouping
// known at that moment. A whole poll used to be stored in one go at the
// end, putting back values that had changed while its slowest speaker was
// still being waited for.
async function pollRoom(key, device) {
  const name = displayNameByKey.get(key) || key;
  const live = await readDeviceLiveKeepingNewerEvents(device, name);
  if (devicesByName.get(key) !== device) return; // replaced or removed meanwhile
  const prev = lastRoomsByName.get(name);
  const room = { name, ...live, coordinator: lastCoordinatorMap[name] || name };
  // The poll is the fallback when group-volume events are missing: if a
  // member's own volume changed since the last look, its coordinator's
  // cached group volume is out of date.
  if (prev && prev.volume !== room.volume) invalidateGroupVolume(room.coordinator);
  // Likewise for play state: screens get now-playing by push, and pushes
  // are triggered by speaker events. After a playlist rebuilt the queue the
  // PLAYING event came 4-8 s late (hardware-observed), so the last push
  // still said paused while the room list -- fed by this poll -- already
  // said playing. A coordinator whose polled play state moved gets a push
  // now instead of waiting for the event.
  const moved = prev && prev.playing !== room.playing && room.reachable !== false;
  lastRoomsByName.set(name, room);
  if (moved) {
    invalidateNowPlaying(name);
    if (room.coordinator === name && nowPlayingChangedCallback) nowPlayingChangedCallback(name);
  }
}

async function getRooms() {
  if (usingMock) return getLastKnownRooms();
  return guarded('getRooms', async () => {
    const topology = getCoordinatorMap();
    // A speaker already known to be gone would hold the answer up for its
    // full timeout every time; its own read carries on and is stored when it
    // ends, and coming back is announced with a push.
    const polls = [...devicesByName.entries()].map(([key, device]) => {
      const gone = lastReachable.get(device) === false;
      const poll = pollRoom(key, device);
      if (!gone) return poll;
      poll.then(() => { if (lastReachable.get(device) === true) notifyLiveUpdate(); }).catch(() => {});
      return null;
    });
    await Promise.all([topology, ...polls]);
    keepHouseholdEventsAlive();
    searchWhenAllGone();
    return getLastKnownRooms();
  });
}

// Confirming-poll variant (see triggerSonosFastPoll in index.js): only
// re-queries the devices in targetRoomNames (typically just the room you
// touched, or its whole group for a group-volume/group-mute action) and
// merges the fresh results into the last known full snapshot for
// everyone else -- a single-room volume tweak touches 1 device, not 16.
//
// Falls back to a full getRooms() if the cache is empty (e.g. right after
// startup, before any normal-cadence poll has populated it yet) so it
// can never return stale/incomplete data for rooms it's never actually
// seen.
async function getRoomsTargeted(targetRoomNames) {
  if (usingMock) return getRooms();
  if (lastRoomsByName.size === 0) return getRooms();

  return guarded('getRoomsTargeted', async () => {
    const targets = new Set(targetRoomNames);
    await Promise.all([...devicesByName.entries()]
      .filter(([key]) => targets.has(displayNameByKey.get(key) || key))
      .map(([key, device]) => pollRoom(key, device)));
    return getLastKnownRooms();
  });
}

// Group volume: the real mechanism the official app uses for a group's
// "master" slider -- GetGroupVolume/SetGroupVolume operate on the whole
// bonded group via the coordinator, and Sonos itself handles scaling
// each member's individual volume proportionally. Must be called against
// the group's coordinator device (group state lives there).
async function getGroupVolume(roomName) {
  if (usingMock) {
    const room = mockState.rooms.find((r) => r.name === roomName);
    return room ? room.volume : 0;
  }
  roomName = coordinatorNameFor(roomName);
  const device = findDevice(roomName);
  if (!device) return 0;
  // Answered from the event-fed cache when fresh (see groupVolumeByRoom):
  // every room-list change on a grouped screen re-asks for this, and a
  // group volume change already delivered the value moments earlier.
  const cached = cachedGroupVolume(roomName);
  if (cached) return cached.volume;
  return guarded(`getGroupVolume(${roomName})`, async () => {
    const seqAtStart = groupVolumeChangeSeq;
    const groupRendering = new Services.GroupRenderingControl(device.host, device.port);
    const volume = await groupRendering.GetGroupVolume();
    // Keep the event-fed muted flag if there is one; a read is only
    // trusted briefly (GROUP_VOLUME_POLL_TTL_MS). Not cached at all if a
    // set or an event happened while it was out -- it may predate them.
    const previous = groupVolumeByRoom.get(roomName);
    if (Number.isFinite(volume) && seqAtStart === groupVolumeChangeSeq) {
      groupVolumeByRoom.set(roomName, { volume, muted: previous ? previous.muted : false, at: Date.now(), fromEvent: false });
    }
    return volume;
  });
}

// Called when the user GRABS the group slider, before the drag's
// stream of SetGroupVolume calls. Locks in the members' current volume
// ratios so a drag down to zero and back up restores the original
// balance instead of flattening every room to the same level -- the
// same thing the official app does on slider touch.
async function snapshotGroupVolume(roomName) {
  if (usingMock) return;
  const device = findDevice(coordinatorNameFor(roomName));
  if (!device) return;
  await guarded(`snapshotGroupVolume(${roomName})`, async () => {
    const groupRendering = new Services.GroupRenderingControl(device.host, device.port);
    await groupRendering._request('SnapshotGroupVolume', { InstanceID: 0 });
  });
}

async function setGroupVolume(roomName, volume) {
  const clamped = Math.max(0, Math.min(100, Math.round(volume)));
  if (usingMock) {
    const room = mockState.rooms.find((r) => r.name === roomName);
    if (room) room.volume = clamped;
    return;
  }
  const device = controlDevice(roomName);
  if (!device) return;
  // Dropped before AND after: a GET racing the set must not be answered
  // with the old level, and the event carrying the new one refills it.
  invalidateGroupVolume(roomName);
  await guarded(`setGroupVolume(${roomName})`, async () => {
    const groupRendering = new Services.GroupRenderingControl(device.host, device.port);
    await groupRendering.SetGroupVolume(clamped);
  });
  invalidateGroupVolume(roomName);
}

// Tracks which playlist (if any) is currently active per room, so
// getNowPlaying can label the source as "Playlist - <name> - <service>"
// instead of just the track's own service. Cleared whenever a
// different kind of playback starts in that room.
const roomPlaylistContext = new Map();
// Which favorite this panel last started on a room (keyed by the
// COORDINATOR's name): {uri, sid}. Queue-backed favorites (Pandora
// containers) play from the queue, so the transport URI no longer says
// which favorite it was -- this remembers it, and is only trusted while
// the room is still on a queue from the same service.
const roomFavoriteContext = new Map();

// Cached briefly (30s) since this gets checked on every now-playing
// poll (every 1-2s) while a playlist plays -- same reasoning as the
// Favorites cache above. Shared/general-purpose: also used directly by
// the browse-container route, so drilling into a playlist right after
// we peeked it (to determine its service) reuses that same fetch
// instead of asking Sonos for the identical data twice.
const CONTAINER_ITEMS_CACHE_MS = 30000;
const containerItemsCache = new Map(); // containerId -> { items, at }

const CONTAINER_ITEMS_CACHE_MAX = 200;
function cacheContainerPage(key, page) {
  if (containerItemsCache.size >= CONTAINER_ITEMS_CACHE_MAX) {
    const now = Date.now();
    containerItemsCache.forEach((v, k) => { if (now - v.at >= CONTAINER_ITEMS_CACHE_MS) containerItemsCache.delete(k); });
    while (containerItemsCache.size >= CONTAINER_ITEMS_CACHE_MAX) containerItemsCache.delete(containerItemsCache.keys().next().value);
  }
  containerItemsCache.set(key, { ...page, at: Date.now() });
}

// Paged variant used by the browsing UI. Cache key includes the start
// offset so page 2 of a big artist list doesn't overwrite page 1.
// `next` is the row to ask for next: some rows are left out of a page, so
// counting the ones shown would ask for part of it again.
async function getContainerPage(roomName, containerId, start = 0) {
  const fetchPage = async () => {
    const { items, total, returned } = await browseContainerPaged(roomName, containerId, start, 200);
    return { items, total, next: start + returned };
  };
  // Local content comes straight from the panel's own index.
  if (String(containerId).startsWith('L:')) return fetchPage();
  const key = `${containerId}|${start}`;
  const cached = containerItemsCache.get(key);
  if (cached && Date.now() - cached.at < CONTAINER_ITEMS_CACHE_MS) {
    return { items: cached.items, total: cached.total, next: cached.next };
  }
  const page = await fetchPage();
  cacheContainerPage(key, page);
  return page;
}

// The Music Library is content Sonos indexes itself from a network
// share you've added in the official app -- genuinely local data, so
// unlike the streaming-service catalog (which lives in Sonos's cloud
// account and isn't reachable from here) this is fully browsable over
// the local API. These ObjectIDs are the same ones the official app
// uses, and each drills down through the ordinary ContentDirectory
// Browse recursion the rest of this module already handles.
const MUSIC_LIBRARY_CATEGORIES = [
  { id: 'A:ARTIST', title: 'Artists' },
  { id: 'A:ALBUM', title: 'Albums' },
  { id: 'A:COMPOSER', title: 'Composers' },
  { id: 'A:GENRE', title: 'Genres' },
  { id: 'A:TRACKS', title: 'Songs' },
  { id: 'A:PLAYLISTS', title: 'Imported Playlists' },
  { id: 'S:', title: 'Folders' }
];
// ---------------------------------------------------------------------
// Sonos Playlist management (SQ:)
//
// Sonos Playlists can be created and edited over the local API. This is
// specifically NOT true of Imported Playlists (A:PLAYLISTS), which are
// M3U files on the share that Sonos only indexes read-only -- not
// editable from here or from the official app.
//
// Verified against real hardware before building: for local library
// tracks, the library's own addToPlaylist() (which auto-generates
// metadata) is accepted, and so is passing the item's own r:resMD even
// when it's empty. Local files carry everything Sonos needs in the
// x-file-cifs:// URI itself. Service-backed items (Pandora, Plex, etc.)
// are the known risk here -- auto-generated metadata has been rejected
// with a UPnP 501 for those before, during the playback work -- so
// addUriToPlaylist reports failures rather than swallowing them.

// Playlist writes change what a subsequent browse should return, so the
// cached copies have to go or the UI shows a stale list right after an
// edit.
function invalidateContainerCache(prefix) {
  [...containerItemsCache.keys()].forEach((key) => {
    if (key.startsWith(prefix)) containerItemsCache.delete(key);
  });
}

// The Playlists list has its OWN cache (playlistsCache, 60s) separate
// from the container cache -- clearing only the latter left a newly
// created playlist invisible until that timer expired or the page was
// reloaded. Any write has to drop both.
// The generation bump matters: a refresh already in flight when a
// playlist is deleted would otherwise land afterwards and put the
// deleted playlist back -- why a delete sometimes had to be done twice.
let playlistsCacheGen = 0;
function invalidatePlaylistsCache() {
  playlistsCacheGen += 1;
  playlistsCache = { items: null, at: 0, refreshing: false };
}

// One speaker for household-wide reads and writes. It stays the same one as
// long as it answers: speakers take a while to share a playlist change with
// each other, so a list is read back from the speaker it was written to.
let preferredDevice = null;
function anyDevice() {
  const known = preferredDevice && [...devicesByName.values()].includes(preferredDevice);
  if (!known || lastReachable.get(preferredDevice) === false) preferredDevice = devicesByLiveness()[0] || null;
  return preferredDevice;
}

// Strips the "SQ:" namespace -- browse returns ids like "SQ:3", but the
// playlist helpers all expect just the numeric part.
function barePlaylistId(id) {
  return String(id).replace(/^SQ:/, '');
}

async function createSonosPlaylist(title) {
  if (usingMock) return { id: 'SQ:mock-new', title };
  const device = anyDevice();
  if (!device) throw new Error('No Sonos device available');
  const created = await device.createPlaylist(Helpers.EncodeXml(title));
  if (!created.AssignedObjectID) throw new Error('Sonos did not return a playlist id');
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  return { id: created.AssignedObjectID, title };
}

async function deleteSonosPlaylist(playlistId) {
  if (usingMock) return true;
  const device = anyDevice();
  if (!device) return false;
  const ok = await device.deletePlaylist(barePlaylistId(playlistId));
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  return ok;
}

async function addUriToPlaylist(playlistId, uri, metadata) {
  if (usingMock) return { added: 1 };
  const device = anyDevice();
  if (!device) throw new Error('No Sonos device available');
  let result;
  if (metadata) {
    // Manual AddURIToSavedQueue (same UpdateID handshake the library's
    // addToPlaylist does internally) so OUR full DIDL -- title, artist,
    // album, albumArtURI, duration -- is what gets STORED on the
    // playlist entry. The library variant auto-generates metadata from
    // the bare URI, which for a plain http:// Local Library stream URL
    // is a stub with no artwork at all; found on real hardware as
    // albums added to playlists showing no cover anywhere (playlist
    // browse, art prefetch, and playback), even though they played.
    const bare = barePlaylistId(playlistId);
    const playlist = await device.getPlaylist(bare);
    const raw = await device.avTransportService().AddURIToSavedQueue({
      InstanceID: 0,
      ObjectID: `SQ:${bare}`,
      UpdateID: playlist.updateID,
      EnqueuedURI: Helpers.EncodeXml(uri),
      EnqueuedURIMetaData: Helpers.EncodeXml(metadata),
      AddAtIndex: 4294967295
    });
    result = {
      NumTracksAdded: parseInt(raw.NumTracksAdded, 10) || 0,
      NewQueueLength: parseInt(raw.NewQueueLength, 10) || 0
    };
  } else {
    result = await device.addToPlaylist(barePlaylistId(playlistId), uri);
  }
  invalidateContainerCache(`SQ:${barePlaylistId(playlistId)}`);
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  if (Number(result.NumTracksAdded) < 1) {
    // Deliberately surfaced rather than silently ignored -- this is
    // exactly where a service-backed item would fail if its metadata
    // isn't acceptable, and silently "succeeding" would be worse.
    throw new Error('Sonos accepted the request but added no track');
  }
  return { added: Number(result.NumTracksAdded), length: Number(result.NewQueueLength) };
}

// Adding a whole album/container: browse it, then add each playable
// track in order. Sequential on purpose -- each AddURIToSavedQueue
// depends on the playlist's current UpdateID, so firing them in
// parallel would race and drop tracks.
// Rename a Sonos Playlist in place. The library's UpdateObject wrapper
// omits NewTagValue, so this goes through _request directly. Sonos
// matches CurrentTagValue against the existing title, so the caller
// supplies both.
async function renameSonosPlaylist(playlistId, currentTitle, newTitle) {
  if (usingMock) return { ok: true };
  const device = anyDevice();
  if (!device) throw new Error('No Sonos device available');
  await guarded(`renameSonosPlaylist(${playlistId})`, () =>
    withTimeout(device.contentDirectoryService()._request('UpdateObject', {
      ObjectID: playlistId,
      CurrentTagValue: Helpers.EncodeXml(`dc:title,${currentTitle}`),
      NewTagValue: Helpers.EncodeXml(`dc:title,${newTitle}`)
    }), DEVICE_CALL_TIMEOUT_MS, 'renameSonosPlaylist'));
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  return { ok: true };
}

// The list with ALL songs of an artist, genre, composer or folder: what
// queueing or saving one means. Those lists themselves show albums or
// subfolders. The Sonos library has them as "All": the same id with the
// levels below left empty (A:ARTIST/Name/, A:GENRE/Name//).
const LIBRARY_LEVELS = { 'A:ARTIST': 2, 'A:ALBUMARTIST': 2, 'A:COMPOSER': 2, 'A:GENRE': 3 };
function allSongsId(containerId) {
  const [root, ...levels] = String(containerId).split('/');
  const depth = LIBRARY_LEVELS[root];
  if (!depth || !levels[0]) return localBrowse.flattenContainerId(containerId);
  while (levels.length < depth) levels.push('');
  return [root, ...levels].join('/');
}

// Every track of a container, paging past the 200-per-browse limit
// (the old single page was why a 2,000-song Plex playlist only ever
// got its first 200 songs). `cap` stops runaway smart playlists.
async function collectContainerTracks(roomName, containerId, cap = SONOS_PLAYLIST_MAX_TRACKS) {
  containerId = allSongsId(containerId);
  const tracks = [];
  let total = 0;
  // Advance by what actually came back: speakers cap a Browse at ~100
  // items whatever is asked for, so stepping by 200 would skip songs.
  for (let start = 0; ;) {
    const res = await browseContainerPaged(roomName, containerId, start, 200);
    total = res.total || 0;
    for (const it of res.items) {
      if (!it.browsable && it.uri) tracks.push(it);
    }
    start += res.returned;
    if (res.returned === 0 || start >= total || tracks.length >= cap) break;
  }
  return { tracks: tracks.slice(0, cap), total };
}

// Sonos Playlists past this size are refused or become unusably slow on
// the speakers, so bigger sources (e.g. Plex's "All Music") are skipped.
const SONOS_PLAYLIST_MAX_TRACKS = 5000;

// Background playlist writes, one per playlist at a time. Surfaced at
// GET /api/sonos/playlist-jobs and as progress lines in the log.
const playlistJobs = new Map(); // playlistId -> { title, total, added, failed, state, startedAt }

function getPlaylistJobs() {
  return [...playlistJobs.entries()].map(([id, j]) => ({ id, ...j }));
}

// Appends tracks to a Sonos Playlist in order. Each AddURIToSavedQueue
// answers with the playlist's NEW UpdateID, which the next call needs --
// chaining that instead of re-reading the whole playlist before every
// track (the old way: one full playlist browse per song) is what makes
// a 2,000-song add take a minute or two instead of stalling.
async function appendTracksToSonosPlaylist(playlistId, tracks, label) {
  try {
    return await appendTracks(playlistId, tracks, label);
  } catch (err) {
    // A job left 'running' would block that playlist, and the live playlist
    // updates, until the next restart.
    const job = playlistJobs.get(playlistId);
    if (job && job.state === 'running') {
      job.state = 'failed';
      setTimeout(() => { if (playlistJobs.get(playlistId) === job) playlistJobs.delete(playlistId); }, 10 * 60 * 1000);
    }
    throw err;
  }
}
async function appendTracks(playlistId, tracks, label) {
  const device = anyDevice();
  if (!device) throw new Error('No Sonos device available');
  const bare = barePlaylistId(playlistId);
  const job = { title: label || playlistId, total: tracks.length, added: 0, failed: 0, state: 'running', startedAt: new Date().toISOString() };
  playlistJobs.set(playlistId, job);
  const t0 = Date.now();
  debugLog.info('playlists', `Adding ${tracks.length} song(s) to Sonos playlist "${job.title}"...`);
  let updateId = (await device.getPlaylist(bare, { start: 0, total: 1 })).updateID;
  let consecutiveFails = 0;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    if (skipIfIncompatible(`playlist "${job.title}"`, t)) { job.failed += 1; continue; }
    try {
      const raw = await withTimeout(device.avTransportService().AddURIToSavedQueue({
        InstanceID: 0,
        ObjectID: `SQ:${bare}`,
        UpdateID: updateId,
        EnqueuedURI: Helpers.EncodeXml(t.uri),
        EnqueuedURIMetaData: Helpers.EncodeXml(t.metadata || ''),
        AddAtIndex: 4294967295
      }), 15000, 'AddURIToSavedQueue');
      if (raw.NewUpdateID !== undefined) updateId = raw.NewUpdateID;
      if ((parseInt(raw.NumTracksAdded, 10) || 0) < 1) throw new Error('Sonos added no track');
      job.added += 1;
      consecutiveFails = 0;
    } catch (err) {
      job.failed += 1;
      consecutiveFails += 1;
      debugLog.warn('playlists', `"${job.title}": Sonos refused "${t.title || t.uri}" -- ${err.message}`);
      // A stale UpdateID makes every following call fail; re-read it once.
      try { updateId = (await device.getPlaylist(bare, { start: 0, total: 1 })).updateID; } catch (e) { /* keep going */ }
      if (consecutiveFails >= 10) {
        job.state = 'stopped';
        debugLog.error('playlists', `"${job.title}": stopped after 10 failures in a row (${job.added} of ${job.total} added)`);
        break;
      }
    }
    if ((i + 1) % 100 === 0) {
      debugLog.info('playlists', `"${job.title}": ${i + 1} of ${tracks.length} processed (${job.added} added, ${job.failed} skipped)`);
      // Let open Playlists screens show the growing count now and then.
      invalidateContainerCache(`SQ:${bare}`);
    }
  }
  if (job.state === 'running') job.state = 'done';
  job.finishedAt = new Date().toISOString();
  invalidateContainerCache(`SQ:${bare}`);
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  debugLog.info('playlists', `"${job.title}": finished -- ${job.added} added, ${job.failed} skipped, in ${Math.round((Date.now() - t0) / 1000)}s`);
  setTimeout(() => { if (playlistJobs.get(playlistId) === job) playlistJobs.delete(playlistId); }, 10 * 60 * 1000);
  return { added: job.added, failed: job.failed };
}

// Adds a whole album/playlist. Small ones finish before the response;
// anything bigger runs in the background (the browser request would
// otherwise time out mid-way, which looked like the add "got stuck").
async function addContainerToPlaylist(roomName, playlistId, containerId, label) {
  if (usingMock) return { added: 0, failed: [] };
  if (playlistJobs.get(playlistId) && playlistJobs.get(playlistId).state === 'running') {
    throw new Error('Songs are still being added to that playlist -- wait for it to finish');
  }
  const { tracks, total } = await collectContainerTracks(roomName, containerId);
  if (total > SONOS_PLAYLIST_MAX_TRACKS) {
    debugLog.warn('playlists', `"${label || containerId}" has ${total} songs; only the first ${SONOS_PLAYLIST_MAX_TRACKS} are added`);
  }
  if (tracks.length <= 50) {
    const r = await appendTracksToSonosPlaylist(playlistId, tracks, label);
    return { added: r.added, failed: new Array(r.failed).fill('') };
  }
  appendTracksToSonosPlaylist(playlistId, tracks, label).catch((err) => {
    debugLog.error('playlists', `Adding to "${label || playlistId}" failed: ${err.message}`);
  });
  return { background: true, total: tracks.length };
}

// `uri`: the song the row showed. The row number alone removes a different
// song when the list changed since it was drawn (another screen, a second tap).
async function removeTrackFromPlaylist(playlistId, index, uri) {
  if (usingMock) return { removed: 1 };
  const device = anyDevice();
  if (!device) throw new Error('No Sonos device available');
  // Rows of a saved playlist count from 0, those of findRow (and the queue) from 1.
  if (uri) index = await findRow((start, count) => browseContainerPaged(null, `SQ:${barePlaylistId(playlistId)}`, start, count), Number(index) + 1, uri, 'playlist') - 1;
  const result = await device.removeFromPlaylist(barePlaylistId(playlistId), String(index));
  // The library turns a refusal into all zeroes instead of an error.
  if (!Number(result.QueueLengthChange) && !Number(result.NewUpdateID)) throw new Error('The speaker refused to remove that song');
  invalidateContainerCache(`SQ:${barePlaylistId(playlistId)}`);
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  return { removed: Math.abs(Number(result.QueueLengthChange) || 0), length: Number(result.NewQueueLength) };
}

// Snapshot whatever a room is currently playing through as a new
// playlist -- Sonos's own "save queue" feature.
async function saveQueueAsPlaylist(roomName, title) {
  if (usingMock) return { id: 'SQ:mock-saved', title };
  const device = controlDevice(roomName);
  if (!device) throw new Error(`Room not found: ${roomName}`);
  const result = await device.avTransportService().SaveQueue({ InstanceID: 0, Title: Helpers.EncodeXml(title), ObjectID: '' });
  invalidateContainerCache('SQ:');
  invalidatePlaylistsCache();
  return { id: result.AssignedObjectID || null, title };
}

function getMusicLibraryCategories() {
  return MUSIC_LIBRARY_CATEGORIES.map((c) => ({ ...c, browsable: true }));
}

// What the panel itself queued for a room (see playPlaylistTrack): the
// playlist's name plus every song in it, so "is this song from it?" has an
// answer. The queue can be replaced from the Sonos app without the panel
// being told, and the old playlist's name used to stay on screen.
function trackKeys(t) {
  const keys = [];
  if (t.uri) keys.push(`u:${uriIdentity(t.uri).base}`);
  if (t.title) keys.push(`t:${t.title}|${t.artist || ''}`.toLowerCase());
  return keys;
}
function rememberQueued(ctx, track) {
  if (!ctx) return;
  const info = { title: track.title, artist: track.artist, album: track.album, albumArtUrl: track.albumArtUrl };
  trackKeys(track).forEach((k) => ctx.tracks.set(k, info));
}
function playlistContextFor(roomName, track) {
  const ctx = roomPlaylistContext.get(coordinatorNameFor(roomName));
  if (!ctx || !track) return null;
  const key = trackKeys(track).find((k) => ctx.tracks.has(k));
  return key ? { ...ctx, track: ctx.tracks.get(key) } : null;
}

// Streams/radio (Favorites playing a station, internet radio, etc.) don't
// support shuffle -- there's no queue to shuffle, just a continuous
// stream. Detected via URI scheme rather than gambling on a specific
// field name in Sonos's event data that isn't verified against this
// library's actual behavior. Defaults to "shuffle available" for
// anything unrecognized, since a wrongly-enabled button is a much
// smaller problem than a wrongly-greyed-out one on legitimate content.
// Shuffle only makes sense for actual queue-based playback (a playlist
// or the local library queue) -- a Favorite playing a continuous
// stream/radio station has no queue to shuffle at all. Rather than
// trying to maintain a denylist of every streaming service's URI
// scheme (there are dozens, and an unrecognized one would incorrectly
// leave shuffle enabled), this checks for POSITIVE confirmation
// instead: either we know for certain this room is mid-playlist
// (roomPlaylistContext, set by our own playPlaylistTrack) or the
// current URI is a direct queue reference (x-rincon-queue:, used for
// local library/queue playback). Anything else defaults to
// unavailable -- a rare false negative (shuffle disabled on some
// pre-existing queue playback we didn't initiate) is a much smaller
// problem than the reported bug (shuffle wrongly enabled on a stream).
function isShuffleAvailable(uri, playlistContext) {
  return !!playlistContext || !!(uri && uri.startsWith('x-rincon-queue:'));
}

// Sonos combines shuffle+repeat into one enum rather than two
// independent flags -- decompose/compose so the UI can treat shuffle as
// a simple on/off toggle without silently discarding whatever repeat
// mode was already set.
function decomposePlayMode(mode) {
  switch (mode) {
    case 'SHUFFLE': return { shuffle: true, repeat: 'all' };
    case 'SHUFFLE_NOREPEAT': return { shuffle: true, repeat: 'none' };
    case 'SHUFFLE_REPEAT_ONE': return { shuffle: true, repeat: 'one' };
    case 'REPEAT_ALL': return { shuffle: false, repeat: 'all' };
    case 'REPEAT_ONE': return { shuffle: false, repeat: 'one' };
    default: return { shuffle: false, repeat: 'none' };
  }
}
function composePlayMode(shuffle, repeat) {
  if (shuffle) {
    if (repeat === 'all') return 'SHUFFLE';
    if (repeat === 'one') return 'SHUFFLE_REPEAT_ONE';
    return 'SHUFFLE_NOREPEAT';
  }
  if (repeat === 'all') return 'REPEAT_ALL';
  if (repeat === 'one') return 'REPEAT_ONE';
  return 'NORMAL';
}

function parseHmsToSeconds(hms) {
  if (!hms || typeof hms !== 'string') return 0;
  const parts = hms.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  const [h, m, s] = parts.length === 3 ? parts : [0, ...parts];
  return h * 3600 + m * 60 + s;
}
function secondsToHms(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

// Some sources (TuneIn and other raw streams) report a stream address or
// file path in the title/artist/album slots instead of song info. That is
// never useful on screen, so it's treated as "no info" and the source
// name shows instead.
function looksLikeJunkText(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return true;      // http://..., x-sonosapi-stream://...
  if (/^x-[a-z0-9-]+:\S/i.test(t)) return true;              // x-rincon-..., x-sonos-http:... (not 'X-Dream: Live')
  if (/^ZPSTR_/.test(t)) return true;                        // ZPSTR_CONNECTING, ZPSTR_BUFFERING
  if (/(^|[?&])(sid|flags|sn)=\d+/i.test(t)) return true;    // service query strings
  if (/\s/.test(t)) return false;                            // real titles have spaces
  if (t.length > 60) return true;                            // one very long "word"
  return t.length > 25 && /[\/\?=&]/.test(t);               // path-like blob
}

async function getNowPlaying(roomName) {
  if (usingMock) {
    return (
      mockState.nowPlaying[roomName] || {
        title: '', artist: '', album: '', albumArtUrl: null, playing: false, position: 0, duration: 0, playMode: 'NORMAL', sourceLine: null,
        shuffleOn: false, shuffleAvailable: true, crossfadeOn: false, sleepTimerRemainingSeconds: 0
      }
    );
  }
  if (searching) return null;
  // Whatever a grouped room plays, its coordinator plays: the member itself
  // reports an empty queue and a transport that follows another speaker.
  roomName = coordinatorNameFor(roomName);
  const device = findDevice(roomName);
  if (!device) return null;
  try {
    // currentTrack() (GetPositionInfo) is always asked: it's the exact
    // position (seeks from the phone app send no event) and the check that
    // the event-fed state below is still current. Everything else comes
    // from that state when it's trustworthy -- see eventTransportState.
    let inputs = null;
    let ev = eventTransportState(device);
    // Spot check: at most every EVENT_STATE_VERIFY_MS a lookup asks the
    // speaker the full old way and compares. A subscription the speaker
    // silently dropped (reboot, lost NOTIFY) leaves the library's
    // bookkeeping intact, and on radio the track URI never changes, so
    // neither of the other checks would catch a shuffle or crossfade
    // toggled from the phone app.
    let verifyAgainst = null;
    let liveMediaForCheck = null;
    if (ev && Date.now() - (ev.verifiedAt || 0) > EVENT_STATE_VERIFY_MS) {
      verifyAgainst = { st: ev, seq: ev.seq, playMode: ev.fields.CurrentPlayMode, crossfade: ev.fields.CurrentCrossfadeMode === '1', transportUri: ev.fields.AVTransportURI };
      // The station/queue the room is on too (favorite label, queue check).
      liveMediaForCheck = getMediaInfoShared(roomName, { fromEvents: false }).catch(() => null);
      ev = null;
    }
    // Mismatches are only evidence of a dead subscription once events have
    // been quiet a moment -- the event for the change just read may still
    // be on its way (same rule as readDeviceLive).
    const eventsQuiet = () => Date.now() - (lastEventAt.get(device) || 0) > EVENT_QUIET_FOR_MISMATCH_MS;
    let readFailed = false; // a failed read below falls back to a default, which proves nothing
    if (ev) {
      const seqBefore = ev.seq;
      const askedAt = Date.now();
      // The play state is asked live alongside, not taken from the events:
      // a pause or play sent from elsewhere (Hubitat, the phone app) whose
      // event came late or never left the event state on the old value
      // until the 15 s poll caught it (seen 3 times in 3 minutes on
      // 2026-12-30). Both calls go out together, so no added wait.
      const [evTrack, livePlayState] = await Promise.all([device.currentTrack(), liveTransportState(device, roomName)]);
      if (ev.seq !== seqBefore) {
        // An event landed while GetPositionInfo was out: the two may
        // describe different moments. Not evidence of anything -- just
        // ask the old way this once.
        ev = null;
      } else if ((evTrack.uri || '') !== (ev.fields.CurrentTrackURI || '')) {
        // The speaker is on a different track than its events said and no
        // event explains it: they've stopped arriving (or are about to
        // catch up). Set them aside until the next one, and have the
        // watchdog check the subscription (its cooldown limits this).
        markEventTransportStale(device, roomName, 'track URI differs from the speaker');
        if (eventsQuiet()) ensureSubscribed(device, roomName, 'track URI differs from event state');
        ev = null;
      } else {
        const evPlayState = Helpers.TranslateState(ev.fields.TransportState);
        const liveSettled = livePlayState === 'playing' || livePlayState === 'paused' || livePlayState === 'stopped';
        // Same rule as readDeviceLive: a settled live state that differs,
        // with no play state announced since we asked, means the event
        // was missed -- set the event state aside for other readers too.
        if (liveSettled && livePlayState !== evPlayState && (ev.transportStateAt || 0) <= askedAt) {
          markEventTransportStale(device, roomName, 'live play state differs (now-playing lookup)', 'TransportState');
        }
        inputs = [
          evTrack,
          livePlayState || evPlayState,
          ev.fields.CurrentPlayMode,
          ev.fields.CurrentCrossfadeMode === '1',
          await sleepTimerFromEvents(device, ev, roomName)
        ];
      }
    }
    const [track, state, playMode, crossfadeOn, sleepTimerRemainingSeconds] = inputs || await Promise.all([
      device.currentTrack(),
      // Asked live, not device.getCurrentState() (the library's event
      // cache): this path runs exactly when events are behind. After a
      // playlist rebuilt the queue, the speaker sent its PLAYING event
      // 4-8 s late (hardware-observed) and the Play button showed paused
      // all that time.
      liveTransportState(device, roomName).then((s) => s || device.getCurrentState()),
      device.getPlayMode().catch((err) => {
        debugLog.warn('sonos', `getPlayMode() failed for ${roomName}: ${err.message}`);
        readFailed = true;
        return 'NORMAL';
      }),
      device.avTransportService().GetCrossfadeMode().then((r) => Boolean(Number(r.CrossfadeMode))).catch((err) => {
        debugLog.warn('sonos', `GetCrossfadeMode() failed for ${roomName}: ${err.message}`);
        readFailed = true;
        return false;
      }),
      device.avTransportService().GetRemainingSleepTimerDuration().then((r) => parseHmsToSeconds(r.RemainingSleepTimerDuration)).catch((err) => {
        warnSleepTimerFailed(roomName, err);
        return 0;
      })
    ]);
    if (verifyAgainst) {
      const liveMedia = await liveMediaForCheck;
      // Skipped (and retried next lookup) when a read failed or an event
      // arrived meanwhile -- neither says anything about the event state.
      if (!readFailed && liveMedia && verifyAgainst.st.seq === verifyAgainst.seq) {
        if (verifyAgainst.playMode === playMode && verifyAgainst.crossfade === crossfadeOn
          && verifyAgainst.transportUri === liveMedia.CurrentURI) {
          verifyAgainst.st.verifiedAt = Date.now();
        } else {
          markEventTransportStale(device, roomName, 'spot check: play mode/crossfade/transport differ from the speaker');
          if (eventsQuiet()) ensureSubscribed(device, roomName, 'event state failed spot check');
        }
      }
    }
    const { shuffle: shuffleOn, repeat: repeatMode } = decomposePlayMode(playMode);
    if (looksLikeJunkText(track.title)) track.title = '';
    if (looksLikeJunkText(track.artist)) track.artist = '';
    if (looksLikeJunkText(track.album)) track.album = '';

    // Source line: identifies WHERE the audio is coming from, since
    // title/artist alone don't cover this -- confirmed useful in
    // practice (a room playing Line-In shows blank title/artist with no
    // other indication anything is even playing). TrackURI reliably
    // carries either a sid= service ID (same pattern as Favorites) or,
    // for Line-In, the UUID of whichever room's input is the actual
    // source (not necessarily this room -- Line-In can be relayed from
    // elsewhere).
    let sourceLine = null;
    let sourceService = null; // drives the last-resort artwork (the service icon)
    let stationArtUrl = null; // the favorite's own artwork, if it has any
    let lineInDeviceName = null;
    const playlistContext = playlistContextFor(roomName, track);
    if (track.uri) {
      if (track.uri.startsWith('x-rincon-stream:')) {
        const uuid = track.uri.replace('x-rincon-stream:', '').split('?')[0].replace(/:\d+$/, '');
        const originRoom = await getRoomNameByUUID(uuid);
        sourceLine = originRoom ? `Line-In - ${originRoom}` : 'Line-In';
        if (originRoom) lineInDeviceName = await getLineInCurrentName(originRoom);
      } else if (track.uri.startsWith('x-sonos-htastream:')) {
        sourceLine = 'TV';
      } else if (playlistContext && playlistContext.local) {
        sourceLine = `Local Library - ${playlistContext.title}`;
      } else if (playlistContext) {
        const serviceMap = await loadServiceNameMap();
        const trackServiceLabel = deriveServiceLabel(null, track.uri, serviceMap);
        sourceLine = `Playlist - ${playlistContext.title}${trackServiceLabel ? ` - ${trackServiceLabel}` : ''}`;
        sourceService = trackServiceLabel || null;
      } else {
        const serviceMap = await loadServiceNameMap();
        const serviceLabel = deriveServiceLabel(track, track.uri, serviceMap);
        // Resolved first and regardless of serviceLabel: stations like
        // "80s80s" have URIs that don't name a service at all, but are
        // still saved favorites.
        const fav = await resolveRoomFavorite(roomName);
        sourceService = (fav && groupLabelFor(fav)) || serviceLabel || null;
        if (fav) {
          sourceLine = favoriteSourceLine(fav, favoritesCache.items || []);
          stationArtUrl = fav.albumArtUrl || null;
        } else if (serviceLabel) {
          const stationToken = extractStationToken(track.uri);
          const stationName = await findStationNameFromFavorites(roomName, stationToken);
          sourceLine = stationName ? `${serviceLabel} - ${stationName}` : serviceLabel;
        }
      }
    }

    // Confirmed via real testing: Sonos returns genuinely empty
    // TrackMetaData for queue-based playback (unlike direct-stream
    // playback used everywhere else in this app), even though we sent
    // real metadata when building the queue. track.uri survives even
    // without it, so cross-referencing against the playlist's own
    // track list (which we already fetched to build the queue) recovers
    // the real title/artist/album/art.
    if (playlistContext && !track.title) {
      const queued = playlistContext.track;
      track.title = queued.title || '';
      track.artist = queued.artist || '';
      track.album = queued.album || '';
      track.albumArtURL = queued.albumArtUrl;
    }

    // Positive queue confirmation for playback the panel didn't start
    // itself (Play Now / queue-panel jumps / the phone app): neither
    // context is set and track.uri is the media file's URL, but the
    // coordinator's AVTransport URI says definitively whether a queue
    // is playing -- and a queue can always be shuffled. Costs one
    // GetMediaInfo, and only on the paths where the cheap checks
    // already failed, so streams/radio still end up (correctly)
    // unavailable.
    let shuffleAvailable = isShuffleAvailable(track.uri, playlistContext);
    if (!shuffleAvailable) {
      try {
        shuffleAvailable = await isPlayingFromQueue(coordinatorNameFor(roomName), { fromEvents: true });
      } catch (err) {
        debugLog.warn('sonos', `getNowPlaying(${roomName}): queue-mode check failed: ${err.message}`);
      }
    }

    // "Up Next" for queue-backed playback (which is exactly what
    // shuffleAvailable now means: a playlist/local-album context or a
    // confirmed x-rincon-queue transport). Current track number plus a
    // one-item browse of Q:0 at that 0-based offset IS the following
    // track -- and since S2 physically reorders Q:0 when shuffle is on
    // (hardware-observed), it's the real next in shuffle mode too. At
    // the last track (or radio/direct playback) there's simply no line.
    let nextTrack = null;
    // S1 note: this reading of Q:0 position+1 relies on the S2-observed
    // behavior that shuffle physically reorders the queue; unverified on
    // S1 firmware, so the Up Next line simply doesn't exist there.
    if (shuffleAvailable && SONOS_SYSTEM !== 's1') {
      try {
        const coordName = coordinatorNameFor(roomName);
        // currentTrack() above already was a GetPositionInfo and carries
        // the queue position -- only ask again if it somehow didn't.
        let trackNo = parseInt(track.queuePosition, 10) || 0;
        if (!trackNo) {
          const pos = await device.avTransportService().GetPositionInfo();
          trackNo = parseInt(pos.Track, 10) || 0;
        }
        if (trackNo > 0) {
          // The speaker announces its real next track, so the one-item
          // queue browse is only needed when that came without metadata --
          // or when repeat is on or this is the last track, where the
          // announced "next" (track 1 again, or this same track) isn't the
          // queue's position+1 that Up Next and guardQueueAhead's
          // RemoveTrackFromQueue(trackNo+1) mean.
          let nextItem = null;
          const queueLength = ev ? parseInt(ev.fields.NumberOfTracks, 10) || 0 : 0;
          // With the Local Music Library on, guardQueueAhead may REMOVE the
          // next queue entry, so it gets a live read: right after a Play
          // Next the announced next track can still be the old one, and
          // the wrong entry would go.
          const eventNextIsQueueNext = ev && repeatMode !== 'all' && repeatMode !== 'one' && trackNo < queueLength
            && !localScanner.getDatabase();
          if (eventNextIsQueueNext && ev.next && ev.next.title) {
            nextItem = { title: ev.next.title, artist: ev.next.artist || '', uri: ev.fields['r:NextTrackURI'] || null };
          } else {
            // The same few rows the convert-ahead below asks for, so both
            // cost one read; anything that changes the queue drops them.
            const { items } = await getQueuePage(coordName, trackNo, PREWARM_AHEAD);
            nextItem = items && items[0];
          }
          if (nextItem && nextItem.title) {
            nextTrack = { title: nextItem.title, artist: nextItem.artist || '' };
          }
          if (state === 'playing') guardQueueAhead(roomName, device, track.uri, trackNo, nextItem);
          if (state === 'playing') prewarmQueueAhead(roomName, coordName, track.uri, trackNo);
        }
      } catch (err) { /* no next line, no drama */ }
    }

    return {
      title: track.title || '',
      artist: lineInDeviceName || track.artist || '',
      lineInDeviceName,
      album: track.album || '',
      // Preference: the song's own cover, then the station/favorite's
      // artwork; the client falls back to the service icon after that.
      albumArtUrl: artProxy.repairSpeakerUrl(track.albumArtURL || stationArtUrl) || null,
      sourceService,
      playing: isPlayingState(state),
      position: track.position || 0,
      duration: track.duration || 0,
      playMode,
      shuffleOn,
      shuffleAvailable,
      repeatMode: typeof repeatMode !== 'undefined' ? (repeatMode === 'none' ? 'off' : repeatMode) : 'off',
      nextTrack,
      crossfadeOn,
      sleepTimerRemainingSeconds,
      sourceLine
    };
  } catch (err) {
    debugLog.warn('sonos', `getNowPlaying(${roomName}) failed: ${err.message}`);
    return null;
  }
}

// One getNowPlaying() is 5-8 SOAP calls to the speaker, and a single
// play used to trigger 6-9 of them per open screen (socket signals, the
// tap handler's own refresh, poll broadcasts) that piled up behind the
// speaker's TRANSITIONING state -- 2-3 s each on the wall panel. Callers
// asking for the same room now share one in-flight lookup, and a finished
// result is reused for NOW_PLAYING_CACHE_MS. invalidateNowPlaying() drops
// the entry whenever something changes (actions, AVTransport/PlayState
// events), so a fresh question is never answered with pre-change state;
// anyone already waiting on the old lookup still gets it, which is fine
// -- it was asked before the change.
const NOW_PLAYING_CACHE_MS = 500;
const nowPlayingShared = new Map(); // lowercased room -> { promise, pending, at }

function invalidateNowPlaying(roomName) {
  if (roomName == null) {
    nowPlayingShared.clear();
    mediaInfoShared.clear();
  } else {
    nowPlayingShared.delete(String(roomName).toLowerCase());
    nowPlayingShared.delete(String(coordinatorNameFor(roomName)).toLowerCase());
    // Media info is per coordinator; a member's event can stand for it.
    mediaInfoShared.delete(String(roomName).toLowerCase());
    mediaInfoShared.delete(String(coordinatorNameFor(roomName)).toLowerCase());
  }
}

function getNowPlayingShared(roomName) {
  const key = String(coordinatorNameFor(roomName) || '').toLowerCase();
  const cached = nowPlayingShared.get(key);
  if (cached && (cached.pending || Date.now() - cached.at < NOW_PLAYING_CACHE_MS)) return cached.promise;
  // asOf = when the lookup STARTED, so clients can drop a result that is
  // older than one they've already shown (a push and a fetch can cross).
  const entry = { pending: true, at: Date.now(), promise: null };
  const startedAt = entry.at;
  entry.promise = getNowPlaying(roomName).then(
    (track) => {
      entry.pending = false;
      entry.at = Date.now();
      // Nothing to share for an unknown room (or a failed lookup) -- and
      // keeping it would let arbitrary /nowplaying/<name> requests grow
      // the map until the next action clears it.
      if (!track && nowPlayingShared.get(key) === entry) nowPlayingShared.delete(key);
      return track ? { ...track, asOf: startedAt } : track;
    },
    (err) => {
      if (nowPlayingShared.get(key) === entry) nowPlayingShared.delete(key);
      throw err;
    }
  );
  nowPlayingShared.set(key, entry);
  return entry.promise;
}

async function play(roomName) {
  if (usingMock) {
    mockState.nowPlaying[roomName] = mockState.nowPlaying[roomName] || {};
    mockState.nowPlaying[roomName].playing = true;
    return;
  }
  const device = controlDevice(roomName);
  if (!device) return;
  await guarded(`play(${roomName})`, () => device.play());
}

async function pause(roomName) {
  if (usingMock) {
    mockState.nowPlaying[roomName] = mockState.nowPlaying[roomName] || {};
    mockState.nowPlaying[roomName].playing = false;
    return;
  }
  const device = controlDevice(roomName);
  if (!device) return;
  await guarded(`pause(${roomName})`, () => device.pause());
}

async function next(roomName) {
  if (usingMock) return;
  roomName = coordinatorNameFor(roomName);
  const device = findDevice(roomName);
  if (!device) return;
  await guarded(`next(${roomName})`, () => device.next());
  skipPastIncompatibleInBackground(roomName, device, 'next');
}

// The incompatible-track check waits 600 ms and asks the speaker what it
// landed on -- it used to run BEFORE the tap got its answer, adding ~0.7 s
// to every skip. It only matters for Local Music Library files, so it now
// runs after the response, and not at all when that library is off (no
// scanner database = nothing is ever marked incompatible; checking the DB
// handle is also cheaper than localLibrary.isEnabled()'s stat of the
// music folder, which can hang on a dead network mount).
//
// Answering first widens the window in which getNowPlaying's
// guardQueueAhead can see the same incompatible track and skip as well
// (two skips = a playable track skipped). Stamping its throttle and a
// per-room in-flight flag keeps it to one skipper at a time.
const backgroundSkipInFlight = new Set();
function skipPastIncompatibleInBackground(roomName, device, direction) {
  if (!localScanner.getDatabase()) return;
  if (backgroundSkipInFlight.has(roomName)) return;
  backgroundSkipInFlight.add(roomName);
  incompatibleSkipAt.set(roomName, Date.now());
  skipPastIncompatible(roomName, device, direction)
    .catch((err) => debugLog.warn('sonos', `${direction}(${roomName}): incompatible-track check failed: ${err.message}`))
    .finally(() => {
      backgroundSkipInFlight.delete(roomName);
      incompatibleSkipAt.set(roomName, Date.now());
    });
}

async function previous(roomName) {
  if (usingMock) return;
  roomName = coordinatorNameFor(roomName);
  const device = findDevice(roomName);
  if (!device) return;
  await guarded(`previous(${roomName})`, async () => {
    try {
      await device.previous();
    } catch (err) {
      // Refused on the first song of the queue: play that from the start.
      if (!/^x-rincon-queue:/.test(await transportUriOf(device).catch(() => ''))) throw err;
      await device.seek(0).catch(() => { throw err; });
    }
  });
  skipPastIncompatibleInBackground(roomName, device, 'previous');
}

async function transportUriOf(device) {
  const info = await withTimeout(device.avTransportService().GetMediaInfo({ InstanceID: 0 }), DEVICE_CALL_TIMEOUT_MS, 'GetMediaInfo');
  return String((info && info.CurrentURI) || '');
}

// To another point in the song that is playing.
async function seek(roomName, seconds) {
  const to = Math.max(0, Math.floor(Number(seconds)));
  if (!Number.isFinite(to)) throw new Error('seek needs a number of seconds');
  if (usingMock) {
    const now = mockState.nowPlaying[roomName];
    if (now) now.position = Math.min(to, now.duration || 0);
    return;
  }
  const device = controlDevice(roomName);
  if (!device) throw new Error(`${roomName} is not available`);
  await guarded(`seek(${roomName})`, () => withTimeout(device.seek(to), DEVICE_CALL_TIMEOUT_MS, 'seek'));
}

async function setVolume(roomName, vol) {
  const clamped = Math.max(0, Math.min(100, Math.round(vol)));
  if (usingMock) {
    const room = mockState.rooms.find((r) => r.name === roomName);
    if (room) room.volume = clamped;
    return;
  }
  const device = findDevice(roomName);
  if (!device) return;
  // A member's own level moves its group's volume too (see getGroupVolume).
  invalidateGroupVolume(roomName);
  await guarded(`setVolume(${roomName})`, () => device.setVolume(clamped));
  invalidateGroupVolume(roomName);
}

// Real mute (SetMute), not just setting volume to 0 -- preserves the
// underlying volume level so unmuting restores it, matching how the
// mute button is expected to behave. Mirrors the existing
// solo-room-vs-group volume pattern exactly.
async function setMute(roomName, muted) {
  if (usingMock) return;
  const device = findDevice(roomName);
  if (!device) return;
  await guarded(`setMute(${roomName})`, () => device.setMuted(muted));
}

async function setGroupMute(roomName, muted) {
  if (usingMock) return;
  const device = controlDevice(roomName);
  if (!device) return;
  invalidateGroupVolume(roomName);
  await guarded(`setGroupMute(${roomName})`, async () => {
    const groupRendering = new Services.GroupRenderingControl(device.host, device.port);
    await groupRendering.SetGroupMute(muted);
  });
}

async function setPlayMode(roomName, mode) {
  if (usingMock) {
    if (mockState.nowPlaying[roomName]) mockState.nowPlaying[roomName].playMode = mode;
    return;
  }
  const device = controlDevice(roomName);
  if (!device) return;
  await guarded(`setPlayMode(${roomName}, ${mode})`, () => device.setPlayMode(mode));
}

// Shuffle is exposed as a simple on/off toggle in the UI, but Sonos
// combines it with repeat into one enum (see decomposePlayMode/
// composePlayMode above) -- so toggling it needs to read the CURRENT
// mode first and preserve whatever repeat setting was already active,
// rather than always resetting to a fixed mode.
async function setShuffle(roomName, enabled) {
  if (usingMock) {
    if (mockState.nowPlaying[roomName]) {
      const { repeat } = decomposePlayMode(mockState.nowPlaying[roomName].playMode || 'NORMAL');
      mockState.nowPlaying[roomName].playMode = composePlayMode(enabled, repeat);
    }
    return;
  }
  const device = controlDevice(roomName);
  if (!device) return;
  await onChain(`mode:${coordinatorNameFor(roomName)}`, () => guarded(`setShuffle(${roomName})`, async () => {
    const currentMode = await device.getPlayMode();
    const { repeat } = decomposePlayMode(currentMode);
    await device.setPlayMode(composePlayMode(enabled, repeat));
  }));
  invalidateQueue(roomName); // the speaker reorders its queue
}

// Repeat is the second axis of the same PlayMode string shuffle lives
// in (NORMAL / REPEAT_ALL / REPEAT_ONE and their SHUFFLE_* twins) --
// so like setShuffle, this reads the current mode and recomposes,
// preserving whatever shuffle state is active. Applies to anything
// queue-backed, which includes playlists (they play THROUGH the queue).
async function setRepeat(roomName, mode) {
  const repeat = mode === 'all' ? 'all' : (mode === 'one' ? 'one' : 'none');
  if (usingMock) {
    if (mockState.nowPlaying[roomName]) {
      const { shuffle } = decomposePlayMode(mockState.nowPlaying[roomName].playMode || 'NORMAL');
      mockState.nowPlaying[roomName].playMode = composePlayMode(shuffle, repeat);
    }
    return;
  }
  const device = controlDevice(roomName);
  if (!device) return;
  await onChain(`mode:${coordinatorNameFor(roomName)}`, () => guarded(`setRepeat(${roomName}, ${repeat})`, async () => {
    const currentMode = await device.getPlayMode();
    const { shuffle } = decomposePlayMode(currentMode);
    await device.setPlayMode(composePlayMode(shuffle, repeat));
  }));
}

async function setCrossfade(roomName, enabled) {
  if (usingMock) return;
  const device = controlDevice(roomName);
  if (!device) return;
  await guarded(`setCrossfade(${roomName})`, () =>
    device.avTransportService().SetCrossfadeMode({ InstanceID: 0, CrossfadeMode: enabled ? '1' : '0' })
  );
}

// minutes <= 0 cancels the timer (empty string per the UPnP spec for
// this action). Otherwise converts to the "H:MM:SS" duration string
// ConfigureSleepTimer expects.
async function setSleepTimer(roomName, minutes) {
  if (usingMock) return;
  const device = controlDevice(roomName);
  if (!device) return;
  const duration = minutes > 0 ? secondsToHms(minutes * 60) : '';
  await guarded(`setSleepTimer(${roomName})`, () => device.configureSleepTimer(duration));
  // Don't rely on the generation bump alone; ask afresh next lookup.
  sleepTimerByDevice.delete(device);
}

// Bass/treble range -10 to +10 per the UPnP spec, clamped defensively
// here rather than trusting whatever the client sent.
async function getRoomSettings(roomName) {
  if (usingMock) return { bass: 0, treble: 0, loudness: true, crossfade: false };
  const device = findDevice(roomName);
  if (!device) return null;
  // A failed read fails the request: shown as 0, the next nudge of a slider
  // would have thrown away the room's real setting.
  const [bass, treble, loudness, crossfade] = await Promise.all([
    device.renderingControlService().GetBass(),
    device.renderingControlService().GetTreble(),
    device.renderingControlService().GetLoudness(),
    (controlDevice(roomName) || device).avTransportService().GetCrossfadeMode().then((r) => Boolean(Number(r.CrossfadeMode)))
  ]);
  return { bass, treble, loudness: Boolean(loudness), crossfade };
}

async function setBass(roomName, value) {
  if (usingMock) return;
  const device = findDevice(roomName);
  if (!device) return;
  const clamped = Math.max(-10, Math.min(10, Math.round(value)));
  await guarded(`setBass(${roomName})`, () => device.renderingControlService().SetBass(clamped));
}

async function setTreble(roomName, value) {
  if (usingMock) return;
  const device = findDevice(roomName);
  if (!device) return;
  const clamped = Math.max(-10, Math.min(10, Math.round(value)));
  await guarded(`setTreble(${roomName})`, () => device.renderingControlService().SetTreble(clamped));
}

async function setLoudness(roomName, enabled) {
  if (usingMock) return;
  const device = findDevice(roomName);
  if (!device) return;
  await guarded(`setLoudness(${roomName})`, () => device.renderingControlService().SetLoudness(enabled));
}

// Not the library's joinGroup(): that RETURNS an error object instead of
// throwing when it can't find the room, which counted as "joined".
async function groupTarget(coordinatorName) {
  const uuid = findDevice(coordinatorName) && await getDeviceUUID(coordinatorName);
  if (!uuid) throw Object.assign(new Error(`${coordinatorName} is not answering, so nothing can be grouped with it`), { leadMissing: true });
  return `x-rincon:${uuid}`;
}
async function joinRoom(memberName, target) {
  const member = findDevice(memberName);
  if (!member) throw new Error(`${memberName} not found`);
  await withTimeout(member.setAVTransportURI({ uri: target, onlySetUri: true }), DEVICE_CALL_TIMEOUT_MS, `join(${memberName})`);
}

// A saved group: the first room leads, the others join it. Only the rooms it
// names are moved, plus whoever was in the lead's group and isn't in this
// one. A room that is off is skipped, also when it should have led; the saved
// group itself stays as it is, so the room is back in it next time.
async function groupRooms(roomNames) {
  const names = [...new Set(roomNames || [])];
  if (names.length < 2) return { coordinator: names[0] || null, succeeded: [], failed: [] };
  if (usingMock) {
    await setGroupMembers(names[0], names.slice(1));
    return { coordinator: names[0], succeeded: names.slice(1), failed: [] };
  }
  // Rooms that answer first, in the order given: the first that can, leads.
  const off = (n) => !findDevice(n) || lastReachable.get(findDevice(n)) === false;
  const leads = [...names.filter((n) => !off(n)), ...names.filter(off)];
  const missing = names.filter((n) => !findDevice(n));
  for (let i = 0; ; i++) {
    const lead = leads[i];
    const wanted = names.filter((n) => n !== lead);
    try {
      const { failed } = await setGroupMembers(lead, wanted.filter((n) => !missing.includes(n)));
      const notIn = wanted.filter((n) => missing.includes(n) || failed.includes(n));
      return { coordinator: lead, succeeded: wanted.filter((n) => !notIn.includes(n)), failed: notIn };
    } catch (err) {
      // Nothing has been changed when the lead turns out not to answer.
      if (!err.leadMissing || i === leads.length - 1) throw err;
    }
  }
}

// Immediately reflects an intended topology change in the cache, ahead
// of the real poll confirming it -- Sonos's own join/leave settling can
// take anywhere from under a second to (per Sonos's own community
// reports) upwards of 15-30 seconds on a slow/congested network, which
// is outside our control. Patching the cache now means the room list
// visually updates the instant the action is requested rather than
// waiting on that settling time; the full poll that follows (triggered
// right after, in index.js) then corrects this if reality ends up
// differing (e.g. a join actually failed).
function patchCoordinatorOptimistically(roomNames, newCoordinatorName) {
  if (usingMock) {
    roomNames.forEach((name) => {
      const room = mockState.rooms.find((r) => r.name === name);
      if (room) room.coordinator = newCoordinatorName;
    });
    return;
  }
  topologySeq++;
  invalidateGroupVolume(null);
  roomNames.forEach((name) => {
    lastCoordinatorMap[name] = newCoordinatorName;
    const existing = lastRoomsByName.get(name);
    if (existing) lastRoomsByName.set(name, { ...existing, coordinator: newCoordinatorName });
  });
}

// Synchronous, no network calls -- just whatever the cache currently
// holds. Used for the immediate broadcast right after an optimistic
// patch (see patchCoordinatorOptimistically), not for anything that
// needs genuinely fresh data.
function getLastKnownRooms() {
  if (searching) return [];
  if (usingMock) return [...mockState.rooms].sort((a, b) => a.name.localeCompare(b.name));
  return sanitizeRoomsForClient([...lastRoomsByName.values()].sort((a, b) => a.name.localeCompare(b.name)));
}

// Sets the EXACT membership of the group anchored on `anchorName` --
// the Group Rooms dialog's Done action, and saved groups. This moves
// ONLY the named rooms: current members absent from `memberNames` are ungrouped one by one,
// and named rooms join the anchor -- physically pulling a room out of
// some other group leaves that group's remaining members intact, which
// is the official-app behavior the dialog mimics. The clicked room is
// ALWAYS the coordinator, ending the old flow's anchor lottery where
// the alphabetically-privileged room kept winning the group header.
async function setGroupMembers(anchorName, memberNames) {
  const desired = new Set((memberNames || []).filter((n) => n && n !== anchorName));
  if (usingMock) {
    mockState.rooms.forEach((r) => {
      if (r.name === anchorName || desired.has(r.name)) r.coordinator = anchorName;
      else if (r.coordinator === anchorName) r.coordinator = r.name;
    });
    return { added: [...desired], removed: [], failed: [] };
  }
  const target = desired.size > 0 ? await groupTarget(anchorName) : null;
  // The anchor follows another room right now: rooms can't join a follower.
  if (desired.size > 0 && (lastCoordinatorMap[anchorName] || anchorName) !== anchorName) {
    await ungroupRoom(anchorName);
    patchCoordinatorOptimistically([anchorName], anchorName);
  }
  // A room that leads other rooms leaves them first, so they play on.
  const leads = [...desired].filter((n) => Object.keys(lastCoordinatorMap)
    .some((m) => m !== n && lastCoordinatorMap[m] === n && m !== anchorName && !desired.has(m)));
  await Promise.all(leads.map(async (n) => {
    if ((await ungroupRoom(n)).reachable) patchCoordinatorOptimistically([n], n);
  }));
  // Asked for by name, so an ungroup from a moment ago no longer counts.
  [anchorName, ...desired].forEach(clearUngroupIntent);
  const current = new Set();
  Object.keys(lastCoordinatorMap).forEach((name) => {
    if (lastCoordinatorMap[name] === anchorName && name !== anchorName) current.add(name);
  });
  const toRemove = [...current].filter((n) => !desired.has(n));
  const toAdd = [...desired].filter((n) => !current.has(n));

  await Promise.all(toRemove.map((name) => ungroupRoom(name))); // never throws; unreachable rooms handled inside
  const removed = toRemove;
  const results = await Promise.allSettled(
    toAdd.map((name) => guarded(`setGroupMembers(${name} -> ${anchorName})`, () => joinRoom(name, target)))
  );
  const added = [];
  const failed = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') added.push(toAdd[i]);
    else {
      failed.push(toAdd[i]);
      debugLog.warn('sonos', `setGroupMembers: ${toAdd[i]} did not join -- ${r.reason && r.reason.message}`);
    }
  });
  // Same optimistic-patch strategy as the /group route: reflect intent
  // now, let the ZonesChanged event confirm reality moments later.
  removed.forEach((n) => patchCoordinatorOptimistically([n], n));
  if (added.length > 0) patchCoordinatorOptimistically([anchorName, ...added], anchorName);
  return { added, removed, failed };
}

// The room that led a group has left it: which of the others leads now?
// Until that is known every command for them would go to the room that left.
async function learnNewLead(roomName, members) {
  for (let i = 0; i < 4; i++) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, 300));
    const device = members.map(findDevice).find((d) => d && lastReachable.get(d) !== false);
    if (!device) return;
    const groups = await withTimeout(device.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups').catch(() => null);
    const map = groups && absorbTopology(groups);
    if (!map || !members.some((n) => map[n] && map[n] !== roomName)) continue;
    members.forEach((n) => { if (map[n] && map[n] !== roomName) patchCoordinatorOptimistically([n], map[n]); });
    return;
  }
}

async function ungroupRoom(roomName) {
  noteUngroupIntent(roomName);
  if (usingMock) {
    const room = mockState.rooms.find((r) => r.name === roomName);
    if (room) room.coordinator = roomName;
    return { reachable: true };
  }
  const device = findDevice(roomName);
  if (!device) return { reachable: true };
  const over = beginHandOver(roomName);
  let left = false;
  try {
    // A song on its way to the queue goes in first.
    if (over && over.fills.length > 0) {
      await withTimeout(onChain(roomName, async () => {}), DEVICE_CALL_TIMEOUT_MS, `queue of ${roomName}`).catch(() => {});
    }
    await withTimeout(device.leaveGroup(), DEVICE_CALL_TIMEOUT_MS, `leaveGroup(${roomName})`);
    left = true;
    if (over) await learnNewLead(roomName, over.members);
    return { reachable: true };
  } catch (err) {
    // Deliberately NOT re-throwing -- a device that's unreachable
    // (unplugged, Wi-Fi dropped) can't actually receive this command,
    // but that shouldn't block the panel from reflecting "ungrouped"
    // locally. Letting this throw was the actual bug: it aborted the
    // route handler before the optimistic UI patch ever ran, leaving
    // the room stuck showing as grouped with no way to remove it.
    debugLog.warn('sonos', `ungroupRoom(${roomName}) failed, likely unreachable: ${err.message}`);
    return { reachable: false };
  } finally {
    if (over) finishHandOver(roomName, over, left).catch((err) => debugLog.warn('sonos', `ungroupRoom(${roomName}): ${err.message}`));
  }
}

// ---------------------------------------------------------------------
// Generic recursive source browsing
// ---------------------------------------------------------------------

function toArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

// Lazy-loaded cache mapping Sonos's numeric service IDs (the `sid=`
// parameter embedded in favorite/track URIs) to human-readable names --
// e.g. sid=236 -> "Pandora". Built from the same ListAvailableServices
// catalog call tried earlier for browsing (which didn't work out for
// that purpose since it returns Sonos's whole global catalog, not just
// linked services) -- repurposed here since for LABELING, the global
// catalog is exactly what's needed: it's just a lookup table from
// number to name, and every sid in a real favorite's URI will be in it
// regardless of whether that service happens to be linked to this
// household.
let serviceNameById = null;
let serviceNamesLoading = null;
let serviceNamesFailedAt = 0;

function loadServiceNameMap() {
  if (serviceNameById) return Promise.resolve(serviceNameById);
  if (serviceNamesLoading) return serviceNamesLoading;
  const device = anyDevice();
  // One failed load used to leave every label empty until a restart.
  if (!device || Date.now() - serviceNamesFailedAt < 60 * 1000) return Promise.resolve({});
  serviceNamesLoading = (async () => {
    try {
      const musicServices = new Services.MusicServices(device.host, device.port);
      const raw = await musicServices.ListAvailableServices({});
      const parsed = await Helpers.ParseXml(raw.AvailableServiceDescriptorList);
      const map = {};
      toArray(parsed && parsed.Services && parsed.Services.Service).forEach((svc) => {
        if (svc.Id && svc.Name) map[svc.Id] = svc.Name;
      });
      serviceNameById = map;
      debugLog.info('sonos', `Loaded ${Object.keys(map).length} service ID->name mappings for favorite/track labeling`);
      return map;
    } catch (err) {
      serviceNamesFailedAt = Date.now();
      debugLog.warn('sonos', `Could not load service name map for labeling: ${err.message}`);
      return {};
    } finally {
      serviceNamesLoading = null;
    }
  })();
  return serviceNamesLoading;
}

// Sonos embeds a station's unique token (e.g. "ST:95833435624461523") in
// BOTH a Favorite's stream URI and the currently-playing track's own
// URI -- confirmed via real playback data showing the identical token
// number in both places for the same station. Extracting it lets us
// cross-reference "what's playing right now" against Favorites to find
// its real name, since GetMediaInfo (tried first) came back with an
// empty CurrentURIMetaData and wasn't usable for this.
function extractStationToken(uri) {
  if (!uri) return null;
  const match = String(uri).match(/ST(?:%3a|:)+(\d+)/i);
  return match ? match[1] : null;
}

// Stale-while-revalidate, same pattern as getPlaylists() below: instant
// from cache (even if a bit stale) while refreshing in the background,
// rather than blocking on a fresh fetch every time. This one function is
// now shared by everything that needs the Favorites list -- previously
// getSourceGroups(), getFavoritesByGroup(), and
// findStationNameFromFavorites() each fetched FV:2 independently with no
// sharing between them at all, plus this specific cache never got a
// startup warm-up. Both fixed now, mirroring the Playlists cache.
const FAVORITES_CACHE_MS = 30000;
let favoritesCache = { items: null, at: 0, refreshing: false };
let lastFavoriteLabelsLogged = null; // only log label list when it changes

// ---------------------------------------------------------------------
// Household service accounts -- Sonos supports multiple logins of the
// same service (three Pandora accounts, say); each favorite's URI
// carries sn=<serial> naming which one it belongs to, and the speakers
// expose a local endpoint mapping serials to account nicknames. Labeled
// favorites let each person pick THEIR station, which matters because
// the one-stream-per-account limit is service-side: two rooms on the
// same Pandora account stop each other no matter which app drives them.
// ---------------------------------------------------------------------
let accountsCache = { map: null, at: 0 };
const ACCOUNTS_CACHE_MS = 10 * 60 * 1000;

function fetchAccountsXml(host) {
  return new Promise((resolve, reject) => {
    const req = require('http').get({ host, port: 1400, path: '/status/accounts', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

async function getHouseholdAccounts() {
  if (accountsCache.map && Date.now() - accountsCache.at < ACCOUNTS_CACHE_MS) return accountsCache.map;
  const map = {};
  try {
    const device = anyDevice();
    if (!device) return map;
    const xml = await fetchAccountsXml(device.host);
    // <Account Type="60423" SerialNum="1" ...><UN>user@x</UN><NN>Nick</NN></Account>
    const accountRe = /<Account\b([^>]*)>([\s\S]*?)<\/Account>/g;
    let m;
    while ((m = accountRe.exec(xml)) !== null) {
      const attrs = m[1];
      const inner = m[2];
      const type = (attrs.match(/Type="(\d+)"/) || [])[1];
      const serial = (attrs.match(/SerialNum="(\d+)"/) || [])[1];
      if (!type || serial === undefined) continue;
      const nn = (inner.match(/<NN>([^<]*)<\/NN>/) || [])[1];
      const un = (inner.match(/<UN>([^<]*)<\/UN>/) || [])[1];
      map[`${type}:${serial}`] = (nn && nn.trim()) || (un && un.trim()) || `Account ${serial}`;
    }
    accountsCache = { map, at: Date.now() };
  } catch (err) {
    // Endpoint unavailable (locked-down firmware, etc.) -- sn-only
    // fallback labels still get applied by the enrichment below.
    debugLog.warn('sonos', `getHouseholdAccounts failed: ${err.message}`);
    accountsCache = { map, at: Date.now() };
  }
  return map;
}

// Attaches sid/sn/groupTitle to each favorite WITHOUT touching
// serviceLabel (mutating it broke the service-icon mapping and split
// "Pandora" / "Pandora Playlist" groups). The group title for a
// service id is the SHORTEST label its favorites carry -- Sonos's own
// r:description varies per favorite type ("Pandora" vs "Pandora
// Playlist"), and the shortest is the service's plain name.
async function attachAccountInfo(items) {
  const sidTitles = new Map();
  const enriched = items.map((item) => {
    const sid = (String(item.uri || '').match(/[?&]sid=(\d+)/) || [])[1];
    const sn = (String(item.uri || '').match(/[?&]sn=(\d+)/) || [])[1];
    if (!sid) return item;
    const label = item.serviceLabel || 'Other';
    if (!sidTitles.has(sid) || label.length < sidTitles.get(sid).length) sidTitles.set(sid, label);
    return { ...item, sid, sn };
  });
  getHouseholdAccounts().catch(() => {}); // warm the nickname fallback quietly
  return enriched.map((item) => (item.sid ? { ...item, groupTitle: sidTitles.get(item.sid) } : item));
}

// One read at a time, shared by everyone who asks. A read belongs to the
// cache object it was started for: replaced meanwhile (a favorite changed),
// its answer is handed back but not kept.
function refreshFavoritesCache(roomName) {
  const cache = favoritesCache;
  if (cache.refreshing) return cache.refreshing;
  cache.refreshing = (async () => {
    try {
      const items = await attachAccountInfo(await browseContainer(roomName, 'FV:2'));
      const rawLabels = [...new Set(items.map((i) => i.serviceLabel).filter(Boolean))];
      const labelLine = rawLabels.join(' | ') || '(none)';
      if (labelLine !== lastFavoriteLabelsLogged) {
        lastFavoriteLabelsLogged = labelLine;
        debugLog.info('sonos', `Favorite service labels (raw from Sonos): ${labelLine}`);
      }
      if (favoritesCache === cache) favoritesCache = { items, at: Date.now(), refreshing: false };
      return items;
    } catch (err) {
      cache.refreshing = false;
      debugLog.warn('sonos', `refreshFavoritesCache failed: ${err.message}`);
      if (cache.items) return cache.items;
      throw err; // nothing to show: an error, not "no favorites"
    }
  })();
  return cache.refreshing;
}

async function getFavorites(roomName) {
  if (!favoritesCache.items) return refreshFavoritesCache(roomName);
  const { items, at } = favoritesCache;
  if (Date.now() - at > FAVORITES_CACHE_MS) refreshFavoritesCache(roomName).catch(() => {}); // serve stale, refresh quietly
  return items;
}

async function findStationNameFromFavorites(roomName, stationToken) {
  if (!stationToken) return null;
  try {
    const items = await getFavorites(roomName);
    const match = items.find((f) => f.uri && extractStationToken(f.uri) === stationToken);
    return match ? match.title : null;
  } catch (err) {
    debugLog.warn('sonos', `findStationNameFromFavorites(${roomName}) failed: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------
// Which favorite is a room playing? Used for the source line ("Pandora -
// Juicy M Radio - Albert's Favorites") and the in-use markers.
// ---------------------------------------------------------------------
function uriIdentity(uri) {
  const s = String(uri || '');
  let base = s.split('?')[0].replace(/^[a-z0-9-]+:/i, '');
  try { base = decodeURIComponent(base); } catch (err) { /* keep raw */ }
  return {
    base: base.toLowerCase(),
    sid: (s.match(/[?&]sid=(\d+)/) || [])[1] || null,
    sn: (s.match(/[?&]sn=(\d+)/) || [])[1] || null
  };
}

function sameFavoriteUri(a, b) {
  const x = uriIdentity(a);
  const y = uriIdentity(b);
  if (!x.base || x.base !== y.base) return false;
  if (x.sid && y.sid && x.sid !== y.sid) return false;
  return !x.sn || !y.sn || x.sn === y.sn; // same station on two logins = two different favorites
}

function isMultiAccountGroup(favorites, groupTitle) {
  const sns = new Set(favorites.filter((f) => groupLabelFor(f) === groupTitle && f.sn !== undefined).map((f) => f.sn));
  return sns.size > 1;
}

// Returns the favorites-list entry the room's coordinator is playing, or
// null. Radio/station favorites match the transport URI directly;
// queue-backed favorites fall back to the remembered context.
const FAVORITE_CONTEXT_GRACE_MS = 10000;
async function resolveRoomFavorite(roomName) {
  const coordName = coordinatorNameFor(roomName);
  const device = findDevice(coordName);
  if (!device) return null;
  const favorites = favoritesCache.items || [];
  if (favorites.length === 0) return null;
  try {
    const media = await getMediaInfoShared(coordName, { fromEvents: true });
    const transportUri = media && media.CurrentURI;
    if (!transportUri) return null;
    const direct = favorites.find((f) => f.uri && sameFavoriteUri(f.uri, transportUri));
    if (direct) return direct;
    if (!transportUri.startsWith('x-rincon-queue:')) {
      // Some stations come back under a different URI than the saved
      // favorite; their station title in the metadata still matches.
      const rawTitle = (String(media.CurrentURIMetaData || '').match(/<dc:title>([^<]*)<\/dc:title>/) || [])[1];
      const title = rawTitle && rawTitle.replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"').trim().toLowerCase();
      if (title) {
        const byTitle = favorites.find((f) => f.uri && String(f.title || '').trim().toLowerCase() === title);
        if (byTitle) return byTitle;
      }
    }
    if (!transportUri.startsWith('x-rincon-queue:')) {
      // Left queue mode -- whatever we remembered is over. Except in the
      // first seconds after the panel itself started a favorite: the
      // event-fed transport URI can still show what played before, and
      // dropping the context then would lose the label for good.
      const ctx = roomFavoriteContext.get(coordName);
      if (!ctx || Date.now() - (ctx.at || 0) > FAVORITE_CONTEXT_GRACE_MS) roomFavoriteContext.delete(coordName);
    }
    if (transportUri.startsWith('x-rincon-queue:')) {
      const ctx = roomFavoriteContext.get(coordName);
      if (!ctx) return null;
      // The queue may have been filled with something else since, from the
      // Sonos app or song by song: a song of another service, or one of our
      // own files, isn't that favorite.
      const ev = ctx.sid && Date.now() - (ctx.at || 0) > FAVORITE_CONTEXT_GRACE_MS ? eventTransportState(device) : null;
      const song = String((ev && ev.fields.CurrentTrackURI) || '');
      const songSid = (song.match(/[?&]sid=(\d+)/) || [])[1];
      if (songSid ? songSid !== ctx.sid : /^x-file-cifs:|\/(stream|transcode)\//i.test(song)) return null;
      return favorites.find((f) => f.uri && sameFavoriteUri(f.uri, ctx.uri)) || null;
    }
  } catch (err) {
    debugLog.warn('sonos', `resolveRoomFavorite(${roomName}) failed: ${err.message}`);
  }
  return null;
}

// "Service - Favorite", plus " - Account" when the service has more than
// one login in this household.
function favoriteSourceLine(fav, favorites) {
  const group = groupLabelFor(fav);
  const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  let line = norm(group) === norm(fav.title) ? fav.title : `${group} - ${fav.title}`;
  if (fav.sid && fav.sn !== undefined && isMultiAccountGroup(favorites, group)) {
    line += ` - ${accountLabelFor(fav.sid, fav.sn)}`;
  }
  return line;
}

// Every coordinator that is currently playing, with the favorite it is
// on. Briefly cached -- the browse screens ask on every open.
let sourcesInUseCache = { items: [], at: 0 };
const unidentifiedLogged = new Map(); // room -> last message, so each case is logged once
async function logUnidentifiedSource(coord) {
  try {
    const device = findDevice(coord);
    if (!device) return;
    const media = await getMediaInfoShared(coord, { fromEvents: true });
    const msg = `${coord} is playing but the panel can't tell which favorite/playlist it is (transport: ${String(media.CurrentURI || '').slice(0, 90)}; started from the panel: ${roomFavoriteContext.has(coord) ? 'favorite' : 'no'})`;
    if (unidentifiedLogged.get(coord) !== msg) {
      unidentifiedLogged.set(coord, msg);
      debugLog.info('sonos', `in-use: ${msg}`);
    }
  } catch (err) { /* diagnostics only */ }
}
async function getSourcesInUse(force) {
  if (usingMock) return [];
  if (!force && Date.now() - sourcesInUseCache.at < 4000) return sourcesInUseCache.items;
  const items = [];
  const seen = new Set();
  for (const room of lastRoomsByName.values()) {
    const coord = room.coordinator || room.name;
    if (seen.has(coord)) continue;
    const coordRoom = lastRoomsByName.get(coord) || room;
    // An unplugged speaker keeps the last state it had.
    if (!coordRoom.playing || coordRoom.reachable === false) continue;
    seen.add(coord);
    const fav = await resolveRoomFavorite(coord);
    const rooms = [...lastRoomsByName.values()].filter((r) => (r.coordinator || r.name) === coord && r.reachable !== false).map((r) => r.name);
    if (!fav) {
      // Playing a Sonos playlist from the panel? Only while the song that is
      // on is one of its songs.
      const ev = eventTransportState(findDevice(coord));
      const ctx = ev ? playlistContextFor(coord, { uri: ev.fields.CurrentTrackURI }) : roomPlaylistContext.get(coord);
      if (!ctx) logUnidentifiedSource(coord);
      else if (/^(SQ:|L:(LOCAL|PLEX)PLAYLIST\u001f)/.test(ctx.id)) items.push({ playlistId: ctx.id, group: 'Playlists', rooms });
      continue;
    }
    items.push({ uri: fav.uri, sid: fav.sid || null, sn: fav.sn, group: groupLabelFor(fav), rooms });
  }
  sourcesInUseCache = { items, at: Date.now() };
  return items;
}

function inUseRoomsFor(inUse, predicate) {
  const rooms = inUse.filter(predicate).flatMap((u) => u.rooms);
  return rooms.length ? [...new Set(rooms)] : null;
}

// description field when present (confirmed real-world example: "Pandora
// Station"), otherwise falls back to pulling the sid= service ID out of
// a stream URI and looking it up in the catalog map. Used both when
// browsing Favorites and when labeling the currently-playing track --
// both carry the same sid= pattern in their URIs.
function deriveServiceLabel(node, uri, serviceMap) {
  let serviceLabel = (node && node['r:description']) || null;
  if (!serviceLabel && uri && serviceMap) {
    const sidMatch = String(uri).match(/[?&]sid=(\d+)/);
    if (sidMatch && serviceMap[sidMatch[1]]) {
      serviceLabel = serviceMap[sidMatch[1]];
    }
  }
  // Real data showed this can come back as "Pandora Station" rather than
  // plain "Pandora" -- normalizing keeps grouping consistent regardless
  // of which exact wording a given item happens to carry, and gives the
  // frontend a clean, predictable name to match against for icons.
  if (serviceLabel) {
    serviceLabel = serviceLabel.replace(/\s+Station$/i, '').trim();
  }
  return serviceLabel;
}

function mapDidlNode(device, node, browsable, serviceMap) {
  const resUri = node.res && (node.res._ !== undefined ? node.res._ : node.res);
  const parsedItem = Helpers.ParseDIDLItem(node, device.host, device.port, resUri);
  const serviceLabel = deriveServiceLabel(node, resUri, serviceMap);

  return {
    id: node.id,
    title: parsedItem.title || node['dc:title'] || 'Untitled',
    artist: parsedItem.artist || null,
    album: parsedItem.album || null,
    albumArtUrl: artProxy.repairSpeakerUrl(parsedItem.albumArtURI) || null,
    browsable,
    uri: browsable ? null : parsedItem.uri || resUri || null,
    // Sonos embeds this item's own exact playback metadata (service auth
    // reference included) in r:resMD -- passing it through to
    // setAVTransportURI is what actually lets Sonos route the request to
    // the right backend service correctly, versus letting the library
    // auto-generate generic fallback metadata from a bare URI, which
    // failed with a UPnP 501 error in real testing.
    metadata: browsable ? null : node['r:resMD'] || null,
    serviceLabel
  };
}

// Paged core. Sonos's Browse returns TotalMatches alongside the page,
// which the old fixed-200 call was discarding -- fine for Favorites and
// Playlists (small), but a real music library can run to tens of
// thousands of entries, so callers need to know there's more and be
// able to ask for the next slice.
async function browseContainerPaged(roomName, containerId, start = 0, count = 200) {
  // Local Music Library containers (the L: namespace) are served from
  // the panel's own SQLite index, not from a speaker -- intercepted
  // here, at the shared chokepoint, so every existing consumer
  // (browsing UI paging, play-playlist-track's container queueing,
  // add-to-playlist) works
  // on local content with no further changes.
  if (typeof containerId === 'string' && containerId.startsWith('L:')) {
    const page = await localBrowse.browsePage(containerId, start, count);
    return { returned: page.items.length, ...page };
  }

  if (usingMock) {
    const items = searching ? [] : (mockState.browse[containerId] || []);
    return { items: start > 0 ? [] : items, total: items.length, returned: start > 0 ? 0 : items.length };
  }
  // Sonos Playlists are written through anyDevice() (create, add,
  // delete), and speakers take a while to share those changes with each
  // other -- reading them back from a different speaker could still show
  // a deleted playlist (why deleting sometimes took two tries) or an
  // empty new one. Read them from the same speaker they're written to.
  const own = String(containerId).startsWith('Q:') ? findDevice(roomName) : null;
  const device = own || anyDevice();
  if (!device) return { items: [], total: 0, returned: 0 };

  return guarded(`browseContainer(${containerId})`, async () => {
    const serviceMap = await loadServiceNameMap();
    const raw = await device.contentDirectoryService().Browse({
      ObjectID: containerId,
      BrowseFlag: 'BrowseDirectChildren',
      Filter: '*',
      StartingIndex: String(start),
      RequestedCount: String(count),
      SortCriteria: ''
    });
    const parsed = await Helpers.ParseXml(raw.Result);
    const didl = parsed['DIDL-Lite'] || {};
    const rawContainers = toArray(didl.container);
    const rawItems = toArray(didl.item);
    const containers = rawContainers.map((c) => mapDidlNode(device, c, true, serviceMap));
    const leafItems = rawItems.map((it) => mapDidlNode(device, it, false, serviceMap));

    // Sonos injects non-playable promotional tiles into Favorites (e.g.
    // "Discover Sonos Radio", "Trending Now") that have no playable uri
    // and no sub-items -- confirmed via raw diagnostic dump against a
    // real household. These are guaranteed dead ends in this app (no
    // official-app-style "open the browsing UI" fallback exists for us
    // to replicate), so they're filtered out entirely rather than shown
    // as rows that do nothing when tapped.
    // `nth`: the row's own number (1-based), whatever is left out before it.
    const result = [...containers, ...leafItems]
      .map((it, i) => ({ ...it, nth: Number(start) + i + 1 }))
      .filter((it) => it.browsable || it.uri);
    const total = parseInt(raw.TotalMatches, 10) || result.length;
    // Rows the speaker sent, before leaving any out -- what the next page
    // starts after.
    const returned = rawContainers.length + rawItems.length;

    if (result.length === 0) {
      debugLog.warn('sonos', `browseContainer(${containerId}) returned 0 items -- either genuinely empty, or this ObjectID isn't valid for your system`);
    } else if (start === 0) {
      // (Q:0 peeks further down come from the now-playing "Up Next" poll
      // every second or so -- logging them just drowns everything else)
      debugLog.info('sonos', `browseContainer(${containerId}) start=${start} -> ${result.length} of ${total} item(s)`);
    }
    return { items: result, total, returned };
  });
}

// A whole (short) list. Speakers send about 100 rows a time whatever is
// asked for, so longer favorites lists used to end there.
async function browseContainer(roomName, containerId) {
  const all = [];
  for (let start = 0; start < 2000;) {
    const { items, total, returned } = await browseContainerPaged(roomName, containerId, start, 200);
    all.push(...items);
    start += returned;
    if (returned === 0 || start >= total) break;
  }
  return all;
}

// ---------------------------------------------------------------------
// Incompatible-file guard. The scanner records files Sonos can't play
// (hi-res, over-bitrate, unsupported codec...). Playlists can still
// reference them, and a speaker that hits one either errors or silently
// skips. These helpers (1) leave such tracks out when a queue is built,
// (2) log WHY, and (3) step past them if one is already queued.
function skipIfIncompatible(label, track) {
  const reason = localScanner.getIncompatibleReasonForUri(track.uri);
  if (!reason) return false;
  debugLog.warn('sonos', `${label}: skipping incompatible file "${track.title || track.uri}" -- ${reason}`);
  return true;
}

const incompatibleSkipAt = new Map(); // room -> ms of last auto-skip, throttles repeats
const MAX_CONSECUTIVE_SKIPS = 8;

// After a next()/previous(), if the track now loaded is incompatible,
// keep going in the same direction (honoring shuffle/repeat, since the
// speaker itself picks the next track) until a playable one is found.
async function skipPastIncompatible(roomName, device, direction) {
  for (let i = 0; i < MAX_CONSECUTIVE_SKIPS; i++) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    let uri;
    try {
      uri = (await device.currentTrack()).uri;
    } catch (err) {
      return;
    }
    const reason = localScanner.getIncompatibleReasonForUri(uri);
    if (!reason) return;
    debugLog.warn('sonos', `${direction}(${roomName}): track is incompatible, skipping on -- ${reason} (${uri})`);
    await (direction === 'previous' ? device.previous() : device.next());
  }
  debugLog.warn('sonos', `${direction}(${roomName}): gave up after ${MAX_CONSECUTIVE_SKIPS} consecutive incompatible tracks`);
}

// Songs that need converting (/transcode/ URIs) are converted ahead of
// time when they're queued, but only the first 50 of a long queue -- so
// later in a big playlist the speaker could reach one that wasn't ready
// yet, wait on the conversion, and skip it. Each time a new song starts,
// the next PREWARM_AHEAD queue entries are converted now if they need it
// (a no-op for ones already cached). Once per song per room.
const PREWARM_AHEAD = 5;
const prewarmAheadKey = new Map(); // room -> "trackNo|uri" last handled
function prewarmQueueAhead(roomName, coordName, currentUri, trackNo) {
  if (!localScanner.getDatabase()) return;
  const key = `${trackNo}|${currentUri}`;
  if (prewarmAheadKey.get(roomName) === key) return;
  prewarmAheadKey.set(roomName, key);
  getQueuePage(coordName, trackNo, PREWARM_AHEAD)
    .then(({ items }) => { for (const it of items || []) if (it && it.uri) transcoder.prewarm(it.uri); })
    .catch((err) => {
      prewarmAheadKey.delete(roomName); // try again on the next poll
      debugLog.warn('sonos', `${roomName}: could not read the next ${PREWARM_AHEAD} queued songs to convert ahead: ${err.message}`);
    });
}

// Called from getNowPlaying with what the speaker is on / about to play.
// If the CURRENT track is incompatible, advance; if the NEXT queued track
// is, remove it from the queue so playback flows straight past it.
// Fire-and-forget and throttled -- the UI polls this constantly.
function guardQueueAhead(roomName, device, currentUri, trackNo, nextItem) {
  const now = Date.now();
  if (now - (incompatibleSkipAt.get(roomName) || 0) < 4000 || backgroundSkipInFlight.has(roomName)) return;
  const curReason = localScanner.getIncompatibleReasonForUri(currentUri);
  const nextReason = nextItem && localScanner.getIncompatibleReasonForUri(nextItem.uri);
  if (!curReason && !nextReason) return;
  incompatibleSkipAt.set(roomName, now);
  backgroundSkipInFlight.add(roomName);
  (async () => {
    if (curReason) {
      debugLog.warn('sonos', `${roomName}: current track is incompatible, skipping to next -- ${curReason} (${currentUri})`);
      await device.next();
      await skipPastIncompatible(roomName, device, 'next');
    } else {
      debugLog.warn('sonos', `${roomName}: next queued track "${nextItem.title || nextItem.uri}" is incompatible, removing it from the queue -- ${nextReason}`);
      await removeQueueTrack(roomName, trackNo + 1, nextItem.uri);
    }
  })().catch((err) => debugLog.warn('sonos', `${roomName}: incompatible-track guard failed: ${err.message}`))
    .finally(() => {
      backgroundSkipInFlight.delete(roomName);
      incompatibleSkipAt.set(roomName, Date.now());
    });
}

// Everything that changes a room's queue runs one after another, per group:
// overlapping flush/add/play sequences (a second tap while the first is
// still loading, an add while a playlist is filling) trample each other --
// doubled songs, scattered order, UPnP 701s. Never call onChain for the same
// key from inside a step on it: that step would wait for itself.
const chains = new Map(); // key -> { tail, waiting }
function onChain(key, fn) {
  let chain = chains.get(key);
  if (!chain) {
    chain = { tail: Promise.resolve(), waiting: 0 };
    chains.set(key, chain);
  }
  chain.waiting += 1;
  const run = chain.tail.then(() => {
    chain.waiting -= 1;
    return fn(chain);
  });
  chain.tail = run.catch(() => {});
  return run;
}

// Starts something new in a room. The newest tap wins: a background fill
// stops at once and starts still waiting their turn are skipped. The same
// thing tapped again while it is still starting is the same start.
const latestPlay = new Map(); // coordinator -> { what, promise }
function startPlay(coordName, what, fn) {
  const pending = latestPlay.get(coordName);
  if (pending && pending.what === what) return pending.promise;
  cancelQueueFill(coordName);
  const entry = { what, promise: null };
  latestPlay.set(coordName, entry);
  entry.promise = onChain(coordName, async () => {
    if (latestPlay.get(coordName) !== entry) return;
    cancelQueueFill(coordName);
    await fn();
  }).finally(() => {
    invalidateQueue(coordName);
    if (latestPlay.get(coordName) === entry) latestPlay.delete(coordName);
  });
  return entry.promise;
}

async function playItem(roomName, uri, metadata) {
  if (usingMock) return;
  const coordName = coordinatorNameFor(roomName);
  if (!findDevice(coordName)) throw new Error(`Room not found: ${roomName}`);
  return startPlay(coordName, uri, () => playItemNow(coordName, uri, metadata));
}

// Point the transport at the speaker's own queue, without playing.
// Not device.selectQueue(): from the 'sonos' library's source it asks
// the speaker for its MAC (GetZoneInfo) on every call just to build this
// URI, and then -- via setAVTransportURI's default -- sends Play. Every
// caller here follows up with its own selectTrack/Play, so that cost two
// wasted round trips per tap and could sound the previous track for a
// moment before the new one was selected. The queue URI is fixed for a
// device (MAC + port), so it's built once and kept.
const queueUriByDevice = new WeakMap();
async function selectQueue(device) {
  let uri = queueUriByDevice.get(device);
  if (!uri) {
    const info = await device.getZoneInfo();
    uri = `x-rincon-queue:RINCON_${info.MACAddress.replace(/:/g, '')}0${device.port}#0`;
    queueUriByDevice.set(device, uri);
  }
  await device.avTransportService().SetAVTransportURI({ InstanceID: 0, CurrentURI: uri, CurrentURIMetaData: '' });
}

// Append one item to the end of the queue. Not device.queue(): that sends
// EnqueueAsNext=1, and while the transport is already on the queue the
// speaker treats that as "insert after the current track" -- so a
// replace-the-queue loop (flush, then queue each track) built the queue
// as 1, N, N-1, ... 2 and the tapped track played the wrong song
// (hardware-observed on a 29-track playlist). EnqueueAsNext=0 with
// position 0 appends whatever the transport is doing.
async function appendToQueue(device, uri, metadata) {
  // Local tracks that need converting start converting now, so the
  // speaker finds them ready (no-op for anything else).
  transcoder.prewarm(uri);
  return device.avTransportService().AddURIToQueue({
    InstanceID: 0,
    EnqueuedURI: Helpers.EncodeXml(uri),
    EnqueuedURIMetaData: Helpers.EncodeXml(metadata || ''),
    DesiredFirstTrackNumberEnqueued: 0,
    EnqueueAsNext: 0
  });
}

// Where in the queue to start so `uri` plays. With shuffle on, the speaker
// numbers the queue in its shuffled play order (for Seek TRACK_NR and for
// a Q:0 browse alike), so "track N of the playlist" was a random song in
// a shuffled room (hardware-observed). Then the URI is looked up in the
// play order; otherwise the playlist position is already right.
async function queuePositionForPlay(device, roomName, uri, position) {
  try {
    const { PlayMode } = await device.avTransportService().GetTransportSettings();
    if (!String(PlayMode).startsWith('SHUFFLE')) return position;
    // Sonos caps a Browse at ~100 items whatever is requested, so page
    // until the URI turns up or the queue runs out.
    for (let start = 0; ;) {
      const q = await device.contentDirectoryService().GetResult({
        ObjectID: 'Q:0', BrowseFlag: 'BrowseDirectChildren', Filter: '*', StartingIndex: start, RequestedCount: 100, SortCriteria: ''
      });
      const items = q.items || [];
      const i = items.findIndex((it) => it.uri === uri);
      if (i >= 0) return start + i + 1;
      start += items.length;
      if (items.length === 0 || start >= (parseInt(q.total, 10) || 0)) {
        debugLog.warn('sonos', `queuePositionForPlay(${roomName}): shuffled, but ${uri} isn't in the queue as sent -- starting at track ${position}`);
        return position;
      }
    }
  } catch (err) {
    // The library rejects with a raw SOAP fault object, not an Error.
    const message = (err && err.message) || JSON.stringify(err);
    debugLog.warn('sonos', `queuePositionForPlay(${roomName}): ${message} -- starting at track ${position}`);
    return position;
  }
}

// flush -> queue(uri + resMD) -> selectQueue -> play. Used for container
// favorites (Sonos answers UPnP 714 if those are set as the transport URI
// directly) and as the fallback for service items refused as a direct URI.
// Pandora containers expand into the queue asynchronously, and Play answers
// 701 (transition not available) until the speaker has finished loading --
// so Play is retried with a growing pause instead of failing on attempt 1.
async function playViaQueue(device, roomName, uri, metadata) {
  await device.flush();
  await appendToQueue(device, uri, metadata);
  await selectQueue(device);
  let lastErr;
  for (let attempt = 1; attempt <= 6; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    try {
      await device.play();
      return;
    } catch (err) {
      lastErr = err;
      debugLog.warn('sonos', `playItem(${roomName}): Play on queued item failed (attempt ${attempt}/6): ${err.message.slice(0, 120)}`);
    }
  }
  throw lastErr;
}

// The transport state read live from the speaker ('playing',
// 'transitioning', 'paused', 'stopped', ...), or null if it didn't answer.
// Deliberately NOT device.getCurrentState(): that returns the library's
// event-cached value, which lags right after a command (and freezes if a
// subscription dies) -- exactly when playItemNow needs the truth.
async function liveTransportState(device, label) {
  try {
    const info = await withTimeout(device.avTransportService().GetTransportInfo(), DEVICE_CALL_TIMEOUT_MS, `GetTransportInfo(${label})`);
    return Helpers.TranslateState(info.CurrentTransportState);
  } catch (err) {
    return null;
  }
}
const SETTLED_IDLE_STATES = new Set(['paused', 'stopped', 'no_media']);

async function playItemNow(roomName, uri, metadata) {
  const device = findDevice(roomName);
  roomPlaylistContext.delete(roomName);
  roomFavoriteContext.set(roomName, { uri, sid: (String(uri || '').match(/[?&]sid=(\d+)/) || [])[1] || null, at: Date.now() });
  debugLog.info('sonos', `playItem(${roomName}): ${metadata ? 'using item metadata' : 'no metadata available, falling back to bare URI'}`);
  await guarded(`playItem(${roomName})`, async () => {
    // Confirmed via real testing: calling setAVTransportURI right after
    // a room was actively playing from a queue (e.g. a playlist) can
    // itself get rejected as "transition not available" -- not just the
    // follow-up Play call below. A bare pause() alone wasn't enough
    // (still failed in under 450ms in testing); adding a settling delay
    // after it, plus a retry on setAVTransportURI itself, matching the
    // same pattern already used for the Play call below.
    //
    // Skipped only when the speaker says it's settled and idle (paused /
    // stopped): nothing to settle then, and the fixed 300 ms was paid on
    // every source tap. Playing, TRANSITIONING (e.g. a second tap right
    // after a first) or no answer keep the safe path.
    if (!SETTLED_IDLE_STATES.has(await liveTransportState(device, roomName))) {
      await device.pause().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    // Container-style favorites (x-rincon-cpcontainer / x-rincon-playlist
    // -- e.g. newly added Pandora stations or playlists) can't be set as
    // the transport URI directly; Sonos answers UPnP 714. The official
    // app loads them into the queue and plays the queue instead, so do
    // the same: flush -> queue(uri + resMD) -> selectQueue -> play.
    if (metadata && /^x-rincon-(cpcontainer|playlist):/i.test(uri)) {
      await playViaQueue(device, roomName, uri, metadata);
      return;
    }

    transcoder.prewarm(uri);
    const setUri = () => (metadata ? device.setAVTransportURI({ uri, metadata }) : device.setAVTransportURI(uri));
    try {
      await setUri();
    } catch (err) {
      debugLog.warn('sonos', `playItem(${roomName}): setAVTransportURI failed (${err.message}), retrying once after a longer pause`);
      await new Promise((resolve) => setTimeout(resolve, 800));
      try {
        await setUri();
      } catch (err2) {
        // Some on-demand service items (e.g. a Plex track) are refused as
        // a direct transport URI (UPnP 714/800) but play fine from the
        // queue, which is how the official app plays them.
        if (!metadata) throw err2;
        debugLog.warn('sonos', `playItem(${roomName}): direct play refused again (${err2.message.slice(0, 100)}), trying it through the queue instead`);
        await playViaQueue(device, roomName, uri, metadata);
        return;
      }
    }
    // setAVTransportURI alone doesn't guarantee playback actually
    // starts -- confirmed in practice (selecting a favorite did
    // nothing until Play was pressed manually). The library's
    // setAVTransportURI does send its own Play straight after the URI
    // (node_modules/sonos/lib/sonos.js, unless the SOAP result is empty),
    // so this one is the safety net and no longer waits a fixed 400 ms
    // first. A refusal ("transition not available") usually just means the
    // library's Play is already starting it, so the live state decides:
    // starting/playing is success; otherwise retry after a longer pause,
    // and only report failure if the speaker still isn't starting.
    const isStarting = (s) => s === 'playing' || s === 'transitioning';
    try {
      await device.play();
    } catch (err) {
      if (isStarting(await liveTransportState(device, roomName))) return;
      debugLog.warn('sonos', `playItem(${roomName}): initial Play failed (${err.message}), retrying once after a longer pause`);
      await new Promise((resolve) => setTimeout(resolve, 800));
      try {
        await device.play();
      } catch (err2) {
        if (isStarting(await liveTransportState(device, roomName))) return;
        throw err2;
      }
    }
  });
}

// Confirmed the actual bug via real logs: tapping a track within a
// playlist was calling playItem() on that ONE track alone, with no
// queue context -- so Sonos had no "next" or "previous" track to go to
// at all (hence 711 errors on both). The fix: build the FULL playlist
// as an actual Sonos queue (matching what the official app does when
// you tap a song inside a playlist), then jump to the specific track
// that was tapped.
// The sonos library's own metadata auto-generation doesn't recognize
// our track URI format (x-sonos-http:...) and falls back to something
// with no real title/artist/album -- confirmed via testing: playlist
// tracks queued this way played fine but showed no metadata at all.
// Building real DIDL-Lite metadata ourselves, from the title/artist/
// album/art we already have from browsing, fixes that.
function buildTrackMetadata(track) {
  const title = Helpers.EncodeXml(track.title || 'Unknown');
  const artistTag = track.artist ? `<dc:creator>${Helpers.EncodeXml(track.artist)}</dc:creator>` : '';
  const albumTag = track.album ? `<upnp:album>${Helpers.EncodeXml(track.album)}</upnp:album>` : '';
  const artTag = track.albumArtUrl ? `<upnp:albumArtURI>${Helpers.EncodeXml(track.albumArtUrl)}</upnp:albumArtURI>` : '';
  return (
    '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">' +
    `<item id="-1" parentID="-1" restricted="true"><dc:title>${title}</dc:title>${artistTag}${albumTag}${artTag}` +
    '<upnp:class>object.item.audioItem.musicTrack</upnp:class></item></DIDL-Lite>'
  );
}

// Most songs a tap queues around the chosen track. Sonos queues top out
// at 40,000, and a smart "All Music" playlist would take far too long.
const QUEUE_WINDOW = 5000;
const QUEUE_FIRST_CHUNK = 15;
const QUEUE_FILL_CHUNK = 25;

// Background queue fills. A fill is a list of parts, each a source of songs
// plus where they go: `pos` (1-based, moves along with the songs added), or
// null for the end of the queue. It adds a chunk at a time on the room's
// chain and lets go early when someone is waiting, so an add, a removal or
// another song never waits for thousands of songs -- and starting something
// else cancels it.
const queueFills = new Map(); // coordinator -> Set of fills
function cancelQueueFill(roomName) {
  const key = coordinatorNameFor(roomName);
  (queueFills.get(key) || []).forEach((fill) => { fill.cancelled = true; });
  queueFills.delete(key);
}

// Songs went into (or out of) the queue at `at`: fills placing songs further
// down have to move along with theirs.
function shiftFills(coordName, at, count, except) {
  (queueFills.get(coordName) || []).forEach((fill) => fill.parts.forEach((part) => {
    if (part === except || part.pos === null) return;
    if (count > 0 ? at <= part.pos : at < part.pos) part.pos += count;
  }));
}

function addToQueueAt(device, track, position, asNext = 0) {
  // Local tracks that need converting start converting now (see appendToQueue).
  transcoder.prewarm(track.uri);
  return device.avTransportService().AddURIToQueue({
    InstanceID: 0,
    EnqueuedURI: Helpers.EncodeXml(track.uri),
    // Without a title the speaker is left to look it up: a made-up
    // "Unknown" would be shown instead.
    EnqueuedURIMetaData: Helpers.EncodeXml(track.metadata || (track.title ? buildTrackMetadata(track) : '')),
    DesiredFirstTrackNumberEnqueued: position,
    EnqueueAsNext: asNext
  });
}

// How long each group's queue was after the panel's last add. The speaker
// tells the new length with every add, so anything else than one more means
// someone changed the queue too.
const queueLengths = new Map(); // coordinator -> songs
function noteQueueLength(coordName, res) {
  const length = parseInt(res && res.NewQueueLength, 10);
  if (length > 0) queueLengths.set(coordName, length);
  return length > 0 ? length : null;
}

// The length didn't add up after `track` went in at `row`: is this still the
// queue being filled, or did someone start something else in the Sonos app?
// Returns the row of the song that shouldn't be there, or 0 when the queue is
// still ours (or there is no telling).
async function strayRow(coordName, sent, track, row, lengthBefore) {
  const rows = new Map();
  for (const start of new Set([0, Math.max(0, row - 60), Math.max(0, lengthBefore - 60)])) {
    const { items } = await browseContainerPaged(coordName, 'Q:0', start, 100);
    items.forEach((it) => rows.set(it.nth, it.uri));
  }
  const own = rows.get(row) === track.uri ? row : ([...rows].find(([, uri]) => uri === track.uri) || [0])[0];
  if (!own) return 0;
  return [...rows].some(([nth, uri]) => nth !== own && sent.has(uri)) ? 0 : own;
}

// `parts`: { tracks, pos, ctx, sent } -- ctx is the playlist the songs belong
// to, sent the songs that went into the queue with them (see strayRow).
const urisOf = (tracks) => new Set(tracks.map((t) => t.uri));
function startFill(coordName, device, label, parts) {
  const fill = { coordName, device, cancelled: false, done: false, hold: null, parts };
  if (!queueFills.has(coordName)) queueFills.set(coordName, new Set());
  queueFills.get(coordName).add(fill);
  runFill(label, fill)
    .catch((err) => debugLog.warn('sonos', `Queue fill for ${fill.coordName} ("${label}") stopped: ${err.message}`))
    .finally(() => {
      fill.done = true;
      const fills = queueFills.get(fill.coordName);
      if (fills) {
        fills.delete(fill);
        if (fills.size === 0) queueFills.delete(fill.coordName);
      }
      invalidateQueue(fill.coordName);
      if (queueChangedCallback && !fill.cancelled) queueChangedCallback(fill.coordName);
    });
}

// The room leading a group is about to leave it. The others play on with the
// queue, under a new lead speaker, so what is still being added has to go
// there too. Stops the fills until finishHandOver says where they go.
function beginHandOver(roomName) {
  const members = Object.keys(lastCoordinatorMap).filter((n) => n !== roomName && lastCoordinatorMap[n] === roomName);
  if (members.length === 0) return null;
  const fills = [...(queueFills.get(roomName) || [])];
  const over = { members, fills, playlist: roomPlaylistContext.get(roomName), favorite: roomFavoriteContext.get(roomName), release: null };
  const hold = new Promise((resolve) => { over.release = resolve; });
  fills.forEach((fill) => { fill.hold = hold; });
  queueFills.delete(roomName);
  return over;
}
async function finishHandOver(roomName, over, left) {
  let lead = left ? null : roomName;
  try {
    for (let i = 0; i < 10 && !lead && (over.fills.length > 0 || over.playlist || over.favorite); i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 500));
      for (const name of over.members) {
        const device = findDevice(name);
        if (!device || hasActiveUngroupIntent(name) || lastReachable.get(device) === false) continue;
        const groups = await withTimeout(device.getAllGroups(), DEVICE_CALL_TIMEOUT_MS, 'getAllGroups').catch(() => null);
        const now = groups && absorbTopology(groups)[name];
        if (now && now !== roomName && findDevice(now)) { lead = now; break; }
      }
    }
    if (left && lead && !latestPlay.has(lead)) {
      for (const [contexts, ctx] of [[roomPlaylistContext, over.playlist], [roomFavoriteContext, over.favorite]]) {
        if (!ctx) continue;
        if (contexts.get(roomName) === ctx) contexts.delete(roomName);
        contexts.set(lead, ctx);
      }
      if (queueLengths.has(roomName)) queueLengths.set(lead, queueLengths.get(roomName));
      queueLengths.delete(roomName);
    }
    const device = lead && findDevice(lead);
    over.fills.forEach((fill) => {
      if (fill.done || fill.cancelled) return;
      // Something else was started there in the meantime.
      if (!device || latestPlay.has(lead)) { fill.cancelled = true; return; }
      if (left) debugLog.info('sonos', `Queue fill for ${roomName} goes on in ${lead}, which leads the group now`);
      fill.coordName = lead;
      fill.device = device;
      if (!queueFills.has(lead)) queueFills.set(lead, new Set());
      queueFills.get(lead).add(fill);
    });
  } finally {
    over.fills.forEach((fill) => { fill.hold = null; });
    over.release();
  }
}

async function runFill(label, fill) {
  const t0 = Date.now();
  let added = 0;
  let refused = 0;
  let refusedInARow = 0;
  const addBatch = async (part, batch) => {
    while (batch.length > 0 && !fill.cancelled) {
      if (fill.hold) { await fill.hold; continue; }
      const { coordName, device } = fill;
      await onChain(coordName, async (chain) => {
        while (batch.length > 0 && !fill.cancelled && !fill.hold && fill.coordName === coordName) {
          const track = batch.shift();
          try {
            const at = part.pos;
            const lengthBefore = queueLengths.get(coordName);
            const res = await addToQueueAt(device, track, at === null ? 0 : at);
            const length = noteQueueLength(coordName, res);
            if (length && lengthBefore !== undefined && length !== lengthBefore + 1 && part.sent.size > 0) {
              const row = parseInt(res.FirstTrackNumberEnqueued, 10) || (at === null ? length : at);
              const stray = await strayRow(coordName, part.sent, track, row, lengthBefore).catch(() => 0);
              if (stray) {
                fill.cancelled = true;
                debugLog.info('sonos', `Queue fill for ${coordName} ("${label}"): the queue was replaced from elsewhere, stopping`);
                if (queueFills.has(coordName)) queueFills.get(coordName).delete(fill);
                await device.removeTracksFromQueue(stray, 1).then(() => queueLengths.set(coordName, length - 1), () => {});
                // What someone added here to go after it still goes in.
                const added = fill.parts.filter((p) => p !== part && p.ctx === null);
                if (added.length > 0) startFill(coordName, device, 'the added songs', added);
                return;
              }
            }
            if (at !== null) {
              part.pos += 1;
              shiftFills(coordName, at, 1, part);
            }
            part.sent.add(track.uri);
            rememberQueued(part.ctx, track);
            added += 1;
            refusedInARow = 0;
          } catch (err) {
            refused += 1;
            refusedInARow += 1;
            if (refused <= 5) debugLog.warn('sonos', `Queue fill for ${coordName}: Sonos refused "${track.title || track.uri}" -- ${err.message}`);
            if (refusedInARow >= 25) throw new Error(`Sonos is refusing every song (${added} added)`);
          }
          if (chain.waiting > 0) return;
        }
      });
    }
  };
  while (fill.parts.length > 0 && !fill.cancelled) {
    const part = fill.parts[0];
    let batch = [];
    for await (const track of part.tracks) {
      if (fill.cancelled) break;
      if (skipIfIncompatible(`queue fill (${fill.coordName})`, track)) continue;
      batch.push(track);
      if (batch.length >= QUEUE_FILL_CHUNK) {
        await addBatch(part, batch);
        batch = [];
      }
    }
    await addBatch(part, batch);
    fill.parts.shift();
  }
  debugLog.info('sonos', `Queue fill for ${fill.coordName} ("${label}") ${fill.cancelled ? 'cancelled (something else was played)' : 'done'}: ${added} added${refused ? `, ${refused} refused` : ''} in ${Math.round((Date.now() - t0) / 1000)}s`);
}

// The songs in rows [start, end) of a container, read a page at a time as
// they are asked for, with room for other requests in between. By row, not
// by number of songs: search results mix in albums and artists, and counting
// songs ran on past the end and queued some twice. `info.total` is filled in.
async function* containerTracks(roomName, containerId, start, end, info = {}) {
  for (let at = start; at < end;) {
    // A short first page: the songs that start playing are in it.
    const page = await browseContainerPaged(roomName, containerId, at, Math.min(at === start ? 50 : 200, end - at));
    info.total = page.total || 0;
    if (page.returned === 0) return;
    for (const item of page.items) {
      if (!item.browsable && item.uri) yield item;
    }
    at += page.returned;
    if (at >= info.total) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function takeTracks(iterator, count, label) {
  const out = [];
  while (out.length < count) {
    const { value, done } = await iterator.next();
    if (done) break;
    if (!skipIfIncompatible(label, value)) out.push(value);
  }
  return out;
}
async function* fromArray(list) { yield* list; }

function shuffleInPlace(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// A container's songs in random order. Anything in the panel's own index is
// drawn from the whole list at once. A list on the speakers can only be read
// in order, a page at a time: a long one starts with songs from a random
// page, and the rest is read and shuffled while those play.
async function* shuffledContainer(roomName, containerId) {
  if (localBrowse.canShuffleWhole(containerId)) {
    yield* shuffleInPlace(await localBrowse.shuffledTracks(containerId, QUEUE_WINDOW));
    return;
  }
  const info = {};
  const rows = containerTracks(roomName, containerId, 0, QUEUE_WINDOW, info);
  const first = await rows.next();
  if (first.done) return;
  let early = [];
  if (info.total > 200) {
    const at = Math.floor(Math.random() * (info.total - 100));
    for await (const t of containerTracks(roomName, containerId, at, at + 100)) early.push(t);
    early = shuffleInPlace(early).slice(0, QUEUE_FIRST_CHUNK);
    yield* early;
  }
  const rest = [first.value];
  for await (const t of rows) rest.push(t);
  const used = new Set(early.map((t) => t.uri));
  yield* shuffleInPlace(rest.filter((t) => !used.has(t.uri)));
}

// The row a tapped song is on. `index` is where it was when the list was
// drawn; when it isn't there (any more) the rows around it are searched,
// then the list from the top.
async function locateTrack(roomName, containerId, trackUri, index) {
  const hasIndex = Number.isInteger(index) && index >= 0;
  const find = async (start, count) => {
    const page = await browseContainerPaged(roomName, containerId, start, count);
    const i = page.items.findIndex((t) => t.uri === trackUri);
    // Speaker lists number their rows; elsewhere counting is only right when
    // nothing was left out.
    if (i >= 0 && page.items[i].nth) return { page, row: page.items[i].nth - 1 - start };
    return { page, row: page.items.length === page.returned ? i : -1 };
  };
  if (!trackUri) return hasIndex ? index : 0;
  if (hasIndex) {
    const { page } = await find(index, 1);
    if (page.items[0] && page.items[0].uri === trackUri) return index;
    const around = Math.max(0, index - 50);
    for (let at = around; at < index + 100;) {
      const near = await find(at, 100);
      if (near.row >= 0) return at + near.row;
      if (near.page.returned === 0) break;
      at += near.page.returned;
    }
  }
  // Every page of a Sonos Playlist; only the first of a local list, where
  // the screen always sends the row.
  const searchMax = String(containerId).startsWith('L:') ? 200 : QUEUE_WINDOW;
  for (let at = 0; at < searchMax;) {
    const { page, row } = await find(at, 200);
    if (row >= 0) return at + row;
    at += page.returned;
    if (page.returned === 0 || at >= page.total) break;
  }
  // Better to say so than to replace the queue with another song.
  if (hasIndex && index > 0) throw new Error('that song is no longer where it was in the list -- open the list again');
  return 0;
}

// Plays `trackUri` from a playlist/album with the WHOLE container queued
// around it, so next/previous work: the tapped song plus a few after it are
// queued and started, then the rest -- the songs after it, then the ones
// before -- is read and added in the background.
// `opts.shuffle`: the playlist's Shuffle button. The list is shuffled here
// and queued in that order, starting from its first song, and shuffle is
// switched on afterwards so the button in the play area shows it. Switching
// shuffle on before playing didn't work: replacing the queue put the speaker
// back in order and the playlist started at song 1.
async function playPlaylistTrack(roomName, playlistContainerId, playlistTitle, trackUri, index, opts = {}) {
  if (usingMock) return;
  const coordName = coordinatorNameFor(roomName);
  if (!findDevice(coordName)) throw new Error(`Room not found: ${roomName}`);
  const what = [playlistContainerId, opts.shuffle ? 'shuffle' : `${trackUri}|${index}`].join('|');
  return startPlay(coordName, what, () => playPlaylistTrackNow(coordName, playlistContainerId, playlistTitle, trackUri, index, opts));
}

async function playPlaylistTrackNow(roomName, containerId, playlistTitle, trackUri, index, opts) {
  const device = findDevice(roomName);
  const label = playlistTitle || containerId;
  const who = `playPlaylistTrack(${roomName})`;
  await guarded(who, async () => {
    const at = opts.shuffle ? 0 : await locateTrack(roomName, containerId, trackUri, index);
    const info = {};
    const songs = opts.shuffle
      ? shuffledContainer(roomName, allSongsId(containerId))
      : containerTracks(roomName, containerId, at, at + QUEUE_WINDOW, info);
    const head = await takeTracks(songs, QUEUE_FIRST_CHUNK, who);
    if (head.length === 0) throw new Error(`nothing playable in "${label}"`);

    const ctx = { id: containerId, title: playlistTitle || 'Playlist', local: String(containerId).startsWith('L:'), tracks: new Map() };
    roomFavoriteContext.delete(roomName);
    roomPlaylistContext.delete(roomName);
    await device.flush();
    let startUri = null;
    for (const track of head) {
      try {
        noteQueueLength(roomName, await appendToQueue(device, track.uri, track.metadata || buildTrackMetadata(track)));
        rememberQueued(ctx, track);
        if (!startUri) startUri = track.uri;
      } catch (err) {
        debugLog.warn('sonos', `${who}: Sonos refused "${track.title}" (${track.uri}) -- skipping it: ${err.message}`);
      }
    }
    if (!startUri) throw new Error(`none of the first ${head.length} track(s) in "${label}" could be queued`);
    await selectQueue(device);
    await device.selectTrack(await queuePositionForPlay(device, roomName, startUri, 1));
    await device.play();
    roomPlaylistContext.set(roomName, ctx);
    if (opts.shuffle) {
      try {
        const { repeat } = decomposePlayMode(await device.getPlayMode());
        await device.setPlayMode(composePlayMode(true, repeat));
      } catch (err) {
        debugLog.warn('sonos', `${who}: could not switch shuffle on: ${err.message}`);
      }
    }

    const parts = [{ tracks: songs, pos: null, ctx, sent: urisOf(head) }];
    // The songs before the tapped one go in front of it, in order, as far as
    // the window reaches.
    const spare = opts.shuffle ? 0 : QUEUE_WINDOW - Math.max(0, Math.min(info.total - at, QUEUE_WINDOW));
    if (at > 0 && spare > 0) parts.push({ tracks: containerTracks(roomName, containerId, Math.max(0, at - spare), at), pos: 1, ctx, sent: parts[0].sent });
    startFill(roomName, device, label, parts);
  });
}

// ---------------- Queue management (v0.7.0) ----------------
// All queue operations target the room's GROUP COORDINATOR -- the
// queue lives there; members are slaved. lastCoordinatorMap is kept
// current by the topology listener.
//
// A room taken out of its group moments ago, or whose lead speaker doesn't
// answer, stands on its own.
function coordinatorNameFor(roomName) {
  const lead = lastCoordinatorMap[roomName];
  if (!lead || lead === roomName || hasActiveUngroupIntent(roomName)) return roomName;
  const device = findDevice(lead);
  return device && lastReachable.get(device) !== false ? lead : roomName;
}

let queueChangedCallback = null;
function setQueueChangedCallback(cb) { queueChangedCallback = cb; }
let libraryChangedCallback = null;
function setLibraryChangedCallback(cb) { libraryChangedCallback = cb; }

// Live change events. ContentDirectory is a HOUSEHOLD-WIDE subscription
// the library makes once (same mechanism as ZoneGroupTopology), and its
// notifications carry FavoritesUpdateID / SavedQueuesUpdateID /
// ContainerUpdateIDs -- so favorites or playlists edited from the phone
// app invalidate the panel's caches the moment they change instead of
// waiting out a TTL. Queue changes additionally arrive per-device via
// the Queue service event attached in attachDeviceEventListeners.
// Adding a hundred songs to a playlist is a hundred events, and reading the
// playlists again looks into every one of them. So once, when it's quiet.
let playlistsReloadTimer = null;
let playlistsReloading = false;
function schedulePlaylistsReload() {
  clearTimeout(playlistsReloadTimer);
  playlistsReloadTimer = setTimeout(() => {
    if (stopping) return;
    const adding = [...playlistJobs.values()].some((j) => j.state === 'running');
    if (adding || playlistsReloading) { schedulePlaylistsReload(); return; }
    playlistsReloading = true;
    refreshPlaylistsCache(anyRoom())
      .then(() => libraryChangedCallback && libraryChangedCallback({ playlists: true }))
      .catch(() => {})
      .finally(() => { playlistsReloading = false; });
  }, 1500);
  if (playlistsReloadTimer.unref) playlistsReloadTimer.unref();
}
let cdListenerAttached = false;
let lastCdFavoritesId = null;
let lastCdPlaylistsId = null;
function attachContentDirectoryListener() {
  if (cdListenerAttached) return;
  cdListenerAttached = true;
  Listener.on('ContentDirectory', (evt) => {
    try {
      const flat = {};
      const src = Array.isArray(evt && evt.eventBody) ? evt.eventBody : [evt && evt.eventBody];
      for (const el of src) {
        if (el && typeof el === 'object') {
          for (const k of Object.keys(el)) flat[k] = el[k];
        }
      }
      // The first event after a (re)subscribe only tells the current
      // numbers. After a change, the list is read again before the screens
      // are told, or they would be given the old one once more.
      const changed = (id, last) => id && last !== null && id !== last;
      if (changed(flat.FavoritesUpdateID, lastCdFavoritesId)) {
        favoritesCache = { items: favoritesCache.items, at: 0, refreshing: false };
        refreshFavoritesCache(anyRoom())
          .then(() => libraryChangedCallback && libraryChangedCallback({ favorites: true })).catch(() => {});
      }
      if (changed(flat.SavedQueuesUpdateID, lastCdPlaylistsId)) {
        invalidateContainerCache('SQ:');
        invalidatePlaylistsCache();
        schedulePlaylistsReload();
      }
      lastCdFavoritesId = flat.FavoritesUpdateID || lastCdFavoritesId;
      lastCdPlaylistsId = flat.SavedQueuesUpdateID || lastCdPlaylistsId;
      if (typeof flat.ContainerUpdateIDs === 'string' && flat.ContainerUpdateIDs.includes('Q:0')) {
        // The queue of the speaker that carries the household subscriptions.
        const first = (Listener._deviceSubscriptions || [])[0];
        const entry = first && [...devicesByName.entries()].find(([, d]) => d === first.device);
        const room = entry && displayNameByKey.get(entry[0]);
        if (room) {
          invalidateQueue(room);
          if (queueChangedCallback && coordinatorNameFor(room) === room) queueChangedCallback(room);
        }
      }
    } catch (err) {
      debugLog.warn('sonos', `ContentDirectory event error: ${err.message}`);
    }
  });
  debugLog.info('sonos', 'Live library events attached (favorites/playlists/queue refresh on change)');
}

// True when the room's (coordinator's) transport is bound to its queue
// (AVTransportURI = x-rincon-queue:RINCON_xxx#0) rather than a direct
// stream/track URI. GetMediaInfo is the authoritative source -- the
// same field the Phase 1 debug-transport endpoint verified on real
// hardware. NOTE: v0.7.0-0.7.3 CALLED this function without it ever
// being defined (the name originated as narrative shorthand in a code
// audit); the ReferenceError was swallowed by catch blocks intended
// for network errors, which silently broke Play Next positioning and
// shuffle availability. Hence the warn-logging in every caller now.
async function isPlayingFromQueue(roomName, opts) {
  const coordName = coordinatorNameFor(roomName);
  if (!findDevice(coordName)) return false;
  const info = await getMediaInfoShared(coordName, opts);
  return typeof info.CurrentURI === 'string' && info.CurrentURI.startsWith('x-rincon-queue:');
}

// One now-playing lookup asked GetMediaInfo twice in a row (favorite
// matching, then the queue check), serially. Shared per coordinator for
// a moment, and dropped together with the now-playing cache whenever
// anything changes (see invalidateNowPlaying).
const MEDIA_INFO_CACHE_MS = 1000;
const mediaInfoShared = new Map(); // lowercased coordinator -> { promise, at }
function getMediaInfoShared(coordName, { fromEvents = false } = {}) {
  const key = String(coordName || '').toLowerCase();
  const cached = mediaInfoShared.get(key);
  if (cached && Date.now() - cached.at < MEDIA_INFO_CACHE_MS) return cached.promise;
  const device = findDevice(coordName);
  if (!device) return Promise.reject(new Error(`Room not found: ${coordName}`));
  // The two fields callers use are in every AVTransport event. Only for
  // now-playing display (fromEvents): queue actions (Play Next position,
  // queue panel) keep asking the speaker, since the event for a change
  // the panel itself just made can still be a few hundred ms away.
  const ev = fromEvents ? eventTransportState(device) : null;
  if (ev) {
    return Promise.resolve({ CurrentURI: ev.fields.AVTransportURI, CurrentURIMetaData: ev.fields.AVTransportURIMetaData || '' });
  }
  const entry = { at: Date.now(), promise: null };
  entry.promise = withTimeout(device.avTransportService().GetMediaInfo(), DEVICE_CALL_TIMEOUT_MS, `GetMediaInfo(${coordName})`)
    .catch((err) => {
      if (mediaInfoShared.get(key) === entry) mediaInfoShared.delete(key);
      throw err;
    });
  mediaInfoShared.set(key, entry);
  return entry.promise;
}

// A room's queue, kept until something changes it: the panel's own edits and
// the speaker's queue event both drop it. The time limit covers a missed event.
const QUEUE_CACHE_MS = 30 * 1000;
const queuePages = new Map(); // coordinator -> Map("start|count" -> { at, promise })
function invalidateQueue(roomName) {
  invalidateContainerCache('Q:0');
  queuePages.delete(roomName);
  queuePages.delete(coordinatorNameFor(roomName));
}
function getQueuePage(coordName, start, count) {
  let pages = queuePages.get(coordName);
  if (!pages) {
    pages = new Map();
    queuePages.set(coordName, pages);
  }
  const key = `${start}|${count}`;
  const cached = pages.get(key);
  if (cached && Date.now() - cached.at < QUEUE_CACHE_MS) return cached.promise;
  if (pages.size >= 60) pages.clear();
  const entry = { at: Date.now(), promise: browseContainerPaged(coordName, 'Q:0', start, count) };
  pages.set(key, entry);
  entry.promise.catch(() => { if (pages.get(key) === entry) pages.delete(key); });
  return entry.promise;
}

async function getQueue(roomName, start = 0) {
  if (usingMock) {
    const items = [
      { id: 'Q:0/1', title: 'Mock Song One', artist: 'Mock Artist', albumArtUrl: null, uri: 'x-mock:1' },
      { id: 'Q:0/2', title: 'Mock Song Two', artist: 'Mock Artist', albumArtUrl: null, uri: 'x-mock:2' },
      { id: 'Q:0/3', title: 'Mock Song Three', artist: 'Mock Artist', albumArtUrl: null, uri: 'x-mock:3' }
    ];
    return { items, total: items.length, start: 0, currentTrackNo: 2, playingFromQueue: true, shuffleOn: false, coordinator: roomName };
  }
  const coordName = coordinatorNameFor(roomName);
  const device = findDevice(coordName);
  if (!device) throw new Error(`Room not found: ${roomName}`);
  const svc = device.avTransportService();
  const quiet = (promise) => withTimeout(promise, DEVICE_CALL_TIMEOUT_MS, `getQueue(${coordName})`).catch((err) => {
    debugLog.warn('sonos', `getQueue(${roomName}): ${err.message}`);
    return null;
  });
  const [page, pos, playingFromQueue, settings] = await Promise.all([
    getQueuePage(coordName, start, 200),
    quiet(svc.GetPositionInfo()),
    quiet(isPlayingFromQueue(coordName)),
    quiet(svc.GetTransportSettings())
  ]);
  const { items, total, returned } = page;
  // On radio or Line-In the speaker says "track 1" too, which isn't the
  // queue's first song.
  const currentTrackNo = playingFromQueue && pos ? parseInt(pos.Track, 10) || 0 : 0;
  const playMode = (settings && settings.PlayMode) || 'NORMAL';
  return {
    items, total, start, next: start + returned, currentTrackNo, playingFromQueue: !!playingFromQueue,
    shuffleOn: String(playMode).startsWith('SHUFFLE'),
    coordinator: coordName
  };
}

// The AddURIToQueue positioning semantics: a non-zero
// DesiredFirstTrackNumberEnqueued inserts AT that position. Desired=0 is
// "append" only with EnqueueAsNext=0 -- with EnqueueAsNext=1 a speaker
// already on its queue inserts after the current track instead, which
// reversed multi-track "add to end" (see appendToQueue).
// "Play next" = insert at current+1; "play now" =
// same insert, then jump to the first inserted track -- the rest of the
// queue survives, which is the whole point versus the replace-the-world
// play paths.
// The first songs go in (and start, for "play now") before the answer; the
// rest of a longer list follows in the background.
async function addTracksToQueue(roomName, tracks, mode) {
  const list = (tracks || []).filter((t) => t && t.uri);
  if (usingMock) return { queued: list.length, mode };
  return addToQueue(roomName, fromArray(list), mode, { total: list.length }, 'the selected songs');
}

// Whole album / container -> queue. Browses through the SAME pipeline
// as everything else (so L: local containers work identically to SQ:
// playlists and A: library albums), up to QUEUE_WINDOW tracks per action.
async function addContainerToQueue(roomName, containerId, mode) {
  if (usingMock) return { queued: 3, mode };
  containerId = allSongsId(containerId);
  const info = {};
  return addToQueue(roomName, containerTracks(roomName, containerId, 0, QUEUE_WINDOW, info), mode, info, containerId);
}

async function addToQueue(roomName, songs, mode, info, label) {
  const coordName = coordinatorNameFor(roomName);
  const device = findDevice(coordName);
  if (!device) throw new Error(`Room not found: ${roomName}`);
  const who = `addToQueue(${coordName}, ${mode})`;
  return onChain(coordName, () => guarded(who, async () => {
    const head = await takeTracks(songs, QUEUE_FIRST_CHUNK, who);
    if (head.length === 0) throw new Error('there is nothing playable in it');
    const answer = (queued, background) => ({
      mode, background,
      queued: background ? Math.min(info.total, QUEUE_WINDOW) : queued,
      total: info.total,
      capped: info.total > QUEUE_WINDOW
    });
    // A playlist is still being added at the end: this goes after it.
    const filling = mode === 'end' && [...(queueFills.get(coordName) || [])].find((f) => !f.cancelled && f.parts.some((p) => p.pos === null));
    if (filling) {
      const last = filling.parts.map((p) => p.pos).lastIndexOf(null);
      const both = (async function* () { yield* head; yield* songs; })();
      filling.parts.splice(last + 1, 0, { tracks: both, pos: null, ctx: null, sent: new Set() });
      return answer(head.length, true);
    }

    let playingFromQueue = false;
    let base = 0;
    if (mode === 'next' || mode === 'now') {
      try {
        playingFromQueue = await isPlayingFromQueue(coordName);
        if (playingFromQueue) base = parseInt((await device.avTransportService().GetPositionInfo()).Track, 10) || 0;
      } catch (err) {
        debugLog.warn('sonos', `${who}: could not read the current position: ${err.message}`);
      }
    }
    let position = base > 0 ? base + 1 : 0;
    let firstEnqueued = null;
    let queued = 0;
    let lastErr = null;
    for (const track of head) {
      try {
        const res = await addToQueueAt(device, track, position, position > 0 ? 1 : 0);
        noteQueueLength(coordName, res);
        if (firstEnqueued === null) firstEnqueued = parseInt(res.FirstTrackNumberEnqueued, 10) || null;
        queued += 1;
        if (position > 0) {
          shiftFills(coordName, position, 1);
          position += 1;
        }
      } catch (err) {
        lastErr = err;
        debugLog.warn('sonos', `${who}: Sonos refused "${track.title || track.uri}": ${err.message}`);
      }
    }
    invalidateQueue(coordName);
    if (queued === 0) throw lastErr;
    if (mode === 'now' && firstEnqueued) {
      roomFavoriteContext.delete(coordName);
      if (!playingFromQueue) await selectQueue(device);
      await device.selectTrack(firstEnqueued);
      await device.play();
    }
    const more = head.length === QUEUE_FIRST_CHUNK && info.total > head.length;
    if (more) startFill(coordName, device, label, [{ tracks: songs, pos: position > 0 ? position : null, ctx: null, sent: urisOf(head) }]);
    return answer(queued, more);
  }));
}

// Finds the row (1-based) that shows `uri`, starting from where the screen
// had it. The list may have changed since it was drawn -- another screen, a
// fill still running, or a quick second tap.
async function findRow(readPage, rowNo, uri, what) {
  const from = Math.max(0, rowNo - 51);
  let best = null;
  for (let start = from; start < rowNo + 50;) {
    const { items, returned } = await readPage(start, 100);
    items.forEach((it, i) => {
      const row = it.nth || start + i + 1;
      if (it.uri === uri && (best === null || Math.abs(row - rowNo) < Math.abs(best - rowNo))) best = row;
    });
    if (returned === 0) break;
    start += returned;
  }
  if (best === null) throw new Error(`that song has moved or is gone -- the ${what} changed`);
  return best;
}

// One edit of the queue, on the group's chain, at the row that shows `uri`.
async function editQueue(roomName, label, trackNo, uri, fn) {
  if (usingMock) return;
  const coordName = coordinatorNameFor(roomName);
  const device = findDevice(coordName);
  if (!device) throw new Error(`Room not found: ${roomName}`);
  await onChain(coordName, () => guarded(`${label}(${coordName}, ${trackNo})`, async () => {
    const row = uri
      ? await findRow((start, count) => browseContainerPaged(coordName, 'Q:0', start, count), trackNo, uri, 'queue')
      : trackNo;
    await fn(device, row, coordName);
  })).finally(() => invalidateQueue(coordName));
}

async function removeQueueTrack(roomName, trackNo, uri) {
  await editQueue(roomName, 'removeQueueTrack', trackNo, uri, async (device, row, coordName) => {
    await device.removeTracksFromQueue(row, 1);
    if (queueLengths.has(coordName)) queueLengths.set(coordName, queueLengths.get(coordName) - 1);
    shiftFills(coordName, row, -1);
  });
}

async function moveQueueTrack(roomName, from, insertBefore, uri) {
  await editQueue(roomName, 'moveQueueTrack', from, uri, async (device, row, coordName) => {
    const before = insertBefore + (row - from);
    await device.avTransportService().ReorderTracksInQueue({
      InstanceID: 0,
      StartingIndex: row,
      NumberOfTracks: 1,
      InsertBefore: before,
      UpdateID: 0
    });
    shiftFills(coordName, row, -1);
    shiftFills(coordName, before > row ? before - 1 : before, 1);
  });
}

async function clearQueue(roomName) {
  if (usingMock) return;
  cancelQueueFill(roomName);
  await editQueue(roomName, 'clearQueue', 0, null, async (device, row, coordName) => {
    cancelQueueFill(coordName);
    await device.flush();
    queueLengths.delete(coordName);
    roomPlaylistContext.delete(coordName);
    roomFavoriteContext.delete(coordName);
  });
}

async function jumpToQueueTrack(roomName, trackNo, uri) {
  await editQueue(roomName, 'jumpToQueueTrack', trackNo, uri, async (device, row, coordName) => {
    let playingFromQueue = false;
    try {
      playingFromQueue = await isPlayingFromQueue(coordName);
    } catch (err) {
      debugLog.warn('sonos', `jumpToQueueTrack(${coordName}): queue-mode check failed: ${err.message}`);
    }
    if (!playingFromQueue) {
      roomFavoriteContext.delete(coordName);
      await selectQueue(device);
    }
    await device.selectTrack(row);
    await device.play();
  });
}

// targetRoomName = the room that will start playing (the one you had
// focused when you opened Sources)
// sourceRoomName = whose physical line-in input to relay (what you
// picked from the Line-In list -- may be the same room, or a different
// one entirely)
async function playLineInFrom(targetRoomName, sourceRoomName) {
  if (usingMock) return;
  const coordName = coordinatorNameFor(targetRoomName);
  const targetDevice = findDevice(coordName);
  if (!targetDevice) throw new Error(`Room not found: ${targetRoomName}`);
  await startPlay(coordName, `linein:${sourceRoomName}`, () => guarded(`playLineInFrom(${coordName} <- ${sourceRoomName})`, async () => {
    const uuid = await getDeviceUUID(sourceRoomName);
    if (!uuid) throw new Error(`${sourceRoomName} is not answering`);
    roomPlaylistContext.delete(coordName);
    roomFavoriteContext.delete(coordName);
    await targetDevice.setAVTransportURI(`x-rincon-stream:${uuid}`);
  }));
}

// Line-In detection has a confirmed real limit, not a guess: tested
// against a real household with GetAudioInputAttributes(), and every
// room that has line-in HARDWARE returned byte-for-byte identical data
// ({"CurrentName":"Audio Component","CurrentIcon":"AudioComponent"}),
// with no field distinguishing "something is actually plugged in" from
// "this model has the port." That data plainly isn't exposed by this
// call. Rather than keep guessing at other fields, config.json supports
// a direct override: set "lineInRoom" to the exact room name (matching
// what shows in the room list) and that becomes the only Line-In entry
// shown, skipping the unreliable hardware probe entirely. Leave it null
// to fall back to showing every hardware-capable room (still useful --
// narrows 9 rooms down to just the ones physically able to do this at
// all, even without knowing which one really has it wired up).
// The friendly label (e.g. "CD Player", "TV") assigned to a room's
// line-in input in the official Sonos app -- comes back as CurrentName
// from the same AudioIn query already used for hardware-capability
// detection. Cached since it essentially never changes mid-session and
// this can now get checked on every now-playing poll while a Line-In
// source is active.
const LINE_IN_NAME_CACHE_MS = 60000;
let lineInNameCache = {}; // roomName (lowercase) -> { name, at }

async function getLineInCurrentName(roomName) {
  const key = (roomName || '').toLowerCase();
  const cached = lineInNameCache[key];
  const now = Date.now();
  if (cached && now - cached.at < LINE_IN_NAME_CACHE_MS) return cached.name;

  const device = findDevice(roomName);
  if (!device) return null;
  try {
    const audioIn = new Services.AudioIn(device.host, device.port);
    const attrs = await withTimeout(audioIn.GetAudioInputAttributes({}), DEVICE_CALL_TIMEOUT_MS, 'GetAudioInputAttributes');
    const name = attrs.CurrentName || null;
    lineInNameCache[key] = { name, at: now };
    return name;
  } catch (err) {
    lineInNameCache[key] = { name: null, at: now };
    return null;
  }
}

const LINE_IN_ROOMS_CACHE_MS = 5 * 60 * 1000;
let lineInRoomsCache = { rooms: null, at: 0 };
async function getLineInRooms() {
  if (usingMock) {
    return [{ roomName: 'Living Room', title: 'Living Room', currentName: 'CD Player' }];
  }

  if (config.lineInRoom) {
    const device = findDevice(config.lineInRoom);
    if (device) {
      debugLog.info('sonos', `Using config.json lineInRoom override: "${config.lineInRoom}"`);
      const currentName = await getLineInCurrentName(config.lineInRoom);
      return [{ roomName: config.lineInRoom, title: config.lineInRoom, currentName }];
    }
    debugLog.warn(
      'sonos',
      `config.json lineInRoom "${config.lineInRoom}" doesn't match any known room name exactly -- falling back to hardware-capability detection`
    );
  }

  if (lineInRoomsCache.rooms && Date.now() - lineInRoomsCache.at < LINE_IN_ROOMS_CACHE_MS) return lineInRoomsCache.rooms;
  let missing = false; // a speaker that didn't answer is asked again next time
  const results = await Promise.all(
    [...devicesByName.entries()].map(async ([key, device]) => {
      const name = displayNameByKey.get(key) || key;
      if (lastReachable.get(device) === false) {
        missing = true;
        return null;
      }
      try {
        const audioIn = new Services.AudioIn(device.host, device.port);
        const attrs = await withTimeout(audioIn.GetAudioInputAttributes({}), DEVICE_CALL_TIMEOUT_MS, 'GetAudioInputAttributes');
        lineInNameCache[name.toLowerCase()] = { name: attrs.CurrentName || null, at: Date.now() };
        return { roomName: name, title: name, currentName: attrs.CurrentName || null };
      } catch (err) {
        // Refused = this model has no line-in; no answer = unknown.
        if (/timed out|timeout|ECONN|EHOST|ENET/i.test(err.message)) missing = true;
        return null;
      }
    })
  );
  const filtered = results.filter((r) => r !== null);
  filtered.sort((a, b) => a.title.localeCompare(b.title));
  if (!missing) lineInRoomsCache = { rooms: filtered, at: Date.now() };
  return filtered;
}

// NOTE ON THIRD-PARTY SERVICES (Amazon Music, Pandora, Spotify, etc.):
// ListAvailableServices() was tried here and confirmed (via a real
// household's debug log) to return Sonos's ENTIRE global catalog of
// 100+ possible services -- not the handful actually linked to a given
// account. Random unrelated services like "Radio Javan" or "storePlay"
// came back alongside real ones, with no reliable local field to tell
// "linked to this household" apart from "exists in Sonos's worldwide
// catalog." The official app's clean, short list comes from Sonos's
// cloud account data instead, which needs a registered Sonos developer
// app + OAuth to access -- a genuinely separate integration from
// anything else in this file. That same catalog IS reused, though, as a
// sid -> name lookup table for labeling favorites by source (see
// loadServiceNameMap / mapDidlNode above) -- repurposed for a job it's
// actually well suited to.
//
// Source browsing is now: Favorites, grouped by the service each one
// came from (via the same labeling logic used for display), plus
// Line-In. Sonos Playlists and Sonos Radio were dropped from the
// top-level list per updated direction -- browseContainer() still
// supports browsing them generically if that changes again later.

function groupLabelFor(item) {
  return item.groupTitle || item.serviceLabel || 'Other';
}

async function getSourceGroups(roomName) {
  const favorites = await getFavorites(roomName);
  const labels = new Set();
  favorites.forEach((item) => labels.add(groupLabelFor(item)));

  const groups = Array.from(labels).map((label) => ({
    id: `svc:${label}`,
    title: label,
    browsable: true
  }));
  groups.sort((a, b) => a.title.localeCompare(b.title));
  const inUse = await getSourcesInUse().catch(() => []);
  groups.forEach((g) => {
    const rooms = inUseRoomsFor(inUse, (u) => u.group === g.title);
    if (rooms) { g.inUse = true; g.inUseRooms = rooms; }
  });
  groups.push({ id: 'linein', title: 'Line-In', browsable: true, isLineInRoot: true });

  // Playlists only shown when they actually exist, and pinned to the
  // very front rather than sorted in alphabetically -- per request.
  // Goes through the same cache getPlaylists() uses, so this doesn't
  // duplicate the fetch.
  // Local Playlists (the panel's own, plus Plex's and any Sonos
  // playlists in their own sections) whenever the Local Music Library
  // is set up; otherwise only if Sonos playlists exist.
  let playlistCount = 0;
  if (!localBrowse.available()) {
    try {
      playlistCount = (await getPlaylists(roomName)).length;
    } catch (err) {
      debugLog.warn('sonos', `getSourceGroups: could not check for playlists: ${err.message}`);
    }
  }
  if (localBrowse.available() || playlistCount > 0) {
    groups.unshift({ id: 'L:LOCALPLAYLISTS', title: 'Local Playlists', browsable: true, isPlaylistRoot: true });
  }

  // Music Library pinned to the very top -- it's the only source here
  // that's genuinely local content rather than a streaming service.
  groups.unshift({ id: 'musiclibrary', title: 'Sonos Music Library', browsable: true, isMusicLibraryRoot: true });

  return groups;
}

// Sonos Playlists -- reuses the same generic browseContainer already
// proven working for Favorites. Honest unknown: whether a playlist here
// comes back as a directly-playable item or a container you need to open
// to see individual tracks -- the frontend handles either case rather
// than assuming, since this hasn't been tested against a real household.
// Confirmed via real data: a playlist container itself has no service
// label (Sonos reports it as unknown) -- only its individual tracks do.
// So determining "what service is this playlist from" means peeking at
// its first track. One extra browseContainer call per playlist; fine at
// the scale of a personal playlist collection.
// Cached with stale-while-revalidate: the first-ever call has to fetch
// for real, but every call after that returns instantly from cache
// (even if a bit stale) while a background refresh quietly updates it
// for next time. Combined with the startup warm-up call in init(), this
// means Playlists should already be warm by the time it's actually
// opened, rather than eating the "peek every playlist's first track"
// delay on first visit.
const PLAYLISTS_CACHE_MS = 60000;
let playlistsCache = { items: null, at: 0, refreshing: false };

async function fetchPlaylistsFresh(roomName) {
  const items = await browseContainer(roomName, 'SQ:');
  const withService = await Promise.all(
    items.map(async (item) => {
      try {
        const tracks = (await getContainerPage(roomName, item.id)).items;
        const serviceLabel = tracks.length > 0 ? tracks[0].serviceLabel : null;
        return { ...item, serviceLabel };
      } catch (err) {
        debugLog.warn('sonos', `getPlaylists: could not peek into "${item.title}" to determine its service: ${err.message}`);
        return { ...item, serviceLabel: null };
      }
    })
  );
  withService.sort((a, b) => a.title.localeCompare(b.title));
  return withService;
}

async function refreshPlaylistsCache(roomName) {
  if (playlistsCache.refreshing && playlistsCache.items) return playlistsCache.items;
  playlistsCache.refreshing = true;
  const gen = playlistsCacheGen;
  try {
    const items = await fetchPlaylistsFresh(roomName);
    // Invalidated while this was running: the answer may predate the
    // change, so hand it back but don't keep it.
    if (gen === playlistsCacheGen) playlistsCache = { items, at: Date.now(), refreshing: false };
    return items;
  } catch (err) {
    playlistsCache.refreshing = false;
    debugLog.warn('sonos', `refreshPlaylistsCache failed: ${err.message}`);
    return playlistsCache.items || [];
  }
}

async function getPlaylists(roomName) {
  const now = Date.now();
  const isStale = !playlistsCache.items || now - playlistsCache.at > PLAYLISTS_CACHE_MS;
  if (!playlistsCache.items) {
    // Nothing cached yet at all (shouldn't normally happen given the
    // startup warm-up, but covers a cold cache gracefully) -- this one
    // call has to actually wait for real data.
    return refreshPlaylistsCache(roomName);
  }
  if (isStale) {
    // Serve what we have immediately; refresh quietly for next time.
    refreshPlaylistsCache(roomName);
  }
  return playlistsCache.items;
}

async function getFavoritesByGroup(roomName, groupLabel, sn) {
  const favorites = await getFavorites(roomName);
  const filtered = favorites.filter((item) => groupLabelFor(item) === groupLabel);
  const sns = [...new Set(filtered.map((i) => i.sn).filter((v) => v !== undefined))];
  // Multiple accounts of this service: the group opens to a user list
  // ("Albert's Playlists" / "Family's Playlists"), each browsing to
  // that account's own favorites -- so nobody stops anyone else's
  // stream by grabbing a station from the wrong login.
  const inUse = await getSourcesInUse().catch(() => []);
  if (sns.length > 1 && sn === undefined) {
    return sns
      .sort((a, b) => Number(a) - Number(b))
      .map((serial) => {
        const mine = filtered.filter((i) => i.sn === serial);
        const rooms = inUseRoomsFor(inUse, (u) => u.group === groupLabel && u.sn === serial);
        return {
          inUse: !!rooms,
          inUseRooms: rooms || undefined,
          id: `fvacct:${mine[0].sid}:${serial}`,
          title: accountLabelFor(mine[0].sid, serial),
          browsable: true,
          isAccountEntry: true,
          sn: serial,
          count: mine.length,
          serviceLabel: groupLabel
        };
      });
  }
  const items = (sn === undefined ? filtered : filtered.filter((i) => i.sn === String(sn))).map((i) => {
    const rooms = inUseRoomsFor(inUse, (u) => u.uri && i.uri && sameFavoriteUri(u.uri, i.uri));
    return rooms ? { ...i, inUse: true, inUseRooms: rooms } : i;
  });
  items.sort((a, b) => a.title.localeCompare(b.title));
  return items;
}

function isMock() {
  return usingMock;
}

module.exports = {
  rescanSpeakers,
  refreshMusicSources,
  init,
  getDeviceHosts,
  getWarmArtUrls,
  getRooms,
  getRoomsTargeted,
  parseGroupRenderingBody,
  getGroupMemberNames,
  patchCoordinatorOptimistically,
  getSavedGroups,
  addSavedGroup,
  deleteSavedGroup,
  updateSavedGroup,
  getLastKnownRooms,
  onLiveUpdate,
  getSourcesInUse,
  onNowPlayingChanged,
  onGroupVolumeChanged,
  getNowPlaying,
  getNowPlayingShared,
  invalidateNowPlaying,
  shutdown,
  coordinatorNameFor,
  play,
  pause,
  next,
  previous,
  setVolume,
  setMute,
  getGroupVolume,
  setGroupVolume,
  setGroupMute,
  setPlayMode,
  setShuffle,
  setCrossfade,
  setSleepTimer,
  getRoomSettings,
  setBass,
  setTreble,
  setLoudness,
  groupRooms,
  seek,
  ungroupRoom,
  getSourceGroups,
  getFavoritesByGroup,
  getPlaylists,
  getLineInRooms,
  browseContainer,
  getContainerPage,
  getMusicLibraryCategories,
  createSonosPlaylist,
  deleteSonosPlaylist,
  addUriToPlaylist,
  addContainerToPlaylist,
  getPlaylistJobs,
  collectContainerTracks,
  removeTrackFromPlaylist,
  saveQueueAsPlaylist,
  setGroupMembers,
  setRepeat,
  renameSonosPlaylist,
  setAccountName,
  loadAccountNames,
  getQueue,
  addTracksToQueue,
  addContainerToQueue,
  removeQueueTrack,
  moveQueueTrack,
  clearQueue,
  jumpToQueueTrack,
  snapshotGroupVolume,
  setQueueChangedCallback,
  setLibraryChangedCallback,
  playItem,
  playPlaylistTrack,
  playLineInFrom,
  isMock,
  isSearching: () => searching,
  onSpeakersFound
};
