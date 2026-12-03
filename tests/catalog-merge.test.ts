import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  filterVisibleCatalogModels,
  mergeCatalogModels,
  resolveEffectiveContextWindow,
  UTILITY_MODEL_SLUGS,
} from 'siwc-core/catalog'
import { SiwcClient } from 'siwc-core/core/engine/client'
import type { CatalogModel } from 'siwc-core/store-types'
import { discoverSiwc } from '../src/discover.ts'
import { modelCatalogEndpoint } from '../src/oauth.ts'
import { signedInStore } from './store-fixture.ts'
import { jsonResponse } from './support.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('mergeCatalogModels (shared pure helper)', () => {
  it('merges thin incoming rows onto prior capabilities and preserves unsupportedServiceTiers', () => {
    const prev: CatalogModel[] = [
      {
        slug: 'gpt-flagship',
        displayName: 'GPT Flagship',
        contextWindow: 272000,
        maxContextWindow: 872000,
        inputModalities: ['text', 'image'],
        reasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'medium',
        supportsReasoningSummary: true,
        description: 'Flagship model',
        effortDescriptions: { high: 'Deep' },
        serviceTiers: [{ id: 'priority', name: 'Fast' }],
        visibility: 'list',
        priority: 1,
        unsupportedServiceTiers: ['priority'],
        raw: { slug: 'gpt-flagship', extra_old: true },
      },
    ]
    const incoming: CatalogModel[] = [
      { slug: 'gpt-flagship', displayName: 'gpt-flagship', raw: { id: 'gpt-flagship' } },
      { slug: 'gpt-flagship', displayName: 'GPT Flagship v2', unsupportedServiceTiers: ['flex'] },
    ]
    const merged = mergeCatalogModels(prev, incoming)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toEqual({
      slug: 'gpt-flagship',
      displayName: 'GPT Flagship v2',
      contextWindow: 272000,
      maxContextWindow: 872000,
      inputModalities: ['text', 'image'],
      reasoningEfforts: ['low', 'medium', 'high'],
      defaultReasoningEffort: 'medium',
      supportsReasoningSummary: true,
      description: 'Flagship model',
      effortDescriptions: { high: 'Deep' },
      serviceTiers: [{ id: 'priority', name: 'Fast' }],
      visibility: 'list',
      priority: 1,
      unsupportedServiceTiers: ['priority', 'flex'],
      raw: { slug: 'gpt-flagship', extra_old: true, id: 'gpt-flagship' },
    })
  })

  it('returns shallow copy of previous when incoming is empty', () => {
    const prev: CatalogModel[] = [{ slug: 'a', displayName: 'A' }]
    const merged = mergeCatalogModels(prev, [])
    expect(merged).toEqual(prev)
    expect(merged).not.toBe(prev)
  })
})

describe('filterVisibleCatalogModels & resolveEffectiveContextWindow', () => {
  it('keeps codex-auto-review and gpt-reserve excluded unless explicitly in modelOverrides', () => {
    expect(UTILITY_MODEL_SLUGS.has('codex-auto-review')).toBe(true)
    expect(UTILITY_MODEL_SLUGS.has('gpt-reserve')).toBe(true)
    const rows: CatalogModel[] = [
      { slug: 'gpt-list', displayName: 'List', visibility: 'list' },
      { slug: 'gpt-hide', displayName: 'Hide', visibility: 'hide' },
      { slug: 'codex-auto-review', displayName: 'Review', visibility: 'hide' },
      { slug: 'gpt-reserve', displayName: 'Reserve', visibility: 'hide' },
    ]
    expect(filterVisibleCatalogModels(rows).map(r => r.slug)).toEqual(['gpt-list'])
    expect(filterVisibleCatalogModels(rows, { includeHiddenModels: true }).map(r => r.slug)).toEqual(['gpt-list', 'gpt-hide'])
    expect(filterVisibleCatalogModels(rows, {
      includeHiddenModels: true,
      modelOverrides: { 'codex-auto-review': { contextWindow: 10000 } },
    }).map(r => r.slug)).toEqual(['gpt-list', 'gpt-hide', 'codex-auto-review'])
  })

  it('clamps effective context window across model switches (500k -> 272k)', () => {
    const big: CatalogModel = { slug: 'big', displayName: 'Big', contextWindow: 500000, maxContextWindow: 872000 }
    const small: CatalogModel = { slug: 'small', displayName: 'Small', contextWindow: 272000, maxContextWindow: 872000 }
    expect(resolveEffectiveContextWindow(big, 500000)).toBe(500000)
    expect(resolveEffectiveContextWindow(small, 500000)).toBe(272000)
    expect(resolveEffectiveContextWindow(small, 100000, { contextWindow: 200000 })).toBe(200000)
    expect(resolveEffectiveContextWindow(small, 100000, { contextWindow: 400000 })).toBe(272000)
  })
})

