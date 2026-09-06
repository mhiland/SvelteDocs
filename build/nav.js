// nav.js — turn a flat list of rendered pages into a sidebar tree and a
// depth-first ordering used for prev/next.
//
// Conventions (content has no frontmatter today):
//   - `index` is always first.
//   - Top-level pages come before categories.
//   - A subdirectory becomes a collapsible category. When it holds an `index`
//     page, that page IS the category: the category takes its url, title and
//     description and the page is not repeated among the children, so the
//     sidebar row links to it and only the caret toggles the group. Without an
//     index the humanised directory name is the title (e.g. "package-managers"
//     → "Package managers") and the row is toggle-only.
//   - Within a group: explicit `order` frontmatter wins, then title, then slug.
//     Categories sort the same way, using their index page's `order`.

export function urlFor(slug, basePath, versionPrefix) {
  const url = `${basePath}${versionPrefix}/${slug}`.replace(/\/index$/, '')
  return url || basePath
}

function humanize(dir) {
  const last = dir.split('/').pop() || dir
  return last.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

function sortEntries(a, b) {
  if (a.slug === 'index') return -1
  if (b.slug === 'index') return 1
  if (a.order !== undefined || b.order !== undefined) {
    return (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
  }
  return (a.title || a.slug).localeCompare(b.title || b.slug)
}

// Split pages into top-level `roots` and a map of first-segment `categories`.
function categorize(pages, { basePath, versionPrefix }) {
  const roots = []
  const categories = new Map() // dir -> {slug, title, children:[]}

  for (const p of pages) {
    const dir = p.slug.includes('/') ? p.slug.slice(0, p.slug.lastIndexOf('/')) : ''
    const node = {
      type: 'page',
      slug: p.slug,
      title: p.title || p.slug,
      // Carried into the manifest so a host can build every page's head
      // (title + description) from one file, e.g. when prerendering.
      description: p.description || '',
      url: urlFor(p.slug, basePath, versionPrefix),
      order: p.order,
    }
    if (dir === '') {
      roots.push(node)
      continue
    }
    const top = dir.split('/')[0]
    if (!categories.has(top))
      categories.set(top, { type: 'category', slug: top, title: humanize(top), children: [] })
    const cat = categories.get(top)
    if (p.slug === `${top}/index`) {
      // The section's own page: promote it onto the category node.
      cat.index = node
      cat.title = node.title
      cat.description = node.description
      cat.url = node.url
      cat.indexSlug = node.slug
      cat.order = node.order
    } else {
      cat.children.push(node)
    }
  }

  return { roots, categories }
}

// Depth-first flatten for prev/next. A category's index page (when it has one)
// comes first, then its children; the category node itself is not a page.
function flattenTree(tree) {
  const flat = []
  for (const node of tree) {
    if (node.type === 'page') flat.push(node)
    else {
      if (node.index) flat.push(node.index)
      for (const child of node.children) flat.push(child)
    }
  }
  return flat
}

export function buildNav(pages, { basePath, versionPrefix }) {
  const { roots, categories } = categorize(pages, { basePath, versionPrefix })

  roots.sort(sortEntries)
  const cats = [...categories.values()].sort(sortEntries)
  for (const c of cats) c.children.sort(sortEntries)

  const tree = [...roots, ...cats]
  const flat = flattenTree(tree)
  // The manifest only needs the lightweight shape; `index` duplicates fields
  // already lifted onto the category, so it stays build-internal.
  for (const c of cats) delete c.index
  return { tree, flat }
}
