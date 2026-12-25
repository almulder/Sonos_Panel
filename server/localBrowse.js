// server/localBrowse.js
//
// PHASE 3 of the Local Music Library -- browsing the index.
//
// Presents the SQLite index as a tree of VIRTUAL CONTAINERS in an "L:"
// ID namespace, shaped exactly like the ContentDirectory items the
// panel's existing Music Library browser already renders. sonos.js
// intercepts any "L:" container ID at the top of browseContainerPaged
// and routes it here, which means every existing consumer works on
// local content for free: the browsing UI (with its Load More paging),
// category search (the client browses "<category>:<term>", same as
// Sonos), tap-to-play-with-album-context (play-playlist-track browses
// the container and queues it), now-playing metadata recovery, and the
// add-to-playlist buttons.
//
// ID GRAMMAR (SEP = U+001F unit separator, chosen because it survives
// URL encoding and never appears in real tag data):
//   L:                          root categories (via getCategories())
//   L:ARTISTS                   artist index (letter buckets when big)
//   L:ARTISTS<SEP>B             artists starting with B
//   L:ARTISTS:term              artist search (client-built, Sonos style)
//   L:ARTIST<SEP>name           one artist's albums
//   L:ALBUMS / <SEP>B / :term   album index, same pattern
//   L:ALBUM<SEP>artist<SEP>alb  one album's tracks (leaf items)
//   L:TRACKS / <SEP>B / :term   song index (always bucketed -- 160k+)
//   L:GENRES / :term            genres (flat), L:GENRE<SEP>g -> albums
//   L:COMPOSERS / <SEP>B /:term composers, L:COMPOSER<SEP>c -> tracks
//   L:FOLDERS, L:FOLDER<SEP>rel folder tree, derived from indexed paths
//   L:PLEXPLAYLISTS / :term     playlists mirrored from Plex (v0.20.0,
//                               see plexPlaylists.js)
//   L:PLEXPLAYLIST<SEP>id       one Plex playlist's matched tracks
//   L:LOCALPLAYLISTS            the panel's own playlists (localPlaylists.js)
//   L:LOCALPLAYLIST<SEP>id      one Local Playlist's songs
//
// Every leaf track item carries a ready-made DIDL `metadata` string
// (with <res duration>), so whichever play path picks it up hands the
// speaker complete information.

const path = require('path');
const debugLog = require('./debugLog');
const localLibrary = require('./localLibrary');
const localScanner = require('./localScanner');
const localPlaylists = require('./localPlaylists');
const { fold, foldDiacritics, words } = require('./textFold');

const SEP = '\u001f';
// Indexes bigger than this split into A-Z/# letter buckets instead of a
// flat list. Overridable for testing/tuning.
const BUCKET_THRESHOLD = Number(process.env.LOCAL_BUCKET_THRESHOLD) || 300;
const PAGE_LIMIT = 200;

// Prepared-statement cache keyed by SQL text -- better-sqlite3 prepare
// is cheap but not free, and the browse queries repeat constantly.
const stmtCache = new Map();
function prep(sql) {
  const db = localScanner.getDatabase();
  if (!db) return null;
  let st = stmtCache.get(sql);
  if (!st) {
    st = db.prepare(sql);
    stmtCache.set(sql, st);
  }
  return st;
}

function available() {
  return !!localScanner.getDatabase();
}

// ---------------------------------------------------------------------
// Bucket normalization (v0.10.0): leading articles are stripped and
// diacritics folded so "The Beatles" buckets under B and "Éxito" under
// E instead of '#'. Applied via small in-memory indexes for artists /
// albums / genres / composers (a few thousand entries each), kept until
// the library changes. Songs (160k
// rows) stay SQL-side with article-stripping only.
// ---------------------------------------------------------------------
function stripArticles(str) {
  return String(str || '').replace(/^(the|a|an)\s+/i, '');
}
function bucketLetter(str) {
  const c = (foldDiacritics(stripArticles(String(str || '').trim())).charAt(0) || '').toUpperCase();
  return /^[A-Z]$/.test(c) ? c : '#';
}
function sortKey(str) {
  return foldDiacritics(stripArticles(String(str || ''))).toLowerCase();
}
function splitValues(joined) {
  return String(joined || '').split(/;\s*/).map((v) => v.trim()).filter(Boolean);
}
// For searching: every word typed is somewhere in the (folded) text.
function matcher(term) {
  const all = words(term);
  return (text) => all.length > 0 && all.every((w) => text.includes(w));
}
// Names that are the same but for quotes, accents or capitals ("Guns N' Roses"
// and "Guns N’ Roses") are one artist, one album.
function sameKey(name) {
  return fold(name) || String(name || '');
}

