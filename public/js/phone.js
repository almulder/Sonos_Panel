// phone.js
//
// Phone layout. Only does anything when the inline script in index.html
// has put .phone on <html> (/phone, or a phone-sized touch screen on /).
// The panel's own modules (SonosView, QueuePanel, VolumeRail...) run
// unchanged -- this just adds a bottom nav that shows one pane at a time
// (Playing / Rooms / Music) and a mini player above it, so the same
// controls fit a portrait phone. Which pane is showing is a data
// attribute on .app; the "Phone layout" section of style.css does the rest.

const PhoneLayout = (() => {
  const isPhone = document.documentElement.classList.contains('phone');
  const appEl = document.querySelector('.app');
  const PANES = [
    { id: 'playing', label: 'Playing', icon: svg('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>') },
    { id: 'rooms', label: 'Rooms', icon: svg('<rect x="5" y="2" width="14" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><circle cx="12" cy="6" r="1"/>') },
    { id: 'music', label: 'Music', icon: svg('<path d="M3 6h13M3 12h13M3 18h9"/><path d="M19 15V5l3 1"/><circle cx="17" cy="17" r="2"/>') }
  ];
  let current = 'playing';

  function svg(inner) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }
  const navButtons = {};

  function show(id) {
    current = id;
    appEl.dataset.phonePane = id;
    Object.entries(navButtons).forEach(([key, btn]) => {
      btn.classList.toggle('is-active', key === id);
      btn.setAttribute('aria-selected', String(key === id));
    });
    try { sessionStorage.setItem('phonePane', id); } catch (err) { /* private mode */ }
  }

  function buildNav() {
    const nav = document.createElement('nav');
    nav.className = 'phonenav';
    nav.setAttribute('aria-label', 'Sections');
    PANES.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'phonenav__btn';
      btn.setAttribute('role', 'tab');
      const icon = document.createElement('span');
      icon.className = 'phonenav__icon';
      icon.innerHTML = p.icon;
      const label = document.createElement('span');
      label.className = 'phonenav__label';
      label.textContent = p.label;
      btn.append(icon, label);
      btn.addEventListener('click', () => show(p.id));
      navButtons[p.id] = btn;
      nav.appendChild(btn);
    });
    appEl.appendChild(nav);
  }

  // Mini player: mirrors the main now-playing card (which stays the one
  // source of truth, kept up to date by SonosView) so Rooms and Music
  // still show what's playing and can pause it.
  function buildMiniPlayer() {
    const src = {
      art: document.getElementById('sonosArt'),
      room: document.getElementById('sonosGroupLabel'),
      title: document.getElementById('sonosTitle'),
      artist: document.getElementById('sonosArtist'),
      play: document.getElementById('sonosPlayPause')
    };
    const bar = document.createElement('div');
    bar.className = 'miniplayer';
    bar.innerHTML =
      '<div class="miniplayer__art"></div>' +
      '<div class="miniplayer__text">' +
      '<p class="miniplayer__room"></p>' +
      '<p class="miniplayer__title"></p>' +
      '<p class="miniplayer__artist"></p>' +
      '</div>' +
      '<button type="button" class="miniplayer__play" aria-label="Play/Pause"></button>';
    const el = {
      art: bar.querySelector('.miniplayer__art'),
      room: bar.querySelector('.miniplayer__room'),
      title: bar.querySelector('.miniplayer__title'),
      artist: bar.querySelector('.miniplayer__artist'),
      play: bar.querySelector('.miniplayer__play')
    };

    function sync() {
      el.art.style.backgroundImage = src.art.style.backgroundImage;
      el.art.className = 'miniplayer__art' + (src.art.classList.contains('nowplaying__art--icon') ? ' miniplayer__art--icon' : '');
      el.room.textContent = src.room.textContent;
      el.title.textContent = src.title.textContent;
      const artist = src.artist.textContent.trim();
      el.artist.textContent = artist;
      el.artist.style.display = artist ? '' : 'none';
      if (el.play.innerHTML !== src.play.innerHTML) el.play.innerHTML = src.play.innerHTML;
    }

    const watch = new MutationObserver(sync);
    Object.values(src).forEach((node) => {
      watch.observe(node, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    });
    sync();

    el.play.addEventListener('click', (e) => {
      e.stopPropagation();
      src.play.click();
    });
    bar.addEventListener('click', () => show('playing'));
    appEl.appendChild(bar);
  }

  function init() {
    if (!isPhone) return;
    buildNav();
    buildMiniPlayer();
    let start = 'playing';
    try { start = sessionStorage.getItem('phonePane') || 'playing'; } catch (err) { /* private mode */ }
    show(PANES.some((p) => p.id === start) ? start : 'playing');
    setupInstall();
    setupFullscreen();
  }

  // ---------------- Install as an app ----------------
  // Offers to put the phone version on the home screen so it opens full
  // screen. What's possible depends on the phone:
  //   - Android Chrome: a real "Install" button (beforeinstallprompt), but
  //     Chrome only allows that on HTTPS -- on the panel's plain
  //     http://<ip> address the banner explains the one-time Chrome
  //     setting that allows it instead.
  //   - iPhone/iPad Safari: no install button exists in any browser; the
  //     banner points at Share -> Add to Home Screen, which works over
  //     plain http and opens full screen (the apple-* meta tags).
  // Hidden once installed (running from the home screen) or dismissed.
  const DISMISS_KEY = 'phoneInstallDismissed';

  // The home-screen icon opens /phone?app=1 (manifest-phone.json), so a
  // launch from it is recognisable even when Chrome opened it in a plain
  // browser tab -- which it does for an icon added from an http address,
  // ignoring the manifest's "fullscreen".
  const launchedFromIcon = new URLSearchParams(location.search).has('app');

  function isInstalled() {
    return launchedFromIcon || navigator.standalone === true ||
      matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  }

  // Full screen for home-screen launches the manifest didn't make full
  // screen: the Fullscreen API hides Chrome's bars and Android's status
  // and navigation bars. Browsers only allow it from a tap, so the first
  // tap does it. It stays armed, because Android drops full screen when
  // the app is switched away from; the next tap brings it back. (iPhone
  // has no Fullscreen API for pages -- there the apple-* meta tags do it.)
  //
  // That tap is caught by a see-through cover with a "Tap anywhere for
  // full screen" hint, so it can't also press whatever button was under
  // the finger (play, a room...). Chrome opens icons installed from the
  // panel's http address as a normal tab (Google builds the installed app
  // for https only), so on those phones this is what gives full screen.
  function setupFullscreen() {
    if (!launchedFromIcon || !document.documentElement.requestFullscreen) return;
    let cover = null;

    function isFull() {
      return !!document.fullscreenElement || matchMedia('(display-mode: fullscreen)').matches;
    }
    function removeCover() {
      if (cover) { cover.remove(); cover = null; }
    }
    function showCover() {
      if (cover || isFull()) return;
      cover = document.createElement('button');
      cover.type = 'button';
      cover.className = 'fullscreencover';
      cover.setAttribute('aria-label', 'Tap for full screen');
      cover.innerHTML = '<span class="fullscreencover__hint">Tap anywhere for full screen</span>';
      cover.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeCover();
        document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      });
      document.body.appendChild(cover);
    }

    // Back again whenever full screen ends: switching apps, the back
    // gesture, or turning the screen off.
    document.addEventListener('fullscreenchange', () => {
      if (isFull()) removeCover(); else showCover();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') showCover();
    });
    showCover();
  }
  // Once the app has been installed (or opened from its icon), stop
  // offering it in the browser too -- the phone shares one storage per
  // address between the icon and the browser.
  const INSTALLED_KEY = 'phoneAppInstalled';
  function markInstalled() {
    try { localStorage.setItem(INSTALLED_KEY, '1'); } catch (err) { /* private mode */ }
  }
  function isDismissed() {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1' || localStorage.getItem(INSTALLED_KEY) === '1';
    } catch (err) { return false; }
  }

  function setupInstall() {
    if (window.isSecureContext && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    if (isInstalled()) { markInstalled(); return; }
    window.addEventListener('appinstalled', () => { markInstalled(); hideBanner(); });
    if (isDismissed()) return;

    const ua = navigator.userAgent;
    const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/.test(ua);

    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      showBanner({
        text: 'Install Sonos Panel on this phone so it opens full screen.',
        button: 'Install',
        onButton: async () => {
          deferredPrompt.prompt();
          const choice = await deferredPrompt.userChoice.catch(() => null);
          deferredPrompt = null;
          if (choice && choice.outcome === 'accepted') hideBanner();
        }
      });
    });

    if (isIOS) {
      showBanner({
        text: 'To use this full screen: tap the Share button, then “Add to Home Screen”.',
        steps: null
      });
    } else if (isAndroid && !window.isSecureContext) {
      const origin = location.origin;
      showBanner({
        text: 'Install as a full-screen app? Chrome needs a one-time setting first, because the panel uses a plain http address.',
        button: 'How',
        steps: [
          'In Chrome’s address bar, open: chrome://flags',
          'Search for “insecure origins treated as secure”',
          `Turn it on and enter: ${origin}`,
          'Tap Relaunch, come back here, and tap Install'
        ]
      });
    }
  }

  let bannerEl = null;
  function hideBanner() {
    if (bannerEl) { bannerEl.remove(); bannerEl = null; }
  }
  function showBanner({ text, button, onButton, steps }) {
    hideBanner();
    bannerEl = document.createElement('div');
    bannerEl.className = 'installbanner';
    const msg = document.createElement('p');
    msg.className = 'installbanner__text';
    msg.textContent = text;
    bannerEl.appendChild(msg);

    let list = null;
    if (steps && steps.length) {
      list = document.createElement('ol');
      list.className = 'installbanner__steps';
      list.hidden = true;
      steps.forEach((s) => {
        const li = document.createElement('li');
        li.textContent = s;
        list.appendChild(li);
      });
      bannerEl.appendChild(list);
    }

    const row = document.createElement('div');
    row.className = 'installbanner__row';
    if (button) {
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'installbanner__btn installbanner__btn--primary';
      go.textContent = button;
      go.addEventListener('click', () => {
        if (onButton) onButton();
        else if (list) { list.hidden = !list.hidden; go.textContent = list.hidden ? button : 'Hide'; }
      });
      row.appendChild(go);
    }
    const later = document.createElement('button');
    later.type = 'button';
    later.className = 'installbanner__btn';
    later.textContent = 'Not now';
    later.addEventListener('click', hideBanner);
    const never = document.createElement('button');
    never.type = 'button';
    never.className = 'installbanner__btn';
    never.textContent = 'Don’t ask again';
    never.addEventListener('click', () => {
      try { localStorage.setItem(DISMISS_KEY, '1'); } catch (err) { /* private mode */ }
      hideBanner();
    });
    row.append(later, never);
    bannerEl.appendChild(row);
    appEl.appendChild(bannerEl);
  }

  init();
  return { isPhone, show, current: () => current };
})();

window.PhoneLayout = PhoneLayout;
