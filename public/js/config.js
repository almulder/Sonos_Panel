// config.js
//
// Fetches app-wide config from the server once at boot (accent color,
// screensaver timeout, extra tabs) and caches it. Other modules
// (theme.js, tabs.js, screensaver.js) read from here rather than each
// making their own request -- one network round-trip instead of several,
// and one place to fall back to sane defaults if the request fails.

const AppConfig = (() => {
  const DEFAULTS = {
    color: '#e8a33d',
    screensaverTimeoutMs: 600000,
    tabs: []
  };

  let cached = null;

  async function fetchJson() {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function load() {
    if (cached) return cached;
    try {
      const data = await fetchJson();
      // Quiet attribution + version in the lower-left corner.
      const buildTag = document.getElementById('buildTag');
      if (buildTag && data.version) buildTag.textContent = `Created by almulder \u00b7 v${data.version}`;
      cached = {
        passcodeEnabled: !!data.passcodeEnabled,
        raw: JSON.stringify(data),
        color: typeof data.color === 'string' ? data.color : DEFAULTS.color,
        // 0 = never
        screensaverTimeoutMs: data.screensaverTimeoutMs >= 0 ? Number(data.screensaverTimeoutMs) : DEFAULTS.screensaverTimeoutMs,
        tabs: Array.isArray(data.tabs) ? data.tabs : DEFAULTS.tabs
      };
    } catch (err) {
      // Config fetch failing shouldn't break the app -- fall back to
      // sane defaults and carry on with just the Sonos tab.
      return { ...DEFAULTS }; // not kept: the next one to ask tries again
    }
    return cached;
  }

  // True when the server's settings are no longer the ones this page was
  // built with (another colour, another tab, a new version).
  async function changed() {
    try {
      const data = await fetchJson();
      if (window.PasscodeLock) window.PasscodeLock.setEnabled(data.passcodeEnabled);
      return !cached || cached.raw !== JSON.stringify(data);
    } catch (err) {
      return false;
    }
  }

  return { load, changed };
})();

// Before reloading the page: does the server answer?
window.serverIsUp = async () => {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch('/api/config', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch (err) {
    return false;
  }
};