// Everything worked out from the index is kept until the scanner says the
// library changed. `memo` holds the few big lists there is one of each of;
// `recent` the last lists and counts asked for, oldest dropped first.
const memo = { version: null, data: {} };
const recent = new Map();
const RECENT_MAX = 60;
function checkVersion() {
  const version = localScanner.getLibraryVersion();
  if (memo.version === version) return;
  memo.version = version;
  memo.data = {};
  recent.clear();
}
function memoIndex(name, build) {
  checkVersion();
  if (!memo.data[name]) memo.data[name] = build();
  return memo.data[name];
}
function memoRecent(key, build) {
  checkVersion();
  let value = recent.get(key);
  recent.delete(key);
  if (value === undefined) value = build();
  recent.set(key, value);
  if (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value);
  return value;
}

function artistIndex() {
  return memoIndex('artists', () => {
    const byKey = new Map();
    prep("SELECT COALESCE(album_artist, '') AS name, MAX(art) AS art, COUNT(*) AS n FROM tracks GROUP BY COALESCE(album_artist, '')").all()
      .forEach((r) => {
        const same = sameKey(r.name);
        const a = byKey.get(same);
        if (!a) { byKey.set(same, { ...r, names: [r.name] }); return; }
        a.names.push(r.name);
        if (r.n > a.n) { a.name = r.name; a.n = r.n; } // the spelling most songs have
        if ((r.art || '') > (a.art || '')) a.art = r.art;
      });
    return [...byKey.values()]
      .map((a) => ({ name: a.name, names: a.names, art: a.art, letter: bucketLetter(a.name), key: sortKey(a.name), fold: fold(a.name) }))
      .sort((a, b) => a.key.localeCompare(b.key));
  });
}
// One row per album: rows of { artist, album, art, year?, n } whose names
// differ only in their quotes, accents or capitals are put together.
function mergeAlbums(rows) {
  const byKey = new Map();
  rows.forEach((r) => {
    const same = `${sameKey(r.artist)}${SEP}${sameKey(r.album)}`;
    const a = byKey.get(same);
    if (!a) { byKey.set(same, { ...r }); return; }
    if (r.n > a.n) { a.artist = r.artist; a.album = r.album; a.n = r.n; }
    if ((r.art || '') > (a.art || '')) a.art = r.art;
    if (r.year && (!a.year || r.year < a.year)) a.year = r.year;
  });
  return [...byKey.values()];
}
function albumIndex() {
  return memoIndex('albums', () => mergeAlbums(prep(
    "SELECT COALESCE(album_artist, '') AS artist, COALESCE(album, '') AS album, MAX(art) AS art, COUNT(*) AS n FROM tracks GROUP BY COALESCE(album_artist, ''), COALESCE(album, '')"
  ).all())
    .map((r) => ({ artist: r.artist, album: r.album, art: r.art, letter: bucketLetter(r.album), key: sortKey(r.album), fold: fold(r.album), foldArtist: fold(r.artist) }))
    .sort((a, b) => a.key.localeCompare(b.key)));
}
// Every spelling of an artist, or of an album by those artists, in the files.
function artistSpellings(artist) {
  const byKey = memoIndex('artistSpellings', () => new Map(artistIndex().map((a) => [sameKey(a.name), a.names])));
  return byKey.get(sameKey(artist)) || [artist];
}
const ARTIST_IS = "COALESCE(album_artist, '') IN (SELECT value FROM json_each(?))";
function albumSpellings(artist, album) {
  const same = sameKey(album);
  const found = prep(`SELECT DISTINCT COALESCE(album, '') AS album FROM tracks WHERE ${ARTIST_IS}`)
    .all(JSON.stringify(artistSpellings(artist))).map((r) => r.album).filter((a) => sameKey(a) === same);
  return found.length > 0 ? found : [album];
}
// Albums by title; with more words typed they may be the artist's too.
function albumMatcher(term) {
  const all = words(term);
  return (a) => all.length > 0 && all.some((w) => a.fold.includes(w)) && all.every((w) => a.fold.includes(w) || a.foldArtist.includes(w));
}
// Songs with every word somewhere in title, artist or album. A title that
// starts with what was typed comes first.
function songSearch(term) {
  // Until every song has its search text (see fillSearchColumn).
  const text = localScanner.isSearchReady() ? 'search'
    : "COALESCE(search, lower(COALESCE(title, '') || char(10) || COALESCE(artist, '') || char(10) || COALESCE(album, '')))";
  const all = words(term);
  const start = fold(term);
  return {
    where: all.length > 0 ? all.map(() => `instr(${text}, ?) > 0`).join(' AND ') : '0',
    order: `substr(${text}, 1, ${[...start].length}) <> ?, title COLLATE NOCASE`,
    params: [...all, start]
  };
}

