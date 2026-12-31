// progressBar.js
//
// Small factory used by the Sonos now-playing view to render a
// progress bar (elapsed time / track / remaining time), ticking locally
// between server polls so it doesn't visibly jump every 2 seconds.

// With a trackEl and onSeek the bar can also be tapped or dragged: it follows
// the finger, and onSeek gets the second it was let go at.
function createProgressBar({ elapsedEl, remainingEl, fillEl, trackEl, onSeek }) {
  let position = 0;
  let duration = 0;
  let playing = false;
  let tickTimer = null;
  let dragged = null; // where the finger is, in seconds
  let heldUntil = 0; // just jumped: the speaker may still report the old place

  function formatTime(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function render() {
    const at = dragged === null ? position : dragged;
    // Only what changed is written, and the bar moves by transform: no
    // layout, and only the small strip is drawn again.
    const el = formatTime(at);
    const rem = duration > 0 ? `-${formatTime(duration - at)}` : '-0:00';
    if (elapsedEl.textContent !== el) elapsedEl.textContent = el;
    if (remainingEl.textContent !== rem) remainingEl.textContent = rem;
    const part = duration > 0 ? Math.min(1, at / duration) : 0;
    const tf = `scaleX(${part.toFixed(4)})`;
    if (fillEl.style.transform !== tf) fillEl.style.transform = tf;
    if (trackEl) trackEl.classList.toggle('is-seekable', duration > 0);
  }

  function startTicking() {
    stopTicking();
    tickTimer = setInterval(() => {
      if (playing && duration > 0 && position < duration) {
        position += 1;
        render();
      }
    }, 1000);
  }

  function stopTicking() {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = null;
  }

  if (trackEl && onSeek) {
    const secondAt = (e) => {
      const box = trackEl.getBoundingClientRect();
      const part = box.width > 0 ? (e.clientX - box.left) / box.width : 0;
      // Not the very end: that would be the next song.
      return Math.min(Math.max(0, part) * duration, Math.max(0, duration - 1));
    };
    const letGo = () => { dragged = null; render(); };
    trackEl.addEventListener('pointerdown', (e) => {
      if (!(duration > 0) || (e.button !== undefined && e.button > 0)) return;
      try { trackEl.setPointerCapture(e.pointerId); } catch (err) { /* mouse left already */ }
      dragged = secondAt(e);
      render();
    });
    trackEl.addEventListener('pointermove', (e) => {
      if (dragged === null) return;
      dragged = secondAt(e);
      render();
    });
    trackEl.addEventListener('pointerup', (e) => {
      if (dragged === null) return;
      const from = position;
      position = Math.floor(secondAt(e));
      heldUntil = Date.now() + 1500;
      letGo();
      onSeek(position, () => { heldUntil = 0; position = from; render(); });
    });
    trackEl.addEventListener('pointercancel', letGo);
    // In full screen a tap elsewhere closes it; one on the bar doesn't.
    trackEl.addEventListener('click', (e) => e.stopPropagation());
  }

  return {
    // Called whenever fresh data arrives from the server -- resyncs the
    // displayed position so local ticking doesn't drift.
    update(newPosition, newDuration, newPlaying) {
      const sameSong = duration > 0 && duration === (newDuration || 0);
      if (!sameSong) dragged = null;
      if (!sameSong || Date.now() >= heldUntil) position = newPosition || 0;
      duration = newDuration || 0;
      playing = !!newPlaying;
      render();
      if (playing) startTicking();
      else stopTicking();
    },
    // Optimistic play/pause: start/stop the ticker from where it is now.
    // (update() with the last server position would jump back, since
    // that can be many seconds old.)
    setPlaying(newPlaying) {
      playing = !!newPlaying;
      if (playing) startTicking();
      else stopTicking();
    }
  };
}
