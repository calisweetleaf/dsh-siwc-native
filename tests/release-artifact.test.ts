/**
 * The release boundary, enforced on the tree that actually ships: no private
 * laboratory paths, no local edit-journal or archive artifacts, and no live
 * probe in the published file list. A public package must not carry the
 * machine it was built on.
 *
 * Reads files only. No network, no account, no credential.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')

/** Directories whose text ships in the tarball or is read by contributors. */
const SHIPPED_DIRS = ['src', 'packages/siwc-core/src', 'scripts', 'docs', 'locale']
/** Root prose that ships. AGENTS.md is operator-owned and is not published. */
const SHIPPED_ROOT_MD = ['README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'CONTRIBUTING.zh-CN.md', 'SECURITY.md', 'SECURITY.zh-CN.md', 'CHANGELOG.md', 'CHANGELOG.zh-CN.md']

function walk(dir: string): string[] {
  const out: string[] = []
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (/\.(ts|tsx|mjs|js|json|md|yml|yaml)$/u.test(entry.name)) out.push(full)
    }
  }
  if (existsSync(dir)) visit(dir)
  return out
}

const shippedFiles = [
  ...SHIPPED_DIRS.flatMap(dir => walk(join(root, dir))),
  ...SHIPPED_ROOT_MD.map(name => join(root, name)).filter(path => existsSync(path)),
  join(root, 'filetree.md'),
  join(root, 'cordis.patch.yml'),
].filter(path => existsSync(path))

describe('release boundary', () => {
  it('keeps local build and edit artifacts out of the package root', () => {
    for (const artifact of ['.surgeon', 'zip-archives', 'dsh-siwc-current.zip', 'patches']) {
      expect(existsSync(join(root, artifact)), `${artifact} must not be in the release tree`).toBe(false)
    }
    expect(readdirSync(root).filter(name => name.endsWith('.tgz'))).toEqual([])
  })

  it('carries no private laboratory path in any shipped file', () => {
    const offenders: string[] = []
    for (const path of shippedFiles) {
      const text = readFileSync(path, 'utf8')
      // An absolute home directory or the laboratory workspace name. Prose about
      // `~/.codex/auth.json` is a prohibition, not a path leak, and is allowed.
      if (/\/home\/[A-Za-z0-9._-]+\//u.test(text) || /ARNE-Labs/u.test(text) || /somnus-prometheus/u.test(text)) {
        offenders.push(path.slice(root.length + 1))
      }
    }
    expect(offenders).toEqual([])
  })

  it('ships the portable core as source, not as a second host', () => {
    expect(shippedFiles.length).toBeGreaterThan(0)
    const coreSources = shippedFiles.filter(path => path.includes('/packages/siwc-core/src/'))
    expect(coreSources.length).toBeGreaterThan(0)
    for (const path of coreSources) {
      const text = readFileSync(path, 'utf8')
      expect(text, `${path} must stay host-free`).not.toMatch(/from '@deepseek-ai\//u)
      expect(text, `${path} must stay runtime-free`).not.toMatch(/from 'node:/u)
    }
  })
})