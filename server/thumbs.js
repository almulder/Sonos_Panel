// server/thumbs.js
//
// Small copies of cover pictures. A list row shows a cover 44 pixels wide,
// but the files behind them are often 1000 x 1000 and close to a megabyte;
// a page of 200 rows cost a tablet tens of megabytes. Asking for a picture
// with ?w= (see WIDTHS) gets a small JPEG, made once with ffmpeg and kept in
// DATA_DIR/thumbs. Without ffmpeg, or for a picture it can't read, the
// caller sends the original.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const debugLog = require('./debugLog');
const transcoder = require('./transcoder');

const DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'thumbs');
// Only these, so nobody can fill the disk by asking for every size.
// 640: the now-playing card, Full Screen's record and the screensaver.
const WIDTHS = [160, 480, 640];
const CAP_BYTES = 400 * 1024 * 1024;
const TIMEOUT_MS = 10000;
const MAX_CONCURRENT = 3;

// file name -> { size, at }, oldest use first.
const index = new Map();
let bytes = 0;
let ready = null;

function init() {
  if (ready) return ready;
  ready = (async () => {
    await fs.promises.mkdir(DIR, { recursive: true });
    const found = [];
    for (const name of await fs.promises.readdir(DIR)) {
      try {
        const st = await fs.promises.stat(path.join(DIR, name));
        if (/^[a-f0-9]{40}\.jpg$/.test(name)) found.push({ name, size: st.size, at: st.mtimeMs });
        else await fs.promises.rm(path.join(DIR, name), { force: true }); // left by a stop halfway
      } catch (err) { /* gone meanwhile */ }
    }
    found.sort((a, b) => a.at - b.at).forEach((f) => { index.set(f.name, f.size); bytes += f.size; });
    trim();
  })().catch((err) => debugLog.warn('art', `Small covers can't be kept (${err.message}); sending full-size ones`));
  return ready;
}

function trim() {
  for (const [name, size] of index) {
    if (bytes <= CAP_BYTES) return;
    index.delete(name);
    bytes -= size;
    fs.rm(path.join(DIR, name), { force: true }, () => {});
  }
}

let running = 0;
const waiting = [];
function slot() {
  if (running < MAX_CONCURRENT) { running += 1; return Promise.resolve(); }
  return new Promise((resolve) => waiting.push(resolve));
}
function done() {
  const next = waiting.shift();
  if (next) next(); else running -= 1;
}

function shrink(input, width) {
  return new Promise((resolve, reject) => {
    const proc = spawn(transcoder.FFMPEG, ['-hide_banner', '-v', 'error', '-i', 'pipe:0', '-frames:v', '1',
      '-vf', `scale='min(${width},iw)':-2`, '-pix_fmt', 'yuvj420p', '-q:v', '4', '-f', 'mjpeg', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => proc.kill('SIGKILL'), TIMEOUT_MS);
    const out = [];
    proc.stdout.on('data', (d) => out.push(d));
    proc.stdin.on('error', () => {}); // it may stop reading early
    proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      if (code === 0 && buf.length > 0) resolve(buf); else reject(new Error(`ffmpeg exited ${code}`));
    });
    proc.stdin.end(input);
  });
}

const inFlight = new Map();
const failed = new Set(); // pictures ffmpeg can't read: don't try each time

function widthOf(query) {
  const w = Number(query && query.w);
  return WIDTHS.includes(w) ? w : null;
}

// Path of the small copy, or null when there is none to be had. `key` names
// the picture AND its version; `read` gives its bytes, only called when the
// copy doesn't exist yet.
async function get(key, width, read) {
  if (!width || !transcoder.hasFfmpeg()) return null;
  await init();
  const name = `${crypto.createHash('sha1').update(`${key}\n${width}`).digest('hex')}.jpg`;
  if (failed.has(name)) return null;
  const file = path.join(DIR, name);
  if (index.has(name)) {
    const size = index.get(name);
    index.delete(name);
    index.set(name, size);
    return file;
  }
  if (!inFlight.has(name)) {
    inFlight.set(name, (async () => {
      await slot();
      try {
        const buf = await shrink(await read(), width);
        await fs.promises.writeFile(`${file}.part`, buf);
        await fs.promises.rename(`${file}.part`, file);
        index.set(name, buf.length);
        bytes += buf.length;
        trim();
        return file;
      } catch (err) {
        if (failed.size > 5000) failed.clear();
        failed.add(name);
        return null;
      } finally {
        done();
      }
    })().finally(() => inFlight.delete(name)));
  }
  return inFlight.get(name);
}

// Same, for a picture on disk.
async function forFile(abs, width) {
  if (!width) return null;
  try {
    const st = await fs.promises.stat(abs);
    return await get(`${abs}\n${Math.round(st.mtimeMs)}\n${st.size}`, width, () => fs.promises.readFile(abs));
  } catch (err) {
    return null;
  }
}

// A copy that turned out to be gone (someone emptied the folder): made again
// the next time it's asked for.
function forget(file) {
  const name = path.basename(file);
  if (!index.has(name)) return;
  bytes -= index.get(name);
  index.delete(name);
}

module.exports = { init, widthOf, get, forFile, forget };
