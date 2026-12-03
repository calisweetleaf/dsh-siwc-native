#!/usr/bin/env node
/**
 * Sync canonical bilingual wiki sources (`docs/WIKI.md` and `docs/WIKI.zh-CN.md`)
 * into the sibling GitHub Wiki checkout (`Home.md` and `Home-zh-CN.md`),
 * rewriting relative links and collapsing any legacy sub-pages so only the
 * two home pages remain.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_BLOB_BASE = 'https://github.com/calisweetleaf/dsh-siwc-native/blob/main'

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

function rewriteWikiLinks(markdown, targetLang) {
  let out = markdown
    .replace(/\]\(WIKI\.zh-CN\.md(#[^)]*)?\)/gu, (_m, hash = '') => `](Home-zh-CN${hash})`)
    .replace(/\]\(WIKI\.md(#[^)]*)?\)/gu, (_m, hash = '') => `](Home${hash})`)

  out = out.replace(/\]\(\.\.\/([^)#\s]+)(#[^)]*)?\)/gu, (_m, relPath, hash = '') => {
    const mapped = targetLang === 'zh-CN' && relPath === 'CHANGELOG.md'
      ? 'CHANGELOG.zh-CN.md'
      : relPath
    return `](${REPO_BLOB_BASE}/${mapped}${hash})`
  })

  return out
}

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')
const wikiDir = parseWikiDir(process.argv.slice(2), repoRoot)

if (!existsSync(wikiDir)) {
  console.error(`Wiki directory not found: ${wikiDir}`)
  process.exit(1)
}

const enSource = readFileSync(join(repoRoot, 'docs/WIKI.md'), 'utf8')
const zhSource = readFileSync(join(repoRoot, 'docs/WIKI.zh-CN.md'), 'utf8')

const homeEn = rewriteWikiLinks(enSource, 'en')
const homeZh = rewriteWikiLinks(zhSource, 'zh-CN')

writeFileSync(join(wikiDir, 'Home.md'), homeEn, 'utf8')
writeFileSync(join(wikiDir, 'Home-zh-CN.md'), homeZh, 'utf8')

const removed = []
for (const entry of readdirSync(wikiDir)) {
  if (!entry.endsWith('.md')) continue
  if (entry === 'Home.md' || entry === 'Home-zh-CN.md') continue
  rmSync(join(wikiDir, entry))
  removed.push(entry)
}
removed.sort()

console.log(JSON.stringify({
  wikiDir,
  written: ['Home.md', 'Home-zh-CN.md'],
  removedCount: removed.length,
  removed,
}, null, 2))
