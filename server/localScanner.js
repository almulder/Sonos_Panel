// server/localScanner.js
//
// PHASE 2 of the Local Music Library -- the background scanner + index.
//
// Walks the music folder, reads each file's embedded tags with
// music-metadata, and builds a SQLite index at DATA_DIR/library.db --
// which lives in the appdata volume, so the index survives container
// updates. The speakers never see any of this (they just play /stream/
// URLs); the index exists so the PANEL can browse/search an unlimited
// number of tracks, which is the entire point of sidestepping Sonos's
// 65,000-song limit.
//
// Design decisions, all per real requirements:
//   - BATCHED commits (500 files per transaction): the library becomes
//     usable/playable while a scan is still running, without paying
//     per-file transaction overhead across 65k+ files.
//   - INCREMENTAL: a file whose mtime+size match its indexed row is
//     skipped without re-reading tags. First scan is the only slow one;
//     every later scan (including the automatic startup scan) is mostly
//     just stat() calls.
//   - STARTUP RESCAN: every container boot triggers a scan, so the
//     index can never silently drift from the folder after a reboot.
//   - SCHEDULED RESCANS via the RESCAN_SCHEDULE env (Unraid variable):
//     "daily@HH:MM" or "weekly@DAY@HH:MM" (DAY = mon..sun), evaluated
//     in the container's TZ. Blank = startup scans only. inotify-style
//     live watching is deliberately NOT used -- it does not propagate
//     reliably through Unraid's /mnt/user shfs layer.
//   - SONOS COMPATIBILITY FILTER: only files Sonos can actually play
//     get indexed. Everything else lands in an incompatible list (with
//     the reason kept in the DB) and is written to
//     DATA_DIR/incompatible-files.txt -- full path, one per line.
//
// Compatibility rules implemented (Sonos S2 published limits):
//   Lossy:    MP3/MP4/M4A/AAC/HE-AAC/OGG(Vorbis) up to 320 kbps,
//             WMA up to 355 kbps
//   Lossless: FLAC/ALAC up to 24-bit, AIFF/WAV up to 16-bit,
//             all lossless capped at 48 kHz sample rate -- that cap is
//             Sonos's own footnote to the bit-depth table, and it's
//             exactly what a real S2 speaker rejected during Phase 1
//             testing ("can't play due to the sample rate" on a hi-res
//             FLAC), so it's enforced here.

// S1 systems cap lossless at 16-bit (S2 allows 24-bit FLAC/ALAC); the
// SONOS_SYSTEM variable (default s2) picks which ceiling the
// compatibility filter enforces. Files over the limit are listed in
// incompatible-files.txt and never added -- no auto-conversion here.
const SONOS_SYSTEM = String(process.env.SONOS_SYSTEM || 's2').toLowerCase() === 's1' ? 's1' : 's2';
const LOSSLESS_HI_CAP = SONOS_SYSTEM === 's1' ? 16 : 24;

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const debugLog = require('./debugLog');
const localLibrary = require('./localLibrary');
const localPlaylists = require('./localPlaylists');
const transcoder = require('./transcoder');
const textFold = require('./textFold');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const RESCAN_SCHEDULE_RAW = (process.env.RESCAN_SCHEDULE || '').trim();
const DB_FILENAME = 'library.db';
// Extracted embedded covers live here (inside appdata, so they survive
// container updates) -- one image per album DIRECTORY, named by a hash
// of the directory path. Directory granularity because covers are an
// album property: extracting per-track would mean ~160k near-identical
// images for zero gain.
const ART_CACHE_DIRNAME = 'artcache';
const INCOMPATIBLE_FILENAME = 'incompatible-files.txt';

// Commit cadence. 500 keeps transactions chunky enough to be fast over
// 65k+ files while making freshly scanned music browsable/playable in
// well under a minute of scan progress.
const BATCH_SIZE = 500;
// Tag parsing is I/O-bound (especially through the shfs/fuse layer), so
// a small amount of parallelism meaningfully shortens the first full
// scan without hammering the array.
const PARSE_CONCURRENCY = 4;

// Extensions worth even looking at. Superset of what can pass the
// compatibility check -- an .opus file, for instance, isn't in here at
// all because Sonos has no Opus support in any container.
const SCAN_EXTENSIONS = new Set([
  '.mp3', '.mp4', '.m4a', '.aac', '.wma', '.ogg', '.oga',
  '.flac', '.aif', '.aiff', '.wav'
]);

// With transcoding on (v0.21.0), formats Sonos can't play at all are
// worth scanning too -- they're indexed and converted on play.
function isScannedExtension(ext) {
  return SCAN_EXTENSIONS.has(ext) || (transcoder.isEnabled() && transcoder.TRANSCODE_ONLY_EXTENSIONS.includes(ext));
}

// Lossy sources convert to 16-bit FLAC (more bits would add nothing).
function isLossySource(ext, format) {
  const codec = String((format && format.codec) || '').toUpperCase();
  if (['.mp3', '.opus'].includes(ext)) return true;
  if (['.ogg', '.oga'].includes(ext)) return !codec.includes('FLAC');
  if (['.mp4', '.m4a', '.aac'].includes(ext)) return !codec.includes('ALAC');
  if (ext === '.wma') return !codec.includes('LOSSLESS');
  return false;
}

// ---------------------------------------------------------------------
// Compatibility evaluation. Pure function so it's directly testable.
// Takes the file extension and music-metadata's parsed `format` object;
// returns { ok: true } or { ok: false, reason }.
//
// Missing measurements err toward ACCEPTING the file: a lossy file
// whose bitrate couldn't be determined is far more likely a quirky rip
// than a >320kbps one, and wrongly hiding playable music is the worse
// failure. Hard limits (bit depth / sample rate on lossless) are only
// enforced when the parser actually reported the number.
// ---------------------------------------------------------------------
const KBPS = 1000;

function evaluateCompatibility(ext, format) {
  const f = format || {};
  const codec = String(f.codec || '');
  const codecUpper = codec.toUpperCase();
  const kbps = f.bitrate ? Math.round(f.bitrate / KBPS) : null;
  const bits = f.bitsPerSample || null;
  const rate = f.sampleRate || null;

  const lossyCap = (capKbps, label) => {
    if (kbps !== null && kbps > capKbps) {
      return { ok: false, reason: `${label} ${kbps} kbps exceeds Sonos limit (${capKbps} kbps)` };
    }
    return { ok: true };
  };
  const losslessCap = (capBits, label) => {
    if (bits !== null && bits > capBits) {
      return { ok: false, reason: `${label} ${bits}-bit exceeds Sonos limit (${capBits}-bit)` };
    }
    if (rate !== null && rate > 48000) {
      return { ok: false, reason: `${label} ${Math.round(rate / 100) / 10} kHz sample rate exceeds Sonos limit (48 kHz)` };
    }
    return { ok: true };
  };

  switch (ext) {
    case '.mp3':
      return lossyCap(320, 'MP3');
    case '.mp4':
    case '.m4a':
    case '.aac':
      // The MP4 family carries either AAC (lossy) or ALAC (lossless) --
      // the codec, not the extension, decides which rule applies.
      if (codecUpper.includes('ALAC')) return losslessCap(LOSSLESS_HI_CAP, 'ALAC');
      if (codecUpper.includes('AAC') || codec === '') return lossyCap(320, 'AAC');
      return { ok: false, reason: `unsupported codec "${codec}" in ${ext} container` };
    case '.wma':
      if (codecUpper.includes('LOSSLESS')) {
        return { ok: false, reason: 'WMA Lossless is not supported by Sonos' };
      }
      return lossyCap(355, 'WMA');
    case '.ogg':
    case '.oga':
      if (codecUpper.includes('OPUS')) {
        return { ok: false, reason: 'Opus codec is not supported by Sonos' };
      }
      if (codecUpper.includes('VORBIS') || codec === '') return lossyCap(320, 'OGG');
      return { ok: false, reason: `unsupported codec "${codec}" in Ogg container` };
    case '.flac':
      return losslessCap(LOSSLESS_HI_CAP, 'FLAC');
    case '.aif':
    case '.aiff':
      return losslessCap(16, 'AIFF');
    case '.wav':
      return losslessCap(16, 'WAV');
    case '.opus':
      return { ok: false, reason: 'Opus codec is not supported by Sonos' };
    case '.dsf':
    case '.dff':
      return { ok: false, reason: 'DSD is not supported by Sonos' };
    case '.ape':
      return { ok: false, reason: "Monkey's Audio (APE) is not supported by Sonos" };
    case '.wv':
      return { ok: false, reason: 'WavPack is not supported by Sonos' };
    default:
      return { ok: false, reason: `unsupported file type ${ext}` };
  }
}

