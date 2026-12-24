// art.js
//
// Covers in lists. A row shows a picture 40-odd pixels wide, so it asks the
// server for a small copy, and only once the row comes on screen: a list of
// 200 songs used to load 200 full-size covers at once.

const Art = (() => {
  // Address of the small copy. Library covers come as full links meant for
  // the speakers; the page reads them from the address it was opened by.
  function small(url, width = 160) {
    if (!url) return url;
    try {
      const u = new URL(url, window.location.href);
      if (!u.pathname.startsWith('/art/') && !u.pathname.startsWith('/api/art')) return url;
      u.searchParams.set('w', String(width));
      return u.pathname + u.search;
    } catch (err) {
      return url;
    }
  }

  const waiting = new WeakMap(); // element -> address
  const observer = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        entry.target.style.backgroundImage = `url("${waiting.get(entry.target)}")`;
      });
    }, { rootMargin: '300px', scrollMargin: '300px' })
    : null;

  function lazy(el, url) {
    const address = small(url);
    if (!observer) {
      el.style.backgroundImage = `url("${address}")`;
      return;
    }
    waiting.set(el, address);
    observer.observe(el);
  }

  return { small, lazy };
})();
