/**
 * Discovery surface & DSH `siwc_discover` tool contract:
 * - Programmatic `discoverSiwc` and CLI `discover` (`--json`, `--lang zh`, `--lang en`)
 *   stay strictly token-free and PII-free across signed-out, identity-only,
 *   cached-catalog, live-refresh, offline-fallback, and AbortSignal states.
 * - `createSiwcDiscoveryTool` satisfies DSH's strict JSON Schema subset
 *   (`assertSupportedJsonSchema` / `validateJsonSchemaValue`), concurrency
 *   policy (`isConcurrencySafe`), and `GenericCallView` / `GenericResultView`
 *   presentation contract.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { modelCatalogEndpoint } from '../src/oauth.ts'
import {
  createSiwcDiscoveryTool,
  discoverSiwc,
  SIWC_DISCOVERY_OUTPUT_SCHEMA,
  SIWC_DISCOVERY_PARAMETERS_SCHEMA,
  SIWC_DISCOVERY_TOOL_NAME,
} from '../src/discover.ts'
import type { SiwcDiscoveryReport, SiwcJsonSchemaNode } from '../src/discover.ts'
import { jsonResponse } from './support.ts'
import { signedInStore, tempStore } from './store-fixture.ts'

const SECRETS = ['at-1', 'rt-1', 'idt-1', 'user@example.com', 'access_token', 'refresh_token', 'id_token']
// Optional cross-check against a local DeepSeek Harness checkout; set DSH_REPO to enable.
const DSH_JSON_SCHEMA_PATH = process.env.DSH_REPO
  ? `${process.env.DSH_REPO}/packages/core/tools/src/json-schema.ts`
  : ''

interface DshJsonSchemaModule {
  assertSupportedJsonSchema(schema: unknown): void
  assertObjectJsonSchema(schema: unknown): void
  validateJsonSchemaValue(schema: unknown, value: unknown, path?: string): string[]
}

async function loadDshJsonSchemaValidator(): Promise<DshJsonSchemaModule | undefined> {
  if (DSH_JSON_SCHEMA_PATH === '' || !existsSync(DSH_JSON_SCHEMA_PATH)) return undefined
  return await import(pathToFileURL(DSH_JSON_SCHEMA_PATH).href) as DshJsonSchemaModule
}

function assertNoLeakedSecrets(serialized: string): void {
  for (const secret of SECRETS) {
    expect(serialized, `secret/PII marker "${secret}" leaked`).not.toContain(secret)
  }
}

function walkSchemaNodes(node: SiwcJsonSchemaNode, path: string, visit: (current: SiwcJsonSchemaNode, path: string) => void): void {
  visit(node, path)
  if (node.oneOf !== undefined) {
    node.oneOf.forEach((branch, index) => walkSchemaNodes(branch, `${path}.oneOf[${index}]`, visit))
  }
  if (node.properties !== undefined) {
    for (const [key, child] of Object.entries(node.properties)) {
      walkSchemaNodes(child, `${path}.properties.${key}`, visit)
    }
  }
  if (node.items !== undefined) {
    walkSchemaNodes(node.items, `${path}.items`, visit)
  }
}

describe('discoverSiwc', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reports signed-out readiness cleanly without tokens or PII', async () => {
    const store = tempStore()
    const report = await discoverSiwc({ store, provider: 'siwc-dsh-core', agentNameHint: 'DSH SIWC' })

    expect(report.plugin).toMatchObject({
      name: 'dsh-chatgpt-siwc',
      provider: 'siwc-dsh-core',
      settingsNs: 'dsh-chatgpt-siwc',
      agentNameHint: 'DSH SIWC',
    })
    expect(report.auth).toEqual({
      signedIn: false,
      planGranted: false,
      hostIdPresent: false,
      storePath: store.path,
      accountsCount: 0,
      activeClientId: null,
      scopes: [],
      savedAt: null,
    })
    expect(report.models).toEqual({
      source: 'none',
      count: 0,
      updatedAt: null,
      items: [],
    })
    expect(report.capabilities).toEqual({
      storeFalse: true,
      stream: true,
      sessionAffinityHeader: 'session-id',
      systemPromptUpdate: 'in-history',
      encryptedReasoningReplay: true,
      // The serializer carries surface user images (SERIALIZABLE_INPUT_MODALITIES includes 'image');
      // with no known catalog the route is not claimed text-only.
      textOnlyInput: false,
      surfaceImageInput: true,
      fileInput: false,
      toolResultAttachmentInput: false,
    })
    expect(report.summary.en).toContain('not signed in')
    expect(report.summary.zh).toContain('未登录')
    assertNoLeakedSecrets(JSON.stringify(report))
  })

  it('reports signed-in without plan grant and skips live refresh', async () => {
    const store = await signedInStore({ plan: false })
    const report = await discoverSiwc({ store, refresh: true })

    expect(report.auth.signedIn).toBe(true)
    expect(report.auth.planGranted).toBe(false)
    expect(report.auth.accountsCount).toBe(1)
    expect(report.auth.activeClientId).toBe('oaiapp_test')
    expect(report.models).toEqual({
      source: 'none',
      count: 0,
      updatedAt: null,
      items: [],
    })
    expect(report.summary.en).toContain('plan usage not granted')
    expect(report.summary.en).toContain('plan usage is not granted')
    expect(report.summary.zh).toContain('未授予套餐用量')
    assertNoLeakedSecrets(JSON.stringify(report))
  })

  it('reports signed-in with plan and cached models, and honors action=status', async () => {
    const store = await signedInStore({ plan: true })
    const fetchedAt = 1_730_000_000_000
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [
        { slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', contextWindow: 272000, reasoningEfforts: ['low', 'medium', 'high'] },
        { slug: 'gpt-6-luna', displayName: 'GPT-6 Luna' },
      ],
      { fetchedAt, etag: '"cache-etag-1"' },
    )

    const full = await discoverSiwc({ store })
    expect(full.auth.signedIn).toBe(true)
    expect(full.auth.planGranted).toBe(true)
    expect(full.models).toEqual({
      source: 'cache',
      count: 2,
      updatedAt: new Date(fetchedAt).toISOString(),
      items: [
        { slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', contextWindow: 272000, efforts: ['low', 'medium', 'high'], imageInput: false },
        { slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', contextWindow: null, efforts: [], imageInput: false },
      ],
    })
    expect(full.summary.en).toContain('2 models (cache)')
    expect(full.summary.zh).toContain('2 个模型（来源：本地缓存）')
    assertNoLeakedSecrets(JSON.stringify(full))

    const statusOnly = await discoverSiwc({ store, action: 'status' })
    expect(statusOnly.models).toEqual({
      source: 'none',
      count: 0,
      updatedAt: null,
      items: [],
    })
    expect(statusOnly.summary.en).toContain('action=status')
    expect(statusOnly.summary.zh).toContain('action=status')
    assertNoLeakedSecrets(JSON.stringify(statusOnly))
  })

  it('supports refresh: true via mock fetch and falls back to cached models when offline', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [{ slug: 'gpt-6.1-cached', displayName: 'GPT-6.1 Cached', reasoningEfforts: ['medium'] }],
      { fetchedAt: 1_730_000_000_000, etag: '"etag-1"' },
    )

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.openai.com/v1/models')
      const headers = new Headers(init?.headers)
      expect(headers.get('authorization')).toBe('Bearer at-1')
      expect(headers.get('if-none-match')).toBe('"etag-1"')
      return new Response(JSON.stringify({
        models: [
          {
            slug: 'gpt-6.2-live',
            display_name: 'GPT-6.2 Live',
            visibility: 'list',
            context_window: 128000,
            supported_reasoning_levels: ['medium', 'high'],
          },
          {
            slug: 'hidden-model',
            display_name: 'Hidden',
            visibility: 'hide',
          },
        ],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json', etag: '"etag-2"' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const live = await discoverSiwc({ store, refresh: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(live.models.source).toBe('live')
    expect(live.models.count).toBe(1)
    expect(live.models.updatedAt).not.toBeNull()
    expect(live.models.items).toEqual([
      { slug: 'gpt-6.2-live', displayName: 'GPT-6.2 Live', contextWindow: 128000, efforts: ['medium', 'high'], imageInput: false },
    ])
    expect(live.summary.en).toContain('1 model (live)')
    expect(live.summary.zh).toContain('1 个模型（来源：实时刷新）')
    assertNoLeakedSecrets(JSON.stringify(live))

    // Now simulate an offline failure with a secret bearer string in the thrown error.
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline failure with Bearer at-1 leaked in error')
    }))

    const fallback = await discoverSiwc({ store, refresh: true })
    expect(fallback.models.source).toBe('cache')
    expect(fallback.models.items).toEqual([
      { slug: 'gpt-6.2-live', displayName: 'GPT-6.2 Live', contextWindow: 128000, efforts: ['medium', 'high'], imageInput: false },
    ])
    expect(fallback.summary.en).toContain('Bearer [redacted]')
    expect(fallback.summary.en).toContain('using cached catalog')
    expect(fallback.summary.zh).toContain('已回退到本地缓存')
    assertNoLeakedSecrets(JSON.stringify(fallback))
  })

  it('uses adapter.refreshModelCatalog when provided and falls back on adapter error', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [{ slug: 'cached-slug', displayName: 'Cached Model' }],
      { fetchedAt: 1_730_000_000_000 },
    )

    const liveFromAdapter = await discoverSiwc({
      store,
      refresh: true,
      adapter: {
        refreshModelCatalog: async () => [{ slug: 'adapter-live', displayName: 'Adapter Live', contextWindow: 64000, reasoningEfforts: ['high'] }],
      },
    })
    expect(liveFromAdapter.models.source).toBe('live')
    expect(liveFromAdapter.models.items).toEqual([
      { slug: 'adapter-live', displayName: 'Adapter Live', contextWindow: 64000, efforts: ['high'], imageInput: false },
    ])

    const fallbackFromAdapter = await discoverSiwc({
      store,
      refresh: true,
      adapter: {
        refreshModelCatalog: async () => { throw new Error('adapter offline') },
      },
    })
    expect(fallbackFromAdapter.models.source).toBe('cache')
    expect(fallbackFromAdapter.models.items[0]?.slug).toBe('cached-slug')
    expect(fallbackFromAdapter.summary.en).toContain('adapter offline')
  })

  it('respects AbortSignal before and during discovery', async () => {
    const store = await signedInStore({ plan: true })
    const fetchMock = vi.fn(async () => jsonResponse({ models: [] }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(discoverSiwc({ store, signal: AbortSignal.abort() })).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()

    const controller = new AbortController()
    await expect(discoverSiwc({
      store,
      refresh: true,
      signal: controller.signal,
      adapter: {
        refreshModelCatalog: async () => {
          controller.abort(new Error('cancelled mid-flight'))
          throw new Error('aborted')
        },
      },
    })).rejects.toThrow()
  })
})

describe('CLI discover (built lib/bin.js)', () => {
  const bin = resolve(import.meta.dirname, '../lib/bin.js')
  const runCli = (args: string[]) => spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '' },
  })

  it('prints valid token-free JSON for discover --json', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [{ slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', contextWindow: 272000, reasoningEfforts: ['low', 'high'] }],
      { fetchedAt: 1_730_000_000_000 },
    )

    const res = runCli(['discover', '--json', '--store', store.path])
    expect(res.status, res.stderr).toBe(0)
    const parsed = JSON.parse(res.stdout) as SiwcDiscoveryReport
    expect(parsed.plugin.name).toBe('dsh-chatgpt-siwc')
    expect(parsed.auth.signedIn).toBe(true)
    expect(parsed.auth.planGranted).toBe(true)
    expect(parsed.models.source).toBe('cache')
    expect(parsed.models.count).toBe(1)
    assertNoLeakedSecrets(res.stdout)

    const validator = await loadDshJsonSchemaValidator()
    if (validator !== undefined) {
      expect(validator.validateJsonSchemaValue(SIWC_DISCOVERY_OUTPUT_SCHEMA, parsed, 'output')).toEqual([])
    }
  })

  it('prints localized Chinese and English summaries for --lang zh and --lang en without leaking tokens', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [{ slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', reasoningEfforts: ['medium'] }],
      { fetchedAt: 1_730_000_000_000 },
    )

    const zh = runCli(['discover', '--lang', 'zh', '--store', store.path])
    expect(zh.status, zh.stderr).toBe(0)
    expect(zh.stdout).toContain('插件：')
    expect(zh.stdout).toContain('认证：')
    expect(zh.stdout).toContain('1 个模型（来源：本地缓存）')
    expect(zh.stdout).toContain('模型：1 个（来源：cache）')
    expect(zh.stdout).toContain('gpt-6.1-sol')
    expect(zh.stdout).toContain('账户文件：')
    expect(zh.stdout).toContain('回调端口')
    assertNoLeakedSecrets(zh.stdout)

    const en = runCli(['discover', '--lang', 'en', '--store', store.path])
    expect(en.status, en.stderr).toBe(0)
    expect(en.stdout).toContain('plugin: dsh-chatgpt-siwc@')
    expect(en.stdout).toContain('auth: signedIn=yes, planGranted=yes')
    expect(en.stdout).toContain('models: 1 (source: cache)')
    expect(en.stdout).toContain('gpt-6.1-sol')
    expect(en.stdout).toContain('store:')
    expect(en.stdout).toContain('callback port')
    assertNoLeakedSecrets(en.stdout)
  })
})

describe('createSiwcDiscoveryTool (siwc_discover)', () => {
  it('enforces DSH JSON Schema rules: additionalProperties: false, oneOf for nullables, no type arrays', async () => {
    const store = tempStore()
    const tool = createSiwcDiscoveryTool({ store, provider: 'siwc-dsh-core' })

    expect(tool.name).toBe(SIWC_DISCOVERY_TOOL_NAME)
    expect(tool.name).toBe('siwc_discover')

    // Structural walk across both parameters and output schemas
    for (const [label, rootSchema] of [
      ['parameters', SIWC_DISCOVERY_PARAMETERS_SCHEMA],
      ['output.schema', tool.output.schema],
    ] as const) {
      walkSchemaNodes(rootSchema, label, (node, path) => {
        expect(Array.isArray(node.type), `${path}.type must not be an array`).toBe(false)
        if (node.type === 'object') {
          expect(node.additionalProperties, `${path}.additionalProperties must be false`).toBe(false)
          if (node.required !== undefined) {
            for (const req of node.required) {
              expect(Object.hasOwn(node.properties ?? {}, req), `${path}.required "${req}" missing in properties`).toBe(true)
            }
          }
        }
        if (node.oneOf !== undefined) {
          expect(node.type, `${path} with oneOf must not also declare type`).toBeUndefined()
          expect(node.oneOf.length).toBeGreaterThanOrEqual(2)
        }
      })
    }

    // Specific nullable fields must use oneOf ([string|number, null])
    const authProps = SIWC_DISCOVERY_OUTPUT_SCHEMA.properties!.auth!.properties!
    const modelProps = SIWC_DISCOVERY_OUTPUT_SCHEMA.properties!.models!.properties!
    const itemProps = modelProps.items!.items!.properties!
    const diagProps = SIWC_DISCOVERY_OUTPUT_SCHEMA.properties!.diagnostics!.properties!

    expect(authProps.activeClientId!.oneOf).toEqual([{ type: 'string' }, { type: 'null' }])
    expect(authProps.savedAt!.oneOf).toEqual([{ type: 'string' }, { type: 'null' }])
    expect(modelProps.updatedAt!.oneOf).toEqual([{ type: 'string' }, { type: 'null' }])
    expect(itemProps.contextWindow!.oneOf).toEqual([{ type: 'number' }, { type: 'null' }])
    expect(diagProps.dshHomeEnv!.oneOf).toEqual([{ type: 'string' }, { type: 'null' }])

    // Validate against the real DSH validator when deepseek-harness is present on disk
    const validator = await loadDshJsonSchemaValidator()
    if (process.env.DSH_REPO) expect(validator, `expected DSH validator at ${DSH_JSON_SCHEMA_PATH}`).toBeDefined()
    if (validator !== undefined) {
      expect(() => validator.assertSupportedJsonSchema(tool.parameters)).not.toThrow()
      expect(() => validator.assertObjectJsonSchema(tool.parameters)).not.toThrow()
      expect(() => validator.assertSupportedJsonSchema(tool.output.schema)).not.toThrow()
      expect(() => validator.assertObjectJsonSchema(tool.output.schema)).not.toThrow()

      expect(validator.validateJsonSchemaValue(tool.parameters, {}, 'args')).toEqual([])
      expect(validator.validateJsonSchemaValue(tool.parameters, { action: 'all', refresh: false, lang: 'en' }, 'args')).toEqual([])
      expect(validator.validateJsonSchemaValue(tool.parameters, { action: 'models', refresh: true, lang: 'zh' }, 'args')).toEqual([])
      expect(validator.validateJsonSchemaValue(tool.parameters, { extra: 1 }, 'args').length).toBeGreaterThan(0)
      expect(validator.validateJsonSchemaValue(tool.parameters, { action: 'bogus' }, 'args').length).toBeGreaterThan(0)

      // Validate actual execution outputs across all account states
      const signedOutReport = await tool.execute({}, {})
      expect(validator.validateJsonSchemaValue(tool.output.schema, signedOutReport, 'output')).toEqual([])

      const noPlanStore = await signedInStore({ plan: false })
      const noPlanTool = createSiwcDiscoveryTool({ store: noPlanStore, provider: 'siwc-dsh-core' })
      const noPlanReport = await noPlanTool.execute({ action: 'status', lang: 'zh' }, {})
      expect(validator.validateJsonSchemaValue(tool.output.schema, noPlanReport, 'output')).toEqual([])

      const planStore = await signedInStore({ plan: true })
      await planStore.saveModels(
        { client_id: 'oaiapp_test', subject: 'sub-1' },
        modelCatalogEndpoint(),
        [{ slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', contextWindow: 272000, reasoningEfforts: ['high'] }],
      )
      const planTool = createSiwcDiscoveryTool({ store: planStore, provider: 'siwc-dsh-core' })
      const planReport = await planTool.execute({ action: 'all', refresh: false, lang: 'en' }, {})
      expect(validator.validateJsonSchemaValue(tool.output.schema, planReport, 'output')).toEqual([])
    }
  })

  it('implements isConcurrencySafe and GenericCallView / GenericResultView presenters', async () => {
    const store = tempStore()
    const tool = createSiwcDiscoveryTool({ store, provider: 'siwc-dsh-core' })

    expect(tool.isConcurrencySafe(undefined)).toBe(true)
    expect(tool.isConcurrencySafe(null)).toBe(true)
    expect(tool.isConcurrencySafe({})).toBe(true)
    expect(tool.isConcurrencySafe({ refresh: false })).toBe(true)
    expect(tool.isConcurrencySafe({ action: 'models', refresh: false })).toBe(true)
    expect(tool.isConcurrencySafe({ refresh: true })).toBe(false)

    const callArgs = { action: 'models', refresh: false, lang: 'en' }
    const callView = tool.presentCall(callArgs)
    expect(callView).toEqual({
      card: 'generic',
      title: 'Discover SIWC provider & models',
      kind: 'read',
      rawInput: callArgs,
    })

    const report = await tool.execute(callArgs, {})
    const rendered = tool.output.render(callArgs, report)
    expect(rendered).toHaveLength(1)
    expect(rendered[0]?.type).toBe('text')
    expect(JSON.parse(rendered[0]!.text)).toEqual(report)

    const okResult = tool.presentResult(callArgs, { content: rendered, isError: false })
    expect(okResult).toEqual({
      card: 'generic',
      title: 'SIWC provider & model discovery',
      content: rendered,
    })
    expect('kind' in okResult).toBe(false)

    const zhErrResult = tool.presentResult({ lang: 'zh' }, {
      content: [{ type: 'text', text: 'failed' }],
      isError: true,
    })
    expect(zhErrResult).toEqual({
      card: 'generic',
      title: 'SIWC 发现失败',
      content: [{ type: 'text', text: 'failed' }],
    })
    expect('kind' in zhErrResult).toBe(false)
  })
})


describe('discoverSiwc v2.2.0 merge-per-slug and hidden/utility filtering', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('refreshDirect merges thin data[] rows onto prior cached capabilities and unsupportedServiceTiers', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [{
        slug: 'gpt-6.2-astra',
        displayName: 'GPT-6.2 Astra',
        visibility: 'list',
        contextWindow: 272000,
        maxContextWindow: 872000,
        reasoningEfforts: ['low', 'high'],
        serviceTiers: [{ id: 'priority' }],
        unsupportedServiceTiers: ['priority'],
      }],
    )
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      data: [{ id: 'gpt-6.2-astra' }],
    })))
    const report = await discoverSiwc({ store, refresh: true })
    expect(report.models.source).toBe('live')
    expect(report.models.items).toEqual([
      { slug: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', contextWindow: 272000, efforts: ['low', 'high'], imageInput: false },
    ])
    const saved = (await store.active())!.models![0]!
    expect(saved.unsupportedServiceTiers).toEqual(['priority'])
    expect(saved.maxContextWindow).toBe(872000)
  })

  it('filters hidden models by default and keeps utility slugs excluded unless overridden', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [
        { slug: 'gpt-listed', displayName: 'Listed', visibility: 'list' },
        { slug: 'gpt-hidden', displayName: 'Hidden', visibility: 'hide' },
        { slug: 'codex-auto-review', displayName: 'Auto Review', visibility: 'hide' },
        { slug: 'gpt-reserve', displayName: 'Reserve', visibility: 'hide' },
      ],
    )
    expect((await discoverSiwc({ store })).models.items.map(i => i.slug)).toEqual(['gpt-listed'])
    expect((await discoverSiwc({ store, includeHiddenModels: true })).models.items.map(i => i.slug)).toEqual(['gpt-listed', 'gpt-hidden'])
    expect((await discoverSiwc({ store, includeHiddenModels: true, modelOverrides: { 'gpt-reserve': { contextWindow: 64000 } } })).models.items.map(i => i.slug)).toEqual(['gpt-listed', 'gpt-hidden', 'gpt-reserve'])
  })

  it('executes built lib/bin.js discover --json standalone with zero @deepseek-ai/* packages on disk', async () => {
    const { cpSync, mkdtempSync, mkdirSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join, resolve } = await import('node:path')
    const { execFileSync } = await import('node:child_process')

    const repoRoot = resolve(import.meta.dirname, '..')
    const isolated = mkdtempSync(join(tmpdir(), 'siwc-standalone-cli-'))
    try {
      const pkgDir = join(isolated, 'pkg')
      mkdirSync(join(pkgDir, 'node_modules'), { recursive: true })
      cpSync(join(repoRoot, 'package.json'), join(pkgDir, 'package.json'))
      cpSync(join(repoRoot, 'lib'), join(pkgDir, 'lib'), { recursive: true })
      cpSync(join(repoRoot, 'packages', 'siwc-core'), join(pkgDir, 'node_modules', 'siwc-core'), { recursive: true })

      const out = execFileSync(
        process.execPath,
        [join(pkgDir, 'lib', 'bin.js'), 'discover', '--json', '--store', join(isolated, 'accounts.json')],
        { encoding: 'utf8', env: { HOME: isolated, PATH: process.env.PATH ?? '' } },
      )
      const parsed = JSON.parse(out) as { capabilities: { textOnlyInput: boolean; surfaceImageInput: boolean } }
      expect(parsed.capabilities.textOnlyInput).toBe(false)
      expect(parsed.capabilities.surfaceImageInput).toBe(true)
    } finally {
      rmSync(isolated, { recursive: true, force: true })
    }
  })
})
