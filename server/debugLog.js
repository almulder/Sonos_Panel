// server/debugLog.js
//
// One line per event to the container log (docker logs), with the local time
// so a line can be matched to what was heard. The last few hundred are also
// kept in memory for getEntries().

const MAX_ENTRIES = 300;
let entries = [];

function stamp() {
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function log(level, scope, message) {
  const entry = {
    time: new Date().toISOString(),
    level, // 'info' | 'warn' | 'error'
    scope, // e.g. 'sonos', 'server'
    message: String(message)
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();

  const line = `${stamp()} [${scope}] ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);

  return entry;
}

function getEntries() {
  return entries;
}

module.exports = {
  log,
  getEntries,
  info: (scope, message) => log('info', scope, message),
  warn: (scope, message) => log('warn', scope, message),
  error: (scope, message) => log('error', scope, message)
};
