// nav.js — turn a flat list of rendered pages into a sidebar tree and a
// depth-first ordering used for prev/next.
//
// Conventions (content has no frontmatter today):
//   - `index` is always first.
//   - Top-level pages come before categories.
//   - A subdirectory becomes a collapsible category; its humanised name is the
//     title (e.g. "package-managers" → "Package managers").
//   - Within a group: explicit `order` frontmatter wins, then title, then slug.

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
    categories.get(top).children.push(node)
  }

  return { roots, categories }
}

// Depth-first flatten for prev/next (categories are not themselves pages).
function flattenTree(tree) {
  const flat = []
  for (const node of tree) {
    if (node.type === 'page') flat.push(node)
    else for (const child of node.children) flat.push(child)
  }
  return flat
}

export function buildNav(pages, { basePath, versionPrefix }) {
  const { roots, categories } = categorize(pages, { basePath, versionPrefix })

  roots.sort(sortEntries)
  const cats = [...categories.values()].sort((a, b) => a.title.localeCompare(b.title))
  for (const c of cats) c.children.sort(sortEntries)

  const tree = [...roots, ...cats]
  return { tree, flat: flattenTree(tree) }
}
