import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

it('links package metadata to the canonical GitHub repository', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    repository: { type: string; url: string }
    homepage: string
    bugs: { url: string }
  }

  expect(manifest.repository).toEqual({
    type: 'git',
    url: 'git+https://github.com/calisweetleaf/dsh-siwc-native.git',
  })
  expect(manifest.homepage).toBe('https://github.com/calisweetleaf/dsh-siwc-native#readme')
  expect(manifest.bugs.url).toBe('https://github.com/calisweetleaf/dsh-siwc-native/issues')
})

it('ships the private siwc-core workspace inside the tarball', async () => {
  // siwc-core is never published to the registry. If it is not bundled, every
  // install of this plugin fails to resolve `siwc-core/*` at import time.
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies: Record<string, string>
    bundleDependencies?: string[]
    bundledDependencies?: string[]
    workspaces?: string[]
  }

  expect(manifest.dependencies['siwc-core']).toBe('0.0.0')
  const bundled = manifest.bundleDependencies ?? manifest.bundledDependencies ?? []
  expect(bundled).toContain('siwc-core')
  expect(manifest.workspaces).toContain('packages/*')
})

it('keeps the live probe out of the published tarball', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    files: string[]
  }

  expect(manifest.files).toContain('lib')
  expect(manifest.files).toContain('src')
  for (const excluded of ['!lib/probe.js', '!lib/probe.d.ts', '!lib/probe.js.map', '!src/probe.ts']) {
    expect(manifest.files).toContain(excluded)
  }
})

it('publishes only the plugin: the bundled core is marked private', async () => {
  // The shipped product is dsh-chatgpt-siwc. siwc-core is an internal engine
  // package that travels inside the tarball; `private: true` makes it
  // unpublishable on its own, so it can never become a second public product.
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    name: string
    private?: boolean
    bin: Record<string, string>
  }
  const core = JSON.parse(
    await readFile(new URL('../packages/siwc-core/package.json', import.meta.url), 'utf8'),
  ) as { name: string; version: string; private?: boolean }

  expect(manifest.name).toBe('dsh-chatgpt-siwc')
  expect(manifest.private ?? false).toBe(false)
  expect(Object.keys(manifest.bin)).toEqual(['dsh-chatgpt-siwc'])
  expect(core.name).toBe('siwc-core')
  expect(core.version).toBe('0.0.0')
  expect(core.private).toBe(true)
})

it('declares official DSH plugin discovery metadata, exports, keywords, and icon', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    icon?: string
    keywords?: string[]
    exports?: Record<string, unknown>
    dsh?: {
      manifestVersion?: number
      bundle?: { patch?: string; listedByDefault?: boolean }
    }
  }

  expect(manifest.icon).toBe('./visual/icon.svg')
  expect(existsSync(new URL('../visual/icon.svg', import.meta.url))).toBe(true)
  expect(manifest.dsh?.manifestVersion).toBe(1)
  expect(manifest.dsh?.bundle?.listedByDefault).toBe(true)
  expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
  expect(manifest.exports?.['./discover']).toEqual({
    types: './lib/discover.d.ts',
    import: './lib/discover.js',
  })
  expect(manifest.keywords).toEqual(expect.arrayContaining([
    'dsh-plugin',
    'deepseek-harness',
    'dsh',
    'provider',
  ]))
})

it('ships complete bilingual plugin discovery metadata in locale/{en,zh}.json', async () => {
  const enLocale = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8')) as {
    meta?: { title?: string; description?: string; detail?: string }
  }
  const zhLocale = JSON.parse(await readFile(new URL('../locale/zh.json', import.meta.url), 'utf8')) as {
    meta?: { title?: string; description?: string; detail?: string }
  }

  expect(typeof enLocale.meta?.title).toBe('string')
  expect(enLocale.meta!.title!.trim().length).toBeGreaterThan(0)
  expect(typeof enLocale.meta?.description).toBe('string')
  expect(enLocale.meta!.description!.trim().length).toBeGreaterThan(0)
  expect(enLocale.meta?.detail).toBe('docs/DETAIL.md')

  expect(typeof zhLocale.meta?.title).toBe('string')
  expect(zhLocale.meta!.title!.trim().length).toBeGreaterThan(0)
  expect(/[一-鿿]/u.test(zhLocale.meta!.title!)).toBe(true)
  expect(typeof zhLocale.meta?.description).toBe('string')
  expect(zhLocale.meta!.description!.trim().length).toBeGreaterThan(0)
  expect(/[一-鿿]/u.test(zhLocale.meta!.description!)).toBe(true)
  expect(zhLocale.meta?.detail).toBe('docs/DETAIL.zh.md')

  expect(enLocale.meta?.title).not.toBe(zhLocale.meta?.title)
  expect(enLocale.meta?.description).not.toBe(zhLocale.meta?.description)
})