// ---------------------------------------------------------------------
// Rescan schedule parsing: "daily@HH:MM" | "weekly@DAY@HH:MM" | "".
// Evaluated against the container's local time (set TZ for that to
// mean wall-clock time -- see the Unraid template / Dockerfile).
// ---------------------------------------------------------------------
const DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function parseSchedule(raw) {
  if (!raw) return null;
  const parts = raw.toLowerCase().split('@').map((p) => p.trim());
  const timePart = parts[parts.length - 1];
  const m = /^(\d{1,2}):(\d{2})$/.exec(timePart);
  if (!m) return { raw, valid: false };
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return { raw, valid: false };
  if (parts.length === 2 && parts[0] === 'daily') {
    return { raw, valid: true, type: 'daily', hh, mm };
  }
  if (parts.length === 3 && parts[0] === 'weekly') {
    const day = parts[1].slice(0, 3);
    if (!(day in DOW)) return { raw, valid: false };
    return { raw, valid: true, type: 'weekly', dow: DOW[day], hh, mm };
  }
  return { raw, valid: false };
}

function describeSchedule(sched) {
  if (!sched) return 'startup scans only (RESCAN_SCHEDULE not set)';
  if (!sched.valid) return `INVALID ("${sched.raw}") -- expected daily@HH:MM or weekly@DAY@HH:MM; startup scans only`;
  const t = `${String(sched.hh).padStart(2, '0')}:${String(sched.mm).padStart(2, '0')}`;
  if (sched.type === 'daily') return `daily at ${t}`;
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `weekly on ${names[sched.dow]} at ${t}`;
}

// Raise when a scan would read or judge files differently than before: the
// first start after that always scans (see shouldScanAtStartup).
const SCAN_REVISION = 1;
// A restart within this long after a finished scan doesn't scan again.
const STARTUP_SCAN_MAX_AGE_MS = 6 * 60 * 60 * 1000;
// A file whose tags can't be read in this time is skipped as unreadable; one
// damaged file used to be able to keep a scan going for ever.
const PARSE_TIMEOUT_MS = 60 * 1000;
const TOO_SLOW = 'took too long to read';
function parseFile(mm, abs, options) {
  let timer;
  return Promise.race([
    mm.parseFile(abs, options),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(TOO_SLOW)), PARSE_TIMEOUT_MS); })
  ]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------
let db = null;
let stmts = null;
let onProgressCb = null;
let transcodeModeChanged = false;
let unavailableReason = 'not initialized';
let schedule = null;
let scheduleTimer = null;
let lastScheduleSlot = '';
// Throttle for the periodic progress LOG line (WebSocket progress is
// separate and fires per batch) -- exists because a first full scan of
// a big library over the fuse layer can run for an hour+, and a log
// that says nothing between "Scan starting" and "Scan complete" is
// indistinguishable from a hang.
const PROGRESS_LOG_INTERVAL_MS = 30000;
let lastProgressLogMs = 0;

// Changes whenever the index does. The browse layer keeps counts and lists
// for as long as this stays the same, instead of asking the database on
// every tap whether anything changed. While a scan is writing it moves at
// most every 30 s, so a long first scan still shows up along the way.
let libraryVersion = 1;
let versionBumpedAt = 0;
function bumpLibraryVersion() {
  libraryVersion += 1;
  versionBumpedAt = Date.now();
}
function getLibraryVersion() {
  return libraryVersion;
}
let cachedCounts = null;
function getCounts() {
  if (!cachedCounts || cachedCounts.version !== libraryVersion) {
    cachedCounts = {
      version: libraryVersion,
      tracks: stmts.countTracks.get().c,
      incompatible: stmts.countIncompatible.get().c,
      transcoded: stmts.countTranscoded.get().c
    };
  }
  const { version, ...counts } = cachedCounts;
  return counts;
}

const scanState = {
  state: 'idle', // 'idle' | 'enumerating' | 'scanning'
  reason: null,
  startedAt: null,
  total: 0,
  processed: 0,
  indexed: 0,
  incompatible: 0,
  skippedUnchanged: 0,
  transcoded: 0,
  batches: 0,
  lastScan: null,
  lastError: null
};

function emitProgress(extra) {
  if (!onProgressCb) return;
  try {
    onProgressCb({
      state: scanState.state,
      reason: scanState.reason,
      total: scanState.total,
      processed: scanState.processed,
      indexed: scanState.indexed,
      incompatible: scanState.incompatible,
      skippedUnchanged: scanState.skippedUnchanged,
      batches: scanState.batches,
      lastScan: scanState.lastScan,
      ...extra
    });
  } catch (err) {
    debugLog.warn('scanner', `progress callback failed: ${err.message}`);
  }
}

