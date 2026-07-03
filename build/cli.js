#!/usr/bin/env node
// CLI wrapper around buildContentBundle.
//
//   svelte-docs-build --repo <url> --out <dir> [--base-path /docs] [--content-base-url /docs-content]
//   svelte-docs-build --local <dir> --out <dir> [--base-path /docs]
//
// --repo clones a git repo and builds a version per tag (+ main->latest).
// --local reads an existing directory directly (no git) as a single `latest`.
// --content-base-url is the public URL the bundle is served from; relative
// <img> srcs are rewritten to absolute URLs under it (default /docs-content).

import { buildContentBundle } from './index.js'

// Flags that take a value → the args key they populate.
const VALUE_FLAGS = {
  '--repo': 'repoUrl',
  '--local': 'local',
  '--out': 'outDir',
  '--base-path': 'basePath',
  '--content-base-url': 'contentBaseUrl',
  '--work-dir': 'workDir',
}

function parseArgs(argv) {
  const args = {}
  const rest = [...argv]
  while (rest.length) {
    const a = rest.shift()
    if (a === '-h' || a === '--help') args.help = true
    else if (VALUE_FLAGS[a]) args[VALUE_FLAGS[a]] = rest.shift()
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

if (args.help || (!args.repoUrl && !args.local) || !args.outDir) {
  process.stdout.write(
    'Usage: svelte-docs-build (--repo <url> | --local <dir>) --out <dir> [--base-path /docs]\n',
  )
  process.exit(args.help ? 0 : 1)
}

buildContentBundle(args).catch((err) => {
  process.stderr.write(`svelte-docs-build: ERROR ${err.stack || err.message}\n`)
  process.exit(1)
})
