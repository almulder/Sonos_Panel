// pullRefresh.js
//
// Pull-down-to-refresh for kiosk browsers with no visible chrome
// (v0.15.0). Deliberately arms ONLY when the touch starts in the top
// strip of the screen (the tab-bar zone) so it can never fight the
// scrolling room/source/queue lists below; drag down past the
// threshold and the page reloads. Touch-only by design -- desktop
// browsers have F5.
(() => {
  const el = document.getElementById('pullRefresh');
  const ARM_ZONE_PX = 56;
  const THRESHOLD_PX = 90;
  let armed = false;
  let startY = null;
  let pulled = 0;

  // With no tab bar (no extra tabs configured) that strip is the top of
  // the now-playing card and the volume rail instead: only the very top
  // edge arms, and never on a control.
  const SINGLE_TAB_ARM_ZONE_PX = 20;

  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    const singleTab = !!document.querySelector('.app--single-tab');
    if (singleTab && e.target.closest && e.target.closest('button, input, .volrail')) return;
    if (t && t.clientY <= (singleTab ? SINGLE_TAB_ARM_ZONE_PX : ARM_ZONE_PX)) {
      armed = true;
      startY = t.clientY;
      pulled = 0;
    }
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!armed || !e.touches[0]) return;
    pulled = Math.max(0, e.touches[0].clientY - startY);
    if (el && pulled > 8) {
      el.style.display = 'flex';
      el.style.transform = `translateX(-50%) translateY(${Math.min(pulled * 0.5, 72)}px)`;
      el.classList.toggle('is-ready', pulled >= THRESHOLD_PX);
    }
  }, { passive: true });

  function reset() {
    if (!el) return;
    el.style.display = 'none';
    el.style.transform = '';
    el.classList.remove('is-ready', 'is-loading');
  }
  async function finish(e) {
    if (!armed) return;
    const go = pulled >= THRESHOLD_PX && e.type === 'touchend';
    armed = false;
    startY = null;
    pulled = 0;
    if (!go) { reset(); return; }
    if (el) el.classList.add('is-loading');
    // With the server down (an update, say) a reload would end on the
    // browser's error page, which a wall panel can't get away from.
    if (await window.serverIsUp()) window.location.reload();
    else reset();
  }
  document.addEventListener('touchend', finish);
  document.addEventListener('touchcancel', finish);
})();
