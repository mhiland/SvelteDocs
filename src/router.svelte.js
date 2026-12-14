// router.svelte.js — a tiny client router scoped to `basePath`.
//
// It cooperates with a host that has no router: it only intercepts left-clicks
// on same-origin links whose path is under `basePath`. Anything else (the
// marketing pages, external links, modified clicks) falls through to a normal
// browser navigation, so the docs engine never hijacks the host app.

export class DocsRouter {
  path = $state(typeof location !== 'undefined' ? location.pathname : '/')

  #basePath
  #pendingHash = ''
  #onPop
  #onClick

  constructor(basePath) {
    this.#basePath = basePath
    this.#onPop = () => {
      this.path = location.pathname
    }
    this.#onClick = (e) => this.#intercept(e)
    if (typeof window !== 'undefined') {
      // A deep link (`/docs/page#section`) arrives before the page content
      // exists, so the browser's own jump to the fragment finds nothing.
      this.#pendingHash = location.hash.slice(1)
      window.addEventListener('popstate', this.#onPop)
      document.addEventListener('click', this.#onClick)
    }
  }

  #intercept(e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return
    const a = e.target.closest?.('a[href]')
    if (!a || a.target === '_blank' || a.hasAttribute('download')) return
    let url
    try {
      url = new URL(a.href)
    } catch {
      return
    }
    if (url.origin !== location.origin || !url.pathname.startsWith(this.#basePath)) return
    e.preventDefault()
    this.navigate(url.pathname + url.hash)
  }

  navigate(to) {
    const [pathname, hash] = to.split('#')
    const samePage = pathname === location.pathname
    if (!samePage || (hash ?? '') !== location.hash.replace('#', '')) {
      history.pushState({}, '', to)
    }
    this.path = pathname
    if (hash && samePage) {
      // The target is already in the document.
      this.#pendingHash = ''
      scrollToFragment(hash, 'smooth')
    } else {
      // A fragment on another page can't be scrolled to yet: that page's
      // content is fetched after this returns. Hold it for the host to claim
      // with takePendingHash() once the page has rendered.
      this.#pendingHash = hash ?? ''
      window.scrollTo({ top: 0 })
    }
  }

  // The fragment of the navigation (or initial deep link) whose page has not
  // rendered yet, cleared on read. Back/forward never sets one, so the
  // browser's own scroll restoration is left alone.
  takePendingHash() {
    const hash = this.#pendingHash
    this.#pendingHash = ''
    return hash
  }

  destroy() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('popstate', this.#onPop)
      document.removeEventListener('click', this.#onClick)
    }
  }
}

// Scroll the element a URL fragment names into view. Fragments arrive
// percent-encoded for non-ASCII heading ids, while the ids are stored decoded.
// Returns whether the target exists.
export function scrollToFragment(hash, behavior = 'auto') {
  if (!hash || typeof document === 'undefined') return false
  let id = hash
  try {
    id = decodeURIComponent(hash)
  } catch {
    // Malformed escape: fall back to the raw fragment.
  }
  const el = document.getElementById(id)
  el?.scrollIntoView({ behavior })
  return !!el
}

// Parse a pathname into { version, page } given the manifest's known versions.
// `latest` is un-prefixed; tagged versions appear as the first path segment.
export function parseRoute(pathname, basePath, versionSlugs) {
  const rest = trimSlashes(pathname.slice(basePath.length))
  const segs = rest ? rest.split('/') : []
  let version = 'latest'
  if (segs.length && versionSlugs.includes(segs[0]) && segs[0] !== 'latest') {
    version = segs.shift()
  }
  const page = segs.length ? segs.join('/') : 'index'
  return { version, page }
}

// Trim leading and trailing '/' without a regex — linear and ReDoS-proof.
function trimSlashes(s) {
  let start = 0
  let end = s.length
  while (start < end && s[start] === '/') start++
  while (end > start && s[end - 1] === '/') end--
  return s.slice(start, end)
}