// Multi-value tags ("Lennon; McCartney", "Electronic; Ambient") fold
// into separate entries with combined counts.
function splitIndex(column) {
  return memoIndex(`split:${column}`, () => {
    const map = new Map();
    for (const r of prep(`SELECT ${column} AS v, COUNT(*) AS n FROM tracks WHERE ${column} IS NOT NULL AND ${column} <> '' GROUP BY ${column}`).all()) {
      for (const val of new Set(splitValues(r.v))) {
        const entry = map.get(val) || { count: 0, tags: [] };
        entry.count += r.n;
        entry.tags.push(r.v);
        map.set(val, entry);
      }
    }
    return [...map.entries()]
      .map(([name, { count, tags }]) => ({ name, count, tags, letter: bucketLetter(name), key: sortKey(name) }))
      .sort((a, b) => a.key.localeCompare(b.key));
  });
}
// SQL for "has this value among its genres / composers": the tags, exactly as
// they are in the files, that contain it. Those can be looked up in the
// column's index, where the text search used before read every song.
function splitMatch(column) {
  return `${column} IN (SELECT value FROM json_each(?))`;
}
function splitMatchParams(column, value) {
  const entry = splitIndex(column).find((e) => e.name === value);
  return [JSON.stringify(entry ? entry.tags : [])];
}

// Article-stripped first letter for SQL-side track bucketing.
const TITLE_BUCKET_EXPR = `upper(substr(ltrim(CASE
  WHEN title LIKE 'The %' THEN substr(title, 5)
  WHEN title LIKE 'An %' THEN substr(title, 4)
  WHEN title LIKE 'A %' THEN substr(title, 3)
  ELSE title END), 1, 1))`;

function pageFolded(list, mapItem, start, limit) {
  return page(list.slice(start, start + limit).map(mapItem), list.length, start);
}

// Containers whose natural browse yields albums or subfolders (no uris):
// translated to their all-tracks twins by queue/playlist adds so "queue this
// artist/genre/folder" queues actual music.
function flattenContainerId(containerId) {
  const parsed = typeof containerId === 'string' && containerId.startsWith('L:') ? parseId(containerId) : null;
  if (parsed && parsed.args) {
    if (parsed.cat === 'ARTIST') return `L:ARTISTTRACKS${SEP}${parsed.args[0]}`;
    if (parsed.cat === 'GENRE') return `L:GENRETRACKS${SEP}${parsed.args[0]}`;
    if (parsed.cat === 'FOLDER') return `L:FOLDERTRACKS${SEP}${parsed.args[0]}`;
  }
  return containerId;
}

const TRACK_COLUMNS = 'path, title, artist, album, duration_s, mime, art, transcode';
const ALBUM_ORDER = 'disc_no IS NULL, disc_no, track_no IS NULL, track_no, title COLLATE NOCASE';
const UNDER_FOLDER = "path >= ? || '/' AND path < ? || '0'"; // '0' comes right after '/'