// ---------------------------------------------------------------------
// init -- open/create the DB, prepare statements, start the scheduler.
// Returns true when the scanner is usable. Degrades gracefully (with a
// logged reason) rather than taking the panel down: the panel's core
// Sonos features owe nothing to this module.
// ---------------------------------------------------------------------
function init(options) {
  onProgressCb = (options && options.onProgress) || null;
  if (!localLibrary.isEnabled()) {
    unavailableReason = 'Local Music Library is not enabled (no Music Path mounted)';
    return false;
  }
  let Database;
  try {
    // eslint-disable-next-line global-require
    Database = require('better-sqlite3');
  } catch (err) {
    unavailableReason = `better-sqlite3 unavailable: ${err.message}`;
    debugLog.error('scanner', unavailableReason);
    return false;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    db = new Database(path.join(DATA_DIR, DB_FILENAME));
    // WAL so status/browse reads stay snappy while a scan is writing.
    db.pragma('journal_mode = WAL');
    // The default 2 MB of cache had every search read the file again.
    db.pragma('cache_size = -65536');
    db.pragma('mmap_size = 536870912');
    db.exec(`
      CREATE TABLE IF NOT EXISTS tracks (
        path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        size INTEGER NOT NULL,
        generation INTEGER NOT NULL,
        title TEXT, artist TEXT, album_artist TEXT, album TEXT,
        composer TEXT, genre TEXT,
        track_no INTEGER, disc_no INTEGER, year INTEGER,
        duration_s INTEGER, mime TEXT, embedded_art INTEGER DEFAULT 0,
        art TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
      CREATE INDEX IF NOT EXISTS idx_tracks_album_artist ON tracks(album_artist);
      CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
      CREATE INDEX IF NOT EXISTS idx_tracks_genre ON tracks(genre);
      CREATE INDEX IF NOT EXISTS idx_tracks_composer ON tracks(composer);
      CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title);
      CREATE INDEX IF NOT EXISTS idx_tracks_mtime ON tracks(mtime_ms);
      CREATE TABLE IF NOT EXISTS incompatible (
        path TEXT PRIMARY KEY,
        reason TEXT,
        generation INTEGER NOT NULL,
        mtime_ms INTEGER,
        size INTEGER
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    `);
    // In-place migration for databases created before incompatible
    // files learned to skip: add the mtime/size columns if missing.
    // Existing rows keep NULLs, which never match a stat -- so each
    // known-bad file gets re-parsed exactly once more (repopulating
    // the columns) and skips forever after. No data loss, no forced
    // full rescan.
    const incompatCols = db.prepare('PRAGMA table_info(incompatible)').all().map((c) => c.name);
    if (!incompatCols.includes('mtime_ms')) db.exec('ALTER TABLE incompatible ADD COLUMN mtime_ms INTEGER');
    if (!incompatCols.includes('size')) db.exec('ALTER TABLE incompatible ADD COLUMN size INTEGER');
    // v0.6.0: resolved artwork reference per track. 'f:<image relpath>'
    // = folder image, 'e:<cachefile>' = extracted embedded cover,
    // '' = checked and none, NULL = not yet resolved (triggers the art
    // pass below). Existing rows get NULL from the ALTER and are
    // backfilled WITHOUT re-parsing audio -- see resolveArtPass().
    const trackCols = db.prepare('PRAGMA table_info(tracks)').all().map((c) => c.name);
    if (!trackCols.includes('art')) db.exec('ALTER TABLE tracks ADD COLUMN art TEXT');
    // v0.21.0: transcode target ("flac:24:48000") for a file Sonos
    // can't play as-is; NULL = plays natively.
    if (!trackCols.includes('transcode')) db.exec('ALTER TABLE tracks ADD COLUMN transcode TEXT');
    // v0.24.9: when a song first appeared, for Recently Added. The file date
    // it used before also changes when a file is retagged or converted. What
    // was here already keeps its file date.
    if (!trackCols.includes('added_ms')) {
      db.exec('ALTER TABLE tracks ADD COLUMN added_ms INTEGER');
      db.exec('UPDATE tracks SET added_ms = mtime_ms');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_tracks_added ON tracks(added_ms DESC, path)');
    // v0.24.13: what a song can be found by (see textFold.js). Filled for the
    // songs that were already here by fillSearchColumn().
    if (!trackCols.includes('search')) db.exec('ALTER TABLE tracks ADD COLUMN search TEXT');
    // Song search and the A-Z song lists: both columns they look at, already
    // in the order they are shown.
    // A library from before gets it once every song has its search text:
    // keeping it up to date meanwhile made that take minutes.
    if (!db.prepare('SELECT 1 FROM tracks LIMIT 1').get()
      || db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_tracks_find'").get()) createSearchIndex();
    // Songs whose file is gone, to recognise them when it turns up somewhere
    // else, and where files went: speakers keep the old address in their
    // queues and playlists.
    db.exec(`
      CREATE TABLE IF NOT EXISTS gone (
        path TEXT PRIMARY KEY, title TEXT, artist TEXT, album TEXT,
        duration_s INTEGER, added_ms INTEGER, gone_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS moved (from_path TEXT PRIMARY KEY, to_path TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_moved_to ON moved(to_path);
      CREATE TABLE IF NOT EXISTS unused_covers (name TEXT PRIMARY KEY, since_ms INTEGER NOT NULL);
    `);
    // The browse layer asks by COALESCE(album_artist, '') and
    // COALESCE(album, ''), which the plain column indexes above can't
    // answer: opening one album read the whole table. The expressions must
    // stay spelled exactly like the ones in localBrowse.js. art is in it so
    // the artist and album lists can be read from the index alone. Built
    // once, on the first start with this version.
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_browse
      ON tracks(COALESCE(album_artist, ''), COALESCE(album, ''), art)`);
    fs.mkdirSync(path.join(DATA_DIR, ART_CACHE_DIRNAME), { recursive: true });
    stmts = {
      getTrack: db.prepare('SELECT mtime_ms, size FROM tracks WHERE path = ?'),
      touchTrack: db.prepare('UPDATE tracks SET generation = ? WHERE path = ?'),
      upsertTrack: db.prepare(`
        INSERT INTO tracks (path, mtime_ms, size, generation, title, artist, album_artist, album,
                            composer, genre, track_no, disc_no, year, duration_s, mime, embedded_art, art, transcode, added_ms, search)
        VALUES (@path, @mtime_ms, @size, @generation, @title, @artist, @album_artist, @album,
                @composer, @genre, @track_no, @disc_no, @year, @duration_s, @mime, @embedded_art, @art, @transcode, @added_ms, @search)
        ON CONFLICT(path) DO UPDATE SET
          mtime_ms=excluded.mtime_ms, size=excluded.size, generation=excluded.generation,
          title=excluded.title, artist=excluded.artist, album_artist=excluded.album_artist,
          album=excluded.album, composer=excluded.composer, genre=excluded.genre,
          track_no=excluded.track_no, disc_no=excluded.disc_no, year=excluded.year,
          duration_s=excluded.duration_s, mime=excluded.mime, embedded_art=excluded.embedded_art,
          art=excluded.art, transcode=excluded.transcode, search=excluded.search
      `),
      artRowsAfter: db.prepare('SELECT path, art, embedded_art FROM tracks WHERE path > ? ORDER BY path LIMIT 2000'),
      setArt: db.prepare('UPDATE tracks SET art = ? WHERE path = ?'),
      getIncompatibleRow: db.prepare('SELECT mtime_ms, size, reason FROM incompatible WHERE path = ?'),
      touchIncompatible: db.prepare('UPDATE incompatible SET generation = ? WHERE path = ?'),
      upsertIncompatible: db.prepare(`
        INSERT INTO incompatible (path, reason, generation, mtime_ms, size) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET reason=excluded.reason, generation=excluded.generation,
          mtime_ms=excluded.mtime_ms, size=excluded.size
      `),
      countStaleTracks: db.prepare('SELECT COUNT(*) AS c FROM tracks WHERE generation <> ?'),
      // Everything below one folder: '0' is the character after '/'.
      keepTracksUnder: db.prepare("UPDATE tracks SET generation = ? WHERE path >= ? || '/' AND path < ? || '0'"),
      keepIncompatibleUnder: db.prepare("UPDATE incompatible SET generation = ? WHERE path >= ? || '/' AND path < ? || '0'"),
      deleteMeta: db.prepare('DELETE FROM meta WHERE key = ?'),
      staleTracks: db.prepare('SELECT path, title, artist, album, duration_s, added_ms FROM tracks WHERE generation <> ?'),
      trackDetails: db.prepare('SELECT path, title, artist, album, duration_s FROM tracks WHERE path = ?'),
      addedSince: db.prepare('SELECT path FROM tracks WHERE added_ms >= ? AND generation = ?').pluck(),
      setAdded: db.prepare('UPDATE tracks SET added_ms = ? WHERE path = ?'),
      deleteTrack: db.prepare('DELETE FROM tracks WHERE path = ?'),
      allGone: db.prepare('SELECT path, title, artist, album, duration_s, added_ms, gone_ms FROM gone'),
      saveGone: db.prepare(`INSERT OR REPLACE INTO gone (path, title, artist, album, duration_s, added_ms, gone_ms)
        VALUES (@path, @title, @artist, @album, @duration_s, @added_ms, @gone_ms)`),
      deleteGone: db.prepare('DELETE FROM gone WHERE path = ?'),
      pruneGone: db.prepare('DELETE FROM gone WHERE gone_ms < ?'),
      sameTitle: db.prepare('SELECT path, title, artist, album, duration_s FROM tracks WHERE title = ? COLLATE NOCASE AND generation = ?'),
      // '.' to '/' is every name that goes on with a dot.
      sameName: db.prepare("SELECT path FROM tracks WHERE path >= ? || '.' AND path < ? || '/' AND generation = ?").pluck(),
      movedTo: db.prepare('SELECT to_path FROM moved WHERE from_path = ?').pluck(),
      moveOn: db.prepare('UPDATE moved SET to_path = ? WHERE to_path = ?'),
      saveMoved: db.prepare('INSERT OR REPLACE INTO moved (from_path, to_path) VALUES (?, ?)'),
      deleteMoved: db.prepare('DELETE FROM moved WHERE from_path = ?'),
      searchRowsAfter: db.prepare('SELECT rowid AS id, title, artist, album, album_artist, search FROM tracks WHERE rowid > ? ORDER BY rowid LIMIT 300'),
      setSearch: db.prepare('UPDATE tracks SET search = ? WHERE rowid = ?'),
      deleteStaleIncompatible: db.prepare('DELETE FROM incompatible WHERE generation <> ?'),
      countTracks: db.prepare('SELECT COUNT(*) AS c FROM tracks'),
      countIncompatible: db.prepare('SELECT COUNT(*) AS c FROM incompatible'),
      countTranscoded: db.prepare('SELECT COUNT(*) AS c FROM tracks WHERE transcode IS NOT NULL'),
      getTranscode: db.prepare('SELECT transcode FROM tracks WHERE path = ?'),
      listIncompatible: db.prepare('SELECT path, reason FROM incompatible ORDER BY path'),
      getIncompatibleReason: db.prepare('SELECT reason FROM incompatible WHERE path = ?'),
      getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
      setMeta: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    };
    // Transcoding switched on or off since the last run: the verdicts it
    // decides are stale. Turning it on forgets the incompatible list
    // (those files get one fresh look and most become tracks); turning
    // it off drops the transcoded tracks (they get re-filed as
    // incompatible, or vanish if only scanned because of transcoding).
    const transcodeMode = transcoder.isEnabled() ? 'on' : 'off';
    const prevModeRow = stmts.getMeta.get('transcodeMode');
    const prevMode = prevModeRow ? prevModeRow.value : 'off';
    if (prevMode !== transcodeMode) {
      transcodeModeChanged = true;
      if (transcodeMode === 'on') {
        const n = db.prepare('DELETE FROM incompatible').run().changes;
        if (n) debugLog.info('scanner', `Transcoding is now on: re-checking ${n} previously incompatible file(s) on this scan`);
      } else {
        const n = db.prepare('DELETE FROM tracks WHERE transcode IS NOT NULL').run().changes;
        if (n) debugLog.info('scanner', `Transcoding is now off: ${n} track(s) that needed it are re-checked on this scan`);
      }
      stmts.setMeta.run('transcodeMode', transcodeMode);
    }
    const lastScanRow = stmts.getMeta.get('lastScan');
    if (lastScanRow) {
      try { scanState.lastScan = JSON.parse(lastScanRow.value); } catch (err) { /* ignore */ }
    }
  } catch (err) {
    unavailableReason = `could not open library database: ${err.message}`;
    debugLog.error('scanner', unavailableReason);
    db = null;
    return false;
  }
  unavailableReason = null;
  fillSearchColumn().catch((err) => debugLog.warn('scanner', `could not prepare the search: ${err.message}`));
  schedule = parseSchedule(RESCAN_SCHEDULE_RAW);
  if (schedule && !schedule.valid) {
    debugLog.warn('scanner', `RESCAN_SCHEDULE "${RESCAN_SCHEDULE_RAW}" is invalid -- expected daily@HH:MM or weekly@DAY@HH:MM. Falling back to startup scans only.`);
  }
  debugLog.info('scanner', `Library index ready at ${path.join(DATA_DIR, DB_FILENAME)} (${stmts.countTracks.get().c} tracks indexed). Rescan schedule: ${describeSchedule(schedule)}.`);
  startScheduleTicker();
  return true;
}

function createSearchIndex() {
  db.exec('CREATE INDEX IF NOT EXISTS idx_tracks_find ON tracks(title COLLATE NOCASE, search)');
  db.exec('DROP INDEX IF EXISTS idx_tracks_search'); // what it replaces
}

// Songs indexed before there was a search column (or a newer fold()) get
// theirs in small steps while everything runs. Until that's done a search
// works out the missing ones itself, slower and without the accents.
let searchReady = false;
async function fillSearchColumn() {
  const done = stmts.getMeta.get('searchFold');
  // A version without the search column may have scanned since.
  const { lastScan } = scanState;
  const current = done && Number(done.value) === textFold.FOLD_VERSION
    && (!lastScan || lastScan.searchFold === textFold.FOLD_VERSION)
    && !stmts.getMeta.get('scanUnfinished')
    && !db.prepare('SELECT 1 FROM tracks WHERE search IS NULL LIMIT 1').get();
  if (current) { createSearchIndex(); searchReady = true; return; }
  stmts.deleteMeta.run('searchFold');
  let after = 0;
  const update = db.transaction((rows) => {
    const until = Date.now() + 15;
    let n = 0;
    for (const row of rows) {
      const text = textFold.searchText(row);
      if (text !== row.search) { stmts.setSearch.run(text, row.id); n += 1; }
      after = row.id;
      if (Date.now() >= until) break;
    }
    return n;
  });
  let filled = 0;
  for (;;) {
    const rows = stmts.searchRowsAfter.all(after);
    if (rows.length === 0) break;
    filled += update(rows);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  createSearchIndex();
  stmts.setMeta.run('searchFold', String(textFold.FOLD_VERSION));
  if (scanState.lastScan) {
    scanState.lastScan.searchFold = textFold.FOLD_VERSION;
    stmts.setMeta.run('lastScan', JSON.stringify(scanState.lastScan));
  }
  searchReady = true;
  bumpLibraryVersion();
  if (filled) debugLog.info('scanner', `Search is ready for ${filled} song(s) that were already in the library`);
}
function isSearchReady() {
  return searchReady;
}

function startScheduleTicker() {
  if (scheduleTimer || !schedule || !schedule.valid) return;
  scheduleTimer = setInterval(() => {
    const now = new Date();
    if (now.getHours() !== schedule.hh || now.getMinutes() !== schedule.mm) return;
    if (schedule.type === 'weekly' && now.getDay() !== schedule.dow) return;
    // One trigger per matching minute, even across the ~2 ticks that
    // land inside it.
    const slot = `${schedule.raw}|${now.toDateString()} ${schedule.hh}:${schedule.mm}`;
    if (slot === lastScheduleSlot) return;
    lastScheduleSlot = slot;
    debugLog.info('scanner', `Scheduled rescan triggered (${describeSchedule(schedule)})`);
    startScan('scheduled');
  }, 30000);
}

// ---------------------------------------------------------------------
// Filesystem walk -- enumerate first (so progress has a real total),
// then process. Hidden files/dirs skipped, same as the browse listing.
// `unreadable` lists folders that exist but couldn't be read: what the
// index knows below them is kept, not treated as deleted.
// ---------------------------------------------------------------------
async function enumerateFiles() {
  const root = path.resolve(localLibrary.MUSIC_DIR);
  const found = [];
  const unreadable = [];
  const dirs = [''];
  while (dirs.length > 0) {
    const relDir = dirs.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(path.join(root, relDir), { withFileTypes: true });
    } catch (err) {
      if (!relDir) throw new Error(`the music folder could not be read (${err.code || err.message}); the library was left as it was`);
      debugLog.warn('scanner', `cannot read directory "${relDir}": ${err.message}`);
      if (err.code !== 'ENOENT') unreadable.push(relDir);
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        dirs.push(rel);
      } else if (ent.isFile() && isScannedExtension(path.extname(ent.name).toLowerCase())) {
        found.push(rel);
        if (found.length % 5000 === 0) {
          emitProgress({ state: 'enumerating', total: found.length });
        }
        if (found.length % 10000 === 0) {
          debugLog.info('scanner', `Enumerating: ${found.length} files found so far...`);
        }
      }
    }
  }
  return { files: found, unreadable };
}

// Pending writes accumulated between batch commits. Each entry is
// {kind: 'track'|'touch'|'incompatible', ...payload}.
let pendingOps = [];

function commitBatch(generation, force) {
  if (pendingOps.length === 0) return;
  if (!force && pendingOps.length < BATCH_SIZE) return;
  const ops = pendingOps;
  pendingOps = [];
  const txn = db.transaction((batch) => {
    for (const op of batch) {
      if (op.kind === 'track') stmts.upsertTrack.run(op.row);
      else if (op.kind === 'touch') stmts.touchTrack.run(generation, op.path);
      else if (op.kind === 'touchIncompatible') stmts.touchIncompatible.run(generation, op.path);
      else if (op.kind === 'incompatible') stmts.upsertIncompatible.run(op.path, op.reason, generation, op.mtime_ms, op.size);
    }
  });
  txn(ops);
  scanState.batches += 1;
  if (Date.now() - versionBumpedAt > 30000 && ops.some((op) => op.kind === 'track')) bumpLibraryVersion();
  emitProgress({});
}

// ---------------------------------------------------------------------
// Artwork resolution. Priority: folder image (cover.jpg etc., shared by
// the whole directory) -> embedded cover extracted once per directory
// into DATA_DIR/artcache -> '' meaning "checked, none". The reference
// string stored in tracks.art is what the browse layer turns into a
// URL with zero filesystem work at browse time.
// ---------------------------------------------------------------------
const ART_EXTS = ['jpg', 'png', 'gif', 'webp'];

function artCacheNameFor(dirRel) {
  return crypto.createHash('sha1').update(dirRel).digest('hex');
}

function extFromPictureFormat(format) {
  const f = String(format || '').toLowerCase();
  if (f.includes('png')) return 'png';
  if (f.includes('gif')) return 'gif';
  if (f.includes('webp')) return 'webp';
  return 'jpg';
}

// Returns the cache filename for this directory's embedded cover,
// writing it from `picture` if not already cached. Null on failure.
function ensureEmbeddedArtCached(dirRel, picture, forceWrite) {
  const hash = artCacheNameFor(dirRel);
  const cacheDir = path.join(DATA_DIR, ART_CACHE_DIRNAME);
  if (!forceWrite) {
    for (const ext of ART_EXTS) {
      if (fs.existsSync(path.join(cacheDir, `${hash}.${ext}`))) return `${hash}.${ext}`;
    }
  } else {
    // A changed file is being re-parsed: its embedded cover is the
    // current truth, so overwrite (and clear other-extension variants)
    // rather than serving whatever was extracted before the retag.
    for (const ext of ART_EXTS) {
      try { fs.unlinkSync(path.join(cacheDir, `${hash}.${ext}`)); } catch (err) { /* absent */ }
    }
  }
  if (!picture || !picture.data || picture.data.length === 0) return null;
  const file = `${hash}.${extFromPictureFormat(picture.format)}`;
  try {
    fs.writeFileSync(path.join(cacheDir, file), Buffer.from(picture.data));
    return file;
  } catch (err) {
    debugLog.warn('scanner', `could not cache embedded art for "${dirRel}": ${err.message}`);
    return null;
  }
}

function dirOf(rel) {
  return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
}

const coversWritten = new Map(); // folder -> cache file, for the scan that is running
function resolveArtInline(rel, common) {
  const dir = dirOf(rel);
  const folderArt = localLibrary.findFolderArt(dir);
  if (folderArt) return `f:${folderArt}`;
  const pics = (common && common.picture) || [];
  if (pics.length > 0) {
    // forceWrite: this only runs for NEW or CHANGED files, so the
    // freshly parsed picture wins over any previously cached one.
    // Once per folder and scan: every song of an album carries the same one.
    const cached = coversWritten.get(dir) || ensureEmbeddedArtCached(dir, pics[0], true);
    if (cached) {
      coversWritten.set(dir, cached);
      return `e:${cached}`;
    }
  }
  return '';
}

function firstOrJoin(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join('; ') || null;
  return value || null;
}

let newPaths = []; // songs this scan added
let firstUnfinishedScan = 0; // set when the scans before this one were cut short
let firstScan = false;
async function processFile(rel, generation, mm) {
  const abs = path.join(path.resolve(localLibrary.MUSIC_DIR), rel);
  let stat;
  try {
    stat = await fs.promises.stat(abs);
  } catch (err) {
    return; // vanished mid-scan; the stale sweep will handle its row
  }
  const existing = stmts.getTrack.get(rel);
  if (existing && existing.mtime_ms === Math.round(stat.mtimeMs) && existing.size === stat.size) {
    scanState.skippedUnchanged += 1;
    pendingOps.push({ kind: 'touch', path: rel });
    return;
  }
  // Known-incompatible files skip the same way -- their verdict can't
  // change unless the file does, and without this every rescan
  // (including every startup scan) would re-parse the entire reject
  // list just to reject it again. Files that could not be READ are tried
  // again every time: a disk or share problem passes. The slow ones, a
  // minute each, only once more.
  const knownBad = stmts.getIncompatibleRow.get(rel);
  const wasSlow = !!knownBad && knownBad.reason.includes(TOO_SLOW);
  if (knownBad && (wasSlow || !knownBad.reason.startsWith('unreadable')) && knownBad.mtime_ms === Math.round(stat.mtimeMs) && knownBad.size === stat.size) {
    scanState.skippedUnchanged += 1;
    pendingOps.push({ kind: 'touchIncompatible', path: rel });
    return;
  }
  const ext = path.extname(rel).toLowerCase();
  let meta = null;
  let verdict;
  try {
    meta = await parseFile(mm, abs, { duration: true });
    verdict = evaluateCompatibility(ext, meta.format);
  } catch (err) {
    // The disk or the share, not the file (Node's own ERR_... codes are what
    // a damaged one gives): what is known of the song stays, and the next
    // scan looks again.
    if (existing && /^E(?!RR_)/.test(err.code || '')) {
      debugLog.warn('scanner', `could not read "${rel}" (${err.message}); keeping what was known about it`);
      pendingOps.push({ kind: 'touch', path: rel });
      return;
    }
    verdict = { ok: false, unreadable: true, reason: `unreadable (${err.message})` };
  }
  // Anything Sonos refuses but ffmpeg can read becomes a normal track
  // that's converted when played (see transcoder.js).
  let transcode = null;
  if (!verdict.ok && !verdict.unreadable && transcoder.isEnabled()) {
    transcode = transcoder.targetFor(meta && meta.format, isLossySource(ext, meta && meta.format));
    scanState.transcoded += 1;
  }
  if (!verdict.ok && !transcode) {
    scanState.incompatible += 1;
    const again = verdict.unreadable && verdict.reason.includes(TOO_SLOW) && !wasSlow;
    pendingOps.push({
      kind: 'incompatible', path: rel, reason: verdict.reason,
      mtime_ms: again ? null : Math.round(stat.mtimeMs), size: stat.size
    });
    if (again && existing) pendingOps.push({ kind: 'touch', path: rel }); // stays playable until the second try
    return;
  }
  const common = (meta && meta.common) || {};
  const format = (meta && meta.format) || {};
  const guessed = localLibrary.describeTrack(rel);
  scanState.indexed += 1;
  if (!existing) newPaths.push(rel);
  const row = {
    path: rel,
    mtime_ms: Math.round(stat.mtimeMs),
    size: stat.size,
    generation,
    title: common.title || guessed.title,
    artist: firstOrJoin(common.artist) || guessed.artist || null,
    album_artist: firstOrJoin(common.albumartist) || firstOrJoin(common.artist) || guessed.artist || null,
    album: common.album || guessed.album || null,
    composer: firstOrJoin(common.composer),
    genre: firstOrJoin(common.genre),
    track_no: (common.track && common.track.no) || null,
    disc_no: (common.disk && common.disk.no) || null,
    year: common.year || null,
    duration_s: Math.round((format.duration) || 0),
    mime: transcode ? 'audio/flac' : localLibrary.contentTypeFor(rel),
    embedded_art: common.picture && common.picture.length > 0 ? 1 : 0,
    art: resolveArtInline(rel, common),
    transcode,
    // Only used for a new song. On the very first scan everything is new,
    // so the file dates say more.
    added_ms: firstScan ? Math.round(stat.mtimeMs) : generation
  };
  row.search = textFold.searchText(row);
  pendingOps.push({ kind: 'track', row });
}

// ---------------------------------------------------------------------
// Art pass -- runs after every scan and keeps EVERY track's art
// reference true, not just unresolved ones (v0.10.0: fully
// self-healing). Per directory, the desired reference is recomputed:
//   folder image present (fresh lookup -- the cache is cleared each
//   scan)                                  -> f:<image>
//   else an extracted cover already cached -> e:<file>  (re-extracted
//   from a flagged track if the cache file was deleted)
//   else                                   -> ''
// This heals the previously documented gaps: a deleted cover.jpg no
// longer leaves rows pointing at a missing image (they fall back to
// the embedded extraction or none), a wiped artcache regenerates, and
// a later-added folder image still upgrades everything. Replacing an
// EMBEDDED cover is handled upstream: the retag changes the file's
// mtime, processFile re-parses it, and resolveArtInline force-writes
// the cache. Cost: one full-table read plus a readdir per music
// folder per scan -- seconds at 160k tracks / 13k folders.
// ---------------------------------------------------------------------
//
// Everything here runs in small steps with the event loop free in
// between: done in one go it froze the whole server for about 18 s at
// the end of every scan (40,000 folders), panels and music alike.
const ART_READ_AHEAD = 16;
const MAX_BLOCK_MS = 15;
const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

async function resolveArtPass(mm, unreadable, coversInUse) {
  const startMs = Date.now();
  const dirs = new Map(); // dirRel -> { rows: [{path, art}], embeddedSample }
  for (let after = ''; ;) {
    const rows = stmts.artRowsAfter.all(after);
    if (rows.length === 0) break;
    after = rows[rows.length - 1].path;
    for (const row of rows) {
      const dir = dirOf(row.path);
      // Folder couldn't be read this time: leave its covers alone.
      if (unreadable.some((u) => dir === u || dir.startsWith(`${u}/`))) continue;
      let d = dirs.get(dir);
      if (!d) { d = { rows: [], embeddedSample: null }; dirs.set(dir, d); }
      d.rows.push(row);
      if (row.embedded_art === 1 && !d.embeddedSample) d.embeddedSample = row.path;
    }
    await yieldToEventLoop();
  }
  if (dirs.size === 0) return null;
  const cacheDir = path.join(DATA_DIR, ART_CACHE_DIRNAME);
  const counts = { folders: dirs.size, folderImages: 0, embedded: 0, extracted: 0, none: 0 };
  const updates = [];
  let processedDirs = 0;
  lastProgressLogMs = Date.now();
  const dirNames = [...dirs.keys()];
  let lastYieldMs = Date.now();
  for (const [dir, d] of dirs) {
    // Read the next few folders without blocking; findFolderArt below then
    // answers from the cache.
    if (processedDirs % ART_READ_AHEAD === 0) {
      await Promise.all(dirNames.slice(processedDirs, processedDirs + ART_READ_AHEAD).map(localLibrary.findFolderArtAsync));
      lastYieldMs = Date.now();
    } else if (Date.now() - lastYieldMs >= MAX_BLOCK_MS) {
      await yieldToEventLoop();
      lastYieldMs = Date.now();
    }
    let desired = '';
    const folderArt = localLibrary.findFolderArt(dir);
    if (folderArt) {
      desired = `f:${folderArt}`;
      counts.folderImages += 1;
    } else {
      const hash = artCacheNameFor(dir);
      let cachedFile = null;
      // Without a song that has a cover in it, one found here is a left-over.
      for (const ext of d.embeddedSample ? ART_EXTS : []) {
        if (fs.existsSync(path.join(cacheDir, `${hash}.${ext}`))) { cachedFile = `${hash}.${ext}`; break; }
      }
      if (!cachedFile && d.embeddedSample) {
        try {
          const meta = await parseFile(mm, path.join(path.resolve(localLibrary.MUSIC_DIR), d.embeddedSample));
          const pics = (meta.common && meta.common.picture) || [];
          if (pics.length > 0) {
            cachedFile = ensureEmbeddedArtCached(dir, pics[0], false);
            if (cachedFile) counts.extracted += 1;
          }
        } catch (err) { /* leave without art */ }
      }
      if (cachedFile) {
        desired = `e:${cachedFile}`;
        coversInUse.add(cachedFile);
        counts.embedded += 1;
      } else {
        counts.none += 1;
      }
    }
    for (const row of d.rows) {
      if (row.art !== desired) updates.push([desired, row.path]);
    }
    processedDirs += 1;
    if (Date.now() - lastProgressLogMs >= PROGRESS_LOG_INTERVAL_MS) {
      lastProgressLogMs = Date.now();
      debugLog.info('scanner', `Art pass progress: ${processedDirs}/${dirs.size} folders`);
    }
  }
  const apply = db.transaction((batch) => { for (const [art, p] of batch) stmts.setArt.run(art, p); });
  for (let i = 0; i < updates.length; i += 500) {
    apply(updates.slice(i, i + 500));
    await yieldToEventLoop();
  }
  const summary = { ...counts, updatedRows: updates.length, durationSeconds: Math.round((Date.now() - startMs) / 1000) };
  if (updates.length > 0 || counts.extracted > 0) {
    debugLog.info('scanner', `Art pass complete in ${summary.durationSeconds}s: ${counts.folderImages} folder image(s), ${counts.embedded} embedded (${counts.extracted} newly extracted), ${counts.none} without art, ${updates.length} row(s) corrected.`);
  }
  return summary;
}

// Extracted covers of folders that moved, went away or got a cover picture of
// their own. Kept for a year first: speakers show the cover address a song had
// when it was put in their queue or playlist. Only names this module makes.
async function removeUnusedCovers(coversInUse) {
  const cacheDir = path.join(DATA_DIR, ART_CACHE_DIRNAME);
  const names = await fs.promises.readdir(cacheDir).catch(() => []);
  const unused = new Set(names.filter((n) => /^[0-9a-f]{40}\.(jpg|png|gif|webp)$/.test(n) && !coversInUse.has(n)));
  const now = Date.now();
  const known = new Map(db.prepare('SELECT name, since_ms FROM unused_covers').raw().all());
  const forget = db.prepare('DELETE FROM unused_covers WHERE name = ?');
  const remember = db.prepare('INSERT INTO unused_covers (name, since_ms) VALUES (?, ?)');
  await inSteps([...known.keys()].filter((n) => !unused.has(n)), 500, db.transaction((part) => part.forEach((n) => forget.run(n))));
  await inSteps([...unused].filter((n) => !known.has(n)), 500, db.transaction((part) => part.forEach((n) => remember.run(n, now))));
  let removed = 0;
  for (const name of [...unused].filter((n) => known.has(n) && now - known.get(n) > GONE_KEEP_MS)) {
    await fs.promises.unlink(path.join(cacheDir, name)).then(() => { removed += 1; }, () => {});
  }
  if (removed) debugLog.info('scanner', `Removed ${removed} cover(s) no folder has used for a year`);
}

function writeIncompatibleFile() {
  // Full container path, one per line, exactly as requested. /music/...
  // maps 1:1 onto whatever host folder the Music Path points at, so
  // translating a line back to the share is a straight prefix swap.
  const rows = stmts.listIncompatible.all();
  const lines = rows.map((r) => path.join(path.resolve(localLibrary.MUSIC_DIR), r.path)).join('\n');
  const target = path.join(DATA_DIR, INCOMPATIBLE_FILENAME);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, lines.length ? `${lines}\n` : '');
  fs.renameSync(tmp, target);
  debugLog.info('scanner', `${rows.length} incompatible file(s) listed in ${target}`);
}

// A share that isn't mounted, or a disk missing from the array, looks
// exactly like deleted music. Throws -- leaving the index as it is --
// when a scan would shrink the library by more than a quarter. Really
// deleted that much? Tapping the Sources refresh again and getting the
// same result goes through (never for an empty folder, see runScan).
const HOLD_SHRINK_RATIO = 0.25;
const HOLD_SHRINK_MIN = 100;
function guardAgainstVanishedMusic(generation, rowsBefore) {
  // A scan cut short by a restart leaves renamed files in the index under
  // both names, so go by the last finished scan when that was fewer.
  const known = scanState.lastScan && scanState.lastScan.totalTracksInLibrary;
  const tracksBefore = known > 0 ? Math.min(rowsBefore, known) : rowsBefore;
  const stale = stmts.countStaleTracks.get(generation).c;
  const remaining = stmts.countTracks.get().c - stale;
  const shrink = tracksBefore - remaining;
  if (shrink < HOLD_SHRINK_MIN || shrink <= tracksBefore * HOLD_SHRINK_RATIO) {
    stmts.deleteMeta.run('heldRemaining');
    return;
  }
  const held = stmts.getMeta.get('heldRemaining');
  if (scanState.reason === 'manual' && held && Math.abs(Number(held.value) - remaining) <= Math.max(10, remaining * 0.01)) {
    stmts.deleteMeta.run('heldRemaining');
    debugLog.warn('scanner', `Second scan in a row without ${shrink} of ${tracksBefore} tracks -- removing them from the library`);
    return;
  }
  // Counts as the first warning only if someone sees it: a refresh they
  // tapped, or one that joined this scan while it ran.
  if (scanState.reason === 'manual' || scanState.watched) stmts.setMeta.run('heldRemaining', String(remaining));
  throw new Error(`${shrink.toLocaleString()} of ${tracksBefore.toLocaleString()} tracks are missing from the music folder; nothing was removed. Check the share, or refresh again if you deleted them`);
}

// `each` for every item, with the server free to answer in between.
async function inSteps(list, size, each) {
  for (let i = 0; i < list.length; i += size) {
    each(list.slice(i, i + size));
    await yieldToEventLoop();
  }
}

// A song that was renamed, moved or replaced by another file type looks like
// one song gone and another one added. Pairs them up, so playlists and queues
// (which remember songs by file) keep the song, and it doesn't show up as
// newly added. Only when there is no doubt: the same folder and name with
// another ending, or the same title, artist, album and length -- one of each.
const byName = (t) => t.path.replace(/\.[^./]+$/, '').toLowerCase();
const byTags = (t) => (t.title && t.artist ? JSON.stringify([t.title, t.artist, t.album, t.duration_s]).toLowerCase() : null);
// Moved with another album name (a tag clean-up). The length must be known:
// title and artist alone could be a live version.
const bySong = (t) => (t.title && t.artist && t.duration_s ? JSON.stringify([t.title, t.artist, t.duration_s]).toLowerCase() : null);
const GONE_KEEP_MS = 400 * 24 * 60 * 60 * 1000;
// A song that is missing may be back soon (a disk offline, a file being
// rewritten), so playlists go to another copy only when a scan this much
// later still misses it.
const COPY_AFTER_MS = 12 * 60 * 60 * 1000;

// The one other file in the library with this song, if there is just one.
function findCopy(old, generation) {
  const base = old.path.replace(/\.[^./]+$/, '');
  const named = stmts.sameName.all(base, base, generation).filter((p) => p.replace(/\.[^./]+$/, '') === base);
  if (named.length === 1) return named[0];
  const same = old.title ? stmts.sameTitle.all(old.title, generation) : [];
  for (const keyOf of [byTags, bySong]) {
    const key = old.duration_s ? keyOf(old) : null;
    const found = key ? same.filter((t) => keyOf(t) === key) : [];
    if (found.length === 1) return found[0].path;
    if (found.length > 1) return null;
  }
  return null;
}

async function followMovedFiles(generation, stale) {
  // Songs a scan that didn't finish had already added are new here too.
  if (firstUnfinishedScan) newPaths = [...new Set(newPaths.concat(stmts.addedSince.all(firstUnfinishedScan, generation)))];
  // Back where it was: nothing to look for any more.
  await inSteps(newPaths, 500, db.transaction((part) => part.forEach((p) => stmts.deleteGone.run(p))));
  const gone = stmts.allGone.all();
  const pairs = [];
  const used = new Set();
  if (newPaths.length > 0 && (stale.length > 0 || gone.length > 0)) {
    const added = [];
    await inSteps(newPaths, 500, (part) => part.forEach((p) => { const t = stmts.trackDetails.get(p); if (t) added.push(t); }));
    // The ones missing since this scan first, then the ones lost before it.
    for (const lost of [stale, gone]) {
      for (const keyOf of [byName, byTags, bySong]) {
        const index = (list) => {
          const map = new Map();
          list.filter((t) => !used.has(t.path)).forEach((t) => {
            const key = keyOf(t);
            if (key) map.set(key, map.has(key) ? null : t); // null: more than one, no telling which
          });
          return map;
        };
        const to = index(added);
        index(lost).forEach((old, key) => {
          const now = to.get(key);
          if (!old || !now) return;
          used.add(old.path);
          used.add(now.path);
          pairs.push({ from: old.path, to: now.path, added: old.added_ms });
        });
        await yieldToEventLoop();
      }
    }
  }
  // Copied first and deleted later, or a double that was cleaned up: the
  // other file was in the library already.
  const longGone = gone.filter((t) => !used.has(t.path) && generation - t.gone_ms >= COPY_AFTER_MS);
  await inSteps(longGone, 100, (part) => part.forEach((old) => {
    if (stmts.getIncompatibleRow.get(old.path)) return; // still there, only unreadable
    const copy = findCopy(old, generation);
    if (copy) pairs.push({ from: old.path, to: copy });
  }));
  await inSteps(stale.filter((t) => !used.has(t.path)), 500,
    db.transaction((part) => part.forEach((t) => stmts.saveGone.run({ ...t, gone_ms: generation }))));
  stmts.pruneGone.run(generation - GONE_KEEP_MS);
  if (pairs.length === 0) return;
  let inPlaylists = 0;
  const save = db.transaction((part) => part.forEach((p) => {
    if (p.added) stmts.setAdded.run(p.added, p.to);
    stmts.deleteGone.run(p.from);
    // A file that moved before now is where this one went.
    stmts.moveOn.run(p.to, p.from);
    stmts.saveMoved.run(p.from, p.to);
    stmts.deleteMoved.run(p.to);
  }));
  await inSteps(pairs, 200, (part) => {
    inPlaylists += localPlaylists.remapPaths(part);
    save(part);
  });
  await followInPlexPlaylists(pairs);
  debugLog.info('scanner', `${pairs.length} song(s) were renamed, moved or replaced${inPlaylists ? `; ${inPlaylists} Local Playlist entr${inPlaylists === 1 ? 'y' : 'ies'} followed` : ''}`);
}

// Plex's playlists as last read, so they don't miss the moved songs until the
// next sync. That one writes the playlists changed here again.
async function followInPlexPlaylists(pairs) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('plex_playlists') WHERE name = 'songs_hash'").get()) return;
  db.exec('CREATE TEMP TABLE IF NOT EXISTS just_moved (from_path TEXT PRIMARY KEY, to_path TEXT NOT NULL); DELETE FROM just_moved;');
  const add = db.prepare('INSERT OR REPLACE INTO just_moved (from_path, to_path) VALUES (?, ?)');
  await inSteps(pairs, 500, db.transaction((part) => part.forEach((p) => add.run(p.from, p.to))));
  const move = db.prepare(`UPDATE plex_playlist_tracks
    SET path = (SELECT m.to_path FROM just_moved m WHERE m.from_path = plex_playlist_tracks.path)
    WHERE playlist_id = ? AND path IN (SELECT from_path FROM just_moved)`);
  const reread = db.prepare('UPDATE plex_playlists SET songs_hash = NULL WHERE id = ?');
  const ids = db.prepare('SELECT id FROM plex_playlists').pluck().all();
  await inSteps(ids, 1, ([id]) => { if (move.run(id).changes > 0) reread.run(id); });
  db.exec('DELETE FROM just_moved');
}

// Where a song is now: speakers go on asking for the address it had when it
// was put in their queue or playlist.
function currentPath(rel) {
  if (!db || !rel || stmts.getTranscode.get(rel)) return rel;
  return stmts.movedTo.get(rel) || rel;
}

// ---------------------------------------------------------------------
// startScan -- kicks off a scan in the background and returns
// immediately. Only one scan runs at a time.
// ---------------------------------------------------------------------
function startScan(reason) {
  if (!db) return { ok: false, error: unavailableReason || 'scanner unavailable' };
  if (scanState.state !== 'idle') {
    if (reason === 'manual') scanState.watched = true;
    return { ok: false, alreadyScanning: true };
  }
  scanState.watched = false;
  scanState.state = 'enumerating';
  scanState.reason = reason || 'manual';
  scanState.startedAt = new Date().toISOString();
  scanState.total = 0;
  scanState.processed = 0;
  scanState.indexed = 0;
  scanState.incompatible = 0;
  scanState.skippedUnchanged = 0;
  scanState.transcoded = 0;
  scanState.batches = 0;
  scanState.lastError = null;
  runScan().catch((err) => {
    pendingOps = [];
    bumpLibraryVersion();
    scanState.lastError = err.message;
    scanState.state = 'idle';
    debugLog.error('scanner', `scan failed: ${err.message}`);
    emitProgress({ failed: true });
  });
  return { ok: true, started: true, reason: scanState.reason };
}

// A restart right after a scan has nothing to find: going through hundreds of
// thousands of files again took minutes each time. Scans anyway when the last
// one is old, didn't finish, or was made by a version that judged differently.
function shouldScanAtStartup() {
  if (!db) return false;
  const last = scanState.lastScan;
  if (!last || last.revision !== SCAN_REVISION || !(last.totalTracksInLibrary > 0)) return true;
  if (stmts.getMeta.get('scanUnfinished') || transcodeModeChanged) return true;
  const age = Date.now() - Date.parse(last.finishedAt);
  return !(age >= 0 && age < STARTUP_SCAN_MAX_AGE_MS);
}

async function runScan() {
  const startedMs = Date.now();
  debugLog.info('scanner', `Scan starting (${scanState.reason})...`);
  emitProgress({});
  // Dynamic require keeps module load order flexible; music-metadata is
  // already a hard dependency via localLibrary's duration parsing.
  // eslint-disable-next-line global-require
  const mm = require('music-metadata');
  const generation = Date.now();
  const tracksBefore = stmts.countTracks.get().c;
  newPaths = [];
  coversWritten.clear();
  firstScan = tracksBefore === 0;
  const unfinished = stmts.getMeta.get('scanUnfinished');
  firstUnfinishedScan = unfinished && Number(unfinished.value) > 1 ? Number(unfinished.value) : 0; // '1': by an older version
  stmts.setMeta.run('scanUnfinished', String(firstUnfinishedScan || generation));

  // Fresh look at folder images every scan (see clearFolderArtCache).
  localLibrary.clearFolderArtCache();
  const enumerateStartMs = Date.now();
  const { files, unreadable } = await enumerateFiles();
  if (files.length === 0 && tracksBefore > 0) {
    throw new Error('no music files found in the music folder; is the share mounted? The library was left as it was');
  }
  scanState.total = files.length;
  scanState.state = 'scanning';
  debugLog.info('scanner', `Enumerated ${files.length} candidate file(s) in ${Math.round((Date.now() - enumerateStartMs) / 1000)}s; scanning with concurrency ${PARSE_CONCURRENCY}...`);
  lastProgressLogMs = Date.now();
  emitProgress({});

  let nextIndex = 0;
  let failed = null;
  const worker = async () => {
    while (!failed) {
      const i = nextIndex;
      nextIndex += 1;
      if (i >= files.length) return;
      await processFile(files[i], generation, mm);
      scanState.processed += 1;
      commitBatch(generation, false);
      if (Date.now() - lastProgressLogMs >= PROGRESS_LOG_INTERVAL_MS) {
        lastProgressLogMs = Date.now();
        const pct = scanState.total ? Math.round((scanState.processed / scanState.total) * 100) : 0;
        debugLog.info('scanner', `Scan progress: ${scanState.processed}/${scanState.total} (${pct}%) -- ${scanState.indexed} indexed/updated, ${scanState.incompatible} incompatible, ${scanState.skippedUnchanged} unchanged`);
      }
    }
  };
  // When one worker fails the others stop too, before the scan counts as
  // over: left running, they wrote into the next one.
  await Promise.all(Array.from({ length: PARSE_CONCURRENCY }, () => worker().catch((err) => { failed = failed || err; })));
  if (failed) throw failed;
  commitBatch(generation, true);

  for (const dir of unreadable) {
    stmts.keepTracksUnder.run(generation, dir, dir);
    stmts.keepIncompatibleUnder.run(generation, dir, dir);
  }
  guardAgainstVanishedMusic(generation, tracksBefore);
  const stale = stmts.staleTracks.all(generation);
  await followMovedFiles(generation, stale);
  // In steps: tens of thousands at once held up panels and music for seconds.
  await inSteps(stale, 200, db.transaction((part) => part.forEach((t) => stmts.deleteTrack.run(t.path))));
  const removedTracks = stale.length;
  const removedIncompatible = stmts.deleteStaleIncompatible.run(generation).changes;
  bumpLibraryVersion();
  const coversInUse = new Set();
  const artPass = await resolveArtPass(mm, unreadable, coversInUse);
  if (unreadable.length === 0) await removeUnusedCovers(coversInUse);
  localPlaylists.repairPaths();
  writeIncompatibleFile();

  // Tracks are rows keyed by file, so new files are whatever the count
  // grew by once the removed ones are put back. The panel's refresh
  // button reports these two.
  bumpLibraryVersion();
  const tracksAfter = stmts.countTracks.get().c;
  const tracksAdded = Math.max(0, tracksAfter - tracksBefore + removedTracks);
  scanState.lastScan = {
    revision: SCAN_REVISION,
    searchFold: textFold.FOLD_VERSION,
    tracksAdded,
    tracksUpdated: Math.max(0, scanState.indexed - tracksAdded),
    tracksRemoved: removedTracks,
    finishedAt: new Date().toISOString(),
    reason: scanState.reason,
    durationSeconds: Math.round((Date.now() - startedMs) / 1000),
    filesSeen: files.length,
    indexedOrUpdated: scanState.indexed,
    skippedUnchanged: scanState.skippedUnchanged,
    incompatible: stmts.countIncompatible.get().c,
    transcoded: stmts.countTranscoded.get().c,
    removed: removedTracks + removedIncompatible,
    artPass,
    totalTracksInLibrary: stmts.countTracks.get().c
  };
  stmts.setMeta.run('lastScan', JSON.stringify(scanState.lastScan));
  stmts.deleteMeta.run('scanUnfinished');
  newPaths = [];
  coversWritten.clear();
  scanState.state = 'idle';
  scanState.reason = null;
  debugLog.info('scanner', `Scan complete in ${scanState.lastScan.durationSeconds}s: ${scanState.lastScan.totalTracksInLibrary} tracks indexed (${scanState.lastScan.transcoded} converted on play), ${scanState.lastScan.incompatible} incompatible, ${scanState.lastScan.skippedUnchanged} unchanged, ${scanState.lastScan.removed} removed.`);
  emitProgress({});
}

// ---------------------------------------------------------------------
// Read APIs
// ---------------------------------------------------------------------
function isAvailable() {
  return !!db;
}

// The browse layer (localBrowse.js) reads the index directly -- one
// shared connection is exactly how better-sqlite3 is meant to be used
// (synchronous, single-process), and WAL mode keeps reads snappy while
// a scan is writing.
function getDatabase() {
  return db;
}

function getStatus() {
  if (!db) {
    return { available: false, reason: unavailableReason, schedule: describeSchedule(schedule) };
  }
  return {
    available: true,
    state: scanState.state,
    reason: scanState.reason,
    startedAt: scanState.startedAt,
    total: scanState.total,
    processed: scanState.processed,
    indexed: scanState.indexed,
    incompatible: scanState.incompatible,
    skippedUnchanged: scanState.skippedUnchanged,
    batches: scanState.batches,
    lastError: scanState.lastError,
    lastScan: scanState.lastScan,
    counts: getCounts(),
    schedule: describeSchedule(schedule),
    incompatibleListFile: path.join(DATA_DIR, INCOMPATIBLE_FILENAME)
  };
}

// Reason a library-relative path was filed as incompatible, or null if
// it isn't on the list. Used to explain stream/playback failures in the log.
function getIncompatibleReason(rel) {
  if (!db || !rel) return null;
  const row = stmts.getIncompatibleReason.get(rel);
  return row ? row.reason : null;
}

// Maps a playback URI to the incompatible list. Handles both ways a
// local file reaches a speaker: this panel's own /stream/<rel> URLs
// (exact match) and Sonos-indexed share URIs (x-file-cifs://host/share/
// path/to/file), where the share root may differ from the folder this
// container mounts -- so those match when a library-relative path is a
// trailing part of the URI path (at least folder/file, to avoid
// false positives on bare filenames).
function getIncompatibleReasonForUri(uri) {
  if (!db || !uri || typeof uri !== 'string') return null;
  try {
    const stream = uri.match(/^https?:\/\/[^/]+\/stream\/(.+?)(?:\?.*)?$/);
    if (stream) return getIncompatibleReason(decodeURIComponent(stream[1]));
    const cifs = uri.match(/^x-file-cifs:\/\/[^/]+\/(.+)$/i);
    if (cifs) {
      const parts = decodeURIComponent(cifs[1]).split('/').filter(Boolean);
      for (let i = 0; i <= parts.length - 2; i++) {
        const reason = getIncompatibleReason(parts.slice(i).join('/'));
        if (reason) return reason;
      }
    }
  } catch (err) { /* malformed URI -- treat as unknown */ }
  return null;
}

// Transcode target for a library-relative path, or null when the file
// plays natively / isn't indexed.
function getTranscodeTarget(rel) {
  if (!db || !rel) return null;
  const row = stmts.getTranscode.get(rel);
  return row ? row.transcode : null;
}

// Indexed, and a speaker can play it as it is.
function playsNatively(rel) {
  if (!db || !rel) return false;
  const row = stmts.getTranscode.get(rel);
  return !!row && !row.transcode;
}

function getIncompatibleList() {
  if (!db) return [];
  return stmts.listIncompatible.all().map((r) => ({
    path: path.join(path.resolve(localLibrary.MUSIC_DIR), r.path),
    reason: r.reason
  }));
}

module.exports = {
  init,
  startScan,
  shouldScanAtStartup,
  getLibraryVersion,
  bumpLibraryVersion,
  getDatabase,
  getStatus,
  getIncompatibleList,
  getIncompatibleReason,
  getIncompatibleReasonForUri,
  getTranscodeTarget,
  playsNatively,
  currentPath,
  isSearchReady,
  isAvailable,
  // exported for direct testing
  evaluateCompatibility,
  parseSchedule,
  describeSchedule
};
