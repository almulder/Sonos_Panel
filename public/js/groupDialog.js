// groupDialog.js
//
// The "Group Rooms" dialog (v0.8.0), mimicking the official Sonos
// desktop app's layout in the panel's own dark theme: left pane shows
// what the clicked room is playing (that's what the group will hear),
// right pane is a checkbox list of every room, plus Party Mode.
//
// The room whose icon was tapped is ALWAYS the group coordinator --
// checked rooms join IT (POST /api/sonos/room/<anchor>/group-members),
// which replaces the old checkbox flow where the anchor was
// effectively an alphabetical lottery. Rooms living in other groups
// that aren't touched here stay exactly where they are.

const GroupDialog = (() => {
  const overlay = document.getElementById('groupDialog');
  const titleEl = document.getElementById('groupDialogTitle');
  const closeBtn = document.getElementById('groupDialogClose');
  const artEl = document.getElementById('groupDialogArt');
  const trackEl = document.getElementById('groupDialogTrack');
  const artistEl = document.getElementById('groupDialogArtist');
  const listEl = document.getElementById('groupDialogRooms');
  const partyBtn = document.getElementById('groupDialogParty');
  const doneBtn = document.getElementById('groupDialogDone');
  const cancelBtn = document.getElementById('groupDialogCancel');

  let anchor = null;   // the clicked room -- always the coordinator
  let busy = false;
  let startingMembers = null; // as the list was drawn; null = not drawn yet

  function setReady(ready) {
    doneBtn.disabled = !ready;
    partyBtn.disabled = !ready;
  }

  function titleCase(s) {
    return String(s || '').replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
  }

  async function gapi(path, options) {
    try {
      const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
      const data = await res.json();
      return res.ok || (data && data.error) ? data : { error: `the server answered ${res.status}` };
    } catch (err) {
      return { error: err.message };
    }
  }

  function isOpen() {
    return overlay && overlay.style.display !== 'none';
  }

  function renderRoomRow(room, checked, disabled) {
    const li = document.createElement('li');
    li.className = 'groupdialog__roomrow';
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.disabled = disabled;
    box.dataset.room = room.name;
    const name = document.createElement('span');
    name.textContent = titleCase(room.name) + (room.reachable === false ? ' (disconnected)' : '');
    label.appendChild(box);
    label.appendChild(name);
    li.appendChild(label);
    return li;
  }

  async function open(roomName) {
    if (!roomName) return;
    anchor = roomName;
    busy = false;
    startingMembers = null;
    setReady(false);
    doneBtn.textContent = 'Done';
    titleEl.textContent = 'Group Rooms';
    trackEl.textContent = '\u2026';
    artistEl.textContent = '';
    artEl.style.backgroundImage = '';
    artEl.textContent = '';
    listEl.innerHTML = '<li class="groupdialog__loading">Loading\u2026</li>';
    overlay.style.display = 'flex';

    // Left pane: what the group will play = the anchor's session.
    gapi(`/api/sonos/nowplaying/${encodeURIComponent(roomName)}`).then((np) => {
      if (!isOpen() || anchor !== roomName) return;
      if (np && np.title) {
        trackEl.textContent = np.title;
        artistEl.textContent = np.artist || '';
        if (np.albumArtUrl) artEl.style.backgroundImage = `url("${Art.small(np.albumArtUrl, 480)}")`;
        else artEl.textContent = np.title.charAt(0).toUpperCase();
      } else {
        trackEl.textContent = 'Nothing playing';
        artistEl.textContent = '';
        artEl.textContent = '\u266B';
      }
    });

    // Right pane: every room; anchor pinned first, checked and locked;
    // its current members pre-checked. Done stays off until it's there:
    // tapped before that, it used to mean "group with nobody".
    const data = await gapi('/api/sonos/rooms');
    if (!isOpen() || anchor !== roomName) return;
    const rooms = (data && data.rooms) || [];
    const anchorRoom = rooms.find((r) => r.name === roomName);
    if (data.error || !anchorRoom) {
      listEl.innerHTML = '<li class="groupdialog__loading">Couldn\'t load the rooms. Close this and try again.</li>';
      return;
    }
    listEl.innerHTML = '';
    const anchorRow = renderRoomRow(anchorRoom, true, true);
    if (rooms.some((r) => r.name !== roomName && r.coordinator === roomName)) anchorRow.appendChild(buildLeaveButton(roomName));
    listEl.appendChild(anchorRow);
    rooms
      .filter((r) => r.name !== roomName)
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((r) => listEl.appendChild(renderRoomRow(r, r.coordinator === roomName, r.reachable === false)));
    startingMembers = checkedMembers().join('\n');
    setReady(true);
  }

  // Takes the leading room out of its group: the others play on.
  function buildLeaveButton(roomName) {
    const btn = document.createElement('button');
    btn.className = 'groupdialog__leave';
    btn.textContent = 'Leave the group';
    btn.setAttribute('aria-label', `Take ${roomName} out of the group; the others play on`);
    btn.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      setReady(false);
      btn.disabled = true;
      btn.textContent = 'Leaving\u2026';
      const result = await gapi(`/api/sonos/room/${encodeURIComponent(roomName)}/ungroup`, { method: 'POST' });
      if (anchor !== roomName) return;
      busy = false;
      if (!result.error && result.reachable !== false) { close(); return; }
      setReady(true);
      btn.disabled = false;
      btn.textContent = 'Leave the group';
      trackEl.textContent = `Couldn't take ${titleCase(roomName)} out of the group`;
    });
    return btn;
  }

  function checkedMembers() {
    return [...listEl.querySelectorAll('input[type=checkbox]:checked')]
      .map((box) => box.dataset.room)
      .filter((n) => n && n !== anchor);
  }

  function close() {
    overlay.style.display = 'none';
    anchor = null;
  }

  async function applyDone() {
    if (busy || !anchor || startingMembers === null) return;
    const members = checkedMembers();
    if (members.join('\n') === startingMembers) { close(); return; } // nothing changed
    const forRoom = anchor;
    busy = true;
    doneBtn.textContent = 'Working\u2026';
    const result = await gapi(`/api/sonos/room/${encodeURIComponent(anchor)}/group-members`, {
      method: 'POST',
      body: JSON.stringify({ members })
    });
    if (anchor !== forRoom) return; // closed, or opened for another room
    doneBtn.textContent = 'Done';
    busy = false;
    if (result.error) {
      trackEl.textContent = /not answering/.test(result.error)
        ? `${titleCase(forRoom)} isn't answering, so nothing can join it`
        : "Couldn't change the group";
      return;
    }
    if (result.failed && result.failed.length > 0) {
      trackEl.textContent = `Didn't join: ${result.failed.map(titleCase).join(', ')}`;
      setTimeout(() => { if (anchor === forRoom) close(); }, 1800);
      return;
    }
    close();
  }

  if (closeBtn) closeBtn.addEventListener('click', close);
  if (cancelBtn) cancelBtn.addEventListener('click', close);
  if (overlay) overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  if (partyBtn) {
    partyBtn.addEventListener('click', () => {
      listEl.querySelectorAll('input[type=checkbox]').forEach((box) => { if (!box.disabled) box.checked = true; });
    });
  }
  if (doneBtn) doneBtn.addEventListener('click', applyDone);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) close();
  });

  return { open, close };
})();

window.GroupDialog = GroupDialog;
