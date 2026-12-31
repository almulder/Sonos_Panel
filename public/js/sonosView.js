// sonosView.js

// Sonos offers a fixed set of Line-In "CurrentName" labels (set by the
// user in the official app) -- each has its own icon file in
// public/icons/ (see README-icons.txt). Falls back to the generic
// source-linein.png if a name doesn't match any of these.
const LINE_IN_ICON_FILES = {
  'Airplay Device': 'linein-airplay',
  'Audio Component': 'linein-audiocomponent',
  'CD Player': 'linein-cdplayer',
  Computer: 'linein-computer',
  'Home Theater': 'linein-hometheater',
  'Mac Computer': 'linein-maccomputer',
  'Portable Player': 'linein-portableplayer',
  Receiver: 'linein-receiver',
  'Satellite Receiver': 'linein-satellitereceiver',
  Turntable: 'linein-turntable'
};
function lineInIconFilename(name) {
  return LINE_IN_ICON_FILES[name] || 'source-linein';
}
// Clears and repopulates `el` with an icon + the device name -- used
// wherever a Line-In device name needs to display with its icon (Now
// Playing artist line, and the source-browsing sublabel).
function setLineInLabel(el, deviceName) {
  el.textContent = '';
  const img = document.createElement('img');
  img.className = 'lineinlabel__icon';
  img.src = `icons/${lineInIconFilename(deviceName)}.png`;
  img.alt = '';
  img.onerror = () => {
    img.onerror = null;
    img.src = 'icons/source-linein.png';
  };
  el.appendChild(img);
  el.appendChild(document.createTextNode(` ${deviceName}`));
}

// Real brand icons for streaming/audio services -- bundled locally in
// public/icons/ as PNG files (see public/icons/README-icons.txt for the
// full naming reference and status of each). Any service without an
// icon file here automatically falls back to icons/default.png -- no
// broken images, no code changes needed to add a new one later.
const SERVICE_ICON_FILES = {
  '7digital': '7digital',
  'Amazon Music': 'amazonmusic',
  Anghami: 'anghami',
  'Apple Music': 'applemusic',
  Audible: 'audible',
  'Audiobooks.com': 'audiobookscom',
  Bandcamp: 'bandcamp',
  'BBC Sounds': 'bbcsounds',
  Calm: 'calm',
  'CBC Listen': 'cbclisten',
  'Classical Archives': 'classicalarchives',
  Convoy: 'convoy',
  'Deep House Ibiza': 'deephouseibiza',
  Deezer: 'deezer',
  Endel: 'endel',
  FitRadio: 'fitradio',
  'Focus At Will': 'focusatwill',
  Gaana: 'gaana',
  'Global Player': 'globalplayer',
  'Hoopla Digital': 'hoopladigital',
  iHeartRadio: 'iheartradio',
  Idagio: 'idagio',
  JioSaavn: 'jiosaavn',
  'Last.fm': 'lastfm',
  'Last FM': 'lastfm',
  LiveOne: 'liveone',
  LivePhish: 'livephish',
  Mixcloud: 'mixcloud',
  'Mood Media': 'moodmedia',
  NPR: 'npr',
  'National Public Radio': 'npr',
  Netflix: 'netflix',
  'NTS Radio': 'ntsradio',
  'Nugs.net': 'nugsnet',
  'Open Audio': 'openaudio',
  Pandora: 'pandora',
  Plex: 'plex',
  'Pocket Casts': 'pocketcasts',
  Podbean: 'podbean',
  Qobuz: 'qobuz',
  'Radical.FM': 'radicalfm',
  'Radio.net': 'radionet',
  Radioplayer: 'radioplayer',
  'RTVE Audio': 'rtveaudio',
  Saavn: 'saavn',
  SoundCloud: 'soundcloud',
  Soundmachine: 'soundmachine',
  Spotify: 'spotify',
  Stitcher: 'stitcher',
  Sybel: 'sybel',
  TeleFormula: 'teleformula',
  Tidal: 'tidal',
  TuneIn: 'tuneinradio',
  'TuneIn Radio': 'tuneinradio',
  'Wynk Music': 'wynkmusic',
  'YouTube Music': 'youtubemusic'
};

function buildImgIconWithFallback(filename) {
  const img = document.createElement('img');
  img.className = 'sourcepanel__icon sourcepanel__icon--img';
  img.src = `icons/${filename}.png`;
  img.alt = '';
  img.onerror = () => {
    img.onerror = null;
    img.src = 'icons/default.png';
  };
  return img;
}

// Service resolution now lives in icons/music_services.js -- a plain
// user-editable directory (key: 'Display Name'). Keys are the stream's
// service name lowercased with punctuation stripped; a label MATCHES a
// key by prefix, so one 'pandora' entry covers "Pandora", "Pandora
// Playlist", "Pandora Station". Icon file = <key>.png in that folder.
// Unmapped services display their raw label -- which is exactly the
// key a user needs to add to the file.
const serviceKeysByLength = (typeof window !== 'undefined' && window.MUSIC_SERVICES)
  ? Object.keys(window.MUSIC_SERVICES).sort((a, b) => b.length - a.length)
  : [];

