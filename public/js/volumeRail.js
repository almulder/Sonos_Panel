// volumeRail.js
//
// Turns the .volrail__track element into a drag-to-set vertical fader.
// Pointer events (not separate mouse/touch handlers) so this works the
// same with a finger on the wall panel and a mouse on a PC.
//
// Grab the thumb (or close to it) and drag: the volume follows while you
// drag. A touch further away doesn't jump there -- near the top that meant
// a whole group at full volume -- but moves a small step in that direction;
// dragging from there moves the level by as much as the finger moves.

const VolumeRail = (() => {
  const track = document.getElementById('volTrack');
  const fill = document.getElementById('volFill');
  const thumb = document.getElementById('volThumb');
  const valueLabel = document.getElementById('volValue');
  const muteBtn = document.getElementById('volMute');

  const STEP = 5;
  const MOVE_PX = 6; // less than this is a tap

  let value = null; // 0-100, null until known
  let muted = false;
  let drag = null; // { id, startPx, startValue, moved, near }
  let onChangeCallback = null; // (value) => void, while dragging and on release
  let onMuteCallback = null; // (muted) => void
  let onDragStartCallback = null; // () => void, called the moment the rail is grabbed

  function render() {
    const displayValue = muted || value === null ? 0 : value;
    // Vertical on the panel; the phone layout lays the same rail
    // across the bottom of the screen, so fill and thumb go sideways.
    if (isHorizontal()) {
      fill.style.height = '';
      thumb.style.bottom = '';
      fill.style.width = `${displayValue}%`;
      thumb.style.left = `${displayValue}%`;
    } else {
      fill.style.width = '';
      thumb.style.left = '';
      fill.style.height = `${displayValue}%`;
      thumb.style.bottom = `${displayValue}%`;
    }
    valueLabel.textContent = muted ? 'MUTE' : (value === null ? '--' : String(Math.round(value)));
    muteBtn.classList.toggle('is-muted', muted);
  }

  function isHorizontal() {
    return document.documentElement.classList.contains('phone');
  }

  // How far along the rail, in pixels from its low end.
  function along(e) {
    const rect = track.getBoundingClientRect();
    return isHorizontal()
      ? { px: e.clientX - rect.left, length: rect.width }
      : { px: rect.bottom - e.clientY, length: rect.height };
  }
  const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));

  function change(v) {
    if (muted) {
      muted = false;
      if (onMuteCallback) onMuteCallback(false);
    }
    if (v === value) { render(); return; }
    value = v;
    render();
    if (onChangeCallback) onChangeCallback(value);
  }

  track.addEventListener('pointerdown', (e) => {
    if (drag || value === null) return;
    const { px, length } = along(e);
    // Muted: the thumb is drawn at the bottom, the level is where it was.
    const thumbPx = ((muted ? 0 : value) / 100) * length;
    drag = {
      id: e.pointerId, startPx: px, startValue: muted ? 0 : value, before: value,
      moved: false, up: px > thumbPx, near: Math.abs(px - thumbPx) <= Math.max(30, length * 0.06)
    };
    track.setPointerCapture(e.pointerId);
    // Fired BEFORE any volume changes so the listener can snapshot
    // group member ratios (SnapshotGroupVolume) ahead of the drag.
    if (onDragStartCallback) {
      try { onDragStartCallback(); } catch (err) { /* never block the drag */ }
    }
  });

  track.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { px, length } = along(e);
    if (!drag.moved && Math.abs(px - drag.startPx) < MOVE_PX) return;
    drag.moved = true;
    change(clamp(drag.startValue + ((px - drag.startPx) / length) * 100));
  });

  function release(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (e.type === 'pointerup' && !d.moved && !d.near) {
      change(clamp(d.before + (d.up ? STEP : -STEP)));
    } else if (d.moved && onChangeCallback) {
      onChangeCallback(value); // the final level, whatever was sent on the way
    }
  }
  track.addEventListener('pointerup', release);
  track.addEventListener('pointercancel', release);
  track.addEventListener('lostpointercapture', release);

  muteBtn.addEventListener('click', () => {
    muted = !muted;
    render();
    if (onMuteCallback) onMuteCallback(muted);
  });

  render();

  return {
    // Set displayed value WITHOUT firing onChange (e.g. syncing from server)
    setValue(v) {
      if (drag) return; // don't fight the user's finger
      const n = Number(v);
      if (v === null || !Number.isFinite(n)) return;
      value = Math.max(0, Math.min(100, n));
      render();
    },
    // Nothing known yet: shows "--" and can't be moved.
    clear() {
      if (drag) return;
      value = null;
      render();
    },
    setMuted(m) {
      if (drag) return;
      muted = !!m;
      render();
    },
    isDragging: () => !!drag,
    getValue() {
      return value;
    },
    onDragStart(cb) {
      onDragStartCallback = cb;
    },
    onChange(cb) {
      onChangeCallback = cb;
    },
    onMute(cb) {
      onMuteCallback = cb;
    }
  };
})();

window.VolumeRail = VolumeRail;
