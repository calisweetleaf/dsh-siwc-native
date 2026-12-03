#!/usr/bin/env node
/**
 * Sync the full multi-page bilingual wiki (`docs/wiki/*.md`) into the sibling
 * GitHub Wiki checkout (`../dsh-siwc-native.wiki`), removing any stale top-level
 * `.md` files not present in `docs/wiki/`.
 */
import { copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function parseWikiDir(argv, repoRoot) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--wiki-dir' && argv[i + 1]) {
      return resolve(process.cwd(), argv[i + 1])
    }
    if (arg.startsWith('--wiki-dir=')) {
      return resolve(process.cwd(), arg.slice('--wiki-dir='.length))
    }
  }
  return resolve(repoRoot, '../dsh-siwc-native.wiki')
}

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')
const sourceDir = join(repoRoot, 'docs/wiki')
const wikiDir = parseWikiDir(process.argv.slice(2), repoRoot)

if (!existsSync(sourceDir)) {
  console.error(`Wiki source directory not found: ${sourceDir}`)
  process.exit(1)
}
if (!existsSync(wikiDir)) {
  console.error(`Wiki checkout not found: ${wikiDir}`)
  process.exit(1)
}

const sourcePages = readdirSync(sourceDir).filter(name => name.endsWith('.md')).sort()
const sourceSet = new Set(sourcePages)

for (const page of sourcePages) {
  copyFileSync(join(sourceDir, page), join(wikiDir, page))
}

const removed = []
for (const entry of readdirSync(wikiDir)) {
  if (!entry.endsWith('.md')) continue
  if (sourceSet.has(entry)) continue
  rmSync(join(wikiDir, entry))
  removed.push(entry)
}
removed.sort()

console.log(JSON.stringify({
  wikiDir,
  writtenCount: sourcePages.length,
  written: sourcePages,
  removedCount: removed.length,
  removed,
}, null, 2))