function normalizeServiceKey(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function resolveService(label) {
  const n = normalizeServiceKey(label);
  if (!n) return null;
  for (const k of serviceKeysByLength) {
    if (n.startsWith(k)) return { key: k, display: window.MUSIC_SERVICES[k] };
  }
  // Reverse prefix: the stream's label can be SHORTER than the
  // directory key ("80s80s" vs 80s80sradio). Shortest matching key
  // wins; 4-char minimum keeps tiny labels from grabbing wrong keys.
  if (n.length >= 4) {
    let best = null;
    for (const k of serviceKeysByLength) {
      if (k.startsWith(n) && (!best || k.length < best.length)) best = k;
    }
    if (best) return { key: best, display: window.MUSIC_SERVICES[best] };
  }
  return null;
}

function displayService(label) {
  const r = resolveService(label);
  return r ? r.display : label;
}

function iconFilenameForService(serviceLabel) {
  const r = resolveService(serviceLabel);
  if (r) return r.key;
  return SERVICE_ICON_FILES[serviceLabel] || 'default';
}

function buildSourceIcon(group) {
  if (group.isLocalLibraryRoot) {
    // Dedicated icon if the asset exists; falls back to default.png
    // via buildImgIconWithFallback's onerror handler otherwise.
    return buildImgIconWithFallback('source-networklibrary');
  }
  if (group.isMusicLibraryRoot) {
    return buildImgIconWithFallback('source-sonoslibrary');
  }
  if (group.isLineInRoot) {
    return buildImgIconWithFallback('linein');
  }
  if (group.isPlaylistRoot) {
    return buildImgIconWithFallback('source-playlist');
  }
  if (group.isPlexPlaylistsRoot) {
    return buildImgIconWithFallback('plex');
  }
  return buildImgIconWithFallback(iconFilenameForService(group.title));
}

const SonosView = (() => {
  const roomListEl = document.getElementById('roomList');
  // Holds the Groups row (and its refresh button) above the scrolling list,
  // so it stays put while the rooms scroll.
  const roomListPinnedEl = document.getElementById('roomListPinned');
  const roomlistPullIndicator = document.getElementById('roomlistPullIndicator');
  const sourceSearchWrap = document.getElementById('sourceSearchWrap');
  const sourceSearchInput = document.getElementById('sourceSearchInput');
  const sourceSearchClear = document.getElementById('sourceSearchClear');
  const roomlistPanel = document.getElementById('sonosRoomlist');
  const roomlistLabel = document.getElementById('roomlistLabel');
  const roomlistBackBtn = document.getElementById('roomlistBackBtn');
  const savedGroupsAddBtn = document.getElementById('savedGroupsAddBtn');
  const titleEl = document.getElementById('sonosTitle');
  const artistEl = document.getElementById('sonosArtist');
  const groupLabelEl = document.getElementById('sonosGroupLabel');
  const upNextEl = document.getElementById('sonosUpNext');

  function titleCase(str) {
    return String(str || '').replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
  }
  const sourceLineEl = document.getElementById('sonosSourceLine');
  const artEl = document.getElementById('sonosArt');
  const playPauseBtn = document.getElementById('sonosPlayPause');
  const prevBtn = document.getElementById('sonosPrev');
  const nextBtn = document.getElementById('sonosNext');
  const shuffleBtn = document.getElementById('sonosShuffleBtn');
  const crossfadeBtn = document.getElementById('sonosCrossfadeBtn');
  const repeatBtn = document.getElementById('sonosRepeatBtn');
  const repeatDot = document.getElementById('sonosRepeatDot');
  const repeatOneEl = document.getElementById('sonosRepeatOne');
  if (repeatBtn) {
    repeatBtn.addEventListener('click', () => {
      if (!focusedRoom || repeatBtn.disabled) return;
      const current = shownMode('repeatMode') || 'off';
      const next = current === 'off' ? 'all' : (current === 'all' ? 'one' : 'off');
      setMode('repeatMode', next, 'repeat', { mode: next });
    });
  }
  const sleepTimerBtn = document.getElementById('sonosSleepTimerBtn');
  const sleepTimerBadge = document.getElementById('sonosSleepTimerBadge');
  const sleepTimerMenu = document.getElementById('sonosSleepTimerMenu');
  const sleepTimerOverlay = document.getElementById('sonosSleepTimerOverlay');

  const sourcePanel = document.getElementById('sourcePanel');
  const sourcePanelTitle = document.getElementById('sourcePanelTitle');
  const sourcePanelItems = document.getElementById('sourcePanelItems');
  const sourceBackBtn = document.getElementById('sourceBackBtn');

  const progress = createProgressBar({
    elapsedEl: document.getElementById('sonosElapsed'),
    remainingEl: document.getElementById('sonosRemaining'),
    fillEl: document.getElementById('sonosProgressFill'),
    trackEl: document.getElementById('sonosProgressTrack'),
    async onSeek(seconds, putBack) {
      const room = focusedRoom;
      if (!room) return;
      const result = await send(roomUrl('seek', room), { seconds });
      if (room !== focusedRoom) return;
      if (result.error) {
        putBack();
        showNotice("Can't jump to that point right now");
      }
      scheduleNowPlayingRefresh(1500);
    }
  });

  let rooms = [];
  let lastRoomsJson = '';
  let lastNowPlayingTrack = null; // persisted so the screensaver can read current state without duplicate polling
  let focusedRoom = null;
  let expandedCoordinators = new Set(); // coordinators currently showing their members
  let showingGroupsPanel = false; // true = room list is showing saved groups instead of rooms
  let savedGroupsCache = [];
  let currentlyPlaying = false;
  let sliderDragActive = false; // guards against a poll-triggered re-render wiping an in-progress volume drag
  let renderWaiting = false; // ...and this says one was held back meanwhile
  let speakerStatus = { mock: false, searching: false };

  // Reads something from the server. Throws when that fails -- including when
  // the server answers with an error, which used to be taken for an empty
  // but successful answer ("No favorites found", volume "NaN").
  async function api(path) {
    const res = await fetch(path);
    const data = await res.json().catch(() => undefined);
    if (!res.ok || data === undefined || (data && data.error)) {
      throw new Error((data && data.error) || `the server answered ${res.status}`);
    }
    return data;
  }

  // Tells the server to do something. Never throws: the answer has `error`
  // when it didn't work.
  async function send(path, body, method = 'POST') {
    try {
      const res = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const data = (await res.json().catch(() => null)) || {};
      if (!res.ok && !data.error) data.error = `the server answered ${res.status}`;
      return data;
    } catch (err) {
      return { error: err.message };
    }
  }

  const roomUrl = (kind, room = focusedRoom) => `/api/sonos/room/${encodeURIComponent(room)}/${kind}`;

  // For sliders: one request at a time per address, always followed by the
  // newest value, so a drag is heard while it happens without piling up.
  const senders = new Map();
  function sendLatest(url, key, value, onFailed) {
    let s = senders.get(url);
    if (!s) senders.set(url, s = { busy: false, want: null, last: null, at: 0 });
    if (!s.busy && s.last === value && Date.now() - s.at < 1000) return;
    s.want = value;
    if (s.busy) return;
    s.busy = true;
    (async () => {
      let failed = false;
      while (s.want !== null) {
        const v = s.want;
        s.want = null;
        failed = !!(await send(url, { [key]: v })).error;
        s.last = failed ? null : v;
        s.at = Date.now();
        if (s.want !== null) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      s.busy = false;
      if (failed) onFailed();
    })();
  }

  // One play at a time per screen: the tapped row shows it's starting, a
  // second tap on it does nothing, and a tap on another row takes over.
  // When it worked the panel goes back to the Sources home -- unless the
  // person has already moved on to something else.
  let playSeq = 0;
  async function startPlay(row, kind, body, title, stay) {
    if (!focusedRoom || (row && row.classList.contains('is-starting'))) return false;
    playSeq += 1;
    const seq = playSeq;
    const view = viewSeq;
    sourcePanelItems.querySelectorAll('.is-starting').forEach((el) => el.classList.remove('is-starting'));
    if (row) row.classList.add('is-starting');
    const result = await send(roomUrl(kind), body);
    if (row) row.classList.remove('is-starting');
    if (seq !== playSeq) return false;
    if (result.error) {
      const code = String(result.error).match(/errorCode>(\d+)</);
      const text = `Couldn't play "${title}"${code ? ` -- Sonos reported error ${code[1]}` : ''}. Check the log for details.`;
      if (view === viewSeq) showPreviewMessage(text);
      else showNotice(`Couldn't play "${title}"`);
      return false;
    }
    setTimeout(refreshNowPlaying, 800);
    if (result.capped) showPreviewMessage(`Playing the first ${result.queued.toLocaleString()} of ${result.total.toLocaleString()} songs.`);
    if (!stay && view === viewSeq) openSourceGroups();
    return true;
  }

  function withClientTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))
    ]);
  }

  function getTopLevelRooms() {
    return rooms.filter((r) => r.coordinator === r.name);
  }

  function getMembersOf(coordinatorName) {
    return rooms.filter((r) => r.coordinator === coordinatorName && r.name !== coordinatorName);
  }

  function measureTextWidth(text, font) {
    const canvas = measureTextWidth._canvas || (measureTextWidth._canvas = document.createElement('canvas'));
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    return ctx.measureText(text).width;
  }

  function render() {
    // A volume slider drag rebuilds the DOM out from under itself if the
    // list re-renders mid-drag (innerHTML is fully rebuilt below) --
    // simplest fix is to just skip re-rendering while a drag is active
    // and catch up once it ends.
    if (sliderDragActive) { renderWaiting = true; return; }
    renderWaiting = false;

    if (showingGroupsPanel) {
      renderGroupsPanel();
      return;
    }
    roomlistLabel.textContent = 'Rooms';
    roomlistBackBtn.style.display = 'none';
    savedGroupsAddBtn.style.display = 'none';

    // Size the name column to the widest room name actually present,
    // instead of letting it flex-stretch to fill all remaining width
    // (which was pushing the volume control all the way to the row's
    // far edge, with a large empty gap in between on wide screens).
    const widest = rooms.reduce((max, r) => Math.max(max, measureTextWidth(r.name, '16px Inter, system-ui, sans-serif')), 0);
    roomListEl.style.setProperty('--name-col-width', `${Math.ceil(widest) + 28}px`);
    roomListPinnedEl.style.setProperty('--name-col-width', `${Math.ceil(widest) + 28}px`);

    roomListPinnedEl.innerHTML = '';
    roomListPinnedEl.appendChild(buildGroupsEntryRow());
    roomListEl.innerHTML = '';
    getTopLevelRooms().forEach((room) => {
      const members = getMembersOf(room.name);
      roomListEl.appendChild(buildCoordinatorRow(room, members));
      if (members.length > 0 && expandedCoordinators.has(room.name)) {
        members.forEach((member) => roomListEl.appendChild(buildMemberRow(member)));
      }
    });

    if (speakerStatus.mock) {
      const li = document.createElement('li');
      li.className = 'roomlist__empty';
      li.textContent = 'No Sonos speakers found yet. These rooms are only examples; the panel keeps looking.';
      roomListEl.prepend(li);
    } else if (rooms.length === 0) {
      const li = document.createElement('li');
      li.className = 'roomlist__empty';
      li.textContent = speakerStatus.searching
        ? 'Looking for speakers\u2026 This goes on by itself until they answer.'
        : 'No speakers found.';
      roomListEl.appendChild(li);
    }

    // The server leaves out rooms it can't reach. If that's the room this
    // screen is controlling, keep a greyed row for it instead of silently
    // dropping the highlight -- the now-playing card above still shows it.
    if (focusedRoom && !rooms.some((r) => r.name === focusedRoom)) {
      const li = document.createElement('li');
      li.className = 'roomrow is-focused is-disconnected';
      const main = document.createElement('div');
      main.className = 'roomrow__main';
      const name = document.createElement('span');
      name.className = 'roomrow__name';
      name.textContent = `${focusedRoom} (reconnecting…)`;
      main.appendChild(name);
      li.appendChild(main);
      roomListEl.appendChild(li);
    }
  }

  function buildVolumeControl(room) {
    const wrap = document.createElement('div');
    wrap.className = 'roomrow__volwrap';
    // Volume dragging is a distinct gesture from tapping the row itself
    // (which focuses/expands) -- stop it from bubbling into that.
    wrap.addEventListener('click', (e) => e.stopPropagation());

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.value = String(room.volume);
    slider.className = 'roomrow__volslider';
    slider.setAttribute('aria-label', `${room.name} volume`);

    const valueLabel = document.createElement('span');
    valueLabel.className = 'roomrow__volvalue';
    valueLabel.textContent = String(room.volume);

    // Dragging sideways moves the level by as much as the finger moves; a tap
    // is a small step towards it. The browser's own behaviour -- jumping to
    // wherever the finger lands -- changed the volume of rooms whose slider
    // was merely in the way of scrolling the list.
    const STEP = 5;
    const MOVE_PX = 8;
    let shown = room.volume;
    let drag = null; // { id, x0, start, moved }
    let lastPointerAt = 0;
    const show = (v) => {
      shown = Math.max(0, Math.min(100, Math.round(v)));
      slider.value = String(shown);
      valueLabel.textContent = slider.value;
    };
    const commit = () => {
      setRoomVolume(room.name, shown);
      if (room.name === focusedRoom && getMembersOf(room.name).length === 0 && window.VolumeRail) {
        window.VolumeRail.setValue(shown);
      }
    };
    slider.addEventListener('pointerdown', (e) => {
      if (drag) return;
      drag = { id: e.pointerId, x0: e.clientX, start: shown, moved: false };
      lastPointerAt = Date.now();
      sliderDragActive = true;
      try { slider.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
    });
    slider.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      lastPointerAt = Date.now();
      const dx = e.clientX - drag.x0;
      if (!drag.moved && Math.abs(dx) < MOVE_PX) return;
      drag.moved = true;
      const before = shown;
      show(drag.start + (dx / Math.max(40, slider.clientWidth - 24)) * 100);
      if (shown !== before) commit();
    });
    const release = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      lastPointerAt = Date.now();
      sliderDragActive = false;
      if (e.type === 'pointerup' && !d.moved) {
        const rect = slider.getBoundingClientRect();
        const thumbX = rect.left + 12 + (d.start / 100) * (rect.width - 24);
        if (Math.abs(e.clientX - thumbX) > 16) {
          show(d.start + (e.clientX > thumbX ? STEP : -STEP));
          commit();
        }
      } else if (d.moved) {
        commit();
      }
      if (renderWaiting) setTimeout(() => { if (!sliderDragActive) render(); }, 0);
    };
    slider.addEventListener('pointerup', release);
    slider.addEventListener('pointercancel', release);
    slider.addEventListener('lostpointercapture', release);
    // What the browser makes of the same touch is undone; arrow keys count.
    ['input', 'change'].forEach((type) => slider.addEventListener(type, () => {
      if (drag || Date.now() - lastPointerAt < 500) { show(shown); return; }
      if (Number(slider.value) === shown) return;
      show(Number(slider.value));
      commit();
    }));

    wrap.appendChild(slider);
    wrap.appendChild(valueLabel);

    // Top-level rows show this only when focused (keeps the list
    // quiet); grouped MEMBER rows show it always -- bass/treble/
    // loudness are per-speaker settings, and members are only visible
    // once their group is deliberately expanded, so each grouped room
    // stays individually tweakable without extra taps. (The original
    // focused-only rule technically covered members too, but member
    // rows had no way to BECOME focused, so their EQ was unreachable.)
    if (room.name === focusedRoom || room.coordinator !== room.name) {
      const eqBtn = document.createElement('button');
      eqBtn.className = 'roomrow__eqbtn';
      eqBtn.setAttribute('aria-label', `${room.name} sound settings`);
      const eqIcon = document.createElement('img');
      eqIcon.src = 'icons/eq-settings.png';
      eqIcon.alt = '';
      eqIcon.className = 'roomrow__eqicon';
      eqBtn.appendChild(eqIcon);
      eqBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openRoomSettings(room.name);
      });
      wrap.appendChild(eqBtn);
    }

    return wrap;
  }

  function buildCoordinatorRow(room, members) {
    const li = document.createElement('li');
    li.className = 'roomrow';
    if (room.name === focusedRoom) li.classList.add('is-focused');

    // Group icon sits on the LEFT, in the slot the old checkboxes
    // occupied -- top-level rows only (members are managed from the
    // dialog of the room that anchors their group).
    const groupBtn = document.createElement('button');
    groupBtn.className = 'roomrow__groupbtn';
    groupBtn.setAttribute('aria-label', `Group rooms with ${room.name}`);
    const groupIcon = document.createElement('img');
    groupIcon.src = 'icons/group-rooms.png';
    groupIcon.alt = '';
    groupIcon.className = 'roomrow__groupicon';
    groupBtn.appendChild(groupIcon);
    if (room.reachable === false) {
      // Grouping a room that can't receive commands only produces a
      // failed join -- disabled (dimmed via CSS) until it's back.
      groupBtn.disabled = true;
    } else {
      groupBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (window.GroupDialog) window.PasscodeLock.require(() => window.GroupDialog.open(room.name));
      });
    }
    li.appendChild(groupBtn);

    const main = document.createElement('div');
    main.className = 'roomrow__main';
    main.addEventListener('click', () => {
      if (members.length > 0) {
        if (expandedCoordinators.has(room.name)) expandedCoordinators.delete(room.name);
        else expandedCoordinators.add(room.name);
      }
      selectFocusedRoom(room.name); // draws the list
    });

    const nameLine = document.createElement('div');
    nameLine.className = 'roomrow__nameline';

    if (room.playing) {
      const dot = document.createElement('span');
      dot.className = 'roomrow__playing-dot';
      dot.setAttribute('aria-label', 'Playing');
      nameLine.appendChild(dot);
    }

    if (room.muted) {
      const muteIcon = document.createElement('span');
      muteIcon.className = 'roomrow__mute-icon';
      muteIcon.textContent = '\u{1F507}'; // muted speaker emoji
      muteIcon.setAttribute('aria-label', 'Muted');
      nameLine.appendChild(muteIcon);
    }

    const name = document.createElement('span');
    name.className = 'roomrow__name';
    name.textContent = room.reachable === false ? `${room.name} (disconnected)` : room.name;
    if (room.reachable === false) li.classList.add('is-disconnected');
    nameLine.appendChild(name);

    if (members.length > 0) {
      const chevron = document.createElement('span');
      chevron.className = 'roomrow__chevron';
      chevron.textContent = expandedCoordinators.has(room.name) ? '\u25BE' : '\u25B8';
      nameLine.appendChild(chevron);
    }

    main.appendChild(nameLine);

    if (members.length > 0) {
      const sub = document.createElement('div');
      sub.className = 'roomrow__sublabel';
      const memberLabels = members.map((m) => (m.reachable === false ? `${m.name} (disconnected)` : m.name));
      sub.textContent = `with ${memberLabels.join(', ')}`;
      main.appendChild(sub);
    }

    li.appendChild(main);
    li.appendChild(buildVolumeControl(room));
    return li;
  }

  function buildMemberRow(room) {
    const li = document.createElement('li');
    li.className = 'roomrow roomrow--member';
    if (room.name === focusedRoom) li.classList.add('is-focused');

    const main = document.createElement('div');
    main.className = 'roomrow__main roomrow__main--member';
    // Members are focusable too -- the volume rail then targets that
    // one room's own volume instead of the group master.
    main.addEventListener('click', () => selectFocusedRoom(room.name));
    if (room.muted) {
      const muteIcon = document.createElement('span');
      muteIcon.className = 'roomrow__mute-icon';
      muteIcon.textContent = '\u{1F507}';
      muteIcon.setAttribute('aria-label', 'Muted');
      main.appendChild(muteIcon);
    }
    const name = document.createElement('span');
    name.className = 'roomrow__name';
    name.textContent = room.reachable === false ? `${room.name} (disconnected)` : room.name;
    if (room.reachable === false) li.classList.add('is-disconnected');
    main.appendChild(name);
    li.appendChild(main);

    li.appendChild(buildVolumeControl(room));
    return li;
  }

  // The room this screen controls is remembered on the device, so a tablet in
  // the kitchen comes back as the kitchen after a reload. An address ending in
  // ?room=Kitchen decides it instead, for a panel that must always start there.
  const ROOM_KEY = 'panelRoom';
  function rememberedRoom() {
    const fromUrl = new URLSearchParams(window.location.search).get('room');
    if (fromUrl) return fromUrl;
    try { return localStorage.getItem(ROOM_KEY); } catch (err) { return null; }
  }

  function focusRoom(roomName) {
    focusedRoom = roomName;
    nowPlayingMisses = 0;
    if (window.QueuePanel && window.QueuePanel.handleRoomFocused) window.QueuePanel.handleRoomFocused(roomName);
  }

  // Picks a room as soon as there is one to pick. After a power cut the
  // speakers come up one by one, so this screen's own room can be missing at
  // first: another one stands in until it shows up or someone picks a room.
  let focusIsStandIn = false;
  let lastTouchAt = 0;
  document.addEventListener('pointerdown', () => { lastTouchAt = Date.now(); }, true);
  function ensureFocus() {
    if ((focusedRoom && !focusIsStandIn) || rooms.length === 0) return false;
    const wanted = String(rememberedRoom() || '').toLowerCase();
    const match = rooms.find((r) => r.name.toLowerCase() === wanted);
    if (focusedRoom) {
      // Not while someone is using the panel: the next update tries again.
      if (!match || Date.now() - lastTouchAt < 20000) return false;
      if (match.name === focusedRoom) { focusIsStandIn = false; return false; }
    }
    focusIsStandIn = !!wanted && !match;
    if (match && match.coordinator !== match.name) expandedCoordinators.add(match.coordinator);
    focusRoom((match || getTopLevelRooms()[0] || rooms[0]).name);
    return true;
  }

  function loadForRoom() {
    showCachedNowPlaying();
    refreshNowPlaying();
    syncVolumeRailToFocusedRoom();
  }

  function selectFocusedRoom(roomName) {
    const isNew = roomName !== focusedRoom;
    if (isNew) {
      focusRoom(roomName);
      railHeldUntil = 0;
    }
    focusIsStandIn = false;
    try { localStorage.setItem(ROOM_KEY, roomName); } catch (err) { /* private mode */ }
    // Highlight the tapped room first -- waiting for the speaker's answer
    // before repainting made a tap feel ignored on the slow wall panel.
    render();
    updateGroupLabel();
    if (isNew) loadForRoom();
    else { refreshNowPlaying(); syncVolumeRailToFocusedRoom(); }
  }

  // Until the speaker answers: what it played when we last heard, or a blank
  // card -- never the previous room's song.
  function showCachedNowPlaying() {
    const cached = nowPlayingByRoom.get(focusedRoom);
    if (cached) { renderNowPlaying(cached); return; }
    lastNowPlayingTrack = null;
    renderNowPlaying(null);
    titleEl.textContent = '\u2026';
    const live = rooms.find((x) => x.name === focusedRoom);
    if (live && !pendingPlayStateFor(focusedRoom)) setPlayButton(!!live.playing);
  }

  // A volume set here stays on screen while the speaker catches up: updates
  // sent just before it would make the slider jump back and forth.
  const VOLUME_HOLD_MS = 1500;
  const heldVolumes = new Map(); // room -> { volume, until }
  let volumeCheckTimer = null;
  function setRoomVolume(name, volume) {
    heldVolumes.set(name, { volume, until: Date.now() + VOLUME_HOLD_MS });
    const room = rooms.find((x) => x.name === name);
    if (room) room.volume = volume;
    sendLatest(roomUrl('volume', name), 'volume', volume, () => {
      heldVolumes.delete(name);
      showNotice(`Couldn't change the volume of ${name}`);
      refreshRooms().catch(() => {});
    });
    // Then whatever the speaker really made of it (it may have a limit).
    clearTimeout(volumeCheckTimer);
    volumeCheckTimer = setTimeout(() => refreshRooms().catch(() => {}), VOLUME_HOLD_MS + 200);
  }

  function applyRooms(newRooms) {
    const now = Date.now();
    rooms = (newRooms || []).map((x) => {
      const held = heldVolumes.get(x.name);
      if (!held) return x;
      if (held.until > now) return { ...x, volume: held.volume };
      heldVolumes.delete(x.name);
      return x;
    });
    if (ensureFocus()) {
      loadForRoom();
      if (backStack.length === 0) openSourceGroups();
      return true;
    }
    return false;
  }

  // `fresh` asks the speakers; without it the server answers at once from
  // what it last heard.
  async function refreshRooms(fresh) {
    const data = await api(`/api/sonos/rooms${fresh ? '?fresh=1' : ''}`);
    speakerStatus = { mock: !!data.mock, searching: !!data.searching };
    applyRooms(data.rooms);
    render();
    updateGroupLabel();
    syncVolumeRailToFocusedRoom();
  }

  // Pull-to-refresh -- forces a genuinely fresh live query (which
  // includes a real reachability check per room), so a room that's been reconnected shows back up
  // without needing a full page reload. Touch-only: only fires when
  // the list is already scrolled to the very top and the person pulls
  // down past a small threshold, so it doesn't fight with normal
  // scrolling.
  (function setupPullToRefresh() {
    let startY = null;
    let pulling = false;
    const THRESHOLD = 60;

    roomListEl.addEventListener('touchstart', (e) => {
      startY = roomListEl.scrollTop <= 0 ? e.touches[0].clientY : null;
    }, { passive: true });

    roomListEl.addEventListener('touchmove', (e) => {
      if (startY === null) return;
      const delta = e.touches[0].clientY - startY;
      const wasPulling = pulling;
      pulling = delta > THRESHOLD && roomListEl.scrollTop <= 0;
      // Progressive feedback DURING the drag, not just after release --
      // otherwise there's no way to tell the gesture even registered
      // until you lift your finger.
      if (delta > 15 && roomListEl.scrollTop <= 0) {
        roomlistPullIndicator.classList.add('is-active');
        roomlistPullIndicator.textContent = pulling ? 'Release to refresh' : 'Pull to refresh';
      } else if (!wasPulling) {
        roomlistPullIndicator.classList.remove('is-active');
      }
    }, { passive: true });

    roomListEl.addEventListener('touchend', async () => {
      if (pulling) {
        pulling = false;
        roomlistPullIndicator.textContent = 'Refreshing\u2026';
        roomlistPullIndicator.classList.add('is-active');
        try {
          // Client-side safety net on top of the server-side timeout
          // fix -- if anything ever hangs regardless, this guarantees
          // the indicator doesn't get stuck forever.
          await withClientTimeout(
            (async () => {
              if (showingGroupsPanel) {
                await refreshRooms(true);
                await refreshSavedGroups();
              } else {
                await refreshRooms(true);
              }
            })(),
            8000
          );
        } catch (err) {
          // Swallow -- a failed/timed-out manual refresh just means
          // try again, not worth surfacing an error for.
        } finally {
          roomlistPullIndicator.classList.remove('is-active');
        }
      } else {
        roomlistPullIndicator.classList.remove('is-active');
      }
      startY = null;
    }, { passive: true });
  })();

  // ---------------- Saved group presets ----------------
  // Local equivalent of the official Sonos app's "Saved Groups" (that
  // feature turned out to be cloud-account-only, not reachable from
  // here). Shown as a "GROUPS" entry at the top of the room list --
  // tapping it drills into the list of saved groups (replacing the room
  // list content, same list element, with a back arrow to return).
  // Tapping a saved group applies it (same /api/sonos/group call manual
  // selection uses) and jumps back to the room list automatically.

  async function refreshSavedGroups() {
    const data = await api('/api/sonos/saved-groups');
    savedGroupsCache = data.groups || [];
    if (showingGroupsPanel) render();
  }

  function buildGroupsEntryRow() {
    const li = document.createElement('li');
    li.className = 'roomrow roomrow--groups-entry';
    const main = document.createElement('div');
    main.className = 'roomrow__main';
    main.addEventListener('click', () => {
      showingGroupsPanel = true;
      render();
      // May have been changed on another screen since.
      refreshSavedGroups().catch(() => {});
    });
    const nameLine = document.createElement('div');
    nameLine.className = 'roomrow__nameline';
    const name = document.createElement('span');
    name.className = 'roomrow__name';
    name.textContent = 'Groups';
    nameLine.appendChild(name);
    const chevron = document.createElement('span');
    chevron.className = 'roomrow__chevron';
    chevron.textContent = '\u25B8';
    nameLine.appendChild(chevron);
    main.appendChild(nameLine);
    li.appendChild(main);
    // Far right of this row: re-check which speakers are in the system.
    if (typeof RefreshControls !== 'undefined') {
      const refreshBtn = RefreshControls.makeSpeakerButton();
      refreshBtn.classList.add('roomrow__refresh');
      li.appendChild(refreshBtn);
    }
    return li;
  }

  function renderGroupsPanel() {
    roomlistLabel.textContent = 'Saved Groups';
    roomlistBackBtn.style.display = '';
    savedGroupsAddBtn.style.display = '';
    roomListPinnedEl.innerHTML = '';
    roomListEl.innerHTML = '';

    if (savedGroupsCache.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'roomlist__empty';
      empty.textContent = 'No saved groups yet -- tap + to create one.';
      roomListEl.appendChild(empty);
      return;
    }

    savedGroupsCache.forEach((group) => {
      const li = document.createElement('li');
      li.className = 'roomrow roomrow--group';

      const main = document.createElement('div');
      main.className = 'roomrow__main';
      main.addEventListener('click', () => window.PasscodeLock.require(() => applySavedGroup(group)));
      const nameLine = document.createElement('div');
      nameLine.className = 'roomrow__nameline';
      const name = document.createElement('span');
      name.className = 'roomrow__name';
      name.textContent = group.name;
      nameLine.appendChild(name);
      main.appendChild(nameLine);
      const sub = document.createElement('div');
      sub.className = 'roomrow__sublabel';
      const liveByName = new Map(rooms.map((r) => [r.name, r]));
      const roomLabels = group.rooms.map((n) => {
        const live = liveByName.get(n);
        return (!live || live.reachable === false) ? `${n} (disconnected)` : n;
      });
      sub.textContent = roomLabels.join(', ');
      main.appendChild(sub);
      li.appendChild(main);

      const editBtn = document.createElement('button');
      editBtn.className = 'roomrow__editbtn';
      editBtn.setAttribute('aria-label', `Edit ${group.name}`);
      editBtn.textContent = '\u270E';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        window.PasscodeLock.require(() => openGroupModal(group));
      });
      li.appendChild(editBtn);

      roomListEl.appendChild(li);
    });
  }

  // The first room leads the group, and its music is what the group plays: a
  // room that is playing goes first (this screen's own room before others),
  // so tapping a group doesn't silence it.
  let groupBusy = false;
  async function applySavedGroup(group) {
    if (groupBusy) return;
    groupBusy = true;
    const plays = (n) => rooms.some((x) => x.name === n && x.coordinator === n && x.playing);
    const isOn = (n) => rooms.some((x) => x.name === n && x.reachable !== false);
    let lead = (group.rooms.includes(focusedRoom) && plays(focusedRoom) && focusedRoom)
      || group.rooms.find(plays)
      || (group.rooms.includes(focusedRoom) && isOn(focusedRoom) && focusedRoom)
      || group.rooms.find(isOn)
      || group.rooms[0];
    showingGroupsPanel = false;
    render();
    showNotice(`Grouping ${group.name}\u2026`, 20000);
    const result = await send('/api/sonos/group', { rooms: [lead, ...group.rooms.filter((n) => n !== lead)] });
    groupBusy = false;
    if (result.error) {
      showNotice(`Couldn't make the group ${group.name}`);
      return;
    }
    lead = result.coordinator || lead;
    expandedCoordinators.add(lead);
    if (group.rooms.includes(focusedRoom) && focusedRoom !== lead) selectFocusedRoom(lead);
    else render();
    // The rooms that were there still grouped fine; the saved group is
    // untouched, so it just works again once the others are back.
    if (result.failed && result.failed.length > 0) showNotice(`Couldn't reach: ${result.failed.join(', ')}`);
    else clearNotice();
  }

  // A short message where the artist's name goes. It stays its few seconds
  // even when the speaker sends something new meanwhile.
  let notice = null; // { text, until }
  function showNotice(text, ms = 4000) {
    notice = { text, until: Date.now() + ms };
    const mine = notice;
    artistEl.textContent = text;
    setTimeout(() => { if (notice === mine) clearNotice(); }, ms);
  }
  function clearNotice() {
    notice = null;
    renderArtist(lastNowPlayingTrack);
  }
  function renderArtist(track) {
    if (notice && notice.until > Date.now()) artistEl.textContent = notice.text;
    else if (track && track.lineInDeviceName) setLineInLabel(artistEl, track.lineInDeviceName);
    else artistEl.textContent = track && track.artist ? track.artist : '\u00A0';
  }

  roomlistBackBtn.addEventListener('click', () => {
    showingGroupsPanel = false;
    render();
  });

  // Simple reusable yes/no confirm overlay -- built fresh each call
  // rather than cached, since it's rare enough (deleting a saved group)
  // that reuse isn't worth the extra bookkeeping.
  function showConfirm(message, onYes) {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    const box = document.createElement('div');
    box.className = 'confirm-box';
    const msg = document.createElement('p');
    msg.className = 'confirm-message';
    msg.textContent = message;
    box.appendChild(msg);
    const btnRow = document.createElement('div');
    btnRow.className = 'confirm-buttons';
    const noBtn = document.createElement('button');
    noBtn.className = 'confirm-btn confirm-btn--no';
    noBtn.textContent = 'No';
    noBtn.addEventListener('click', () => overlay.remove());
    const yesBtn = document.createElement('button');
    yesBtn.className = 'confirm-btn confirm-btn--yes';
    yesBtn.textContent = 'Yes';
    yesBtn.addEventListener('click', () => {
      overlay.remove();
      onYes();
    });
    btnRow.appendChild(noBtn);
    btnRow.appendChild(yesBtn);
    box.appendChild(btnRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }

  // Asks for a name in the panel's own box: the browser's prompt drops a
  // phone out of full screen. onOk may throw to keep the box open.
  function askName(message, initial, okLabel, onOk) {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = '<div class="confirm-box"><p class="confirm-message"></p><input type="text" class="savegroup-nameinput confirm-input"><div class="confirm-buttons"><button class="confirm-btn confirm-btn--no">Cancel</button><button class="confirm-btn confirm-btn--ok"></button></div></div>';
    const msg = overlay.querySelector('.confirm-message');
    const input = overlay.querySelector('input');
    const ok = overlay.querySelector('.confirm-btn--ok');
    msg.textContent = message;
    input.value = initial || '';
    ok.textContent = okLabel;
    overlay.querySelector('.confirm-btn--no').addEventListener('click', () => overlay.remove());
    const go = async () => {
      const name = input.value.trim();
      if (!name || ok.disabled) return;
      ok.disabled = true;
      try {
        await onOk(name);
        overlay.remove();
      } catch (err) {
        msg.textContent = "That didn't work. Try again?";
        ok.disabled = false;
      }
    };
    ok.addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    document.body.appendChild(overlay);
    input.focus();
    input.select();
  }

  // Creation/edit modal -- one shared implementation for both, since
  // they're the same form (name + room checklist) with edit adding a
  // pre-filled state and a delete option. Deliberately keyboard-
  // optional: the name field auto-fills from whichever rooms are
  // checked, live, right up until the person actually types something
  // themselves -- the whole flow works with taps alone on a kiosk
  // tablet where the on-screen keyboard may not reliably appear.
  let groupModalEl = null;
  function buildGroupModal() {
    const overlay = document.createElement('div');
    overlay.className = 'roomsettings-overlay';
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.style.display = 'none';
    });

    const sheet = document.createElement('div');
    sheet.className = 'roomsettings-sheet';

    const header = document.createElement('div');
    header.className = 'roomsettings-sheet__header';
    const title = document.createElement('h3');
    title.className = 'roomsettings-sheet__title';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'roomsettings-sheet__close';
    closeBtn.textContent = '\u2715';
    closeBtn.addEventListener('click', () => { overlay.style.display = 'none'; });
    header.appendChild(title);
    header.appendChild(closeBtn);
    sheet.appendChild(header);

    const checklist = document.createElement('div');
    checklist.className = 'savegroup-checklist';
    sheet.appendChild(checklist);

    const nameRow = document.createElement('div');
    nameRow.className = 'roomsettings-sheet__row';
    const nameLabel = document.createElement('label');
    nameLabel.textContent = 'Name';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'savegroup-nameinput';
    nameRow.appendChild(nameLabel);
    nameRow.appendChild(nameInput);
    sheet.appendChild(nameRow);

    const saveBtn = document.createElement('button');
    saveBtn.className = 'savegroup-savebtn';
    sheet.appendChild(saveBtn);

    const status = document.createElement('p');
    status.className = 'playlistpicker__status';
    sheet.appendChild(status);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'savegroup-deletebtn';
    deleteBtn.innerHTML = '\u{1F5D1}\uFE0F Delete Group';
    sheet.appendChild(deleteBtn);

    overlay.appendChild(sheet);
    document.body.appendChild(overlay);
    return { overlay, title, checklist, nameInput, saveBtn, deleteBtn, status };
  }

  let groupModalSeq = 0;
  async function openGroupModal(existingGroup) {
    groupModalSeq += 1;
    const seq = groupModalSeq;
    if (!groupModalEl) groupModalEl = buildGroupModal();
    const { overlay, title, checklist, nameInput, saveBtn, deleteBtn, status } = groupModalEl;
    status.textContent = '';
    saveBtn.onclick = null;
    deleteBtn.onclick = null;
    saveBtn.disabled = false;
    const isEdit = !!existingGroup;
    // Before the rooms are checked: the name can be typed meanwhile.
    let nameEditedByUser = isEdit; // don't clobber an existing custom name
    nameInput.value = existingGroup ? existingGroup.name : '';
    nameInput.oninput = () => { nameEditedByUser = true; };
    title.textContent = isEdit ? 'Edit Group' : 'Save a Group';
    saveBtn.textContent = isEdit ? 'Save Changes' : 'Save Group';
    deleteBtn.style.display = isEdit ? '' : 'none';
    overlay.style.display = 'flex';

    // Fresh reachability check right as the modal opens, rather than
    // trusting whatever the last poll happened to leave cached --
    // creating/editing a group is exactly when accurate "is this room
    // actually here right now" data matters most.
    checklist.innerHTML = '<div class="savegroup-checking">Checking rooms\u2026</div>';
    try {
      await withClientTimeout(refreshRooms(true), 8000);
    } catch (err) {
      // If this somehow still times out, fall back to whatever's
      // already cached rather than leaving the modal stuck.
    }

    if (seq !== groupModalSeq) return;

    function selectedRooms() {
      return [...checklist.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
    }
    function updateDefaultName() {
      if (nameEditedByUser) return;
      nameInput.value = selectedRooms().join(' + ');
    }

    // Every room ever discovered, not just current top-level ones --
    // plus, for editing, any room the saved group remembers that isn't
    // in the live list at all right now (never rediscovered since
    // startup). Currently-known-unreachable rooms (reachable === false)
    // and unknown-to-this-session ones both show clearly marked rather
    // than silently mixed in with normal rooms -- a saved group should
    // stay editable even with a room currently offline, in case you
    // want to remove it permanently rather than wait for it to
    // reconnect.
    checklist.innerHTML = '';
    const liveNames = new Set(rooms.map((r) => r.name));
    const extraOfflineNames = existingGroup
      ? existingGroup.rooms.filter((n) => !liveNames.has(n))
      : [];
    let allEntries = [
      ...rooms.map((r) => ({ name: r.name, disconnected: r.reachable === false })),
      ...extraOfflineNames.map((n) => ({ name: n, disconnected: true }))
    ];
    // Creating a brand new group: disconnected rooms simply don't show
    // up at all, since there's nothing to save them into yet. Editing
    // an existing group: keep showing them (clearly labeled) so a
    // disconnected member can still be seen and, if wanted, permanently
    // removed rather than waiting for it to reconnect.
    if (!existingGroup) {
      allEntries = allEntries.filter((entry) => !entry.disconnected);
    }

    allEntries.forEach((entry) => {
      const row = document.createElement('label');
      row.className = 'savegroup-checkrow';
      if (entry.disconnected) row.classList.add('is-disconnected');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = entry.name;
      if (existingGroup && existingGroup.rooms.includes(entry.name)) cb.checked = true;
      cb.addEventListener('change', updateDefaultName);
      const span = document.createElement('span');
      span.textContent = entry.disconnected ? `${entry.name} (disconnected)` : entry.name;
      row.appendChild(cb);
      row.appendChild(span);
      checklist.appendChild(row);
    });

    saveBtn.onclick = async () => {
      const selected = selectedRooms();
      if (selected.length < 2) {
        status.textContent = 'Tick at least two rooms.';
        return;
      }
      status.textContent = 'Saving\u2026';
      saveBtn.disabled = true; // a second tap would save it twice
      const body = { name: nameInput.value, rooms: selected };
      const result = isEdit
        ? await send(`/api/sonos/saved-groups/${encodeURIComponent(existingGroup.id)}`, body, 'PUT')
        : await send('/api/sonos/saved-groups', body);
      if (seq !== groupModalSeq) return;
      if (result.error) {
        saveBtn.disabled = false;
        status.textContent = "Couldn't save the group. Try again.";
        return;
      }
      overlay.style.display = 'none';
      refreshSavedGroups().catch(() => {});
    };

    deleteBtn.onclick = () => {
      showConfirm(`Delete "${existingGroup.name}"?`, async () => {
        const result = await send(`/api/sonos/saved-groups/${encodeURIComponent(existingGroup.id)}`, undefined, 'DELETE');
        if (result.error) {
          status.textContent = "Couldn't delete the group. Try again.";
          return;
        }
        overlay.style.display = 'none';
        refreshSavedGroups().catch(() => {});
      });
    };
  }

  savedGroupsAddBtn.addEventListener('click', () => window.PasscodeLock.require(() => openGroupModal(null)));


  // Per-room sound settings sheet (bass/treble/loudness) -- built once
  // and reused/repopulated on each open rather than recreated every
  // time, since it's the same structure regardless of which room.
  let settingsSheetEl = null;
  function buildSettingsSheet() {
    const overlay = document.createElement('div');
    overlay.className = 'roomsettings-overlay';
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.style.display = 'none';
    });

    const sheet = document.createElement('div');
    sheet.className = 'roomsettings-sheet';

    const header = document.createElement('div');
    header.className = 'roomsettings-sheet__header';
    const title = document.createElement('h3');
    title.className = 'roomsettings-sheet__title';
    title.id = 'roomsettingsTitle';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'roomsettings-sheet__close';
    closeBtn.textContent = '\u2715';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', () => { overlay.style.display = 'none'; });
    header.appendChild(title);
    header.appendChild(closeBtn);
    sheet.appendChild(header);

    function makeSlider(labelText, min, max) {
      const row = document.createElement('div');
      row.className = 'roomsettings-sheet__row';
      const label = document.createElement('label');
      label.textContent = labelText;
      const valueEl = document.createElement('span');
      valueEl.className = 'roomsettings-sheet__value';
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = String(min);
      slider.max = String(max);
      const labelRow = document.createElement('div');
      labelRow.className = 'roomsettings-sheet__labelrow';
      labelRow.appendChild(label);
      labelRow.appendChild(valueEl);
      row.appendChild(labelRow);
      row.appendChild(slider);
      sheet.appendChild(row);
      return { slider, valueEl };
    }
    function makeToggleRow(labelText) {
      const row = document.createElement('div');
      row.className = 'roomsettings-sheet__row roomsettings-sheet__row--toggle';
      const label = document.createElement('label');
      label.textContent = labelText;
      const toggle = document.createElement('button');
      toggle.className = 'roomsettings-sheet__toggle';
      row.appendChild(label);
      row.appendChild(toggle);
      sheet.appendChild(row);
      return toggle;
    }

    const bass = makeSlider('Bass', -10, 10);
    const treble = makeSlider('Treble', -10, 10);
    const loudness = makeToggleRow('Loudness');
    const status = document.createElement('p');
    status.className = 'playlistpicker__status';
    sheet.appendChild(status);

    overlay.appendChild(sheet);
    document.body.appendChild(overlay);
    return { overlay, title, bass, treble, loudness, status };
  }

  let settingsSeq = 0;
  async function openRoomSettings(roomName) {
    if (!settingsSheetEl) settingsSheetEl = buildSettingsSheet();
    const { overlay, title, bass, treble, loudness, status } = settingsSheetEl;
    settingsSeq += 1;
    const seq = settingsSeq;
    title.textContent = `${roomName} Sound`;
    overlay.style.display = 'flex';

    // Nothing can be changed until this room's own values are in: the sheet
    // used to stay wired to the room it was opened for before.
    [bass, treble].forEach(({ slider, valueEl }) => {
      slider.oninput = null;
      slider.onchange = null;
      slider.disabled = true;
      slider.value = '0';
      valueEl.textContent = '\u2013';
    });
    loudness.onclick = null;
    loudness.disabled = true;
    loudness.classList.remove('is-active');
    loudness.textContent = '\u2013';
    status.textContent = 'Loading\u2026';

    let settings;
    try {
      settings = await api(roomUrl('settings', roomName));
      if (!settings) throw new Error('no answer');
    } catch (err) {
      if (seq === settingsSeq) status.textContent = `${roomName} isn't answering. Close this and try again.`;
      return;
    }
    if (seq !== settingsSeq) return;
    status.textContent = '';

    const change = async (kind, body, undo) => {
      const result = await send(roomUrl(kind, roomName), body);
      if (seq !== settingsSeq) return;
      status.textContent = result.error ? `${roomName} didn't take that.` : '';
      if (result.error) undo();
    };
    [[bass, 'bass'], [treble, 'treble']].forEach(([{ slider, valueEl }, kind]) => {
      let known = settings[kind];
      const show = (v) => { slider.value = String(v); valueEl.textContent = String(v); };
      show(known);
      slider.disabled = false;
      slider.oninput = () => { valueEl.textContent = slider.value; };
      slider.onchange = () => {
        const before = known;
        known = Number(slider.value);
        change(kind, { value: known }, () => { known = before; show(before); });
      };
    });

    let loudnessOn = !!settings.loudness;
    const renderLoudness = () => {
      loudness.classList.toggle('is-active', loudnessOn);
      loudness.textContent = loudnessOn ? 'On' : 'Off';
    };
    renderLoudness();
    loudness.disabled = false;
    loudness.onclick = () => {
      loudnessOn = !loudnessOn;
      renderLoudness();
      change('loudness', { enabled: loudnessOn }, () => { loudnessOn = !loudnessOn; renderLoudness(); });
    };
  }

  // Single-flight: while a now-playing fetch is out, further calls don't
  // start another -- they mark "go once more" and share the promise,
  // which settles after that one extra (fresh) fetch. A play used to fire
  // 6-9 overlapping fetches here (socket signals, poll broadcasts, the tap
  // handler) that queued behind each other on the speaker; on the wall
  // panel each took 2-3 s.
  let nowPlayingInFlight = null;
  let nowPlayingAgain = false;
  // A speaker that doesn't answer isn't one that plays nothing: the card
  // stays as it is and the question is asked again a few times.
  let nowPlayingMisses = 0;
  function nowPlayingMissed() {
    nowPlayingMisses += 1;
    if (nowPlayingMisses <= 4) scheduleNowPlayingRefresh(1500);
    else if (!lastNowPlayingTrack) titleEl.textContent = 'Not answering';
  }
  function refreshNowPlaying() {
    if (!focusedRoom) return Promise.resolve();
    if (nowPlayingInFlight) {
      nowPlayingAgain = true;
      return nowPlayingInFlight;
    }
    nowPlayingInFlight = (async () => {
      try {
        do {
          nowPlayingAgain = false;
          const room = focusedRoom;
          let track = null;
          try { track = await api(`/api/sonos/nowplaying/${encodeURIComponent(room)}`); } catch (err) { /* missed */ }
          // Focus moved while this was out: drop it, the room switch
          // already asked for another round.
          if (room !== focusedRoom) continue;
          if (track) renderNowPlaying(track);
          else if (!nowPlayingAgain) nowPlayingMissed();
        } while (nowPlayingAgain && focusedRoom);
      } finally {
        nowPlayingInFlight = null;
      }
    })();
    return nowPlayingInFlight;
  }

  // For "something changed, go look" signals that arrive in bursts --
  // collapses them into one fetch.
  let nowPlayingDebounceTimer = null;
  function scheduleNowPlayingRefresh(delayMs = 250) {
    clearTimeout(nowPlayingDebounceTimer);
    nowPlayingDebounceTimer = setTimeout(refreshNowPlaying, delayMs);
  }
  // A hidden page skips the 10 s safety-net lookup (below); shown again, it
  // looks at once.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleNowPlayingRefresh(0);
  });

  // Optimistic play/pause: the button flips on tap. Pandora and other
  // streams sit in TRANSITIONING (reported as not playing) for several
  // seconds after a play, so without this hold the button would flip back
  // to Play until the speaker caught up -- the 3-5 s "dead button" this
  // replaced. Cleared as soon as the speaker agrees, or after the hold
  // runs out (then whatever the speaker says wins).
  const PLAY_STATE_HOLD_MS = 10000;
  let pendingPlayState = null; // { room, playing, until }

  let playPauseInFlight = false; // one play/pause POST at a time (see the tap handler)

  function pendingPlayStateFor(room) {
    if (!pendingPlayState) return null;
    if (Date.now() > pendingPlayState.until) {
      pendingPlayState = null;
      return null;
    }
    // Kept (not cleared) for another room: switching away and back during
    // the hold must not drop it while the stream is still transitioning.
    return pendingPlayState.room === room ? pendingPlayState : null;
  }

  // Last now-playing seen per room, so switching rooms can paint at once
  // from what we had instead of showing the previous room's track (and
  // play state -- tapping play/pause then would send the wrong action)
  // until the speaker answers.
  const nowPlayingByRoom = new Map();

  let drawnPlaying = null;
  function setPlayButton(playing) {
    currentlyPlaying = playing;
    if (drawnPlaying === playing) return; // the same icon: not drawn again
    drawnPlaying = playing;
    // Drawn icons, not the ⏸/▶ text symbols: older Android fonts
    // (Chrome 95 on Android 5) have no glyph for them and show nothing.
    playPauseBtn.innerHTML = '<svg class="ticon" viewBox="0 0 24 24" aria-hidden="true"><path d="' +
      (playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z') + '"/></svg>';
  }

  // Newest now-playing shown so far (server's asOf = when its lookup
  // started). A push and a fetch can cross on the wire; the older one
  // must not paint over the newer.
  let lastRenderedAsOf = 0;
  let lastRenderedRoom = null;
  let lastNowPlayingRenderAt = 0;

  function updateGroupLabel() {
    if (!focusedRoom) return;
    const members = getMembersOf(focusedRoom);
    groupLabelEl.textContent = titleCase(focusedRoom) + (members.length > 0 ? ` +${members.length}` : '');
  }

  function renderNowPlaying(track) {
    if (focusedRoom !== lastRenderedRoom) {
      lastRenderedRoom = focusedRoom;
      lastRenderedAsOf = 0;
    }
    if (track && track.asOf) {
      // A result more than 30 s "older" can only mean the server's clock
      // stepped back (NTP fix, restart) -- accept it rather than freeze.
      if (track.asOf < lastRenderedAsOf && lastRenderedAsOf - track.asOf < 30000) return;
      lastRenderedAsOf = track.asOf;
    }
    lastNowPlayingRenderAt = Date.now();
    lastNowPlayingTrack = track;
    if (track) {
      nowPlayingByRoom.set(focusedRoom, track);
      nowPlayingMisses = 0;
    }
    updateGroupLabel();
    // "Up Next" only exists for queue-backed playback (playlists,
    // local albums, anything driving the queue) -- hidden otherwise.
    if (upNextEl) {
      if (track && track.nextTrack && track.nextTrack.title) {
        const n = track.nextTrack;
        upNextEl.textContent = `Up Next: ${n.artist ? `${n.artist} - ` : ''}${n.title}`;
        upNextEl.style.display = '';
      } else {
        upNextEl.style.display = 'none';
      }
    }
    if (track && track.title) {
      // Normal song/track playing -- small source line above, big title below.
      if (track.sourceLine) {
        sourceLineEl.textContent = track.sourceLine;
        sourceLineEl.style.display = '';
      } else {
        sourceLineEl.style.display = 'none';
      }
      titleEl.textContent = track.title;
    } else if (track && track.sourceLine) {
      // No song title (e.g. Line-In) -- show the source descriptor as
      // the main title instead of a generic "Nothing playing", and skip
      // the small source line since it would just repeat the same text.
      sourceLineEl.style.display = 'none';
      titleEl.textContent = track.sourceLine;
    } else {
      sourceLineEl.style.display = 'none';
      titleEl.textContent = 'Nothing playing';
    }
    renderArtist(track);
    const reportedPlaying = !!(track && track.playing);
    const pending = pendingPlayStateFor(focusedRoom);
    if (pending && pending.playing === reportedPlaying) pendingPlayState = null;
    setPlayButton(pending ? pending.playing : reportedPlaying);

    if (track && track.albumArtUrl) {
      // A 640 px copy, the same one Full Screen and the screensaver use: one
      // download and one decoded picture, not the full-size file twice.
      artEl.style.backgroundImage = `url("${Art.small(track.albumArtUrl, 640)}")`;
      artEl.style.backgroundSize = 'cover';
      artEl.style.backgroundRepeat = '';
      artEl.style.backgroundPosition = '';
      // --icon (no real cover) keeps the full-screen blurred copy away.
      artEl.classList.remove('nowplaying__art--icon');
      updateArtGlow(track.albumArtUrl);
    } else if (track && track.playing && track.sourceService) {
      artEl.classList.add('nowplaying__art--icon');
      updateArtGlow(null);
      // No song cover and no station artwork: show the service's own icon
      // (centered, not cropped) rather than an empty square.
      artEl.style.backgroundImage = `url("icons/${iconFilenameForService(track.sourceService)}.png"), url("icons/default.png")`;
      artEl.style.backgroundSize = '55%';
      artEl.style.backgroundRepeat = 'no-repeat';
      artEl.style.backgroundPosition = 'center';
    } else {
      artEl.style.backgroundImage = '';
      artEl.classList.add('nowplaying__art--icon');
      updateArtGlow(null);
    }

    progress.update(track ? track.position : 0, track ? track.duration : 0, currentlyPlaying);

    updateShuffleCrossfadeUI(track);
    updateSleepTimerBadge(track ? track.sleepTimerRemainingSeconds : 0);
  }

  // Fullscreen art glow: the glow itself is a blurred copy of the cover
  // (pure CSS); this samples one colour from the cover for the tinted
  // full-screen background, exposed as --art-bg on .app.
  // Results are cached per URL so a re-render of the same track (state
  // polls arrive constantly) costs nothing; only a new URL decodes an image.
  // Capped (oldest out first): radio with per-track art would otherwise grow
  // it for as long as the panel stays open.
  const ART_GLOW_CACHE_MAX = 200;
  const artGlowCache = new Map();
  let artGlowUrl = null;

  function updateArtGlow(url) {
    if (url === artGlowUrl) return;
    artGlowUrl = url;
    if (!url) { applyArtGlow(null); return; }
    if (artGlowCache.has(url)) { applyArtGlow(artGlowCache.get(url)); return; }
    let src = url;
    let crossOrigin = false;
    try {
      const u = new URL(url, location.href);
      // Local Library art is an absolute link built from the server's
      // PUBLIC_BASE_URL (for the speakers' sake), which needn't match the
      // address this page was opened by -- read it from our own origin.
      if (u.pathname.startsWith('/art/') || u.pathname.startsWith('/api/art')) src = u.pathname + u.search;
      else crossOrigin = u.origin !== location.origin;
    } catch (_) { /* odd URL: try it as-is */ }
    const img = new Image();
    // Only ask for CORS on foreign hosts: many internet art hosts send no
    // CORS headers, in which case the load fails and we simply get no glow.
    if (crossOrigin) img.crossOrigin = 'anonymous';
    // Its colour is read from a 20 x 20 sample: a small copy does as well.
    src = Art.small(src, 160);
    img.onload = () => {
      // decode() first so a big folder.jpg decodes off the main thread
      // instead of inside drawImage.
      Promise.resolve(img.decode ? img.decode().catch(() => {}) : null).then(() => {
        const color = sampleArtColor(img);
        artGlowCache.set(url, color);
        if (artGlowCache.size > ART_GLOW_CACHE_MAX) artGlowCache.delete(artGlowCache.keys().next().value);
        // The track may have changed while this image was loading.
        if (artGlowUrl === url) applyArtGlow(color);
      });
    };
    // Not cached: a blip (server restarting) shouldn't cost the glow for
    // good -- the next time this cover comes round it's tried again.
    img.onerror = () => {
      if (artGlowUrl === url) applyArtGlow(null);
    };
    img.src = src;
  }

  // On .app rather than the art: the full-screen background uses it too.
  const appRootEl = document.querySelector('.app');
  function applyArtGlow(color) {
    if (color) appRootEl.style.setProperty('--art-bg', color);
    else appRootEl.style.removeProperty('--art-bg');
  }

  // Downsample to 20x20 and average the reasonably saturated, not-too-dark /
  // not-too-light pixels (the "colour" of the cover rather than its black or
  // white background); fall back to the plain average for greyscale covers.
  // Saturation is lifted so even a muted cover tints the background, and the
  // lightness fixed dark enough for white text on top. Returns an hsl()
  // string, or null if the canvas is tainted.
  function sampleArtColor(img) {
    const SIZE = 20;
    let data;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, SIZE, SIZE);
      data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    } catch (_) {
      return null; // cross-origin art without CORS taints the canvas
    }
    let vr = 0, vg = 0, vb = 0, vn = 0, ar = 0, ag = 0, ab = 0, an = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      ar += r; ag += g; ab += b; an++;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max > 40 && max < 245 && (max - min) / max > 0.3) {
        vr += r; vg += g; vb += b; vn++;
      }
    }
    if (!an) return null;
    // Require a handful of vivid pixels so a few stray ones don't decide it.
    const useVivid = vn >= an * 0.08;
    const n = useVivid ? vn : an;
    const [h, s] = rgbToHsl(
      (useVivid ? vr : ar) / n, (useVivid ? vg : ag) / n, (useVivid ? vb : ab) / n);
    const sat = s < 0.08 ? s : Math.min(0.6, s * 1.4 + 0.15);
    return `hsl(${Math.round(h * 360)}, ${Math.round(sat * 100)}%, 22%)`;
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  // Shuffle, repeat and crossfade change on the tap and stay so until the
  // speaker reports the same, says no, or a few seconds pass. Taps are sent
  // in order, so two quick ones on Repeat do reach "repeat one".
  const heldModes = {}; // field -> { room, value, until }
  let modeChain = Promise.resolve();
  function shownMode(field) {
    const held = heldModes[field];
    const reported = lastNowPlayingTrack ? lastNowPlayingTrack[field] : undefined;
    if (!held || held.room !== focusedRoom) return reported;
    if (held.until < Date.now() || held.value === reported) {
      delete heldModes[field];
      return reported;
    }
    return held.value;
  }
  function setMode(field, value, kind, body) {
    const room = focusedRoom;
    const held = { room, value, until: Date.now() + 6000 };
    heldModes[field] = held;
    updateShuffleCrossfadeUI(lastNowPlayingTrack);
    modeChain = modeChain.then(async () => {
      const result = await send(roomUrl(kind, room), body);
      if (result.error) {
        if (heldModes[field] === held) delete heldModes[field];
        if (room === focusedRoom) showNotice(`Couldn't change ${kind} right now`);
        updateShuffleCrossfadeUI(lastNowPlayingTrack);
      }
      if (heldModes[field] === held || result.error) refreshNowPlaying();
      return result;
    });
    return modeChain;
  }

  function updateShuffleCrossfadeUI(track) {
    const shuffleOn = !!shownMode('shuffleOn');
    const shuffleAvailable = !track || track.shuffleAvailable !== false;
    shuffleBtn.classList.toggle('is-active', shuffleOn);
    shuffleBtn.setAttribute('aria-pressed', String(shuffleOn));
    shuffleBtn.disabled = !shuffleAvailable;
    shuffleBtn.classList.toggle('is-disabled', !shuffleAvailable);
    shuffleBtn.title = shuffleAvailable ? 'Shuffle' : 'Shuffle unavailable on streams';

    // Repeat rides the same play-mode string, so it's available exactly
    // where shuffle is (queue-backed playback, playlists included).
    if (repeatBtn) {
      const mode = shownMode('repeatMode') || 'off';
      repeatBtn.classList.toggle('is-active', mode !== 'off');
      repeatBtn.setAttribute('aria-pressed', String(mode !== 'off'));
      repeatBtn.disabled = !shuffleAvailable;
      repeatBtn.classList.toggle('is-disabled', !shuffleAvailable);
      repeatBtn.title = shuffleAvailable
        ? (mode === 'one' ? 'Repeat: this track' : mode === 'all' ? 'Repeat: whole queue' : 'Repeat: off')
        : 'Repeat unavailable on streams';
      if (repeatDot) repeatDot.style.display = mode === 'all' ? '' : 'none';
      if (repeatOneEl) repeatOneEl.style.display = mode === 'one' ? '' : 'none';
    }

    const crossfadeOn = !!shownMode('crossfadeOn');
    crossfadeBtn.classList.toggle('is-active', crossfadeOn);
    crossfadeBtn.setAttribute('aria-pressed', String(crossfadeOn));
    crossfadeBtn.title = crossfadeOn ? 'Crossfade: on' : 'Crossfade: off';
  }

  function formatSleepTimerBadge(seconds) {
    if (seconds <= 0) return '';
    const mins = Math.ceil(seconds / 60);
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m === 0 ? `${h}h` : `${h}h${m}m`;
  }

  function updateSleepTimerBadge(seconds) {
    const label = formatSleepTimerBadge(seconds || 0);
    if (label) {
      sleepTimerBadge.textContent = label;
      sleepTimerBadge.style.display = '';
      sleepTimerBtn.classList.add('is-active');
    } else {
      sleepTimerBadge.style.display = 'none';
      sleepTimerBtn.classList.remove('is-active');
    }
  }

  // The rail shows the group's level and mute for a room that leads one, the
  // room's own otherwise. Not while someone is changing it here, nor right
  // after: updates sent just before would make it jump back.
  let railHeldUntil = 0;
  let railSyncTimer = null;
  function holdRail() {
    railHeldUntil = Date.now() + VOLUME_HOLD_MS;
    clearTimeout(railSyncTimer);
    railSyncTimer = setTimeout(syncVolumeRailToFocusedRoom, VOLUME_HOLD_MS + 50);
  }
  const railBusy = () => Date.now() < railHeldUntil || window.VolumeRail.isDragging();

  let railRoom = null; // whose level the rail shows
  let railGroup = '';
  async function syncVolumeRailToFocusedRoom() {
    if (!focusedRoom || !window.VolumeRail) return;
    if (railRoom !== focusedRoom) railHeldUntil = 0; // held for the room before
    if (railBusy()) return;
    const room = focusedRoom;
    const live = rooms.find((x) => x.name === room);
    const members = getMembersOf(room);
    // Another room or group: never leave the old level up while the new one is
    // being asked for, or a touch sends that. A group's is about the average.
    const group = members.map((x) => x.name).sort().join('|');
    if (railRoom !== room || railGroup !== group) {
      railRoom = room;
      railGroup = group;
      const levels = live ? [live, ...members].map((x) => Number(x.volume)).filter(Number.isFinite) : [];
      if (levels.length > 0) window.VolumeRail.setValue(levels.reduce((a, b) => a + b, 0) / levels.length);
      else window.VolumeRail.clear();
    }
    if (live) window.VolumeRail.setMuted([live, ...members].every((x) => x.muted));
    if (members.length === 0) {
      if (live) window.VolumeRail.setValue(live.volume);
      return;
    }
    try {
      const data = await api(roomUrl('group-volume', room));
      if (room === focusedRoom && !railBusy()) window.VolumeRail.setValue(data.volume);
    } catch (err) { /* keeps what it shows; the next change asks again */ }
  }

  playPauseBtn.addEventListener('click', async () => {
    if (!focusedRoom) return;
    // Mirrors the prev/next handlers below: surface a failed
    // pause/play instead of silently swallowing it. Found the hard way
    // during Local Music Library testing -- a pause that the speaker
    // rejects (e.g. UPnP 701 because the focused room isn't actually
    // playing) previously showed NOTHING, making the button feel dead.
    //
    // Optimistic: the button (and the progress ticker) flips on tap and
    // is held there until the speaker agrees (see pendingPlayState). The
    // server pushes the new now-playing once the speaker's events settle;
    // the delayed refresh below is only a fallback for when they don't.
    //
    // One POST at a time: a quick double tap would otherwise send play
    // and pause together, and the speaker may run them in either order.
    if (playPauseInFlight) return;
    playPauseInFlight = true;
    const room = focusedRoom;
    const wasPlaying = currentlyPlaying;
    const action = wasPlaying ? 'pause' : 'play';
    const pending = { room, playing: !wasPlaying, until: Date.now() + PLAY_STATE_HOLD_MS };
    pendingPlayState = pending;
    setPlayButton(!wasPlaying);
    progress.setPlaying(!wasPlaying);
    // When the hold runs out without the speaker agreeing, go and ask
    // rather than leave the guess on screen until something else renders.
    setTimeout(() => {
      if (pendingPlayState === pending) scheduleNowPlayingRefresh(0);
    }, PLAY_STATE_HOLD_MS + 100);
    const result = await send(roomUrl(action, room));
    playPauseInFlight = false;
    if (result && result.error) {
      if (pendingPlayState === pending) pendingPlayState = null;
      if (room === focusedRoom) {
        setPlayButton(wasPlaying);
        progress.setPlaying(wasPlaying);
        showNotice(wasPlaying ? "Can't pause right now" : "Can't play right now");
      }
      scheduleNowPlayingRefresh(2000);
    } else {
      scheduleNowPlayingRefresh(1500);
    }
  });

  // Skips can't be fully predicted (a stream picks its own next song),
  // but queue playback already knows the next title -- show it on tap.
  async function skip(direction) {
    if (!focusedRoom) return;
    const room = focusedRoom;
    const shownBefore = lastNowPlayingTrack;
    const next = direction === 'next' && shownBefore && shownBefore.nextTrack;
    if (next && next.title) {
      titleEl.textContent = next.title;
      artistEl.textContent = next.artist || ' ';
      if (upNextEl) upNextEl.style.display = 'none'; // it would name the song now in the title
      progress.update(0, 0, currentlyPlaying);
    }
    const result = await send(roomUrl(direction, room));
    if (result && result.error) {
      if (room === focusedRoom) {
        // Put back what was showing before the guess, then the message.
        if (next && next.title && shownBefore === lastNowPlayingTrack) renderNowPlaying(shownBefore);
        showNotice(direction === 'next' ? "Can't skip right now" : "Can't skip back right now");
      }
      scheduleNowPlayingRefresh(2000);
    } else {
      scheduleNowPlayingRefresh(1500);
    }
  }
  prevBtn.addEventListener('click', () => skip('previous'));
  nextBtn.addEventListener('click', () => skip('next'));

  shuffleBtn.addEventListener('click', async () => {
    if (!focusedRoom || shuffleBtn.disabled) return;
    const nowOn = !shuffleBtn.classList.contains('is-active');
    await setMode('shuffleOn', nowOn, 'shuffle', { enabled: nowOn });
    // S2 firmware physically reorders Q:0 when shuffle toggles (and
    // restores the original order on disable) -- refresh the queue tab
    // so the new order shows without tabbing away and back. The
    // QueueChanged event also fires when the speaker finishes the
    // reorder; the panel's debounce collapses the two into one fetch.
    if (window.QueuePanel && window.QueuePanel.refreshIfOpen) {
      window.QueuePanel.refreshIfOpen();
    }
  });

  crossfadeBtn.addEventListener('click', () => {
    if (!focusedRoom) return;
    const nowOn = !crossfadeBtn.classList.contains('is-active');
    setMode('crossfadeOn', nowOn, 'crossfade', { enabled: nowOn });
  });

  // Sleep timer picker -- covers everything from 15 minutes up to 12
  // hours. Values are in minutes; the server converts to the H:MM:SS
  // string ConfigureSleepTimer expects.
  const SLEEP_TIMER_OPTIONS_MINUTES = [15, 30, 45, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 360, 420, 480, 540, 600, 660, 720];
  async function setSleepTimer(minutes) {
    sleepTimerOverlay.style.display = 'none';
    if (!focusedRoom) return;
    const result = await send(roomUrl('sleeptimer'), { minutes });
    if (result.error) showNotice("Couldn't set the sleep timer");
    refreshNowPlaying();
  }
  function buildSleepTimerMenu() {
    sleepTimerMenu.innerHTML = '';
    const offItem = document.createElement('li');
    const offBtn = document.createElement('button');
    offBtn.textContent = 'Off';
    offBtn.addEventListener('click', () => setSleepTimer(0));
    offItem.appendChild(offBtn);
    sleepTimerMenu.appendChild(offItem);

    SLEEP_TIMER_OPTIONS_MINUTES.forEach((mins) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.textContent = mins < 60 ? `${mins}m` : (mins % 60 === 0 ? `${mins / 60}h` : `${(mins / 60).toFixed(1)}h`);
      btn.addEventListener('click', () => setSleepTimer(mins));
      li.appendChild(btn);
      sleepTimerMenu.appendChild(li);
    });
  }
  buildSleepTimerMenu();

  sleepTimerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    sleepTimerOverlay.style.display = sleepTimerOverlay.style.display === 'none' ? 'flex' : 'none';
  });
  // Overlay closes on backdrop tap or Escape (selecting a duration
  // already closes it in the option handlers above).
  sleepTimerOverlay.addEventListener('click', (e) => {
    if (e.target === sleepTimerOverlay) sleepTimerOverlay.style.display = 'none';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sleepTimerOverlay.style.display !== 'none') {
      sleepTimerOverlay.style.display = 'none';
    }
  });

  // ---------------- Source browsing (two levels: groups, then items) ----------------

  // Counts up with every screen opened in this panel. An answer that arrives
  // after the person has gone somewhere else is for an older number, and is
  // dropped instead of painting over what they're looking at.
  let viewSeq = 0;
  let reloadQuietly = null; // refreshes what's on screen in place, where that makes sense

  function startView(title, loadingText = 'Loading\u2026') {
    viewSeq += 1;
    reloadQuietly = null;
    sourcePanelTitle.textContent = title;
    showLoading(loadingText);
    return viewSeq;
  }

  function showLoading(text) {
    sourcePanelItems.innerHTML = '';
    const li = document.createElement('li');
    li.className = 'sourcepanel__loading';
    li.textContent = text;
    sourcePanelItems.appendChild(li);
    return li;
  }

  function showLoadError(again) {
    const li = showLoading("Couldn't load this. Tap here to try again.");
    li.classList.add('sourcepanel__loading--retry');
    li.addEventListener('click', again);
    reloadQuietly = again;
  }

  async function loadView(title, path, show, live) {
    const seq = startView(title);
    let data;
    try {
      data = await api(path);
    } catch (err) {
      if (seq === viewSeq) showLoadError(() => loadView(title, path, show, live));
      return;
    }
    if (seq !== viewSeq) return;
    show(data);
    if (live) {
      reloadQuietly = async () => {
        // Nor under the passcode pad: what it's asked for is in these rows.
        const busy = () => window.PasscodeLock.isOpen();
        if (busy()) return;
        const fresh = await api(path).catch(() => null);
        // Not under someone typing a name.
        if (!fresh || busy() || seq !== viewSeq || sourcePanelItems.querySelector('input, .is-starting')) return;
        const top = sourcePanelItems.scrollTop;
        show(fresh);
        sourcePanelItems.scrollTop = top;
      };
    }
  }

  let previewMessageTimer = null;

  let backStack = []; // functions to call to go back one level, most recent last

  function updateBackButtonVisibility() {
    sourceBackBtn.style.visibility = backStack.length === 0 ? 'hidden' : 'visible';
  }

  async function openSourceGroups() {
    hideLibrarySearch();
    if (!focusedRoom) return;
    backStack = [];
    updateBackButtonVisibility();
    await loadView('Select a Music Source', roomUrl('source-groups'), (data) => {
      renderTopLevel(data.groups || []);
      prefetchArtwork(data.groups || []); // fire-and-forget, doesn't block the UI
    }, true);
  }

  // Prefetches Favorites/Playlists artwork into the browser's own cache
  // so tapping into them shows pictures immediately.
  //
  // Speaker art now comes through the server's /api/art proxy, which
  // warms its own cache at startup -- so this mostly moves already-cached
  // bytes from our server into the browser. What it must NOT do any more
  // is what it used to: fire every image at once on every visit to the
  // Sources home. That flooded one speaker (it answers art requests one
  // at a time: ~29 requests stair-stepped to 5.5s) and filled the
  // browser's 6-connections-per-host pool, delaying the now-playing
  // cover and the API calls that now share our host. So:
  //   - it waits until the page is idle (after the first now-playing
  //     render, which init() does before opening Sources);
  //   - runs at most once per PREFETCH_INTERVAL_MS, not on every Back;
  //   - fetches playlist track lists one at a time, not all in parallel;
  //   - loads images 2 at a time, skipping any URL already requested.
  const PREFETCH_INTERVAL_MS = 30 * 60 * 1000;
  const PREFETCH_IMAGE_CONCURRENCY = 2;
  const prefetchedArt = new Set();
  let lastPrefetchAt = 0;

  function whenIdle() {
    return new Promise((resolve) => {
      // Fixed head start first: the now-playing cover and the visible
      // Sources tiles get the connections before any prefetch does.
      setTimeout(() => {
        if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 5000 });
        else resolve();
      }, 2000);
    });
  }

  function loadImagesQueued(urls) {
    const queue = urls.filter((u) => u && !prefetchedArt.has(u));
    queue.forEach((u) => prefetchedArt.add(u));
    let next = 0;
    function worker() {
      if (next >= queue.length) return Promise.resolve();
      const url = queue[next++];
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = img.onerror = resolve;
        img.src = url;
      }).then(worker);
    }
    return Promise.all(Array.from({ length: PREFETCH_IMAGE_CONCURRENCY }, worker));
  }

  async function prefetchArtwork(groups) {
    if (Date.now() - lastPrefetchAt < PREFETCH_INTERVAL_MS) return;
    lastPrefetchAt = Date.now();
    await whenIdle();
    const urls = [];
    for (const group of groups) {
      if (group.isLineInRoot) continue; // no artwork to prefetch
      // Music Library is browsed on demand and can be enormous -- never
      // prefetch it, that would mean walking a huge tree at startup.
      if (group.isMusicLibraryRoot || group.isLocalLibraryRoot || group.isPlexPlaylistsRoot) continue;
      try {
        let items = [];
        if (group.isPlaylistRoot) {
          // Just the playlists' own covers -- walking every playlist's
          // songs (Plex's "All Music" is 350,000) is far too much.
          const data = await api(`/api/playlists?room=${encodeURIComponent(focusedRoom)}`);
          items = [...(data.local || []), ...(data.sonos || [])];
        } else {
          const data = await api(
            `/api/sonos/room/${encodeURIComponent(focusedRoom)}/favorites-by-group?group=${encodeURIComponent(group.title)}`
          );
          items = data.items || [];
        }
        items.forEach((item) => urls.push(Art.small(item.albumArtUrl)));
      } catch (err) {
        // Best-effort per group -- one group failing (timeout, error,
        // etc) shouldn't stop every other group from being prefetched.
        // Confirmed via real testing: this was previously one try/catch
        // around the entire loop, so a single failing group silently
        // aborted everything after it, including Playlists depending on
        // ordering -- exactly matching "only loads when selecting the
        // playlist" (the prefetch never got that far).
      }
    }
    await loadImagesQueued(urls);
  }

  async function openGroup(group) {
    hideLibrarySearch();
    backStack = [() => openSourceGroups()];
    updateBackButtonVisibility();

    if (group.isLineInRoot) {
      await loadView('Line-In', '/api/sonos/linein-rooms', (data) => {
        const items = (data.rooms || []).map((x) => ({
          title: x.title,
          roomName: x.roomName,
          currentName: x.currentName,
          browsable: false,
          isLineInLeaf: true
        }));
        renderLeafItems(items, 'No speakers with a Line-In found.');
      });
      return;
    }

    if (group.isPlexPlaylistsRoot) {
      // Same list as Local Library -> Plex Playlists, one tap from Sources.
      await showLibraryContainer('L:PLEXPLAYLISTS', 'Plex', 'L:PLEXPLAYLISTS');
      return;
    }

    if (group.isLocalLibraryRoot) {
      await loadView('Local Library', '/api/local/library-categories',
        (data) => renderLibraryCategories(data.categories || [], LOCAL_LIBRARY_GROUP));
      return;
    }

    if (group.isMusicLibraryRoot) {
      await loadView('Sonos Music Library', roomUrl('music-library'), (data) => renderLibraryCategories(data.categories || []));
      return;
    }

    if (group.isPlaylistRoot) {
      await loadView('Local Playlists', `/api/playlists?room=${encodeURIComponent(focusedRoom)}`,
        (data) => renderPlaylistsScreen(data || {}), true);
      return;
    }

    await openFavorites(group.id && String(group.id).startsWith('svc:') ? displayService(group.title) : group.title, group.title);
  }

  // The favorites of one service, or of one account at that service.
  function openFavorites(title, group, sn) {
    const account = sn === undefined ? '' : `&sn=${encodeURIComponent(sn)}`;
    return loadView(title, `${roomUrl('favorites-by-group')}?group=${encodeURIComponent(group)}${account}`,
      (data) => renderLeafItems(data.items || [], 'Nothing here.'), true);
  }

  // The Local Playlists screen: the panel's own playlists (with a "New
  // playlist" row and a pencil on each for rename/delete), then any
  // Sonos playlists still on the speakers. Plex playlists have their
  // own "Plex" source. Local Playlists open in the paged library
  // browser, so big ones get Load more, Play/Shuffle and next/previous.
  const PLAYLIST_ROOT_GROUP = { id: 'L:LOCALPLAYLISTS', title: 'Local Playlists', browsable: true, isPlaylistRoot: true };
  const openPlaylistRoot = () => openGroup(PLAYLIST_ROOT_GROUP);

  function playlistSectionHeader(text, icon) {
    const header = document.createElement('li');
    header.className = 'sourcepanel__groupheader';
    header.appendChild(buildImgIconWithFallback(icon));
    const headerLabel = document.createElement('span');
    headerLabel.textContent = text;
    header.appendChild(headerLabel);
    return header;
  }

  function playlistArt(item) {
    const art = document.createElement('div');
    art.className = 'sourcepanel__art';
    if (item.albumArtUrl) {
      Art.lazy(art, item.albumArtUrl);
      art.style.backgroundSize = 'cover';
    } else {
      // Artists, genres and folders have no picture of their own.
      art.classList.add('sourcepanel__art--letter');
      const first = (item.title || '').trim().charAt(0).toUpperCase();
      art.textContent = /[A-Z0-9]/.test(first) ? first : '#';
    }
    return art;
  }

  // Pencil -> inline Save / Cancel / Delete. `base` is the API path for
  // this kind of playlist (/api/playlists or /api/sonos/playlists).
  function buildPlaylistEditButton(li, labelBlock, item, base) {
    const renameBtn = document.createElement('button');
    renameBtn.className = 'sourcepanel__removebtn';
    renameBtn.textContent = '✏️';
    renameBtn.setAttribute('aria-label', `Rename ${item.title}`);
    renameBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.PasscodeLock.require(() => {
        labelBlock.innerHTML = '';
        li.classList.add('sourcepanel__renamerow');
        renameBtn.style.display = 'none';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'sourcepanel__renameinput';
        input.value = item.title;
        input.addEventListener('click', (e2) => e2.stopPropagation());
        const save = document.createElement('button');
        save.className = 'sourcepanel__actionbtn sourcepanel__actionbtn--primary';
        save.textContent = 'Save';
        const go = async (e2) => {
          e2.stopPropagation();
          const next = input.value.trim();
          if (!next || save.disabled) return;
          if (next === item.title) { openPlaylistRoot(); return; }
          save.disabled = true;
          save.textContent = '…';
          const result = await send(`${base}/${encodeURIComponent(item.id)}`, { title: next, currentTitle: item.title }, 'PUT');
          if (result.error) {
            save.disabled = false;
            save.textContent = 'Save';
            showPreviewMessage(`Couldn't rename "${item.title}".`);
            return;
          }
          openPlaylistRoot();
        };
        save.addEventListener('click', go);
        input.addEventListener('keydown', (e2) => { if (e2.key === 'Enter') go(e2); });
        const cancel = document.createElement('button');
        cancel.className = 'sourcepanel__actionbtn';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', async (e2) => {
          e2.stopPropagation();
          await openPlaylistRoot();
        });
        const del = document.createElement('button');
        del.className = 'sourcepanel__actionbtn sourcepanel__actionbtn--danger';
        del.textContent = 'Delete';
        del.addEventListener('click', (e2) => {
          e2.stopPropagation();
          showConfirm(`Are you sure you want to delete "${item.title}"?`, async () => {
            const result = await send(`${base}/${encodeURIComponent(item.id)}`, undefined, 'DELETE');
            if (result.error) showPreviewMessage(`Couldn't delete "${item.title}".`);
            else openPlaylistRoot();
          });
        });
        labelBlock.appendChild(input);
        labelBlock.appendChild(save);
        labelBlock.appendChild(cancel);
        labelBlock.appendChild(del);
        input.focus();
        input.select();
      });
    });
    return renameBtn;
  }

  function buildPlaylistRow(item, opts) {
    const li = document.createElement('li');
    li.className = 'sourcepanel__item sourcepanel__item--grouped';
    markInUse(li, item);
    li.appendChild(playlistArt(item));
    const labelBlock = document.createElement('div');
    labelBlock.className = 'sourcepanel__labelblock';
    const label = document.createElement('span');
    label.className = 'sourcepanel__label';
    label.textContent = item.title;
    labelBlock.appendChild(label);
    if (item.artist) {
      const sub = document.createElement('span');
      sub.className = 'sourcepanel__servicelabel';
      sub.textContent = item.artist;
      labelBlock.appendChild(sub);
    }
    li.appendChild(labelBlock);
    if (opts.queueable) li.appendChild(buildQueueButton(item.title, { containerId: item.id }));
    if (opts.addable) li.appendChild(buildAddToPlaylistButton(item.title, { containerId: item.id }));
    if (opts.editBase) li.appendChild(buildPlaylistEditButton(li, labelBlock, item, opts.editBase));
    const chevron = document.createElement('span');
    chevron.className = 'sourcepanel__chevron';
    chevron.textContent = '›';
    li.appendChild(chevron);
    li.addEventListener('click', opts.onOpen);
    return li;
  }

  function buildNewPlaylistRow() {
    const li = document.createElement('li');
    li.className = 'sourcepanel__item sourcepanel__item--grouped';
    const labelBlock = document.createElement('div');
    labelBlock.className = 'sourcepanel__labelblock';
    const label = document.createElement('span');
    label.className = 'sourcepanel__label';
    label.textContent = '+  New playlist…';
    labelBlock.appendChild(label);
    li.appendChild(labelBlock);
    li.addEventListener('click', () => {
      window.PasscodeLock.require(() => {
        if (li.classList.contains('sourcepanel__renamerow')) return;
        labelBlock.innerHTML = '';
        li.classList.add('sourcepanel__renamerow');
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'sourcepanel__renameinput';
        input.placeholder = 'Playlist name';
        input.addEventListener('click', (e2) => e2.stopPropagation());
        const save = document.createElement('button');
        save.className = 'sourcepanel__actionbtn sourcepanel__actionbtn--primary';
        save.textContent = 'Create';
        const go = async (e2) => {
          if (e2) e2.stopPropagation();
          const name = input.value.trim();
          if (!name || save.disabled) return;
          save.disabled = true;
          save.textContent = '…';
          const result = await send('/api/playlists', { title: name });
          if (result.error) {
            save.disabled = false;
            save.textContent = 'Create';
            showPreviewMessage("Couldn't create that playlist.");
            return;
          }
          openPlaylistRoot();
        };
        save.addEventListener('click', go);
        input.addEventListener('keydown', (e2) => { if (e2.key === 'Enter') go(e2); });
        const cancel = document.createElement('button');
        cancel.className = 'sourcepanel__actionbtn';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', async (e2) => {
          e2.stopPropagation();
          await openPlaylistRoot();
        });
        labelBlock.appendChild(input);
        labelBlock.appendChild(save);
        labelBlock.appendChild(cancel);
        input.focus();
      });
    });
    return li;
  }

  function renderPlaylistsScreen(data) {
    sourcePanelItems.innerHTML = '';
    const local = data.local || [];
    const sonosLists = data.sonos || [];

    const openInLibrary = (item, categoryId) => () => {
      backStack.push(openPlaylistRoot);
      updateBackButtonVisibility();
      showLibraryContainer(item.id, item.title, categoryId);
    };

    sourcePanelItems.appendChild(playlistSectionHeader('Local Playlists', 'source-playlist'));
    if (data.enabled === false) {
      sourcePanelItems.insertAdjacentHTML('beforeend',
        '<li class="sourcepanel__loading">Local Playlists need the Local Library (map "Music Path" in the template).</li>');
    } else {
      sourcePanelItems.appendChild(buildNewPlaylistRow());
      local.forEach((item) => {
        sourcePanelItems.appendChild(buildPlaylistRow(item, {
          queueable: true,
          editBase: '/api/playlists',
          onOpen: openInLibrary(item, 'L:LOCALPLAYLISTS')
        }));
      });
      if (local.length === 0) {
        sourcePanelItems.insertAdjacentHTML('beforeend',
          '<li class="sourcepanel__loading">No playlists yet. Use + on any song, album or playlist to add it to one.</li>');
      }
    }

    // Sonos playlists stored on the speakers -- still listed (and
    // deletable) so nothing disappears unseen, but new playlists are
    // always Local Playlists.
    if (sonosLists.length > 0) {
      sourcePanelItems.appendChild(playlistSectionHeader('Sonos Playlists (on the speakers)', 'source-playlist'));
      sonosLists.forEach((item) => {
        sourcePanelItems.appendChild(buildPlaylistRow(item, {
          editBase: '/api/sonos/playlists',
          onOpen: openInLibrary(item, 'SQ:')
        }));
      });
    }
  }

  function showPreviewMessage(text) {
    const old = document.getElementById('previewMsg');
    if (old) old.remove();
    const li = document.createElement('li');
    li.className = 'sourcepanel__loading sourcepanel__message';
    li.id = 'previewMsg';
    li.textContent = text;
    sourcePanelItems.prepend(li);
    if (previewMessageTimer) clearTimeout(previewMessageTimer);
    previewMessageTimer = setTimeout(() => {
      const el = document.getElementById('previewMsg');
      if (el) el.remove();
    }, 5000);
  }

  // Amber dot (same look as the playing dot on room rows) in front of any
  // source, account or favorite a room is playing right now.
  //
  // Rows are tagged with what they represent (data-inuse-*), and the
  // server pushes the full "in use" list over the WebSocket whenever it
  // changes. handleSourcesInUse() then adds/removes dots on the rows that
  // are ALREADY on screen -- nothing is refetched or re-rendered, so
  // whatever someone is in the middle of (scroll position, an open
  // account, a pending tap) is left alone.
  let sourcesInUse = null; // null until the first push arrives

  function favUriIdentity(uri) {
    const s = String(uri || '');
    let base = s.split('?')[0].replace(/^[a-z0-9-]+:/i, '');
    try { base = decodeURIComponent(base); } catch (err) { /* keep raw */ }
    return {
      base: base.toLowerCase(),
      sid: (s.match(/[?&]sid=(\d+)/) || [])[1] || null,
      sn: (s.match(/[?&]sn=(\d+)/) || [])[1] || null
    };
  }
  function sameFavUri(a, b) {
    const x = favUriIdentity(a);
    const y = favUriIdentity(b);
    if (!x.base || x.base !== y.base) return false;
    if (x.sid && y.sid && x.sid !== y.sid) return false;
    return !x.sn || !y.sn || x.sn === y.sn;
  }

  function inUseRoomsForRow(li) {
    const d = li.dataset;
    let hits;
    if (d.inuseRoot === 'plex') hits = sourcesInUse.filter((u) => /^L:PLEXPLAYLIST/.test(u.playlistId || ''));
    else if (d.inuseRoot) hits = sourcesInUse.filter((u) => /^(SQ:|L:LOCALPLAYLIST)/.test(u.playlistId || ''));
    else if (d.inusePlaylist) hits = sourcesInUse.filter((u) => u.playlistId === d.inusePlaylist);
    else if (d.inuseUri) hits = sourcesInUse.filter((u) => u.uri && sameFavUri(u.uri, d.inuseUri));
    else if (d.inuseGroup && d.inuseSn !== undefined) hits = sourcesInUse.filter((u) => u.group === d.inuseGroup && String(u.sn) === d.inuseSn);
    else if (d.inuseGroup) hits = sourcesInUse.filter((u) => u.group === d.inuseGroup);
    else return null;
    const rooms = [...new Set(hits.flatMap((u) => u.rooms || []))];
    return rooms.length ? rooms : null;
  }

  function setRowDot(li, rooms) {
    let dot = li.querySelector(':scope > .sourcepanel__inuse');
    if (!rooms) {
      if (dot) dot.remove();
      return;
    }
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'roomrow__playing-dot sourcepanel__inuse';
      li.insertBefore(dot, li.firstChild);
    }
    dot.title = rooms.length ? `Playing now in ${rooms.join(', ')}` : 'Playing now';
    dot.setAttribute('aria-label', dot.title);
  }

  function markInUse(li, item) {
    if (!item) return;
    if (item.isPlaylistRoot) {
      li.dataset.inuseRoot = 'playlists';
    } else if (item.isPlexPlaylistsRoot) {
      li.dataset.inuseRoot = 'plex';
    } else if (item.id && /^(SQ:\d+|L:(LOCAL|PLEX)PLAYLIST\u001f)/.test(String(item.id)) && item.browsable) {
      li.dataset.inusePlaylist = String(item.id);
    } else if (item.isAccountEntry) {
      li.dataset.inuseGroup = item.serviceLabel || '';
      li.dataset.inuseSn = String(item.sn);
    } else if (item.id && String(item.id).startsWith('svc:')) {
      li.dataset.inuseGroup = item.title;
    } else if (item.uri && !item.browsable) {
      li.dataset.inuseUri = item.uri;
    } else {
      return;
    }
    // Live list wins once we have it; until then use what the server
    // computed when it sent this screen.
    if (sourcesInUse !== null) setRowDot(li, inUseRoomsForRow(li));
    else if (item.inUse) setRowDot(li, item.inUseRooms || []);
  }

  function renderTopLevel(groups) {
    sourcePanelItems.innerHTML = '';
    if (groups.length === 0) {
      sourcePanelItems.innerHTML = '<li class="sourcepanel__loading">No favorites found yet -- star some in the Sonos app.</li>';
      return;
    }
    groups.forEach((group) => {
      const li = document.createElement('li');
      li.className = 'sourcepanel__item';
      markInUse(li, group);

      const icon = buildSourceIcon(group);
      li.appendChild(icon);

      const labelBlock = document.createElement('div');
      labelBlock.className = 'sourcepanel__labelblock';
      const label = document.createElement('span');
      label.className = 'sourcepanel__label';
      label.textContent = group.id && String(group.id).startsWith('svc:') ? displayService(group.title) : group.title;
      labelBlock.appendChild(label);
      li.appendChild(labelBlock);

      const chevron = document.createElement('span');
      chevron.className = 'sourcepanel__chevron';
      chevron.textContent = '\u203A';
      li.appendChild(chevron);

      li.addEventListener('click', () => openGroup(group));
      sourcePanelItems.appendChild(li);
    });
  }

  // ---------------- Add to playlist ----------------
  // Shared picker: lists the panel's own Local Playlists plus a "New
  // playlist" option. Used from music library rows (a single track or
  // a whole album) -- the caller just hands over a payload describing
  // what to add.
  let playlistPickerEl = null;
  function buildPlaylistPicker() {
    const overlay = document.createElement('div');
    overlay.className = 'roomsettings-overlay';
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.style.display = 'none';
    });
    const sheet = document.createElement('div');
    sheet.className = 'roomsettings-sheet';
    const header = document.createElement('div');
    header.className = 'roomsettings-sheet__header';
    const title = document.createElement('h3');
    title.className = 'roomsettings-sheet__title';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'roomsettings-sheet__close';
    closeBtn.textContent = '\u2715';
    closeBtn.addEventListener('click', () => { overlay.style.display = 'none'; });
    header.appendChild(title);
    header.appendChild(closeBtn);
    sheet.appendChild(header);
    const list = document.createElement('div');
    list.className = 'savegroup-checklist';
    sheet.appendChild(list);
    const status = document.createElement('p');
    status.className = 'playlistpicker__status';
    sheet.appendChild(status);
    overlay.appendChild(sheet);
    document.body.appendChild(overlay);
    return { overlay, title, list, status };
  }

  let pickerSeq = 0;
  async function openPlaylistPicker(label, payload) {
    pickerSeq += 1;
    const seq = pickerSeq;
    if (!playlistPickerEl) playlistPickerEl = buildPlaylistPicker();
    const { overlay, title, list, status } = playlistPickerEl;
    title.textContent = `Add "${label}" to\u2026`;
    status.textContent = '';
    overlay.style.display = 'flex';
    list.innerHTML = '<div class="savegroup-checking">Loading playlists\u2026</div>';

    let data;
    try {
      data = await api('/api/playlists');
    } catch (err) {
      if (seq === pickerSeq) list.innerHTML = '<div class="savegroup-checking">Couldn\'t load the playlists. Close this and try again.</div>';
      return;
    }
    if (seq !== pickerSeq) return;
    const playlists = data.local || [];
    list.innerHTML = '';
    if (data.enabled === false) {
      list.innerHTML = '<div class="savegroup-checking">Local Playlists need the Local Library.</div>';
      return;
    }

    // One tap, one add: a second tap used to add everything twice.
    let adding = false;
    const closeSoon = (ms) => setTimeout(() => { if (seq === pickerSeq) overlay.style.display = 'none'; }, ms);
    async function addTo(playlistId) {
      if (adding) return;
      adding = true;
      status.textContent = 'Adding\u2026';
      const result = await send(`/api/playlists/${encodeURIComponent(playlistId)}/add`, { ...payload, label, room: focusedRoom });
      if (seq !== pickerSeq) return;
      if (result.error) {
        adding = false;
        status.textContent = `Couldn't add: ${result.error}`;
        return;
      }
      if (result && result.background) {
        // Big lists are added by the panel in the background; progress
        // shows in the log and the playlist fills up as it goes.
        status.textContent = `Adding ${result.total} songs in the background — this can take a few minutes.`;
        closeSoon(2500);
        return;
      }
      // A container add reports per-track results, since some tracks
      // can fail individually (see addContainerToPlaylist server-side).
      if (result && result.skipped > 0) {
        status.textContent = `Added ${result.added}, ${result.skipped} skipped`;
      } else {
        status.textContent = result && result.added > 1 ? `Added ${result.added.toLocaleString()} songs.` : 'Added.';
      }
      closeSoon(900);
    }

    const newRow = document.createElement('div');
    newRow.className = 'savegroup-checkrow playlistpicker__new';
    newRow.textContent = '+  New playlist\u2026';
    newRow.addEventListener('click', () => {
      list.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.className = 'roomsettings-sheet__row';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'savegroup-nameinput';
      // Prefilled so this still works with taps alone on a kiosk
      // tablet where the on-screen keyboard may not appear.
      input.value = label;
      const go = document.createElement('button');
      go.className = 'savegroup-savebtn';
      go.textContent = 'Create and add';
      const create = async () => {
        const name = input.value.trim();
        if (!name || go.disabled) return;
        go.disabled = true;
        status.textContent = 'Creating\u2026';
        const created = await send('/api/playlists', { title: name });
        if (seq !== pickerSeq) return;
        if (created.error || !created.playlist) {
          go.disabled = false;
          status.textContent = "Couldn't create that playlist";
          return;
        }
        await addTo(created.playlist.id);
      };
      go.addEventListener('click', create);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
      wrap.appendChild(input);
      wrap.appendChild(go);
      list.appendChild(wrap);
    });
    list.appendChild(newRow);

    playlists.forEach((pl) => {
      const row = document.createElement('div');
      row.className = 'savegroup-checkrow';
      row.textContent = pl.title;
      row.addEventListener('click', () => addTo(pl.id));
      list.appendChild(row);
    });
  }

  // The vertical-ellipsis button on browse rows: opens the Play Now /
  // Play Next / Add to Queue sheet (queuePanel.js) for a track or a
  // whole album/container.
  function buildQueueButton(label, payload) {
    const btn = document.createElement('button');
    btn.className = 'sourcepanel__queuebtn';
    btn.innerHTML = '&#8942;';
    btn.setAttribute('aria-label', `Queue options for ${label}`);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.QueuePanel && focusedRoom) {
        window.QueuePanel.showActions({ label, room: focusedRoom, ...payload });
      }
    });
    return btn;
  }

  function buildAddToPlaylistButton(label, payload) {
    const btn = document.createElement('button');
    btn.className = 'sourcepanel__addbtn';
    btn.textContent = '+';
    btn.setAttribute('aria-label', `Add ${label} to a playlist`);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.PasscodeLock.require(() => openPlaylistPicker(label, payload));
    });
    return btn;
  }

  // ---------------- Music Library browsing ----------------
  // The Music Library is genuinely recursive (Artists -> an artist ->
  // their albums -> tracks), which renderLeafItems can't express -- it
  // only plays leaf items and has no drill-in path for containers. So
  // this is its own small browser built on the same generic
  // ContentDirectory Browse the server already exposes, plus paging,
  // since a real library can run to tens of thousands of entries and
  // one Browse call only returns a slice.
  const MUSIC_LIBRARY_GROUP = { id: 'musiclibrary', title: 'Music Library', browsable: true, isMusicLibraryRoot: true };
  const LOCAL_LIBRARY_GROUP = { id: 'locallibrary', title: 'Local Library', browsable: true, isLocalLibraryRoot: true };

  function renderLibraryCategories(categories, backGroup = MUSIC_LIBRARY_GROUP) {
    hideLibrarySearch();
    sourcePanelItems.innerHTML = '';
    if (categories.length === 0) {
      sourcePanelItems.innerHTML = '<li class="sourcepanel__loading">No music library found. Add a music share in the Sonos app first.</li>';
      return;
    }
    categories.forEach((cat) => {
      const li = document.createElement('li');
      li.className = 'sourcepanel__item';
      const labelBlock = document.createElement('div');
      labelBlock.className = 'sourcepanel__labelblock';
      const label = document.createElement('span');
      label.className = 'sourcepanel__label';
      label.textContent = cat.title;
      labelBlock.appendChild(label);
      li.appendChild(labelBlock);
      const chevron = document.createElement('span');
      chevron.className = 'sourcepanel__chevron';
      chevron.textContent = '\u203A';
      li.appendChild(chevron);
      li.addEventListener('click', () => {
        backStack.push(() => openGroup(backGroup));
        updateBackButtonVisibility();
        showLibraryContainer(cat.id, cat.title, cat.id);
      });
      sourcePanelItems.appendChild(li);
    });
  }

  // Search scope follows whichever category you're inside -- under
  // Artists it searches artists, under Songs it searches songs. Sonos
  // implements this as an ordinary Browse against "<category>:<term>",
  // so it reuses the exact same paging/render path as normal browsing.
  // Folders (S:) is excluded: that ObjectID is a filesystem path
  // namespace, not a searchable index, so appending a term there is
  // meaningless.
  let librarySearchRoot = null;   // category ObjectID, or null when search is off
  let librarySearchTitle = '';
  let librarySearchTimer = null;

  function isSearchableCategory(categoryId) {
    if (typeof categoryId !== 'string' || categoryId === 'L:RECENT') return false;
    if (categoryId.startsWith('A:')) return categoryId !== 'A:PLAYLISTS';
    // Local Music Library categories search the same way (the server
    // treats "L:CATEGORY:term" as a search, mirroring Sonos's own
    // "<category>:<term>" browse convention). Folders is a path
    // namespace, not a searchable index -- same exclusion as S:.
    if (categoryId.startsWith('L:')) return categoryId !== 'L:FOLDERS';
    return false;
  }

  function hideLibrarySearch() {
    librarySearchRoot = null;
    if (librarySearchTimer) clearTimeout(librarySearchTimer);
    sourceSearchWrap.style.display = 'none';
    sourceSearchInput.value = '';
  }

  function showLibrarySearch(categoryId, categoryTitle) {
    librarySearchRoot = categoryId;
    librarySearchTitle = categoryTitle;
    sourceSearchInput.placeholder = `Search ${categoryTitle}`;
    sourceSearchWrap.style.display = '';
  }

  const MIN_SEARCH_LENGTH = 2;
  async function runLibrarySearch(term, force) {
    if (!librarySearchRoot) return;
    clearTimeout(librarySearchTimer);
    const trimmed = term.trim();
    if (trimmed === '') {
      // Empty box means "show the whole category again".
      await showLibraryContainer(librarySearchRoot, librarySearchTitle, librarySearchRoot, true);
      return;
    }
    if (trimmed.length < MIN_SEARCH_LENGTH && !force) return; // half the library starts with "a"
    startView(`${librarySearchTitle}: ${trimmed}`, 'Searching\u2026');
    await loadLibraryPage({
      containerId: `${librarySearchRoot}:${encodeURIComponent(trimmed)}`,
      title: librarySearchTitle, categoryId: librarySearchRoot, term: trimmed,
      items: [], total: 0, nextStart: 0, seq: viewSeq
    });
  }

  sourceSearchInput.addEventListener('input', () => {
    clearTimeout(librarySearchTimer);
    const term = sourceSearchInput.value;
    // Debounced so typing doesn't fire a Browse per keystroke against a
    // large library.
    librarySearchTimer = setTimeout(() => runLibrarySearch(term), 500);
  });
  sourceSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runLibrarySearch(sourceSearchInput.value, true);
  });
  sourceSearchClear.addEventListener('click', () => {
    sourceSearchInput.value = '';
    runLibrarySearch('');
  });

  // Back to a list left for something inside it, search included.
  function reopenList(state) {
    if (!state.term) return showLibraryContainer(state.containerId, state.title, state.categoryId);
    showLibrarySearch(state.categoryId, state.title);
    sourceSearchInput.value = state.term;
    return runLibrarySearch(state.term, true);
  }

  // Back to where someone was in a list, with everything already loaded.
  // Loaded afresh only when the library changed in the meantime.
  let libraryChanges = 0;
  function returnToList(state) {
    if (state.items.length === 0 || state.changes !== libraryChanges) return reopenList(state);
    if (state.term) {
      showLibrarySearch(state.categoryId, state.title);
      sourceSearchInput.value = state.term;
    } else if (isSearchableCategory(state.categoryId) && state.containerId === state.categoryId) {
      showLibrarySearch(state.categoryId, state.title);
    } else {
      hideLibrarySearch();
    }
    state.seq = startView(state.term ? `${state.title}: ${state.term}` : state.title);
    renderLibraryItems(state);
    sourcePanelItems.scrollTop = state.scrollTop || 0;
    return undefined;
  }

  async function showLibraryContainer(containerId, title, categoryId, keepSearchBox) {
    startView(title);
    // The search box stays put at the category level and disappears once
    // you drill deeper (searching "albums by this artist" isn't a thing
    // Sonos exposes) -- keepSearchBox is set when re-showing a category
    // after clearing the box, so it isn't torn down mid-use.
    if (isSearchableCategory(categoryId) && containerId === categoryId) {
      if (!keepSearchBox) showLibrarySearch(categoryId, title);
    } else {
      hideLibrarySearch();
    }
    if (containerId === 'L:ALL') {
      showLoading('Type at least two letters to search artists, albums and songs.');
      return;
    }
    await loadLibraryPage({ containerId, title, categoryId, items: [], total: 0, nextStart: 0, seq: viewSeq });
  }

  async function loadLibraryPage(state) {
    if (state.loading) return;
    state.loading = true;
    if (state.changes === undefined) state.changes = libraryChanges;
    let data;
    try {
      data = await api(`${roomUrl('browse-container')}?id=${encodeURIComponent(state.containerId)}&start=${state.nextStart}`);
    } catch (err) {
      state.loading = false;
      if (state.seq !== viewSeq) return;
      const more = sourcePanelItems.querySelector('.sourcepanel__loadmore');
      if (more) more.textContent = "Couldn't load more. Tap to try again.";
      else showLoadError(() => reopenList(state));
      return;
    }
    state.loading = false;
    if (state.seq !== viewSeq) return;
    const from = state.items.length;
    const page = data.items || [];
    state.items = state.items.concat(page);
    const next = typeof data.next === 'number' ? data.next : state.nextStart + page.length;
    // No progress: that was the end, whatever the total says.
    state.total = typeof data.total === 'number' && next > state.nextStart ? data.total : next;
    state.nextStart = next;
    renderLibraryItems(state, from);
  }

  const LOCAL_SEP = '\u001f';
  function isPlayableContainer(id) {
    const v = String(id || '');
    if (v.startsWith('SQ:') && v !== 'SQ:') return true;
    if (/^A:(ALBUM|ARTIST|GENRE|COMPOSER)\//.test(v)) return true;
    if (v.startsWith('L:')) {
      const token = v.slice(2).split(LOCAL_SEP)[0].split(':')[0];
      return ['ALBUM', 'ARTIST', 'ARTISTTRACKS', 'GENRE', 'GENRETRACKS', 'RECENT', 'PLEXPLAYLIST', 'LOCALPLAYLIST'].includes(token);
    }
    return false;
  }

  // Play / Shuffle header on any playable container (albums, artists,
  // genres, playlists, Recently Added) -- the same actions the \u22ee menu
  // offers, surfaced where every browsing session actually lands.
  function buildContainerActionsRow(state) {
    const li = document.createElement('li');
    li.className = 'sourcepanel__actions';
    const make = (label, primary) => {
      const btn = document.createElement('button');
      btn.className = 'sourcepanel__actionbtn' + (primary ? ' sourcepanel__actionbtn--primary' : '');
      btn.textContent = label;
      li.appendChild(btn);
      return btn;
    };
    const playBtn = make('\u25B6  Play', true);
    const shuffleBtn2 = make('\u{1F500}  Shuffle', false);
    const fire = async (withShuffle) => {
      if (playBtn.disabled) return;
      playBtn.disabled = true; shuffleBtn2.disabled = true;
      const first = state.items.find((it) => !it.browsable && it.uri);
      const list = { playlistId: state.containerId, playlistTitle: state.title };
      if (first && state.items[0] === first) {
        // A list of songs (playlist, album): replace the queue with the
        // whole list -- big ones start at once and fill in behind.
        // Shuffle: the server shuffles the list, starts on its first
        // song and turns shuffle on (v0.24.5).
        await startPlay(li, 'play-playlist-track', { ...list, uri: first.uri, index: positionOf(state, first), shuffle: withShuffle }, state.title, true);
      } else if (withShuffle && /^(L|A):/.test(state.containerId)) {
        // An artist or genre: the server picks its songs at random.
        await startPlay(li, 'play-playlist-track', { ...list, shuffle: true }, state.title, true);
      } else if (await startPlay(li, 'queue/add', { containerId: state.containerId, mode: 'now' }, state.title, true) && withShuffle) {
        await send(roomUrl('shuffle'), { enabled: true });
      }
      playBtn.disabled = false; shuffleBtn2.disabled = false;
      refreshNowPlaying();
    };
    playBtn.addEventListener('click', () => fire(false));
    shuffleBtn2.addEventListener('click', () => fire(true));
    return li;
  }

  // Where a song stands in its list, which isn't always where it stands on
  // screen: the server leaves out playlist songs it can't find.
  const positionOf = (state, item) => (Number.isInteger(item.row) ? item.row : state.items.indexOf(item));

  // `from`: the first item not on screen yet. A next page is added below the
  // ones before it, so it costs the same however long the list has become.
  function renderLibraryItems(state, from = 0) {
    if (from === 0) sourcePanelItems.innerHTML = '';
    const oldMore = sourcePanelItems.querySelector('.sourcepanel__loadmore');
    if (oldMore) oldMore.remove();
    // Category roots (Artists, Albums...) are navigational, not playable
    // -- except Recently Added, which is both a category and a direct
    // track list worth a Play/Shuffle of its own.
    if (from === 0 && isPlayableContainer(state.containerId) && (state.containerId !== state.categoryId || state.containerId === 'L:RECENT')) {
      sourcePanelItems.appendChild(buildContainerActionsRow(state));
    }
    if (state.items.length === 0 && state.nextStart >= state.total) {
      showLoading(state.term ? `Nothing found for "${state.term}".` : 'Nothing here.');
      return;
    }

    state.items.slice(from).forEach((item) => {
      const li = document.createElement('li');
      li.className = 'sourcepanel__item';

      li.appendChild(playlistArt(item));
      if (state.categoryId === 'SQ:' || (item.browsable && state.containerId === 'L:PLEXPLAYLISTS')) markInUse(li, item);

      const labelBlock = document.createElement('div');
      labelBlock.className = 'sourcepanel__labelblock';
      const label = document.createElement('span');
      label.className = 'sourcepanel__label';
      label.textContent = item.title;
      labelBlock.appendChild(label);
      if (item.artist) {
        const sub = document.createElement('span');
        sub.className = 'sourcepanel__servicelabel';
        sub.textContent = item.artist;
        labelBlock.appendChild(sub);
      }
      li.appendChild(labelBlock);

      if (item.browsable) {
        const chevron = document.createElement('span');
        chevron.className = 'sourcepanel__chevron';
        chevron.textContent = '\u203A';
        li.appendChild(chevron);
        li.addEventListener('click', () => {
          state.scrollTop = sourcePanelItems.scrollTop;
          backStack.push(() => returnToList(state));
          updateBackButtonVisibility();
          showLibraryContainer(item.id, item.title, state.categoryId);
        });
        // Albums (and any container of tracks) can be added wholesale.
        // Skipped for the big index categories -- "add all of Artists"
        // isn't a meaningful action.
        // Plex Playlists is the exception the other way: its rows ARE
        // playlists, so queue/add-to-playlist make sense right there.
        if (state.categoryId !== state.containerId || state.categoryId === 'A:ALBUM' || state.categoryId === 'L:PLEXPLAYLISTS' || state.categoryId === 'L:LOCALPLAYLISTS') {
          li.appendChild(buildQueueButton(item.title, { containerId: item.id }));
          li.appendChild(buildAddToPlaylistButton(item.title, { containerId: item.id }));
        }
      } else if (item.uri) {
        li.addEventListener('click', async () => {
          // Playing a track from inside an album should queue the whole
          // album and jump to that track, not play it standalone with
          // nothing to skip to -- the same lesson already learned with
          // playlists. Guarded by size: doing this inside "Songs"
          // (potentially tens of thousands of tracks) would be absurd,
          // so anything larger than one page falls back to playing the
          // single track.
          // Playlists, albums, artists and genres queue the whole list
          // (big ones start right away and fill in behind -- see
          // playPlaylistTrack server-side), so next/previous work.
          const queueWholeContainer = (state.total > 0 && state.total <= 200) || isPlayableContainer(state.containerId);
          if (queueWholeContainer) {
            await startPlay(li, 'play-playlist-track', { playlistId: state.containerId, playlistTitle: state.title, uri: item.uri, index: positionOf(state, item) }, item.title);
          } else {
            await startPlay(li, 'play-item', { uri: item.uri, metadata: item.metadata, serviceLabel: item.serviceLabel || item.groupTitle || null }, item.title);
          }
        });
        li.appendChild(buildQueueButton(item.title, { uri: item.uri, metadata: item.metadata }));
        li.appendChild(buildAddToPlaylistButton(item.title, { uri: item.uri, metadata: item.metadata }));
        // Songs can be taken out of a Local Playlist, or one on the speakers.
        const isLocal = String(state.containerId).startsWith(`L:LOCALPLAYLIST${LOCAL_SEP}`);
        if (isLocal || String(state.containerId).startsWith('SQ:')) {
          const removeBtn = document.createElement('button');
          removeBtn.className = 'sourcepanel__removebtn';
          removeBtn.textContent = '\u2715';
          removeBtn.setAttribute('aria-label', `Remove ${item.title} from ${state.title}`);
          removeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            window.PasscodeLock.require(async () => {
              if (removeBtn.disabled) return;
              removeBtn.disabled = true;
              removeBtn.textContent = '\u2026';
              const position = positionOf(state, item);
              const base = isLocal ? '/api/playlists' : '/api/sonos/playlists';
              const result = await send(`${base}/${encodeURIComponent(state.containerId)}/track/${position}`,
                isLocal ? { entry: item.entry } : { uri: item.uri }, 'DELETE');
              if (state.seq !== viewSeq) return;
              if (result.error) {
                // Most likely changed from another screen: show it as it is now.
                await reopenList(state);
                showPreviewMessage(`Couldn't remove "${item.title}".`);
                return;
              }
              const at = state.items.indexOf(item);
              state.items.splice(at, 1);
              state.items.slice(at).forEach((x) => { if (Number.isInteger(x.row)) x.row -= 1; });
              state.total -= 1;
              state.nextStart -= 1;
              li.remove();
              if (state.items.length === 0) reopenList(state);
              else updateLoadMore(state);
            });
          });
          li.appendChild(removeBtn);
        }
      }

      sourcePanelItems.appendChild(li);
    });

    updateLoadMore(state);
  }

  function updateLoadMore(state) {
    let more = sourcePanelItems.querySelector('.sourcepanel__loadmore');
    if (state.nextStart >= state.total) {
      if (more) more.remove();
      return;
    }
    if (!more) {
      more = document.createElement('li');
      more.className = 'sourcepanel__item sourcepanel__loadmore';
      more.addEventListener('click', () => {
        if (state.loading) return;
        more.textContent = 'Loading\u2026';
        loadLibraryPage(state);
      });
      sourcePanelItems.appendChild(more);
    }
    more.textContent = `Load more (${state.nextStart.toLocaleString()} of ${state.total.toLocaleString()})`;
  }

  function renderLeafItems(items, emptyMessage) {
    sourcePanelItems.innerHTML = '';
    if (items.length === 0) {
      sourcePanelItems.innerHTML = `<li class="sourcepanel__loading">${emptyMessage}</li>`;
      return;
    }
    items.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'sourcepanel__item';
      markInUse(li, item);

      // Account entry ("Albert's Playlists") -- the user list a
      // multi-login service opens to. Tapping drills to that account's
      // own favorites; the pencil renames it inline.
      if (item.isAccountEntry) {
        if (item.serviceLabel) li.appendChild(buildImgIconWithFallback(iconFilenameForService(item.serviceLabel)));
        const labelBlock = document.createElement('div');
        labelBlock.className = 'sourcepanel__labelblock';
        const label = document.createElement('span');
        label.className = 'sourcepanel__label';
        label.textContent = item.title;
        labelBlock.appendChild(label);
        const sub = document.createElement('span');
        sub.className = 'sourcepanel__servicelabel';
        sub.textContent = `${item.count} favorite${item.count === 1 ? '' : 's'}`;
        labelBlock.appendChild(sub);
        li.appendChild(labelBlock);

        const renameBtn = document.createElement('button');
        renameBtn.className = 'sourcepanel__removebtn';
        renameBtn.textContent = '\u270F\uFE0F';
        renameBtn.setAttribute('aria-label', `Rename ${item.title}`);
        renameBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          window.PasscodeLock.require(() => {
          labelBlock.innerHTML = '';
          li.classList.add('sourcepanel__renamerow');
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'sourcepanel__renameinput';
          input.value = item.title.startsWith('Account ') ? '' : item.title;
          input.placeholder = "e.g. Albert's Playlists";
          input.addEventListener('click', (e2) => e2.stopPropagation());
          const save = document.createElement('button');
          save.className = 'sourcepanel__actionbtn sourcepanel__actionbtn--primary';
          save.textContent = 'Save';
          const go = async (e2) => {
            e2.stopPropagation();
            if (save.disabled) return;
            save.disabled = true;
            save.textContent = '\u2026';
            const result = await send('/api/sonos/account-names', { sn: item.sn, name: input.value.trim() }, 'PUT');
            if (result.error) {
              save.disabled = false;
              save.textContent = 'Save';
              showPreviewMessage(`Couldn't rename "${item.title}".`);
              return;
            }
            openFavorites(displayService(item.serviceLabel), item.serviceLabel);
          };
          save.addEventListener('click', go);
          input.addEventListener('keydown', (e2) => { if (e2.key === 'Enter') go(e2); });
          labelBlock.appendChild(input);
          labelBlock.appendChild(save);
          input.focus();
          });
        });
        li.appendChild(renameBtn);

        const chevron = document.createElement('span');
        chevron.className = 'sourcepanel__chevron';
        chevron.textContent = '\u203A';
        li.appendChild(chevron);

        li.addEventListener('click', () => {
          backStack.push(() => openFavorites(displayService(item.serviceLabel), item.serviceLabel));
          updateBackButtonVisibility();
          openFavorites(item.title, item.serviceLabel, item.sn);
        });

        sourcePanelItems.appendChild(li);
        return;
      }

      if (item.isLineInLeaf) {
        const icon = buildImgIconWithFallback('linein');
        icon.classList.add('sourcepanel__imgicon--lineinleaf');
        li.appendChild(icon);
      } else {
        if (item.serviceLabel || item.groupTitle) {
          // groupTitle is the sid-merged service name ("Pandora") --
          // raw serviceLabel varies per favorite type ("Pandora
          // Playlist") and misses the icon file, falling back to the
          // star. Prefer the merged name so every account's items
          // carry the same service icon.
          li.appendChild(buildImgIconWithFallback(iconFilenameForService(item.groupTitle || item.serviceLabel)));
        }
        const art = document.createElement('div');
        art.className = 'sourcepanel__art';
        if (item.albumArtUrl) {
          Art.lazy(art, item.albumArtUrl);
          art.style.backgroundSize = 'cover';
        }
        li.appendChild(art);
      }

      const labelBlock = document.createElement('div');
      labelBlock.className = 'sourcepanel__labelblock';
      const label = document.createElement('span');
      label.className = 'sourcepanel__label';
      label.textContent = item.title;
      labelBlock.appendChild(label);
      if (item.isLineInLeaf && item.currentName) {
        const sub = document.createElement('span');
        sub.className = 'sourcepanel__servicelabel';
        setLineInLabel(sub, item.currentName);
        labelBlock.appendChild(sub);
      }
      li.appendChild(labelBlock);

      li.addEventListener('click', async () => {
        if (item.isLineInLeaf) {
          // focusedRoom is who starts playing; item.roomName is whose
          // physical line-in input gets relayed -- these can differ
          // (e.g. Storage Room playing what's plugged into Garage).
          await startPlay(li, 'play-linein', { sourceRoom: item.roomName }, item.title);
        } else if (item.uri) {
          await startPlay(li, 'play-item', { uri: item.uri, metadata: item.metadata, serviceLabel: item.serviceLabel || item.groupTitle || null }, item.title);
        } else {
          showPreviewMessage(`"${item.title}" doesn't have a playable link.`);
        }
      });

      sourcePanelItems.appendChild(li);
    });

  }

  sourceBackBtn.addEventListener('click', () => {
    const prev = backStack.pop();
    updateBackButtonVisibility();
    if (prev) {
      prev();
    } else {
      openSourceGroups();
    }
  });

  const railKey = () => JSON.stringify([focusedRoom, ...rooms
    .filter((r) => r.name === focusedRoom || r.coordinator === focusedRoom)
    .map((r) => [r.name, r.coordinator, r.volume, r.muted])]);
  let libraryChangedTimer = null;

  return {
    // Whatever fails here comes in over the live connection instead, which
    // also picks the room once the speakers are found.
    async init() {
      await Promise.all([
        refreshRooms().catch(() => render()),
        refreshSavedGroups().catch(() => {})
      ]);
    },
    refreshFromSocket(newRooms) {
      const newRoomsJson = JSON.stringify(newRooms);
      const changed = newRoomsJson !== lastRoomsJson;
      lastRoomsJson = newRoomsJson;
      const railBefore = railKey();
      const moved = applyRooms(newRooms);
      // This used to refetch now-playing (and group volume) on EVERY room
      // list message -- many per second during a fast-poll burst -- which
      // was most of the request pile-up after a tap. Now-playing changes
      // arrive pushed (handleNowPlayingChanged); this only steps in when
      // the room list disagrees with what's on screen (a missed event), or
      // as a slow safety-net resync on the server's ~10 s heartbeat.
      const focused = rooms.find((r) => r.name === focusedRoom);
      const disagrees = focused && lastNowPlayingTrack && !!focused.playing !== !!lastNowPlayingTrack.playing;
      if (disagrees && !pendingPlayStateFor(focusedRoom)) scheduleNowPlayingRefresh(500);
      // (not while the screen is off or the page hidden: it catches up when shown)
      else if (!document.hidden && Date.now() - lastNowPlayingRenderAt > 10000) scheduleNowPlayingRefresh(0);
      if (!changed && !moved) return;
      render();
      updateGroupLabel();
      // Keeps the main rail's displayed level fresh if volume changed
      // externally (e.g. from the official Sonos app) or as a side
      // effect of a group-volume adjustment redistributing per-room
      // levels -- but only when it's this room or its group that changed.
      if (railKey() !== railBefore) syncVolumeRailToFocusedRoom();
    },
    // After the connection was away: everything on screen may be old.
    resync() {
      refreshRooms().catch(() => {});
      if (focusedRoom) refreshNowPlaying();
      if (reloadQuietly) reloadQuietly();
    },
    setSpeakerStatus(mock, searching) {
      const wasMock = speakerStatus.mock;
      speakerStatus = { mock: !!mock, searching: !!searching };
      if (wasMock && !mock) {
        // The room this screen controlled was only an example.
        focusedRoom = null;
        refreshRooms().catch(() => {});
      }
      render();
    },
    // Favorites or playlists changed somewhere: the list on screen follows,
    // without moving anyone who is in the middle of browsing.
    handleLibraryChanged() {
      libraryChanges += 1;
      clearTimeout(libraryChangedTimer);
      libraryChangedTimer = setTimeout(() => { if (reloadQuietly) reloadQuietly(); }, 500);
    },
    // Lightweight signals from the server (see server/sonos.js's
    // AVTransport/GroupRenderingControl event handling) -- these just
    // mean "something changed, go check" rather than carrying the new
    // data themselves, so this just re-runs the same refresh logic
    // already used after a normal user action. No-ops if the change
    // doesn't concern whatever's currently focused.
    // Server push: the set of sources currently playing changed. Only
    // moves dots on rows already on screen.
    handleSourcesInUse(items) {
      sourcesInUse = Array.isArray(items) ? items : [];
      sourcePanelItems.querySelectorAll('li[data-inuse-group], li[data-inuse-uri], li[data-inuse-root], li[data-inuse-playlist]').forEach((li) => {
        setRowDot(li, inUseRoomsForRow(li));
      });
    },
    // The server now sends the new now-playing along with the signal;
    // render it directly. Older servers (or a failed lookup) send the
    // bare signal -- then fetch, debounced, as before.
    //
    // The server only attaches a payload for group coordinators. A screen
    // focused on a group MEMBER fetches its own view when either the
    // member or its coordinator signals.
    handleNowPlayingChanged(room, track) {
      // Kept for when this screen switches to that room.
      if (track) nowPlayingByRoom.set(room, track);
      else nowPlayingByRoom.delete(room);
      if (!focusedRoom) return;
      if (room === focusedRoom) {
        if (track) renderNowPlaying(track);
        else scheduleNowPlayingRefresh();
        return;
      }
      const focused = rooms.find((r) => r.name === focusedRoom);
      if (focused && focused.coordinator === room) scheduleNowPlayingRefresh();
    },
    // The server now sends the group's new level with the signal (from
    // the coordinator's own event), so a grouped screen sets its rail
    // directly -- no GET per change, which during someone's group drag
    // was one request per tick per screen. setValue already ignores this
    // while the user's own finger is on the rail. Ungrouped rooms keep
    // following room.volume from the room list, so they ignore it.
    // Older servers send a bare signal (no room): re-check as before.
    async handleGroupVolumeChanged(room, volume, muted) {
      if (!focusedRoom || !window.VolumeRail) return;
      if (room && typeof volume === 'number') {
        if (room === focusedRoom && getMembersOf(focusedRoom).length > 0 && !railBusy()) {
          window.VolumeRail.setValue(volume);
          if (typeof muted === 'boolean') window.VolumeRail.setMuted(muted);
        }
        return;
      }
      if (room) {
        const focused = rooms.find((r) => r.name === focusedRoom);
        if (room !== focusedRoom && !(focused && focused.coordinator === room)) return;
      }
      await syncVolumeRailToFocusedRoom();
    },
    confirm: showConfirm,
    askName,
    getFocusedRoom() {
      return focusedRoom;
    },
    getNowPlayingSnapshot() {
      return {
        title: lastNowPlayingTrack ? lastNowPlayingTrack.title : '',
        artist: lastNowPlayingTrack ? lastNowPlayingTrack.artist : '',
        albumArtUrl: lastNowPlayingTrack ? lastNowPlayingTrack.albumArtUrl : null,
        album: lastNowPlayingTrack ? lastNowPlayingTrack.album : '',
        playing: !!(lastNowPlayingTrack && lastNowPlayingTrack.playing),
        // What the play button shows: flips at once on a tap, before the speaker answers.
        shownPlaying: !!currentlyPlaying,
        roomName: focusedRoom
      };
    },
    // Fixes the balance between a group's rooms before the drag's stream of
    // volume changes, so it survives a trip to zero.
    snapshotGroupVolume() {
      if (!focusedRoom || getMembersOf(focusedRoom).length === 0) return;
      send(roomUrl('group-volume/snapshot'));
    },
    setFocusedRoomVolume(v) {
      if (!focusedRoom) return;
      holdRail();
      if (getMembersOf(focusedRoom).length === 0) {
        setRoomVolume(focusedRoom, v);
        return;
      }
      sendLatest(roomUrl('group-volume'), 'volume', v, () => {
        railHeldUntil = 0;
        showNotice("Couldn't change the group's volume");
        syncVolumeRailToFocusedRoom();
      });
    },
    async setFocusedRoomMute(muted) {
      if (!focusedRoom) return;
      holdRail();
      const kind = getMembersOf(focusedRoom).length > 0 ? 'group-mute' : 'mute';
      const result = await send(roomUrl(kind), { muted });
      if (!result.error) return;
      railHeldUntil = 0;
      showNotice(muted ? "Couldn't mute" : "Couldn't unmute");
      syncVolumeRailToFocusedRoom();
    }
  };
})();

window.SonosView = SonosView;
