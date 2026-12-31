// app.js
//
// Top-level glue: opens the WebSocket for live updates, routes the
// persistent volume rail to the currently focused Sonos room, and
// handles the now-playing fullscreen toggle.

(function () {
  // ---------------- Fullscreen now-playing ----------------
  // Hides the room list / chrome and enlarges the now-playing view.
  // Tapping anywhere on the enlarged card's background (not on the
  // transport buttons) exits back to the normal layout -- there was
  // previously no way back out once fullscreen was entered.

  const sonosFullscreenBtn = document.getElementById('sonosFullscreenBtn');
  const sonosSonostop = document.getElementById('sonosSonostop');
  const appEl = document.querySelector('.app');

  // The record player (recordView.js) takes the cover's place in full
  // screen; the card's own title, progress bar and buttons stay beside it.
  // Kept up to date only while full screen shows.
  const stageRecord = RecordView.create({ tappable: true });
  document.getElementById('sonosRecord').appendChild(stageRecord.root);
  sonosSonostop.insertBefore(stageRecord.bg, sonosSonostop.firstChild);
  const stageClockEl = document.getElementById('stageClock');
  let stageTimer = null;
  let stageClockHtml = '';
  function updateStage() {
    // Under the screensaver or with the screen off nobody sees it; it
    // catches up within half a second of being shown again.
    if (document.hidden || document.documentElement.classList.contains('saver-on')) return;
    const snap = SonosView.getNowPlayingSnapshot();
    stageRecord.set(snap.albumArtUrl || null, snap.shownPlaying);
    const html = RecordView.clockText().html;
    if (stageClockHtml !== html) { stageClockHtml = html; stageClockEl.innerHTML = html; }
  }

  function enterFullscreen() {
    appEl.classList.add('is-fullscreen');
    sonosSonostop.classList.add('sonostop--stage');
    updateStage();
    clearInterval(stageTimer);
    stageTimer = setInterval(updateStage, 500);
  }
  function exitFullscreen() {
    appEl.classList.remove('is-fullscreen');
    sonosSonostop.classList.remove('sonostop--stage');
    clearInterval(stageTimer);
    stageTimer = null;
    // (hidden now: a record nobody sees doesn't turn)
  }

  sonosFullscreenBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (appEl.classList.contains('is-fullscreen')) exitFullscreen(); else enterFullscreen();
  });

  // Any tap inside the stage while fullscreen is active exits, unless
  // it landed on an actual control (any button) -- those need to
  // keep working normally without also kicking you out of fullscreen.
  sonosSonostop.addEventListener('click', (e) => {
    if (!appEl.classList.contains('is-fullscreen')) return;
    if (e.target.closest('button')) return;
    exitFullscreen();
  });

  // ---------------- Volume rail routing ----------------
  // SonosView already syncs the rail whenever a room is focused, so
  // nothing extra is needed here beyond wiring the rail's own
  // change/mute events through to it.

  VolumeRail.onDragStart(() => SonosView.snapshotGroupVolume());
  VolumeRail.onChange((value) => SonosView.setFocusedRoomVolume(value));
  VolumeRail.onMute((muted) => SonosView.setFocusedRoomMute(muted));

  // ---------------- New-version banner ----------------
  // The server reports its version each time a screen (re)connects. A
  // container update or a changed setting restarts it, so an already-open
  // screen notices on reconnect and offers a reload. In use, it never
  // reloads by itself -- that could wipe what someone is in the middle of;
  // when the screensaver is about to start nobody is, and it does.
  let firstSeenVersion = null;
  let updatePending = false;

  // Same effect as Shift+F5: re-download every file the page uses
  // (bypassing the browser cache), then reload.
  async function reloadFresh() {
    if (!(await window.serverIsUp())) return false;
    try {
      const urls = [window.location.href, ...[...document.querySelectorAll('script[src], link[href]')]
        .map((el) => el.src || el.href)];
      await Promise.all(urls.map((u) => fetch(u, { cache: 'reload' }).catch(() => {})));
    } catch (err) { /* reload anyway */ }
    window.location.reload();
    return true;
  }

  function showUpdateBanner(version) {
    if (document.getElementById('updateBanner')) return;
    const bar = document.createElement('button');
    bar.id = 'updateBanner';
    bar.className = 'update-banner';
    bar.type = 'button';
    const text = version
      ? `A new version (v${version}) is available \u2014 tap to reload`
      : 'The panel settings were changed \u2014 tap to reload';
    bar.textContent = text;
    bar.addEventListener('click', async () => {
      bar.textContent = 'Reloading\u2026';
      if (await reloadFresh()) return;
      bar.textContent = "The server isn't answering yet \u2014 try again in a moment";
      setTimeout(() => { bar.textContent = text; }, 4000);
    });
    document.body.appendChild(bar);
  }

  async function handleHelloVersion(version) {
    if (!version) return;
    if (firstSeenVersion === null) firstSeenVersion = version;
    const isNew = version !== firstSeenVersion;
    // Always asked: this also switches the passcode on or off on a screen
    // that was already open, or that couldn't read the settings when it loaded.
    const changed = await AppConfig.changed();
    if (!isNew && !changed) return;
    updatePending = true;
    showUpdateBanner(isNew ? version : null);
  }

  // ---------------- WebSocket live updates ----------------

  // The server says something at least every 15 s. Silence for much longer
  // means the connection is dead without either side having noticed (Wi-Fi
  // roaming, a tablet that slept), so it's dropped and made again.
  const SILENCE_MS = 40 * 1000;
  let socket = null;
  let lastMessageAt = 0;
  let reconnectTimer = null;
  let connectedBefore = false;

  function connectSocket() {
    clearTimeout(reconnectTimer);
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
    socket = ws;
    lastMessageAt = Date.now();

    ws.addEventListener('close', () => {
      if (socket !== ws) return;
      socket = null;
      reconnectTimer = setTimeout(connectSocket, 2000);
    });

    ws.addEventListener('open', () => {
      // Whatever happened while it was away was missed: look again.
      if (connectedBefore) SonosView.resync();
      if (connectedBefore && window.QueuePanel) window.QueuePanel.refreshIfOpen();
      connectedBefore = true;
    });

    ws.addEventListener('message', (event) => {
      if (socket !== ws) return;
      lastMessageAt = Date.now();
      let msg;
      try { msg = JSON.parse(event.data); } catch (err) { return; }
      if (msg.type === 'hello') {
        handleHelloVersion(msg.version);
        SonosView.setSpeakerStatus(msg.sonosMock, msg.sonosSearching);
      } else if (msg.type === 'sonos:status') {
        SonosView.setSpeakerStatus(msg.sonosMock, msg.sonosSearching);
      } else if (msg.type === 'sonos:rooms') {
        SonosView.refreshFromSocket(msg.rooms);
      } else if (msg.type === 'sonos:nowplaying-changed') {
        SonosView.handleNowPlayingChanged(msg.room, msg.track);
        if (window.QueuePanel) window.QueuePanel.handleNowPlayingChanged(msg.room);
      } else if (msg.type === 'sonos:sources-inuse') {
        SonosView.handleSourcesInUse(msg.items);
      } else if (msg.type === 'sonos:groupvolume-changed') {
        SonosView.handleGroupVolumeChanged(msg.room, msg.volume, msg.muted);
      } else if (msg.type === 'queue:changed') {
        if (window.QueuePanel) window.QueuePanel.handleQueueChanged(msg.room);
      } else if (msg.type === 'library:changed') {
        SonosView.handleLibraryChanged();
      }
    });
  }

  function dropIfSilent(limitMs) {
    if (!socket || Date.now() - lastMessageAt < limitMs) return;
    const dead = socket;
    socket = null;
    try { dead.close(); } catch (err) { /* already */ }
    connectSocket();
  }
  setInterval(() => { if (!document.hidden) dropIfSilent(SILENCE_MS); }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) dropIfSilent(20000);
  });

  // ---------------- Boot ----------------

  async function init() {
    const config = await AppConfig.load();
    Theme.apply(config.color);
    window.PasscodeLock.setEnabled(config.passcodeEnabled);
    Tabs.init(config.tabs, config.color);
    RefreshControls.init({
      onSpeakersDone: (rooms) => SonosView.refreshFromSocket(rooms),
      onSourcesDone: () => SonosView.handleLibraryChanged()
    });

    // The live connection first: whatever goes wrong while loading, the
    // rooms come in over it and the page fills itself.
    connectSocket();
    RefreshControls.showPendingResult();
    // A phone turns its own screen off; the bouncing-art screensaver is
    // for the always-on wall panel.
    if (!(window.PhoneLayout && PhoneLayout.isPhone)) {
      Screensaver.init(config.screensaverTimeoutMs, () => {
        // An extra tab may hold something half typed; the bar stays for it.
        if (!updatePending || Tabs.isExtraOpen()) return false;
        updatePending = false; // one try; the bar stays for the next person
        reloadFresh();
        return false;
      });
    }
    await SonosView.init();
  }

  init();
})();
