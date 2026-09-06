// pipeline.js — turn one markdown string into a sanitized, highlighted HTML
// fragment plus the metadata the engine needs (title, table of contents).
//
// Plugin order matters:
//   parse → gfm → rehype(no raw HTML) → SANITIZE → slug → autolink → shiki → stringify
// Sanitize runs BEFORE slug/autolink/shiki so that (a) untrusted markdown HTML is
// neutralised, while (b) the trusted, generated output of slug/autolink/shiki is
// emitted verbatim — and crucially so rehype-slug's heading ids are NOT rewritten
// by sanitize's id-clobbering (which would break anchor links).

import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import rehypeSanitize from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import rehypeAutolinkHeadings from 'rehype-autolink-headings'
import rehypeShiki from '@shikijs/rehype'
import rehypeStringify from 'rehype-stringify'
import { visit } from 'unist-util-visit'
import { toString } from 'hast-util-to-string'
import { load as loadYaml } from 'js-yaml'

// Split an optional leading `---`-delimited YAML frontmatter block from the
// markdown body. Replaces gray-matter (whose pinned js-yaml 3.x carries
// GHSA-h67p-54hq-rp68 and whose v3 `safeLoad` API blocks moving js-yaml forward).
// Only `title`/`order`/`description` are consumed downstream; YAML is parsed
// with js-yaml's safe `load`. Frontmatter must open on the first line (optional BOM) and close
// with a matching `---`; anything else is treated as plain content, mirroring
// gray-matter's behaviour for our use.
function parseFrontmatter(raw) {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(raw)
  if (!m) return { content: raw, data: {} }
  const parsed = loadYaml(m[1])
  const data = parsed && typeof parsed === 'object' ? parsed : {}
  return { content: m[2] ?? '', data }
}

// Pull the first <h1> out of the tree: its text becomes the page title and the
// node is removed so the engine can render the title in its own chrome.
function extractTitle(store) {
  return (tree) => {
    let done = false
    visit(tree, 'element', (node, index, parent) => {
      if (done || node.tagName !== 'h1' || !parent || index === undefined) return
      store.title = toString(node).trim()
      parent.children.splice(index, 1)
      done = true
      return [visit.SKIP, index]
    })
  }
}

// The page's description for search engines and link previews: the plain text
// of the first paragraph (after the h1 has been removed), collapsed to single
// spaces and cut at a word boundary so it fits a search-result snippet. A
// `description` in frontmatter takes precedence (see renderMarkdown).
const DESCRIPTION_MAX = 155

export function truncateDescription(text, max = DESCRIPTION_MAX) {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= max) return collapsed
  const cut = collapsed.slice(0, max - 1)
  const atWord = cut.lastIndexOf(' ')
  return (atWord > max / 2 ? cut.slice(0, atWord) : cut).replace(/[,;:.]$/, '') + '…'
}

function extractDescription(store) {
  return (tree) => {
    let done = false
    visit(tree, 'element', (node) => {
      if (done || node.tagName !== 'p') return
      const text = toString(node).trim()
      if (!text) return
      store.description = truncateDescription(text)
      done = true
      return visit.EXIT
    })
  }
}

// Collect h2/h3 headings (after slug has assigned ids) into a flat TOC.
function collectToc(store) {
  return (tree) => {
    visit(tree, 'element', (node) => {
      if (node.tagName !== 'h2' && node.tagName !== 'h3') return
      const id = node.properties?.id
      if (!id) return
      store.toc.push({
        depth: node.tagName === 'h2' ? 2 : 3,
        id: String(id),
        text: toString(node).trim(),
      })
    })
  }
}

// Rewrite relative markdown links (e.g. ./package-managers/npm.md, ../docker)
// to absolute doc URLs the in-app router understands. Absolute, external and
// in-page (#) links are left untouched.
//
// A relative link to a non-page file (e.g. ./dashboards/foo.json, ../report.pdf)
// is a downloadable asset, not a doc page. It's pointed at the copied bundle
// asset (like <img> srcs) and marked `download`, so the in-app router ignores
// the click (it only hijacks links without a `download` attr) and the browser
// fetches the file instead of routing to a missing page.
function rewriteLinks(opts) {
  return (tree) => {
    visit(tree, 'element', (node) => rewriteLinkNode(node, opts))
  }
}

// Rewrite a single <a> node in place. Non-anchor, absolute, external and in-page
// (#) links are left untouched; relative asset links become downloadable bundle
// URLs and relative page links become absolute in-app doc URLs.
function rewriteLinkNode(node, { basePath, versionPrefix, currentDir, assetBaseUrl }) {
  if (node.tagName !== 'a' || !node.properties) return
  const href = node.properties.href
  if (typeof href !== 'string' || !href) return
  if (/^[a-z]+:/i.test(href) || href.startsWith('/') || href.startsWith('#')) return
  const [pathPart, hash = ''] = href.split('#')
  if (isAssetLink(pathPart)) {
    const resolved = resolveAssetPath(currentDir, pathPart)
    if (!resolved) return
    node.properties.href = `${assetBaseUrl}/${resolved}`
    node.properties.download = ''
    return
  }
  const slug = resolveSlug(currentDir, pathPart)
  if (slug === null) return
  node.properties.href =
    `${basePath}${versionPrefix}/${slug}`.replace(/\/index$/, '') + (hash ? `#${hash}` : '')
  node.properties['data-docs-link'] = ''
}