// The songs of a container as a condition on `tracks`, or null when it isn't
// that kind of container.
function selectionFor(containerId) {
  const parsed = parseId(flattenContainerId(containerId));
  if (!parsed || !parsed.args) return null;
  const [a, b] = parsed.args;
  switch (parsed.cat) {
    case 'ARTISTTRACKS':
      return { where: ARTIST_IS, params: [JSON.stringify(artistSpellings(a))], order: `album COLLATE NOCASE, ${ALBUM_ORDER}` };
    case 'ALBUM':
      return {
        where: `${ARTIST_IS} AND COALESCE(album, '') IN (SELECT value FROM json_each(?))`,
        params: [JSON.stringify(artistSpellings(a)), JSON.stringify(albumSpellings(a, b || ''))],
        order: ALBUM_ORDER
      };
    case 'GENRETRACKS':
      return { where: splitMatch('genre'), params: splitMatchParams('genre', a), order: `artist COLLATE NOCASE, album COLLATE NOCASE, ${ALBUM_ORDER}` };
    case 'COMPOSER':
      return { where: splitMatch('composer'), params: splitMatchParams('composer', a), order: `album COLLATE NOCASE, ${ALBUM_ORDER}` };
    case 'FOLDERTRACKS':
      return { where: UNDER_FOLDER, params: [a, a], order: 'path' };
    case 'TRACKS':
      // The letter comes from the request: one of ours or nothing, and never
      // pasted into the SQL.
      if (!/^[A-Z#]$/.test(a)) return null;
      return a === '#'
        ? { where: `${TITLE_BUCKET_EXPR} NOT BETWEEN 'A' AND 'Z'`, params: [], order: 'title COLLATE NOCASE' }
        : { where: `${TITLE_BUCKET_EXPR} = ?`, params: [a], order: 'title COLLATE NOCASE' };
    default:
      return null;
  }
}

// Shuffle: up to `limit` songs drawn at random from ALL of a container's.
function canShuffleWhole(containerId) {
  if (!available() || !String(containerId || '').startsWith('L:')) return false;
  const parsed = parseId(containerId);
  if (parsed && parsed.args && ['PLEXPLAYLIST', 'LOCALPLAYLIST'].includes(parsed.cat)) return true;
  return !!selectionFor(containerId);
}
function sample(list, count) {
  const out = Math.min(count, list.length);
  for (let i = 0; i < out; i++) {
    const j = i + Math.floor(Math.random() * (list.length - i));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list.slice(0, out);
}
async function shuffledTracks(containerId, limit) {
  if (!canShuffleWhole(containerId)) return [];
  const { cat, args } = parseId(containerId);
  if (cat === 'LOCALPLAYLIST') return localPlaylists.shuffled(args[0], limit);
  let ids;
  let read;
  if (cat === 'PLEXPLAYLIST') {
    if (!plexTablesExist()) return [];
    ids = Array.from({ length: plexPlaylistLength(args[0]) }, (_, i) => i);
    const st = prep(`SELECT ${TRACK_COLUMNS.split(', ').map((c) => `t.${c}`).join(', ')}
      FROM plex_playlist_tracks pt JOIN tracks t ON t.path = pt.path
      WHERE pt.playlist_id = ? AND pt.position IN (SELECT value FROM json_each(?))`);
    read = (chunk) => st.all(args[0], JSON.stringify(chunk));
  } else {
    const sel = selectionFor(containerId);
    ids = prep(`SELECT rowid AS id FROM tracks WHERE ${sel.where}`).all(...sel.params).map((r) => r.id);
    read = readRows;
  }
  // Thousands of items take a moment to build: let the server breathe.
  const picked = sample(ids, limit);
  const items = [];
  for (let i = 0; i < picked.length; i += 200) {
    items.push(...read(picked.slice(i, i + 200)).map(trackItem));
    await new Promise((resolve) => setImmediate(resolve));
  }
  return items;
}

function readRows(ids) {
  const rows = prep(`SELECT rowid AS id, ${TRACK_COLUMNS} FROM tracks WHERE rowid IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

// LIKE pattern with user input made literal.
function likePattern(term) {
  return `%${String(term).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

// ---------------------------------------------------------------------
// Item builders -- all output matches the shape mapDidlNode gives the
// client: {id, title, albumArtUrl, browsable, uri, artist?, metadata?}
// ---------------------------------------------------------------------
// Art references come pre-resolved from the scanner (tracks.art):
// 'f:<image relpath>' -> folder image via /art/, 'e:<cachefile>' ->
// extracted embedded cover via /art/embedded/. No filesystem work at
// browse time -- which is also why big letter-bucket pages render
// faster than the v0.5.x folder-lookup-per-row approach.
function artUrl(art) {
  if (!art) return null;
  if (art.startsWith('f:')) return localLibrary.buildArtUri(art.slice(2));
  if (art.startsWith('e:')) return localLibrary.buildEmbeddedArtUri(art.slice(2));
  return null;
}

function trackItem(row) {
  // Files Sonos can't play natively get the /transcode/ URL, which
  // serves a converted FLAC (see transcoder.js).
  const uri = row.transcode ? localLibrary.buildTranscodeUri(row.path) : localLibrary.buildStreamUri(row.path);
  const albumArtUrl = artUrl(row.art);
  return {
    id: `L:TRACK${SEP}${row.path}`,
    title: row.title || row.path,
    browsable: false,
    uri,
    artist: row.artist || null,
    album: row.album || null,
    albumArtUrl,
    metadata: localLibrary.buildTrackDidl({
      uri,
      title: row.title,
      artist: row.artist,
      album: row.album,
      albumArtUrl,
      durationSeconds: row.duration_s || 0,
      mime: row.mime
    })
  };
}

function albumItem(artist, album, art) {
  return {
    // The id keeps what the files say (nothing, for songs without an album):
    // an id with the words 'Unknown Album' in it opened an empty page.
    id: `L:ALBUM${SEP}${artist}${SEP}${album}`,
    title: album || 'Unknown Album',
    artist: artist || null,
    browsable: true,
    // MAX(art) in the callers: string ordering makes 'f:' beat 'e:'
    // beat '', so folder images win when any track has one.
    albumArtUrl: artUrl(art)
  };
}

function letterBucketItems(prefix, letters) {
  return letters.map((l) => ({ id: `${prefix}${SEP}${l.letter}`, title: l.letter, browsable: true }));
}

function page(items, total, start) {
  return { items, total, start };
}

// Runs a COUNT + a LIMIT/OFFSET pair for simple list queries.
function pagedQuery(countSql, listSql, params, start, limit, mapRow) {
  const total = memoRecent(`count|${countSql}|${JSON.stringify(params)}`, () => prep(countSql).get(...params).c);
  const rows = prep(listSql).all(...params, limit, start);
  return page(rows.map(mapRow), total, start);
}

// ---------------------------------------------------------------------
// Category roots
// ---------------------------------------------------------------------
function getCategories() {
  if (!available()) return [];
  const has = (sql) => memoIndex(`has|${sql}`, () => ({ yes: !!prep(`SELECT EXISTS (${sql}) AS yes`).get().yes })).yes;
  if (!has('SELECT 1 FROM tracks')) return [];
  const categories = [
    { id: 'L:ALL', title: 'Search' },
    { id: 'L:ARTISTS', title: 'Artists' },
    { id: 'L:ALBUMS', title: 'Albums' },
    { id: 'L:RECENT', title: 'Recently Added' }
  ];
  if (has("SELECT 1 FROM tracks WHERE genre > ''")) categories.push({ id: 'L:GENRES', title: 'Genres' });
  if (has("SELECT 1 FROM tracks WHERE composer > ''")) categories.push({ id: 'L:COMPOSERS', title: 'Composers' });
  if (plexPlaylistCount() > 0) categories.push({ id: 'L:PLEXPLAYLISTS', title: 'Plex Playlists' });
  categories.push({ id: 'L:TRACKS', title: 'Songs' });
  categories.push({ id: 'L:FOLDERS', title: 'Folders' });
  return categories;
}

// ---------------------------------------------------------------------
// Per-category listers
// ---------------------------------------------------------------------
// Songs in a given order. Only the order (a list of row numbers) is worked
// out for the whole list, once; each page then reads just its own songs.
function listTracks(where, params, orderBy, start, limit) {
  const ids = memoRecent(`rows|${where}|${orderBy}|${JSON.stringify(params)}`,
    () => prep(`SELECT rowid AS id FROM tracks WHERE ${where} ORDER BY ${orderBy}`).all(...params).map((r) => r.id));
  return page(readRows(ids.slice(start, start + limit)).map(trackItem), ids.length, start);
}
function listSelection(containerId, start, limit) {
  const sel = selectionFor(containerId);
  return sel ? listTracks(sel.where, sel.params, sel.order, start, limit) : page([], 0, start);
}

function artistAlbums(artist, start, limit) {
  const albums = memoRecent(`artistAlbums|${artist}`, () => mergeAlbums(prep(
    `SELECT ? AS artist, COALESCE(album, '') AS album, MAX(art) AS art, MIN(year) AS year, COUNT(*) AS n
     FROM tracks WHERE ${ARTIST_IS} GROUP BY COALESCE(album, '')`
  ).all(artist, JSON.stringify(artistSpellings(artist))))
    .sort((x, y) => (x.year || Infinity) - (y.year || Infinity) || sortKey(x.album).localeCompare(sortKey(y.album))));
  return pageFolded(albums, (r) => albumItem(artist, r.album, r.art), start, limit);
}

function genreAlbums(genre, start, limit) {
  const albums = memoRecent(`genreAlbums|${genre}`, () => mergeAlbums(prep(
    `SELECT COALESCE(album_artist, '') AS artist, COALESCE(album, '') AS album, MAX(art) AS art, COUNT(*) AS n
     FROM tracks WHERE ${splitMatch('genre')} GROUP BY COALESCE(album_artist, ''), COALESCE(album, '')
     ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE`
  ).all(...splitMatchParams('genre', genre))));
  return pageFolded(albums, (r) => albumItem(r.artist, r.album, r.art), start, limit);
}

// Folder tree derived from indexed paths -- only compatible, indexed
// files appear, which is the point (a filesystem view would show
// hi-res/incompatible files that error when tapped). Path PK range
// scan, then one pass to split out immediate children.
// Jumps from one subfolder to the next instead of reading every song below.
function folderChildren(relDir, start, limit) {
  const prefix = relDir ? `${relDir}/` : '';
  const { dirs, files } = memoRecent(`folder|${relDir}`, () => {
    const found = { dirs: [], files: [] };
    const next = prep('SELECT rowid AS id, path FROM tracks WHERE path >= ? ORDER BY path LIMIT 1');
    for (let from = prefix; ;) {
      const row = next.get(from);
      if (!row || !row.path.startsWith(prefix)) break;
      const rest = row.path.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash === -1) {
        found.files.push(row.id);
        from = `${row.path}\u0001`;
      } else {
        found.dirs.push(rest.slice(0, slash));
        from = `${prefix}${rest.slice(0, slash)}0`; // '0' comes right after '/'
      }
    }
    found.dirs.sort((a, b) => a.localeCompare(b));
    return found;
  });
  const dirItems = dirs.slice(start, start + limit)
    .map((name) => ({ id: `L:FOLDER${SEP}${prefix}${name}`, title: name, browsable: true }));
  const at = Math.max(0, start - dirs.length);
  const room = limit - dirItems.length;
  const fileItems = room > 0 ? readRows(files.slice(at, at + room)).map(trackItem) : [];
  return page([...dirItems, ...fileItems], dirs.length + files.length, start);
}

// ---------------------------------------------------------------------
// Plex playlists -- tables written by plexPlaylists.js. They may not
// exist (Plex not configured), so every reader checks first.
// ---------------------------------------------------------------------
function plexTablesExist() {
  return !!prep("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'plex_playlists'").get();
}

function plexPlaylistCount() {
  if (!plexTablesExist()) return 0;
  return prep('SELECT COUNT(*) AS c FROM plex_playlists WHERE matched_count > 0').get().c;
}

function listPlexPlaylists(search, start, limit) {
  if (!plexTablesExist()) return page([], 0, start);
  const where = search !== undefined ? "AND title LIKE ? ESCAPE '\\'" : '';
  const params = search !== undefined ? [likePattern(search)] : [];
  // Art: the first matched track's cover stands in for the playlist.
  return pagedQuery(
    `SELECT COUNT(*) AS c FROM plex_playlists WHERE matched_count > 0 ${where}`,
    `SELECT p.id, p.title, p.smart, p.plex_count, p.matched_count,
            (SELECT t.art FROM plex_playlist_tracks pt JOIN tracks t ON t.path = pt.path
             WHERE pt.playlist_id = p.id AND t.art IS NOT NULL AND t.art <> ''
             ORDER BY pt.position LIMIT 1) AS art
     FROM plex_playlists p WHERE p.matched_count > 0 ${where}
     ORDER BY p.position LIMIT ? OFFSET ?`,
    params, start, limit,
    (r) => {
      const songs = `${r.matched_count} song${r.matched_count === 1 ? '' : 's'}`;
      const missing = r.plex_count > r.matched_count ? ` (${r.plex_count - r.matched_count} not found)` : '';
      return {
        id: `L:PLEXPLAYLIST${SEP}${r.id}`,
        title: r.title,
        artist: `${r.smart ? 'Smart playlist · ' : ''}${songs}${missing}`,
        browsable: true,
        albumArtUrl: artUrl(r.art)
      };
    }
  );
}

// Plex order, kept as-is (duplicates included). Songs are numbered 0, 1, 2...
// per playlist, so a page is a range of numbers wherever it is in the list.
// Files that left the index since the last sync are left out of the page;
// `returned` counts them, `row` is each song's number.
function plexPlaylistLength(id) {
  return memoRecent(`plexLength|${id}`,
    () => (prep('SELECT MAX(position) AS m FROM plex_playlist_tracks WHERE playlist_id = ?').get(id).m ?? -1) + 1);
}
function plexPlaylistTracks(id, start, limit) {
  if (!plexTablesExist()) return page([], 0, start);
  const total = plexPlaylistLength(id);
  const rows = prep(`SELECT pt.position, ${TRACK_COLUMNS.split(', ').map((c) => `t.${c}`).join(', ')}
     FROM plex_playlist_tracks pt JOIN tracks t ON t.path = pt.path
     WHERE pt.playlist_id = ? AND pt.position >= ? AND pt.position < ? ORDER BY pt.position`).all(id, start, start + limit);
  return {
    ...page(rows.map((r) => ({ ...trackItem(r), row: r.position })), total, start),
    returned: Math.max(0, Math.min(limit, total - start))
  };
}

// ---------------------------------------------------------------------
// ID parsing + dispatch
// ---------------------------------------------------------------------
const CATEGORY_TOKENS = [
  'LOCALPLAYLISTS', 'LOCALPLAYLIST',
  'PLEXPLAYLISTS', 'PLEXPLAYLIST',
  'ARTISTTRACKS', 'GENRETRACKS', 'FOLDERTRACKS', 'RECENT', 'ALL',
  'ARTISTS', 'ALBUMS', 'TRACKS', 'GENRES', 'COMPOSERS', 'FOLDERS',
  'ARTIST', 'ALBUM', 'TRACK', 'GENRE', 'COMPOSER', 'FOLDER'
];

function parseId(containerId) {
  const body = String(containerId).slice(2); // strip "L:"
  for (const token of CATEGORY_TOKENS) {
    if (body === token) return { cat: token };
    if (body.startsWith(`${token}:`)) {
      const raw = body.slice(token.length + 1);
      let term = raw;
      try { term = decodeURIComponent(raw); } catch (err) { /* use raw */ }
      return { cat: token, search: term };
    }
    if (body.startsWith(`${token}${SEP}`)) {
      return { cat: token, args: body.slice(token.length + 1).split(SEP) };
    }
  }
  return null;
}

async function browsePage(containerId, start = 0, limit = PAGE_LIMIT) {
  const safeStart = Math.max(0, parseInt(start, 10) || 0);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || PAGE_LIMIT, 1), PAGE_LIMIT);
  if (!available()) {
    debugLog.warn('localbrowse', 'browse requested but library index is not available');
    return page([], 0, safeStart);
  }
  const parsed = parseId(containerId);
  if (!parsed) {
    debugLog.warn('localbrowse', `unrecognized container id: ${containerId}`);
    return page([], 0, safeStart);
  }
  const { cat, args, search } = parsed;
  try {
    switch (cat) {
      case 'ARTISTS': {
        let idx = artistIndex();
        const toItem = (a) => ({
          id: `L:ARTIST${SEP}${a.name}`,
          title: a.name || 'Unknown Artist',
          browsable: true,
          albumArtUrl: artUrl(a.art)
        });
        if (search !== undefined) {
          const hit = matcher(search);
          idx = idx.filter((a) => hit(a.fold));
          return pageFolded(idx, toItem, safeStart, safeLimit);
        }
        if (args) {
          return pageFolded(idx.filter((a) => a.letter === args[0]), toItem, safeStart, safeLimit);
        }
        if (idx.length > BUCKET_THRESHOLD) {
          const letters = [...new Set(idx.map((a) => a.letter))];
          const order = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
          const items = letterBucketItems('L:ARTISTS', order.filter((l) => letters.includes(l)).map((l) => ({ letter: l })));
          return page(items.slice(safeStart, safeStart + safeLimit), items.length, safeStart);
        }
        return pageFolded(idx, toItem, safeStart, safeLimit);
      }
      case 'ARTIST': {
        // "All Songs" pseudo-entry pinned first, then the albums.
        const allSongs = {
          id: `L:ARTISTTRACKS${SEP}${args[0]}`,
          title: 'All Songs',
          artist: args[0] || null,
          browsable: true
        };
        if (safeStart === 0) {
          const inner = artistAlbums(args[0], 0, safeLimit - 1);
          return page([allSongs, ...inner.items], inner.total + 1, 0);
        }
        const inner = artistAlbums(args[0], safeStart - 1, safeLimit);
        return page(inner.items, inner.total + 1, safeStart);
      }
      case 'ARTISTTRACKS':
      case 'GENRETRACKS':
      case 'FOLDERTRACKS':
      case 'COMPOSER':
      case 'ALBUM':
        return listSelection(containerId, safeStart, safeLimit);
      case 'ALBUMS': {
        let idx = albumIndex();
        const toItem = (a) => albumItem(a.artist, a.album, a.art);
        if (search !== undefined) {
          idx = idx.filter(albumMatcher(search));
          return pageFolded(idx, toItem, safeStart, safeLimit);
        }
        if (args) {
          return pageFolded(idx.filter((a) => a.letter === args[0]), toItem, safeStart, safeLimit);
        }
        if (idx.length > BUCKET_THRESHOLD) {
          const letters = [...new Set(idx.map((a) => a.letter))];
          const order = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
          const items = letterBucketItems('L:ALBUMS', order.filter((l) => letters.includes(l)).map((l) => ({ letter: l })));
          return page(items.slice(safeStart, safeStart + safeLimit), items.length, safeStart);
        }
        return pageFolded(idx, toItem, safeStart, safeLimit);
      }
      case 'TRACKS': {
        if (search !== undefined) {
          const songs = songSearch(search);
          return listTracks(songs.where, songs.params, songs.order, safeStart, safeLimit);
        }
        if (args) return listSelection(containerId, safeStart, safeLimit);
        // Songs is always bucketed -- a flat 160k-row list helps nobody.
        // Article-stripped in SQL so "The ..." titles land on their
        // real letter (diacritics stay '#' at this scale).
        const present = memoIndex('titleLetters', () => new Set(
          prep(`SELECT DISTINCT ${TITLE_BUCKET_EXPR} AS letter FROM tracks`).all().map((r) => (/^[A-Z]$/.test(r.letter || '') ? r.letter : '#'))
        ));
        const order = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
        const items = letterBucketItems('L:TRACKS', order.filter((l) => present.has(l)).map((l) => ({ letter: l })));
        return page(items.slice(safeStart, safeStart + safeLimit), items.length, safeStart);
      }
      case 'GENRES': {
        let idx = splitIndex('genre');
        if (search !== undefined) {
          const hit = matcher(search);
          idx = idx.filter((g) => hit(fold(g.name)));
        }
        return pageFolded(idx, (g) => ({ id: `L:GENRE${SEP}${g.name}`, title: g.name, browsable: true }), safeStart, safeLimit);
      }
      case 'GENRE':
        return genreAlbums(args[0], safeStart, safeLimit);
      case 'COMPOSERS': {
        let idx = splitIndex('composer');
        const toItem = (c) => ({ id: `L:COMPOSER${SEP}${c.name}`, title: c.name, browsable: true });
        if (search !== undefined) {
          const hit = matcher(search);
          return pageFolded(idx.filter((c) => hit(fold(c.name))), toItem, safeStart, safeLimit);
        }
        if (args) {
          return pageFolded(idx.filter((c) => c.letter === args[0]), toItem, safeStart, safeLimit);
        }
        if (idx.length > BUCKET_THRESHOLD) {
          const letters = [...new Set(idx.map((c) => c.letter))];
          const order = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
          const items = letterBucketItems('L:COMPOSERS', order.filter((l) => letters.includes(l)).map((l) => ({ letter: l })));
          return page(items.slice(safeStart, safeStart + safeLimit), items.length, safeStart);
        }
        return pageFolded(idx, toItem, safeStart, safeLimit);
      }
      case 'FOLDERS':
        return folderChildren('', safeStart, safeLimit);
      case 'FOLDER':
        return folderChildren(args[0], safeStart, safeLimit);
      case 'PLEXPLAYLISTS':
        return listPlexPlaylists(search, safeStart, safeLimit);
      case 'LOCALPLAYLISTS': {
        let lists = localPlaylists.list();
        if (search !== undefined) {
          const hit = matcher(search);
          lists = lists.filter((p) => hit(fold(p.title)));
        }
        return page(lists.slice(safeStart, safeStart + safeLimit), lists.length, safeStart);
      }
      case 'LOCALPLAYLIST': {
        const r = localPlaylists.tracksPage(args[0], safeStart, safeLimit);
        return page(r.items, r.total, safeStart);
      }
      case 'PLEXPLAYLIST':
        return plexPlaylistTracks(args[0], safeStart, safeLimit);
      case 'RECENT':
        // Newest first by when the scanner first saw them; everything one
        // scan found counts as the same moment, so albums stay together.
        return pagedQuery(
          'SELECT COUNT(*) AS c FROM tracks',
          `SELECT ${TRACK_COLUMNS} FROM tracks ORDER BY added_ms DESC, path LIMIT ? OFFSET ?`,
          [], safeStart, safeLimit, trackItem
        );
      case 'ALL': {
        // Unified search across artists, albums, and songs. Empty
        // query = empty page (the search box is the interface); with a
        // term: up to 30 artists + 40 albums, songs fill to 200. One
        // page total -- refine the term rather than paging deep.
        if (search === undefined || !String(search).trim()) return page([], 0, safeStart);
        const items = memoRecent(`all|${search}`, () => {
          const hit = matcher(search);
          const artists = artistIndex().filter((a) => a.name && hit(a.fold)).slice(0, 30).map((a) => ({
            id: `L:ARTIST${SEP}${a.name}`, title: a.name, browsable: true, artist: 'Artist', albumArtUrl: artUrl(a.art)
          }));
          const albums = albumIndex().filter(albumMatcher(search)).slice(0, 40).map((a) => ({
            ...albumItem(a.artist, a.album, a.art), artist: `Album \u00b7 ${a.artist || 'Unknown Artist'}`
          }));
          const songs = songSearch(search);
          const ids = prep(
            `SELECT rowid AS id FROM tracks WHERE ${songs.where} ORDER BY ${songs.order} LIMIT ?`
          ).all(...songs.params, PAGE_LIMIT - artists.length - albums.length).map((r) => r.id);
          return [...artists, ...albums, ...readRows(ids).map(trackItem)];
        });
        return page(items.slice(safeStart, safeStart + safeLimit), items.length, safeStart);
      }
      case 'TRACK': {
        // A single track "container" -- returned as a one-item list so
        // anything that browses an item id still gets something sane.
        const row = prep('SELECT path, title, artist, album, duration_s, mime, art, transcode FROM tracks WHERE path = ?').get(args[0]);
        return page(row ? [trackItem(row)] : [], row ? 1 : 0, safeStart);
      }
      default:
        return page([], 0, safeStart);
    }
  } catch (err) {
    debugLog.error('localbrowse', `browse ${containerId} failed: ${err.message}`);
    return page([], 0, safeStart);
  }
}

module.exports = {
  browsePage,
  listPlexPlaylists,
  trackItem,
  artUrl,
  flattenContainerId,
  canShuffleWhole,
  shuffledTracks,
  selectionFor,
  getCategories,
  available,
  SEP
};
