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
//   - "bounce": something's actually playing -- DVD-logo-style
//     bouncing album art/title/artist.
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
  const bounceEl = document.getElementById('screensaverBounce');
  const artEl = document.getElementById('screensaverArt');
  const titleEl = document.getElementById('screensaverTitle');
  const artistEl = document.getElementById('screensaverArtist');
  const ringsLabelEl = document.getElementById('screensaverRingsLabel');

  let inactivityTimer = null;
  let active = false;
  let enabled = false; // stays off on phones, which turn their own screen off
  let rafId = null;
  let contentInterval = null;

  // Bounce physics state (position + velocity, in px/frame).
  let x = 40;
  let y = 40;
  let vx = 1.3;
  let vy = 1.05;

  // Figures out what should currently be shown: bouncing album
  // art/title/artist if something's playing, or the calm rings
  // animation if nothing is.
  function computeDesiredContent() {
    const snap = SonosView.getNowPlayingSnapshot();
    if (snap.playing && snap.title) {
      return { mode: 'bounce', title: snap.title, artist: snap.artist, art: snap.albumArtUrl };
    }
    return { mode: 'rings', label: '' };
  }

  function applyContent() {
    const content = computeDesiredContent();

    if (content.mode === 'bounce') {
      overlay.classList.add('is-bouncing');
      overlay.classList.remove('is-rings');
      titleEl.textContent = content.title || '';
      artistEl.textContent = content.artist || '';
      startBounce();
      if (content.art) {
        // Quoted on purpose: album folders like "The Wall (1979)" put
        // unescaped parentheses in the art URL, and an unquoted CSS
        // url(...) terminates at the first ')' -- which rendered every
        // parenthesized album's screensaver art as an empty grey square.
        artEl.style.backgroundImage = `url("${content.art}")`;
        artEl.style.display = '';
      } else {
        artEl.style.backgroundImage = '';
        artEl.style.display = 'none';
      }
    } else {
      stopBounce();
      overlay.classList.add('is-rings');
      overlay.classList.remove('is-bouncing');
      ringsLabelEl.textContent = content.label || '';
    }
  }

  // Only while there is a cover to move; the rings are plain CSS.
  function startBounce() {
    if (!rafId) rafId = requestAnimationFrame(bounceTick);
  }
  function stopBounce() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
  }

  function bounceTick() {
    rafId = null;
    if (!active) return;

    const rect = bounceEl.getBoundingClientRect();
    const maxX = Math.max(0, window.innerWidth - rect.width);
    const maxY = Math.max(0, window.innerHeight - rect.height);

    x += vx;
    y += vy;

    if (x <= 0 || x >= maxX) {
      vx = -vx;
      x = Math.max(0, Math.min(x, maxX));
    }
    if (y <= 0 || y >= maxY) {
      vy = -vy;
      y = Math.max(0, Math.min(y, maxY));
    }

    // A transform, not left/top: it moves the already-painted block (art
    // glow included) on the GPU instead of re-laying-out every frame.
    // Whole pixels: fractional ones can make the text shimmer on the tablet.
    bounceEl.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;

    rafId = requestAnimationFrame(bounceTick);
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

    const startMaxX = Math.max(0, window.innerWidth - 320);
    const startMaxY = Math.max(0, window.innerHeight - 200);
    x = Math.random() * startMaxX;
    y = Math.random() * startMaxY;
    // Placed now, so the first frame isn't drawn at the last session's spot.
    bounceEl.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;

    applyContent();
    // Keeps track/artist current while showing, and lets it switch
    // between bounce/rings if playback starts or stops mid-screensaver.
    contentInterval = setInterval(applyContent, CONTENT_REFRESH_MS);
  }

  function deactivate() {
    if (!active) return;
    active = false;
    overlay.classList.remove('is-active', 'is-bouncing', 'is-rings');
    stopBounce();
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