// A relative link target is a doc page if it's extensionless (e.g. ./npm) or
// carries a page extension (.md/.markdown/.html); anything else (.json, .pdf,
// .csv, .zip…) is a downloadable asset copied verbatim into the bundle.
function isAssetLink(rel) {
  const last = (rel.split('/').pop() || '').split(/[?#]/)[0]
  const dot = last.lastIndexOf('.')
  if (dot <= 0) return false
  return !/^(md|markdown|html)$/i.test(last.slice(dot + 1))
}

// Resolve a relative link target against the current file's directory and strip
// the .md/.html extension, yielding a doc slug like "package-managers/npm".
function resolveSlug(currentDir, rel) {
  const cleaned = rel.replace(/\.(md|markdown|html)$/i, '').replace(/\/$/, '')
  const segs = (currentDir ? currentDir.split('/') : []).filter(Boolean)
  for (const part of cleaned.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') segs.pop()
    else segs.push(part)
  }
  return segs.join('/')
}

// Rewrite relative <img> sources (e.g. images/foo.png, ../shared/diagram.svg) to
// the absolute bundle URL the assets are copied to at build time:
//   <assetBaseUrl>/<dir>/images/foo.png  ==  /docs-content/<version>/<locale>/...
// Absolute (/...), external (http:, data:) and protocol-relative srcs are left
// untouched. Mirrors rewriteLinks; runs after sanitize so the generated root-
// relative URL is emitted verbatim.
//
// Theme variants: an image has a dark twin when a sibling asset with `.dark`
// before the extension exists (images/foo.png ↔ images/foo.dark.png). Whichever
// of the pair the page references, when BOTH exist the light one is emitted with
// class `docs-img-light` and the dark one with `docs-img-dark`, and docs.css shows
// the one matching the reader's theme. When only one exists it is emitted alone
// and serves both themes, so a missing variant degrades to the other rather than
// to a broken image. `assetPaths` is the set of bundle-relative asset paths for
// the locale (from listAssets); without it no pairing happens.
const DARK_SUFFIX_RE = /\.dark(\.[a-z0-9]+)$/i

function themeVariants(resolved, assetPaths) {
  if (!assetPaths) return null
  const m = DARK_SUFFIX_RE.exec(resolved)
  const light = m ? resolved.replace(DARK_SUFFIX_RE, '$1') : resolved
  const dark = m ? resolved : resolved.replace(/(\.[a-z0-9]+)$/i, '.dark$1')
  if (light === dark || !assetPaths.has(light) || !assetPaths.has(dark)) return null
  return { light, dark }
}

function rewriteImages({ assetBaseUrl, currentDir, assetPaths }) {
  return (tree) => {
    visit(tree, 'element', (node, index, parent) => {
      if (node.tagName !== 'img' || !node.properties) return
      const src = node.properties.src
      if (typeof src !== 'string' || !src) return
      if (/^[a-z]+:/i.test(src) || src.startsWith('/') || src.startsWith('//')) return
      const resolved = resolveAssetPath(currentDir, src)
      if (!resolved) return
      const pair = themeVariants(resolved, assetPaths)
      if (!pair || !parent || typeof index !== 'number') {
        node.properties.src = `${assetBaseUrl}/${resolved}`
        return
      }
      node.properties.src = `${assetBaseUrl}/${pair.light}`
      node.properties.className = ['docs-img-light']
      const dark = {
        type: 'element',
        tagName: 'img',
        properties: {
          ...node.properties,
          src: `${assetBaseUrl}/${pair.dark}`,
          className: ['docs-img-dark'],
        },
        children: [],
      }
      parent.children.splice(index + 1, 0, dark)
      return index + 2
    })
  }
}

// Resolve a relative asset target against the current file's directory, keeping
// the file extension (and dropping any ?query/#hash). Yields a bundle-relative
// path like "web-ui/images/license-policy.png".
function resolveAssetPath(currentDir, rel) {
  const [pathPart] = rel.split(/[?#]/)
  const segs = (currentDir ? currentDir.split('/') : []).filter(Boolean)
  for (const part of pathPart.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') segs.pop()
    else segs.push(part)
  }
  return segs.join('/')
}

export async function renderMarkdown(
  raw,
  { basePath = '/docs', versionPrefix = '', currentDir = '', assetBaseUrl = '', assetPaths } = {},
) {
  // Strip optional frontmatter (none today, but authors may add it later).
  const { content, data } = parseFrontmatter(raw)
  const store = { title: '', description: '', toc: [] }

  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSanitize)
    .use(rehypeSlug)
    .use(rehypeAutolinkHeadings, { behavior: 'wrap' })
    .use(extractTitle, store)
    .use(extractDescription, store)
    .use(collectToc, store)
    .use(rewriteLinks, { basePath, versionPrefix, currentDir, assetBaseUrl })
    .use(rewriteImages, { assetBaseUrl, currentDir, assetPaths })
    .use(rehypeShiki, {
      themes: { light: 'github-light', dark: 'github-dark' },
      defaultColor: false,
    })
    .use(rehypeStringify)
    .process(content)

  return {
    html: String(file),
    title: data.title || store.title || '',
    description:
      typeof data.description === 'string' && data.description.trim()
        ? truncateDescription(data.description)
        : store.description,
    toc: store.toc,
    order: typeof data.order === 'number' ? data.order : undefined,
  }
}
