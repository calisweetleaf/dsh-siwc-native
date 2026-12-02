/**
 * M1 import-boundary test (lane8 §5, row M1; design §06 N-05).
 *
 * Pins the host/provider split before the core/host migration moves anything:
 * every file importing the DSH host must be listed in HOST_ALLOWLIST, and the
 * allowlist must not go stale — a file that stops importing the host is also a
 * failure. Each later migration step (M3–M10) shrinks this list deliberately;
 * nothing may grow it silently, and nothing removed is allowed to linger.
 */
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { evaluateBoundary, evaluateCoreBoundary, walkSourceImports } from './architecture-walker.ts'

const srcRoot = resolve(import.meta.dirname, '../src')
const walk = walkSourceImports(srcRoot)

/**
 * Host-shell files allowed to import the DSH SDK (`@deepseek-ai/*`, `react`).
 * Sorted. Shrink-only across M3–M9 (store.ts left at M3). M10 does NOT empty
 * this list: the host adapter shell legitimately imports the SDK (lane8 §5
 * line 230). The EMPTY allowlist lives in the core-package boundary below.
 */
const HOST_ALLOWLIST = [
  'account-controller.ts',
  'adapter.ts',
  'client/account-controller.ts',
  'client/account-remote.ts',
  'client/card-form.ts',
  'client/card.tsx',
  'client/controller.ts',
  'client/index.ts',
  'index.ts',
  'platform-dsh.ts',
  'serialize.ts',
] as const

const report = evaluateBoundary(walk, HOST_ALLOWLIST)

const coreRoot = resolve(import.meta.dirname, '../packages/siwc-core/src')
const coreWalk = walkSourceImports(coreRoot)
const coreReport = evaluateCoreBoundary(coreWalk)

describe('M1 import boundary', () => {
  it('host imports are confined to the allowlist (no growth, no stale entries)', () => {
    expect(walk.files.length, 'walker found no source files — wrong root?').toBeGreaterThan(0)
    expect(report.unexpected, 'new host import outside HOST_ALLOWLIST').toEqual([])
    expect(report.stale, 'allowlist entry no longer imports the host — shrink the list').toEqual([])
  })

  it('provider layer imports no host or dsh- package', () => {
    expect(report.offenders).toEqual([])
  })
})

describe('M10 core-package boundary (empty allowlist, no node:*)', () => {
  it('core walker found source files', () => {
    expect(coreWalk.files.length, 'walker found no core files — wrong root?').toBeGreaterThan(0)
  })

  it('core imports no host SDK, react, cordis or bare dsh- package', () => {
    expect(coreReport.hostOffenders).toEqual([])
  })

  it('core imports no node:* built-in (portable)', () => {
    expect(coreReport.nodeOffenders).toEqual([])
  })
})
