/**
 * Import-boundary walker for the M1 architecture test (lane8 §5).
 *
 * Collects every module specifier in `src/` so the boundary test can assert
 * that DSH host imports (`@deepseek-ai/*`, `react`) stay confined to a
 * shrinking allowlist. Lives outside the test file so the walker itself can
 * be run against synthetic trees (negative checks) without a vitest run.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export interface SourceImport {
  /** POSIX path relative to the walked source root, e.g. `client/card.tsx`. */
  file: string
  /** Raw module specifier as written, e.g. `@deepseek-ai/dsh-llm`. */
  specifier: string
}

export interface WalkResult {
  /** Absolute root that was walked. */
  root: string
  /** Every extracted import. Order is by sorted file path, then by import form; not significant. */
  imports: SourceImport[]
  /** POSIX-relative paths of every source file visited. */
  files: string[]
}

export interface BoundaryReport {
  /** Files that import the host, sorted. */
  hostFiles: string[]
  /** Host-importing files missing from the allowlist (boundary grew). */
  unexpected: string[]
  /** Allowlist entries that no longer import the host (list went stale). */
  stale: string[]
  /** Off-allowlist files importing `@deepseek-ai/` or a bare `dsh-` package. */
  offenders: string[]
}

/** Every import form that can name a module: static, side-effect, dynamic, augmentation. */
const SPECIFIER_PATTERNS: RegExp[] = [
  /\bfrom\s*['"]([^'"]+)['"]/g, // import … from '…' / export … from '…' / import type … from '…'
  /\bimport\s*['"]([^'"]+)['"]/g, // side-effect: import '…'
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // dynamic: import('…'), including `import('./x.ts').Type`
  /\bdeclare\s+module\s*['"]([^'"]+)['"]/g, // module augmentation: declare module '…'
]

const SOURCE_EXTENSIONS = ['.ts', '.tsx'] as const

export function isSourceFile(name: string): boolean {
  return SOURCE_EXTENSIONS.some(ext => name.endsWith(ext))
}

/** Recursively list `.ts`/`.tsx` files under `root`, as sorted POSIX-relative paths. */
export function listSourceFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && isSourceFile(entry.name)) out.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return out.sort()
}

/** Extract every module specifier from one source text. */
export function extractSpecifiers(text: string): string[] {
  const found: string[] = []
  for (const pattern of SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) found.push(match[1])
  }
  return found
}

/** Walk a source tree and collect each file's specifiers. */
export function walkSourceImports(root: string): WalkResult {
  const files = listSourceFiles(root)
  const imports: SourceImport[] = []
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const specifier of extractSpecifiers(text)) imports.push({ file, specifier })
  }
  return { root, imports, files }
}

/** True for specifiers that come from the DSH host rather than this package. */
export function isHostSpecifier(specifier: string): boolean {
  return specifier.startsWith('@deepseek-ai/') || specifier === 'react' || specifier.startsWith('react/')
}

/** Evaluate the import boundary against an allowlist, in both directions. */
export function evaluateBoundary(walk: WalkResult, allowlist: readonly string[]): BoundaryReport {
  const allowed = new Set(allowlist)
  const hostFiles = [...new Set(walk.imports.filter(entry => isHostSpecifier(entry.specifier)).map(entry => entry.file))].sort()
  const hostSet = new Set(hostFiles)
  return {
    hostFiles,
    unexpected: hostFiles.filter(file => !allowed.has(file)),
    stale: allowlist.filter(file => !hostSet.has(file)),
    offenders: walk.imports
      .filter(entry => !allowed.has(entry.file))
      .filter(entry => entry.specifier.startsWith('@deepseek-ai/') || entry.specifier.startsWith('dsh-'))
      .map(entry => `${entry.file} → ${entry.specifier}`),
  }
}

/** True for Node built-in specifiers (`node:fs`, `node:crypto`, …). */
export function isNodeSpecifier(specifier: string): boolean {
  return specifier.startsWith('node:')
}

export interface CoreBoundaryReport {
  /** Every core source file visited (POSIX-relative). */
  files: string[]
  /** Core files importing the host SDK, react, cordis or a bare dsh- package. */
  hostOffenders: string[]
  /** Core files importing any node:* built-in. */
  nodeOffenders: string[]
}

/**
 * M10 core-package boundary: the portable core has an EMPTY allowlist — no file
 * may import the DSH host (`@deepseek-ai/*`, `react`, `cordis`, bare `dsh-`) or
 * any `node:*` built-in. The host shell keeps its own SDK allowlist separately.
 */
export function evaluateCoreBoundary(walk: WalkResult): CoreBoundaryReport {
  const hostOffenders = walk.imports
    .filter(entry => isHostSpecifier(entry.specifier) || entry.specifier.startsWith('dsh-') || entry.specifier === 'cordis' || entry.specifier.startsWith('cordis/'))
    .map(entry => `${entry.file} → ${entry.specifier}`)
  const nodeOffenders = walk.imports
    .filter(entry => isNodeSpecifier(entry.specifier))
    .map(entry => `${entry.file} → ${entry.specifier}`)
  return { files: walk.files, hostOffenders, nodeOffenders }
}
