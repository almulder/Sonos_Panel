// recordView.js
//
// The record player shown by Full Screen and the screensaver: a turning
// record with the album cover as its label, the needle on the grooves
// while it plays, and the blurred cover behind it all. A tap on it shows
// the cover big instead; another tap, the record again. That pick is kept
// per screen (localStorage) and shared by every record view on the page.
// Drawing and motion come from Skypane's music screensaver (record-drawing.js
// and record.css, Skypane 3.1.149), made for Chrome 95 on a slow wall tablet:
//   - while it plays only transforms change, on layers of their own
//     (.np-rd the record, .np-ra the arm); no filter on anything that moves
//   - the light (.np-rs) stands still over the turning record
//   - start and stop: the wrapper (.np-rw) turns 120 degrees in 1.2 s with
//     the spin, so it speeds up and coasts (class "on" = playing)
//   - the background is drawn once per cover into a 64x40 canvas, solid
//     (its dimming drawn in), and stretched; a live CSS blur or a
//     see-through layer would be worked out again every frame
//   - one turn in 6 s, not a real record's 1.8 s: smaller steps per frame
//   - the arm's layer is cut to the arm, not the whole record's size
//   (the lighter drawing from Skypane 3.1.150/3.1.151)
//   - a cover shows only after it loaded, so a broken one never leaves an
//     empty box; until then (or with no cover) the record has a plain label.