describe('merge-per-slug across all 3 catalog write paths (D2)', () => {
  const richSeed = (): CatalogModel[] => [
    {
      slug: 'gpt-rich',
      displayName: 'GPT Rich',
      visibility: 'list',
      contextWindow: 272000,
      maxContextWindow: 872000,
      inputModalities: ['text', 'image'],
      reasoningEfforts: ['low', 'high'],
      defaultReasoningEffort: 'low',
      supportsReasoningSummary: true,
      description: 'Rich model',
      effortDescriptions: { high: 'Deep' },
      serviceTiers: [{ id: 'priority' }],
      unsupportedServiceTiers: ['priority'],
    },
    {
      slug: 'gpt-hidden',
      displayName: 'GPT Hidden',
      visibility: 'hide',
      contextWindow: 128000,
      reasoningEfforts: ['medium'],
    },
    {
      slug: 'codex-auto-review',
      displayName: 'Auto Review',
      visibility: 'hide',
    },
    {
      slug: 'gpt-reserve',
      displayName: 'Reserve',
      visibility: 'hide',
    },
  ]

  it('1. SiwcClient.refreshModels preserves prior capabilities & unsupportedServiceTiers on thin data[]', async () => {
    const store = await signedInStore({ plan: true })
    const account = (await store.active())!
    await store.saveModels(account, modelCatalogEndpoint(), richSeed())
    const client = new SiwcClient({
      host: {
        ensureAccessToken: async () => ({ account: (await store.active())!, accessToken: 'at-1' }),
        fetchModels: async () => ({ models: [{ slug: 'gpt-rich', displayName: 'gpt-rich' }], notModified: false }),
        modelCatalogEndpoint,
        isSignedIn: (a): a is NonNullable<typeof a> => a !== undefined,
        planGranted: () => true,
        attributionHeaders: () => ({}),
        isContextWindowExceeded: () => false,
        isQuotaExceeded: () => false,
        contextWindowExceededCode: 'CONTEXT_WINDOW_EXCEEDED',
        quotaExceededCode: 'QUOTA',
      },
      store: () => store,
      apiBaseUrl: () => 'https://api.openai.com/v1',
      defaultEffort: () => undefined,
      modelOverrides: () => ({}),
      fetchFn: fetch,
    })
    const merged = await client.refreshModels()
    expect(merged[0]).toMatchObject({
      slug: 'gpt-rich',
      displayName: 'GPT Rich',
      contextWindow: 272000,
      maxContextWindow: 872000,
      reasoningEfforts: ['low', 'high'],
      unsupportedServiceTiers: ['priority'],
    })
  })

  it('2. built CLI `models` merges thin data[] without losing capabilities and filters hidden/utility slugs on stdout', async () => {
    const store = await signedInStore({ plan: true })
    const account = (await store.active())!
    await store.saveModels(account, modelCatalogEndpoint(), richSeed())

    const bin = resolve(import.meta.dirname, '../lib/bin.js')
    const preload = 'data:text/javascript,' + encodeURIComponent(`
      globalThis.fetch = async () => new Response(JSON.stringify({
        data: [
          { id: 'gpt-rich' },
          { id: 'gpt-hidden' },
          { id: 'codex-auto-review' },
          { id: 'gpt-reserve' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    `)
    const res = spawnSync(process.execPath, ['--import', preload, bin, 'models', '--store', store.path], {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '' },
    })
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toContain('gpt-rich\tGPT Rich\tlow,high')
    expect(res.stdout).not.toContain('gpt-hidden')
    expect(res.stdout).not.toContain('codex-auto-review')
    expect(res.stdout).not.toContain('gpt-reserve')

    const persisted = (await store.active())!.models!
    expect(persisted.find(m => m.slug === 'gpt-rich')).toMatchObject({
      displayName: 'GPT Rich',
      contextWindow: 272000,
      maxContextWindow: 872000,
      reasoningEfforts: ['low', 'high'],
      unsupportedServiceTiers: ['priority'],
    })
    expect(persisted.find(m => m.slug === 'gpt-hidden')?.visibility).toBe('hide')
  })

  it('3. discoverSiwc({ refresh: true }) merges thin data[] via refreshDirect and filters hidden/utility rows', async () => {
    const store = await signedInStore({ plan: true })
    const account = (await store.active())!
    await store.saveModels(account, modelCatalogEndpoint(), richSeed())
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      data: [
        { id: 'gpt-rich' },
        { id: 'gpt-hidden' },
        { id: 'codex-auto-review' },
        { id: 'gpt-reserve' },
      ],
    })))
    const report = await discoverSiwc({ store, refresh: true })
    expect(report.models.source).toBe('live')
    expect(report.models.items).toEqual([
      { slug: 'gpt-rich', displayName: 'GPT Rich', contextWindow: 272000, efforts: ['low', 'high'], imageInput: true },
    ])
    const persisted = (await store.active())!.models!
    expect(persisted.find(m => m.slug === 'gpt-rich')?.unsupportedServiceTiers).toEqual(['priority'])
  })
})
