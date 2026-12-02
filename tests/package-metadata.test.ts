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