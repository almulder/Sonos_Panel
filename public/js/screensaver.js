// screensaver.js
//
// Activates after a period of no touch/click interaction anywhere on
// the page -- one shared inactivity timer covers Sonos and every extra
// tab, since the overlay sits above all of them regardless of which is
// active. Reads current state directly from SonosView (which is
// already tracking it from the regular polling) rather than polling
// independently -- this module just decides what to show and animates
// it.
//
// Content modes:
//   - "record": something's actually playing -- the record player
//     (recordView.js) with the room, title, artist and the clock; the
//     blurred cover behind it. A tap wakes the screen, as anywhere.
//   - "rings": nothing playing -- a calmer ambient rings animation,
//     recolored via Theme.applyScreensaverCycle() to match whichever
//     tab was active when the screensaver kicked in (see activate()).

const Screensaver = (() => {
  // Overridden by whatever's passed into init() (from SCREENSAVER_TIMEOUT_SECONDS
  // via config.js) -- this is only the fallback if init() is called with
  // nothing.
  let INACTIVITY_MS = 600 * 1000;
  const CONTENT_REFRESH_MS = 1000;
  // Touches inside an extra tab's page don't reach this one, so with such a
  // tab open the last touch seen here says less: it waits at least this long.
  const EXTRA_TAB_MS = 60 * 60 * 1000;

  const overlay = document.getElementById('screensaverOverlay');
  const recordEl = document.getElementById('screensaverRecord');
  const roomEl = document.getElementById('screensaverRoom');
  const titleEl = document.getElementById('screensaverTitle');
  const artistEl = document.getElementById('screensaverArtist');
  const clockEl = document.getElementById('screensaverClock');
  const saverRecord = RecordView.create();
  recordEl.insertBefore(saverRecord.root, recordEl.firstChild);
  overlay.insertBefore(saverRecord.bg, overlay.firstChild);
  const ringsLabelEl = document.getElementById('screensaverRingsLabel');

  let inactivityTimer = null;
  let active = false;
  let enabled = false; // stays off on phones, which turn their own screen off
  let contentInterval = null;

  // Figures out what should currently be shown: the record player if
  // something's playing, or the calm rings animation if nothing is.
  function computeDesiredContent() {
    const snap = SonosView.getNowPlayingSnapshot();
    if (snap.playing && snap.title) {
      const room = document.getElementById('sonosGroupLabel');
      return {
        mode: 'record',
        room: room ? room.textContent : (snap.roomName || ''),
        title: snap.title,
        artist: [snap.artist, snap.album].filter(Boolean).join(' \u00b7 '),
        art: snap.albumArtUrl
      };
    }
    return { mode: 'rings', label: '' };
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  let clockHtml = '';
  function applyContent() {
    const content = computeDesiredContent();

    if (content.mode === 'record') {
      overlay.classList.add('is-record');
      overlay.classList.remove('is-rings');
      setText(roomEl, content.room || '');
      setText(titleEl, content.title || '');
      setText(artistEl, content.artist || '');
      saverRecord.set(content.art || null, true);
      const html = RecordView.clockText().html;
      if (clockHtml !== html) { clockHtml = html; clockEl.innerHTML = html; }
    } else {
      saverRecord.set(saverRecord.url, false);
      overlay.classList.add('is-rings');
      overlay.classList.remove('is-record');
      ringsLabelEl.textContent = content.label || '';
    }
  }

  // Whatever was left open would be the first thing to see, and to press by
  // accident, when someone wakes the screen.
  function closeDialogs() {
    if (window.GroupDialog) window.GroupDialog.close();
    if (window.QueuePanel) window.QueuePanel.hideActions();
    if (window.PasscodeLock) window.PasscodeLock.close();
    document.querySelectorAll('.confirm-overlay').forEach((el) => el.remove());
    document.querySelectorAll('.roomsettings-overlay, .sleepmenu').forEach((el) => { el.style.display = 'none'; });
  }

  let onActivate = null;
  let lastTouch = Date.now();

  function activate() {
    if (active) return;
    const wait = typeof Tabs !== 'undefined' && Tabs.isExtraOpen() ? lastTouch + EXTRA_TAB_MS - Date.now() : 0;
    if (wait > 0) {
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(activate, wait);
      return;
    }
    // Nobody is in the middle of anything: a good moment for an update.
    if (onActivate && onActivate()) return;
    active = true;
    closeDialogs();

    // Match the screensaver's color-cycle to whichever tab was open
    // when it kicked in -- Sonos and every extra tab share this same
    // inactivity timer, but each shows the screensaver in its own
    // configured color.
    if (typeof Tabs !== 'undefined' && typeof Theme !== 'undefined') {
      const color = Tabs.getActiveColor();
      if (color) Theme.applyScreensaverCycle(color);
    }

    overlay.classList.add('is-active');
    // The page underneath is covered: its full-screen record stops turning.
    document.documentElement.classList.add('saver-on');

    applyContent();
    // Keeps track/artist current while showing, and lets it switch
    // between record/rings if playback starts or stops mid-screensaver.
    contentInterval = setInterval(applyContent, CONTENT_REFRESH_MS);
    // Once it has faded in, the page under it isn't drawn at all (it stays
    // laid out, scrolled and loaded as it was).
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (active) document.documentElement.classList.add('saver-covered'); }, 700);
  }
  let hideTimer = null;

  function deactivate() {
    if (!active) return;
    active = false;
    clearTimeout(hideTimer);
    document.documentElement.classList.remove('saver-covered');
    overlay.classList.remove('is-active', 'is-record', 'is-rings');
    document.documentElement.classList.remove('saver-on');
    saverRecord.set(saverRecord.url, false);
    if (contentInterval) clearInterval(contentInterval);
  }

  function resetTimer() {
    lastTouch = Date.now();
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(activate, INACTIVITY_MS);
  }

  // The touch that wakes the screen does only that. All of it -- press, lift
  // and the click the browser makes of them -- is kept from whatever is
  // underneath, which is why the dark layer only goes once the finger has.
  let waking = false;
  let wakeTimer = null;
  function wake() {
    waking = false;
    clearTimeout(wakeTimer);
    deactivate();
    resetTimer();
  }
  ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click', 'keydown'].forEach((type) => {
    window.addEventListener(type, (e) => {
      if (!active) {
        if (enabled) resetTimer();
        return;
      }
      e.stopImmediatePropagation();
      if (e.cancelable) e.preventDefault();
      if (type === 'keydown' || type === 'click') { wake(); return; }
      if (type === 'pointerdown' || type === 'touchstart' || type === 'mousedown') waking = true;
      else if (waking) {
        // The click, if there will be one, comes right after this.
        clearTimeout(wakeTimer);
        wakeTimer = setTimeout(wake, 350);
      }
    }, { capture: true, passive: false });
  });

  return {
    // `whenActivating` may return true to say it has something better to do.
    // A timeout of 0 means no screensaver.
    init(timeoutMs, whenActivating) {
      if (timeoutMs === 0) return;
      enabled = true;
      onActivate = whenActivating || null;
      if (typeof timeoutMs === 'number' && timeoutMs > 0) {
        INACTIVITY_MS = timeoutMs;
      }
      resetTimer();
    }
  };
})();
