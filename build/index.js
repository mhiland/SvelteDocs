// index.js — orchestrate the content bundle build.
//
//   buildContentBundle({ repoUrl, outDir, basePath })
//
// Clones the content repo, builds every version (each git tag + `main`→latest)
// for every locale present, and writes a static bundle:
//
//   <outDir>/manifest.json
//   <outDir>/<version>/<locale>/<page>.json    {schema, slug, title, description, html, toc, prev, next}
//   <outDir>/<version>/<locale>/search-index.json
//
// The bundle is served same-origin and consumed by the <Docs> engine at runtime.

import { mkdirSync, writeFileSync, rmSync, copyFileSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { renderMarkdown } from './pipeline.js'
import { buildNav, urlFor } from './nav.js'
import { buildSearchDocs } from './search.js'
import {
  cloneRepo,
  enumerateRefs,
  checkout,
  listLocales,
  listMarkdown,
  listAssets,
} from './clone.js'

function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data))
}

export async function buildContentBundle({
  repoUrl,
  local,
  outDir,
  basePath = '/docs',
  contentBaseUrl = '/docs-content',
  workDir,
}) {
  if (!repoUrl && !local) throw new Error('buildContentBundle: repoUrl or local is required')
  if (!outDir) throw new Error('buildContentBundle: outDir is required')

  const { clonePath, refs } = resolveRefs({ local, repoUrl, workDir })
  log(`versions: ${refs.map((r) => r.slug).join(', ')}`)

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  const manifest = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    basePath,
    defaultVersion: 'latest',
    versions: [],
    nav: {},
  }

  for (const { ref, slug, label } of refs) {
    if (ref !== null) checkout(clonePath, ref)
    const locales = listLocales(clonePath)
    if (!locales.length) {
      log(`  ${slug}: no docs/<locale> dirs, skipping`)
      continue
    }
    manifest.versions.push({ slug, label, ref, locales })
    manifest.nav[slug] = {}
    const versionPrefix = slug === 'latest' ? '' : `/${slug}`
    for (const locale of locales) {
      manifest.nav[slug][locale] = await buildLocale({
        clonePath,
        outDir,
        slug,
        locale,
        basePath,
        versionPrefix,
        contentBaseUrl,
      })
    }
  }

  writeJson(join(outDir, 'manifest.json'), manifest)
  if (!local) rmSync(clonePath, { recursive: true, force: true })
  log(`done → ${outDir}`)
  return manifest
}

// Resolve the working tree and the refs to build. `local` reads an existing
// directory directly (no clone, no git) and builds a single `latest` version —
// handy for the demo and offline builds. Otherwise clone the repo and build a
// version per tag.
function resolveRefs({ local, repoUrl, workDir }) {
  if (local) {
    log(`using local content ${local}`)
    return { clonePath: local, refs: [{ ref: null, slug: 'latest', label: 'Latest' }] }
  }
  const clonePath = workDir || join(tmpdir(), `svelte-docs-clone-${process.pid}`)
  log(`cloning ${redact(repoUrl)}`)
  cloneRepo(repoUrl, clonePath)
  return { clonePath, refs: enumerateRefs(clonePath) }
}

// Build one (version, locale): copy assets, render pages, write per-page JSON
// (with prev/next) and the search index. Returns the sidebar nav tree.
async function buildLocale({
  clonePath,
  outDir,
  slug,
  locale,
  basePath,
  versionPrefix,
  contentBaseUrl,
}) {
  const assetBaseUrl = `${contentBaseUrl}/${slug}/${locale}`
  const assetCount = copyAssets({ clonePath, outDir, slug, locale })
  const pages = await renderPages({ clonePath, locale, basePath, versionPrefix, assetBaseUrl })

  const { tree, flat } = buildNav(pages, { basePath, versionPrefix })
  writePages({ outDir, slug, locale, pages, flat })

  writeJson(join(outDir, slug, locale, 'search-index.json'), {
    schema: 1,
    docs: buildSearchDocs(pages),
  })
  log(`  ${slug}/${locale}: ${pages.length} pages, ${assetCount} assets`)
  return tree
}

// Copy static assets (images + downloadable files like .json/.pdf) verbatim
// into the bundle so the rewritten <img> srcs and <a> download links resolve at
// runtime. Returns the number of assets copied.
function copyAssets({ clonePath, outDir, slug, locale }) {
  let count = 0
  for (const asset of listAssets(clonePath, locale)) {
    const dest = join(outDir, slug, locale, asset.rel)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(asset.absPath, dest)
    count++
  }
  return count
}

// Render every markdown page under docs/<locale> to HTML + metadata.
async function renderPages({ clonePath, locale, basePath, versionPrefix, assetBaseUrl }) {
  const pages = []
  // Bundle-relative asset paths, so rewriteImages can pair light/dark twins.
  const assetPaths = new Set(listAssets(clonePath, locale).map((a) => a.rel))
  for (const f of listMarkdown(clonePath, locale)) {
    const raw = readFileSync(f.absPath, 'utf8')
    const { html, title, description, toc, order } = await renderMarkdown(raw, {
      basePath,
      versionPrefix,
      currentDir: f.dir,
      assetBaseUrl,
      assetPaths,
    })
    pages.push({
      slug: f.slug,
      title,
      description,
      html,
      toc,
      order,
      url: urlFor(f.slug, basePath, versionPrefix),
    })
  }
  return pages
}

// Write per-page JSON, deriving prev/next from the depth-first nav ordering.
function writePages({ outDir, slug, locale, pages, flat }) {
  const indexBySlug = new Map(flat.map((n, i) => [n.slug, i]))
  const lite = (n) => (n ? { slug: n.slug, title: n.title, url: n.url } : null)
  for (const page of pages) {
    const i = indexBySlug.get(page.slug)
    const prev = i > 0 ? lite(flat[i - 1]) : null
    const next = i >= 0 && i < flat.length - 1 ? lite(flat[i + 1]) : null
    writeJson(join(outDir, slug, locale, `${page.slug}.json`), {
      schema: 1,
      slug: page.slug,
      title: page.title,
      description: page.description,
      html: page.html,
      toc: page.toc,
      prev,
      next,
    })
  }
}

function log(msg) {
  process.stdout.write(`svelte-docs-build: ${msg}\n`)
}
function redact(url) {
  return url.replace(/\/\/[^@/]+@/, '//***@')
}
