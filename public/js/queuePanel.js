// queuePanel.js
//
// The "Up Next" queue panel (v0.7.0) plus the Play Now / Play Next /
// Add to Queue action sheet used by browse rows. Kept as its own module
// (same pattern as volumeRail/progressBar) so sonosView stays focused
// on sources/now-playing; sonosView opens this via window.QueuePanel.
//
// Everything talks to the /api/sonos/room/:room/queue* endpoints, which
// resolve the room's GROUP COORDINATOR server-side -- so opening the
// queue for a grouped member shows the group's real queue.

const QueuePanel = (() => {
  // v0.7.1: the queue lives INSIDE the source panel as a sibling tab
  // (SOURCES | QUEUE) instead of a full-screen modal -- it no longer
  // covers now-playing, it follows the focused room, and the corner
  // buttons stay uncluttered. Switching tabs preserves whatever browse
  // state the sources list was showing (it's hidden, not reset).
  const sourcePanelEl = document.getElementById('sourcePanel');
  const tabSources = document.getElementById('srcTabSources');
  const tabQueue = document.getElementById('srcTabQueue');
  const panel = document.getElementById('queueView');
  const titleEl = document.getElementById('queuePanelTitle');
  const itemsEl = document.getElementById('queuePanelItems');
  const saveBtn = document.getElementById('queueSaveBtn');
  const clearBtn = document.getElementById('queueClearBtn');
  const actions = document.getElementById('queueActions');
  const actionsLabel = document.getElementById('queueActionsLabel');
  const actionsCancel = document.getElementById('queueActionsCancel');

  let room = null;          // room the panel was opened for
  let lastKnownRoom = null; // last focus sonosView pushed to us (survives tab switches)
  // The part of the queue on screen: `items` are rows start+1, start+2, ...
  // of the `total`; `next` is where the following page starts. Changed
  // right on a tap, then checked against the speaker (see edit()).
  let state = null;
  let actionsPayload = null; // pending Play Now/Next/Add payload
  let refreshTimer = null;
  let refreshSeq = 0;       // a newer refresh, edit or room makes older answers void
  let edits = Promise.resolve(); // taps are sent one after another
  let editsPending = 0;
  let lastTouchAt = 0;      // someone is scrolling: don't move the list away
  const PAGE = 200;

  function titleCase(str) {
    return String(str || '').replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
  }

  async function qapi(path, options) {
    try {
      const res = await fetch(path, {
        headers: { 'Content-Type': 'application/json' },
        ...options
      });
      const data = await res.json().catch(() => null);
      if (!res.ok && !(data && data.error)) return { error: `the server answered ${res.status}` };
      return data || {};
    } catch (err) {
      return { error: err.message };
    }
  }

  function roomPath(suffix) {
    return `/api/sonos/room/${encodeURIComponent(room)}${suffix}`;
  }

  function isOpen() {
    return !!(sourcePanelEl && sourcePanelEl.classList.contains('sourcepanel--queue'));
  }

  function currentFocusedRoom() {
    // SonosView is a top-level `const` in a classic script -- a LEXICAL
    // global, not a window property. window.SonosView is therefore
    // always undefined (the v0.7.1 bug: every tab activation concluded
    // "no room focused"). Bare-identifier access reaches the lexical
    // global; try/catch guards the pre-load window, and lastKnownRoom
    // (pushed by sonosView on every focus change, including the boot
    // default) is the fallback of last resort.
    let r = null;
    try {
      // eslint-disable-next-line no-undef
      if (typeof SonosView !== 'undefined' && SonosView && SonosView.getFocusedRoom) {
        r = SonosView.getFocusedRoom();
      } else if (window.SonosView && window.SonosView.getFocusedRoom) {
        r = window.SonosView.getFocusedRoom();
      }
    } catch (err) { /* fall through to lastKnownRoom */ }
    if (typeof r === 'string' && r) return r;
    return lastKnownRoom;
  }

  function activateQueueTab() {
    sourcePanelEl.classList.add('sourcepanel--queue');
    tabQueue.classList.add('is-active');
    tabSources.classList.remove('is-active');
    const r = currentFocusedRoom();
    if (!r) {
      room = null;
      state = null;
      if (titleEl) titleEl.textContent = 'Up Next';
      itemsEl.innerHTML = '<li class="queuepanel__empty">Select a room to see its queue</li>';
      return;
    }
    showRoom(r);
  }

  function showRoom(name) {
    room = name;
    state = null;
    lastTouchAt = 0;
    itemsEl.innerHTML = '<li class="queuepanel__empty">Loading\u2026</li>';
    refresh();
  }

  function activateSourcesTab() {
    sourcePanelEl.classList.remove('sourcepanel--queue');
    tabSources.classList.add('is-active');
    tabQueue.classList.remove('is-active');
  }

  // Called by sonosView whenever room focus changes -- if the queue tab
  // is showing, it follows the newly focused room/group.
  function handleRoomFocused(newRoom) {
    if (newRoom) lastKnownRoom = newRoom; // record even when the tab is hidden
    if (!isOpen()) return;
    if (!newRoom) {
      room = null;
      state = null;
      itemsEl.innerHTML = '<li class="queuepanel__empty">Select a room to see its queue</li>';
      return;
    }
    if (newRoom === room) return;
    showRoom(newRoom);
  }

  // ---------------- Up Next panel ----------------

  const rowOf = (item) => state.start + state.items.indexOf(item) + 1;

  // Every change shows at once and is sent after the ones before it. Each
  // names the song's address too: if the queue changed meanwhile (another
  // screen, the Sonos app) the server finds the song again or says it's gone,
  // rather than touching whatever is in that row now.
  function edit(path, body) {
    refreshSeq += 1;
    editsPending += 1;
    render();
    const where = roomPath(path);
    edits = edits.then(async () => {
      const result = await qapi(where, { method: 'POST', body: JSON.stringify(body) });
      editsPending -= 1;
      if (result.error) notice(readable(result.error));
      if (editsPending === 0) scheduleRefresh();
    });
  }

  function readable(error) {
    if (/moved or is gone/.test(error)) return 'The queue changed meanwhile, so that was skipped.';
    return "The speaker didn't do that.";
  }

  let noticeTimer = null;
  function notice(text) {
    if (!titleEl) return;
    titleEl.textContent = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { noticeTimer = null; renderTitle(); }, 3500);
  }

  function removeItem(item) {
    const trackNo = rowOf(item);
    if (trackNo <= state.start) return; // already gone
    state.items.splice(trackNo - state.start - 1, 1);
    state.total -= 1;
    state.next -= 1;
    if (trackNo < state.currentTrackNo) state.currentTrackNo -= 1;
    edit('/queue/remove', { trackNo, uri: item.uri });
  }

  // `before`: the row it goes in front of, counted before the move.
  function moveItem(item, before) {
    const from = rowOf(item);
    if (from <= state.start || before === from || before === from + 1) return;
    if (before < 1 || before > state.total + 1) return;
    const to = before > from ? before - 1 : before;
    state.items.splice(from - state.start - 1, 1);
    // To a row that isn't loaded: the refresh that follows shows it there.
    if (to > state.start && to <= state.start + state.items.length + 1) state.items.splice(to - state.start - 1, 0, item);
    const cur = state.currentTrackNo;
    if (cur === from) state.currentTrackNo = to;
    else if (from < cur && to >= cur) state.currentTrackNo -= 1;
    else if (from > cur && to <= cur && cur > 0) state.currentTrackNo += 1;
    edit('/queue/move', { from, insertBefore: before, uri: item.uri });
  }

  function jumpTo(item) {
    const trackNo = rowOf(item);
    if (trackNo <= state.start) return;
    state.currentTrackNo = trackNo;
    edit('/queue/jump', { trackNo, uri: item.uri });
  }

  function rowEl(item, trackNo) {
    const li = document.createElement('li');
    li.className = 'queuepanel__item';
    if (trackNo === state.currentTrackNo) li.classList.add('is-current');
    li._item = item;

    // Drag handle -- pointer-based so it works on the wall tablets.
    // Drop ABOVE a row inserts before it (the inset highlight marks
    // the landing line); the up/down arrows remain as the precise
    // fallback.
    const grip = document.createElement('span');
    grip.className = 'queuepanel__grip';
    grip.textContent = '\u2016';
    grip.setAttribute('aria-label', 'Drag to reorder');
    grip.addEventListener('pointerdown', (e) => beginDrag(e, li, item));
    li.appendChild(grip);

    const art = document.createElement('div');
    art.className = 'queuepanel__art';
    if (item.albumArtUrl) Art.lazy(art, item.albumArtUrl);
    else art.textContent = (item.title || '?').charAt(0).toUpperCase();
    li.appendChild(art);

    const labels = document.createElement('div');
    labels.className = 'queuepanel__labels';
    const t = document.createElement('span');
    t.className = 'queuepanel__tracktitle';
    t.textContent = `${trackNo}. ${item.title || 'Unknown'}`;
    labels.appendChild(t);
    if (item.artist) {
      const a = document.createElement('span');
      a.className = 'queuepanel__trackartist';
      a.textContent = item.artist;
      labels.appendChild(a);
    }
    li.appendChild(labels);
    labels.addEventListener('click', () => jumpTo(item));

    const controls = document.createElement('div');
    controls.className = 'queuepanel__rowbtns';
    const mk = (label, aria, fn, kind) => {
      const btn = document.createElement('button');
      btn.className = `queuepanel__rowbtn queuepanel__rowbtn--${kind}`;
      btn.innerHTML = label;
      btn.setAttribute('aria-label', aria);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      return btn;
    };
    if (trackNo > 1) controls.appendChild(mk('&#8593;', 'Move up', () => moveItem(item, rowOf(item) - 1), 'move'));
    if (trackNo < state.total) controls.appendChild(mk('&#8595;', 'Move down', () => moveItem(item, rowOf(item) + 2), 'move'));
    const remove = mk('&#10005;', 'Remove from queue', () => removeItem(item), 'remove');
    controls.appendChild(remove);
    li.appendChild(controls);
    return li;
  }

  function renderTitle() {
    if (!titleEl || noticeTimer) return;
    const where = state && state.coordinator && state.coordinator !== room
      ? `${titleCase(room)} (Group: ${titleCase(state.coordinator)})`
      : titleCase(room);
    // Hardware-observed on S2: enabling shuffle physically reorders
    // Q:0 into the play order (and disabling restores the original
    // order), so the list below IS the play order. The label marks
    // the mode either way.
    const shuffleTag = state && state.shuffleOn ? ' \u00b7 Shuffle On' : '';
    titleEl.textContent = `Up Next on ${where}${shuffleTag}`;
  }

  function messageRow(text, extraClass) {
    const li = document.createElement('li');
    li.className = `queuepanel__empty${extraClass ? ` ${extraClass}` : ''}`;
    li.textContent = text;
    return li;
  }

  function render() {
    if (drag) { drag.renderAfter = true; return; } // not under a finger
    renderTitle();
    const scrollTop = itemsEl.scrollTop;
    itemsEl.innerHTML = '';
    if (!state || state.error) {
      itemsEl.appendChild(messageRow(state && state.error ? `Couldn't load the queue (${state.error})` : 'Nothing here'));
      return;
    }
    if (state.total === 0 || (state.items.length === 0 && state.next >= state.total)) {
      itemsEl.appendChild(messageRow('The queue is empty'));
      return;
    }
    if (state.start > 0) {
      const earlier = messageRow(`Load earlier (from ${Math.max(1, state.start - PAGE + 1)})`, 'queuepanel__more');
      earlier.addEventListener('click', () => loadMore(earlier, true));
      itemsEl.appendChild(earlier);
    }
    state.items.forEach((item, idx) => itemsEl.appendChild(rowEl(item, state.start + idx + 1)));
    if (state.next < state.total) {
      const more = messageRow(`Load more (${state.start + state.items.length} of ${state.total})`, 'queuepanel__more');
      more.addEventListener('click', () => loadMore(more, false));
      itemsEl.appendChild(more);
    }
    itemsEl.scrollTop = scrollTop;
  }

  // Rows [start, end) of the queue, page by page.
  async function fetchRange(where, start, end) {
    let result = null;
    for (let at = start; !result || (at < end && at < result.total);) {
      const page = await qapi(`${where}?start=${at}`);
      if (page.error) return page;
      const next = page.next || at + (page.items || []).length;
      result = { ...page, start, next, items: (result ? result.items : []).concat(page.items || []) };
      if (next <= at) break;
      at = next;
    }
    return result;
  }

  let loadingMore = false;
  async function loadMore(row, earlier) {
    if (loadingMore || editsPending > 0) return;
    loadingMore = true;
    row.textContent = 'Loading\u2026';
    refreshSeq += 1;
    const seq = refreshSeq;
    const from = earlier ? Math.max(0, state.start - PAGE) : state.next;
    const page = await fetchRange(roomPath('/queue'), from, earlier ? state.start : from + 1);
    loadingMore = false;
    scheduleRefresh(); // one that was on its way was cancelled above
    if (seq !== refreshSeq) { render(); return; }
    if (!page.error) {
      const heightBefore = itemsEl.scrollHeight;
      const topBefore = itemsEl.scrollTop;
      if (earlier) {
        state.items = page.items.slice(0, state.start - from).concat(state.items);
        state.start = from;
      } else {
        state.items = state.items.concat(page.items);
        state.next = page.next;
        state.total = page.total;
      }
      render();
      if (earlier) itemsEl.scrollTop = topBefore + (itemsEl.scrollHeight - heightBefore); // same songs stay in view
    } else {
      render();
    }
  }

  // Everything drawn from the queue answer; the same answer isn't drawn twice.
  const drawn = (s) => (s && !s.error
    ? JSON.stringify([s.start, s.next, s.total, s.currentTrackNo, s.shuffleOn, s.coordinator, s.items.map((i) => [i.uri, i.title, i.artist, i.albumArtUrl])])
    : null);

  async function refresh() {
    if (!room || editsPending > 0) return;
    if (drag) { drag.refreshAfter = true; return; } // the dragged song has to stay in the list
    refreshSeq += 1;
    const seq = refreshSeq;
    const where = roomPath('/queue');
    const before = state && !state.error ? state : null;
    // As much as is on screen now, instead of collapsing back to one page.
    let next = await fetchRange(where, before ? before.start : 0, before ? before.start + before.items.length : 1);
    if (seq !== refreshSeq) return;
    // The song that's playing is somewhere else: start a little before it.
    const cur = next.error ? 0 : next.currentTrackNo;
    const browsing = Date.now() - lastTouchAt < 20000;
    // Another, shorter queue: it ends before the rows that were on screen.
    const pastEnd = !next.error && next.items.length === 0 && next.total > 0;
    if (pastEnd || (cur > 0 && (cur <= next.start || cur > next.next) && !browsing)) {
      const around = await fetchRange(where, Math.max(0, cur - 21), Math.max(1, cur));
      if (seq !== refreshSeq) return;
      if (!around.error) next = around;
    }
    if (drag) { drag.refreshAfter = true; return; }
    // One missed answer is no reason to throw a good list away.
    if (next.error && before) return;
    const moved = !before || before.currentTrackNo !== next.currentTrackNo || before.start !== next.start;
    // The rows on screen belong to the items in `state`: the same answer again
    // must not replace those, or every tap would be for a song it can't find.
    if (!before || drawn(before) !== drawn(next)) {
      state = next;
      render();
    }
    if (moved && !browsing) showCurrent();
  }

  function showCurrent() {
    const row = itemsEl.querySelector('.is-current');
    if (!row || drag) return;
    const list = itemsEl.getBoundingClientRect();
    const own = row.getBoundingClientRect();
    itemsEl.scrollTop += own.top - list.top - (list.height - own.height) / 2;
  }

  // Kept for compatibility with anything still calling open()/close().
  function open() { activateQueueTab(); }
  function close() { activateSourcesTab(); }

  // ---------------- Drag reorder ----------------
  // Drop on a row: goes above it; on the lower half of the last row: below.
  let drag = null; // { item, li, id, y, x, over, below, frame, renderAfter, refreshAfter }

  function beginDrag(e, li, item) {
    if (drag) return;
    e.preventDefault();
    e.stopPropagation();
    drag = { item, li, id: e.pointerId, x: e.clientX, y: e.clientY, over: null, below: false, renderAfter: false, refreshAfter: false };
    li.classList.add('is-dragging');
    document.addEventListener('pointermove', onDragMove);
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);
    drag.frame = requestAnimationFrame(dragScroll);
  }

  function markTarget() {
    const el = document.elementFromPoint(drag.x, drag.y);
    let target = el && el.closest ? el.closest('.queuepanel__item') : null;
    if (target === drag.li || !itemsEl.contains(target)) target = null;
    let below = false;
    if (target && state.items[state.items.length - 1] === target._item) {
      const rect = target.getBoundingClientRect();
      below = drag.y > rect.top + rect.height / 2;
    }
    if (target === drag.over && below === drag.below) return;
    if (drag.over) drag.over.classList.remove('is-drop-target', 'is-drop-below');
    drag.over = target;
    drag.below = below;
    if (target) target.classList.add(below ? 'is-drop-below' : 'is-drop-target');
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    markTarget();
  }

  // Near the top or bottom edge the list scrolls along.
  function dragScroll() {
    if (!drag) return;
    const list = itemsEl.getBoundingClientRect();
    const EDGE = 48;
    let by = 0;
    if (drag.y < list.top + EDGE) by = -Math.ceil((list.top + EDGE - drag.y) / 6);
    else if (drag.y > list.bottom - EDGE) by = Math.ceil((drag.y - list.bottom + EDGE) / 6);
    if (by) {
      itemsEl.scrollTop += Math.max(-16, Math.min(16, by));
      markTarget();
    }
    drag.frame = requestAnimationFrame(dragScroll);
  }

  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', endDrag);
    document.removeEventListener('pointercancel', endDrag);
    cancelAnimationFrame(d.frame);
    d.li.classList.remove('is-dragging');
    if (d.over) d.over.classList.remove('is-drop-target', 'is-drop-below');
    lastTouchAt = Date.now();
    if (e.type === 'pointerup' && d.over && state && !state.error && state.items.includes(d.item) && state.items.includes(d.over._item)) {
      moveItem(d.item, rowOf(d.over._item) + (d.below ? 1 : 0));
    }
    if (d.renderAfter) render();
    if (d.refreshAfter) scheduleRefresh();
  }

  // Debounced external refresh -- queue events can arrive in bursts
  // (one per track during an album add). A long playlist keeps them coming
  // for minutes, so not later than a few seconds after the first one.
  const REFRESH_AT_LATEST_MS = 4000;
  let refreshBy = 0;
  let refreshingSince = 0;
  function scheduleRefresh() {
    if (!isOpen()) return;
    const now = Date.now();
    if (!refreshBy) refreshBy = now + REFRESH_AT_LATEST_MS;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(scheduledRefresh, Math.max(0, Math.min(400, refreshBy - now)));
  }
  async function scheduledRefresh() {
    refreshBy = 0;
    // Starting over every time would never finish on a slow speaker.
    if (Date.now() - refreshingSince < 10000) { scheduleRefresh(); return; }
    const since = Date.now();
    refreshingSince = since;
    try { await refresh(); } finally { if (refreshingSince === since) refreshingSince = 0; }
  }

  // Only for the room on screen, or the one leading its group: every other
  // room's song changes used to reload this list too.
  function concernsUs(name) {
    return !name || !state || state.error || name === room || name === state.coordinator;
  }
  function handleQueueChanged(name) { if (concernsUs(name)) scheduleRefresh(); }
  function handleNowPlayingChanged(name) { if (concernsUs(name)) scheduleRefresh(); }

  // ---------------- Play Now / Next / Add action sheet ----------------

  let sheetSeq = 0;
  let actionBusy = false;

  function showActions(payload) {
    sheetSeq += 1;
    actionBusy = false;
    actionsPayload = payload;
    actionsLabel.textContent = payload.label || '';
    actions.style.display = 'flex';
  }

  function hideActions() {
    sheetSeq += 1;
    actions.style.display = 'none';
    actionsPayload = null;
  }

  function describeQueued(result, mode) {
    const n = (v) => Number(v).toLocaleString();
    if (result.capped) return `${mode === 'now' ? 'Playing' : 'Adding'} the first ${n(result.queued)} of ${n(result.total)} songs`;
    if (result.background) return `Adding ${n(result.queued)} songs \u2713`;
    return `Queued ${n(result.queued)} song${result.queued === 1 ? '' : 's'} \u2713`;
  }

  async function runAction(mode) {
    if (!actionsPayload || actionBusy) return;
    actionBusy = true;
    const seq = sheetSeq;
    const { room: r, uri, metadata, containerId } = actionsPayload;
    actionsLabel.textContent = 'Working\u2026';
    const result = await qapi(`/api/sonos/room/${encodeURIComponent(r)}/queue/add`, {
      method: 'POST',
      body: JSON.stringify({ mode, uri, metadata, containerId })
    });
    if (isOpen()) scheduleRefresh();
    if (seq !== sheetSeq) return; // closed, or opened for another song
    actionsLabel.textContent = result.error
      ? `Couldn't queue that${/nothing playable/.test(result.error) ? ': there is nothing playable in it' : ''}`
      : describeQueued(result, mode);
    setTimeout(() => { if (seq === sheetSeq) hideActions(); }, result.error || result.capped ? 2500 : 900);
  }

  // ---------------- Wiring ----------------

  if (tabQueue) tabQueue.addEventListener('click', activateQueueTab);
  if (tabSources) tabSources.addEventListener('click', activateSourcesTab);
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (!room) return;
      const where = roomPath('/queue/clear');
      SonosView.confirm('Clear the whole queue?', async () => {
        const result = await qapi(where, { method: 'POST' });
        if (result.error) notice("Couldn't clear the queue.");
        else state = null;
        await refresh();
      });
    });
  }
  if (saveBtn) {
    saveBtn.addEventListener('click', () => window.PasscodeLock.require(() => {
      if (!room) return;
      const where = roomPath('/save-queue');
      SonosView.askName('Save queue as playlist', `${titleCase(room)} queue`, 'Save', async (title) => {
        const result = await qapi(where, { method: 'POST', body: JSON.stringify({ title }) });
        if (result.error) throw new Error(result.error);
        notice(`Saved "${title}"`);
      });
    }));
  }
  ['pointerdown', 'wheel', 'touchmove'].forEach((type) => {
    itemsEl.addEventListener(type, () => { lastTouchAt = Date.now(); }, { passive: true });
  });
  if (actions) {
    actions.addEventListener('click', (e) => { if (e.target === actions) hideActions(); });
    actions.querySelectorAll('.queueactions__btn[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => runAction(btn.getAttribute('data-mode')));
    });
  }
  if (actionsCancel) actionsCancel.addEventListener('click', hideActions);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && actions && actions.style.display !== 'none') hideActions();
  });

  return { open, close, isOpen, hideActions, refreshIfOpen: scheduleRefresh, handleQueueChanged, handleNowPlayingChanged, handleRoomFocused, showActions };
})();

window.QueuePanel = QueuePanel;
