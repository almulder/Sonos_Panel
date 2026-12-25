// server/textFold.js
//
// Text as people type it: no difference between capitals, accents, curly and
// straight quotes, or the many kinds of hyphen. An apostrophe counts for
// nothing at all, so "dont stop" finds "Don’t Stop". Used for the search
// column of the library index and for whatever is typed into a search box.

// Raise this when fold() changes: the search column is then filled again.
const FOLD_VERSION = 1;

const LETTERS = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ł: 'l', þ: 'th', ı: 'i', '…': '...' };

function foldDiacritics(str) {
  try { return str.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (err) { return str; }
}

function fold(str) {
  return foldDiacritics(String(str || '').toLowerCase())
    .replace(/[ßæœøđðłþı…]/g, (c) => LETTERS[c])
    .replace(/['’‘‛ʼʻ′`´＇]/g, '')
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

// Everything a song can be found by. The title comes first: songs whose
// title starts with what was typed are listed first.
function searchText(row) {
  const albumArtist = row.album_artist && row.album_artist !== row.artist ? row.album_artist : '';
  return [row.title, row.artist, row.album, albumArtist].map(fold).join('\n');
}

// The words of a search, all of which have to be found.
function words(term) {
  return [...new Set(fold(term).split(' ').filter(Boolean))].slice(0, 8);
}

module.exports = { FOLD_VERSION, foldDiacritics, fold, searchText, words };