const RecordView = (() => {
  const VIEW_KEY = 'sonosPanel.recordView'; // "record" | "cover"
  let bigCover = false;
  try { bigCover = localStorage.getItem(VIEW_KEY) === 'cover'; } catch (err) { /* private mode */ }
  const views = [];

  const rings = (a) => a.map((r) => `M${47 - r} 53a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join('');
  const DISC = '<i class="np-rs0"></i><div class="np-rw"><div class="np-rd"><svg viewBox="3 9 88 88"><circle cx="47" cy="53" r="44" class="np-r0"/>'
    + `<path d="${rings([42.4, 41.2, 40, 38.8, 37.6, 33.8, 32.6, 31.4, 30.2, 29, 25.2, 24, 22.8, 21.6, 20.4, 19.2])}" class="np-rg"/><path d="${rings([41.8, 40.6, 39.4, 38.2, 33.2, 32, 30.8, 29.6, 24.6, 23.4, 22.2, 21, 19.8])}" class="np-rg np-rg2"/>`
    + `<path d="${rings([35.7, 27.1, 17.6])}" class="np-rgap"/>`
    + '<path d="M47 14.5a38.5 38.5 0 0 1 33 18.7M20.5 72a32.6 32.6 0 0 0 17 12.2M68 71a27.8 27.8 0 0 1-9 7.2M25 45.5a23.2 23.2 0 0 1 8-11" class="np-rm"/>'
    + '<circle cx="47" cy="53" r="15" class="np-rl"/><circle cx="47" cy="53" r="12.8" class="np-rl1"/>'
    + '<path d="M39.5 45.2h15M41.8 48h10.4M40.5 60h5M48.5 60h5M42.5 62.8h9" class="np-rl3"/></svg><i class="np-rc"></i></div></div>'
    + '<i class="np-rs"></i><i class="np-rh"></i><svg class="np-ra" viewBox="60 0 40 66"><path d="M88.6 9.2L76 49.4l-7 7.4" class="np-ra4"/><circle cx="86" cy="13" r="6.6" class="np-ra0"/>'
    + '<path d="M86 13L88.6 5.6" class="np-ra5"/><path d="M86 13L74.4 47.2l-4.2 4.6" class="np-ra2"/><circle cx="86" cy="13" r="3" class="np-ra1"/>'
    + '<g transform="rotate(42 70.2 51.8)"><rect x="67.9" y="50.4" width="4.6" height="8.4" rx="1" class="np-ra3"/><path d="M69.2 58.2h2" class="np-ra6"/><path d="M72.4 52.2l2.6-.9" class="np-ra7"/></g></svg>';

  // The blurred cover: drawn once into a tiny canvas, then stretched by CSS.
  function drawBlur(cv, img) {
    const x = cv.getContext && cv.getContext('2d', { alpha: false });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!x || !w || !h) return;
    // Drawn larger inside the canvas (not a canvas larger than the screen):
    // the blur's soft edges fall outside it.
    const k = Math.max(cv.width / w, cv.height / h) * 1.4;
    const W = w * k;
    const D = h * k;
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.fillStyle = '#07060f';
    x.fillRect(0, 0, cv.width, cv.height);
    if ('filter' in x) x.filter = 'blur(3px) saturate(1.7)';
    x.drawImage(img, (cv.width - W) / 2, (cv.height - D) / 2, W, D);
    if ('filter' in x) x.filter = 'none';
    // Taken down a third, colours kept: the words stay readable over a bright cover.
    x.globalCompositeOperation = 'multiply';
    x.fillStyle = '#a8a8a8';
    x.fillRect(0, 0, cv.width, cv.height);
    x.globalCompositeOperation = 'source-over';
    // Its dimming drawn in too (it was opacity 0.55 in CSS): a solid picture
    // the tablet just copies, instead of a see-through one it has to blend
    // with the page under it on every frame of the turning record.
    x.fillStyle = 'rgba(7, 6, 15, 0.45)';
    x.fillRect(0, 0, cv.width, cv.height);
  }

  function mk(tag, cls) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }

  // opts.tappable: a tap switches record <-> big cover (the screensaver
  // leaves taps to wake the screen instead).
  function create(opts = {}) {
    const root = mk('div', 'rv');
    const rec = mk('div', 'rv__record np');
    rec.innerHTML = DISC;
    const label = mk('img', 'rv__label');
    label.alt = '';
    label.hidden = true;
    rec.querySelector('.np-rc').appendChild(label);
    const cover = mk('img', 'rv__cover');
    cover.alt = '';
    cover.hidden = true;
    root.appendChild(rec);
    root.appendChild(cover);
    const bg = mk('canvas', 'rv__bg is-off');
    bg.width = 64;
    bg.height = 40;

    const v = { root, bg, rec, cover, label, url: null, ok: false, playing: false };

    function layout() {
      bg.classList.toggle('is-off', !v.ok);
      label.hidden = !v.ok;
      cover.hidden = !v.ok || !bigCover;
      rec.hidden = v.ok && bigCover;
      root.classList.toggle('is-tappable', !!opts.tappable && v.ok);
    }
    v.layout = layout;

    cover.onload = () => {
      if (cover.getAttribute('src') !== v.url) return;
      v.ok = true;
      drawBlur(bg, cover);
      layout();
    };
    cover.onerror = () => {
      v.ok = false;
      layout();
    };

    if (opts.tappable) {
      root.addEventListener('click', (e) => {
        if (!v.ok) return; // no cover: nothing to switch to, the tap goes on as anywhere
        e.stopPropagation();
        bigCover = !bigCover;
        try { localStorage.setItem(VIEW_KEY, bigCover ? 'cover' : 'record'); } catch (err) { /* private mode */ }
        views.forEach((o) => o.layout());
      });
    }

    // url: the cover's address, or null. playing: the record turns.
    v.set = (url, playing) => {
      const src = url ? Art.small(url, 640) : null;
      if (src !== v.url) {
        v.url = src;
        v.ok = false;
        if (src) {
          cover.src = src;
          label.src = src;
        } else {
          cover.removeAttribute('src');
          label.removeAttribute('src');
        }
        layout();
      }
      if (playing !== v.playing) {
        v.playing = playing;
        rec.classList.toggle('on', playing);
      }
    };

    layout();
    views.push(v);
    return v;
  }

  // The clock and date in the corner of both views.
  // Worked out once a minute (it shows minutes only), not on every call.
  let clockMinute = -1;
  let clockCache = null;
  function clockText() {
    const minute = Math.floor(Date.now() / 60000);
    if (minute === clockMinute && clockCache) return clockCache;
    const d = new Date();
    clockMinute = minute;
    clockCache = {
      time: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      date: d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
    };
    clockCache.html = `${clockCache.time}<span>${clockCache.date}</span>`;
    return clockCache;
  }

  return { create, clockText };
})();
