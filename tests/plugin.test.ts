/**
 * Registration wiring and the settings-driven lifecycle: apply() registers
 * exactly one route, one directory entry, and one discovery hook under the
 * plugin's settings namespace; a served settings section re-registers the
 * route atomically when the provider is renamed, and refuses writes it
 * cannot act on. No network: the llm and settings services are mocks.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import type { SiwcDiscoveryToolDefinition } from '../src/discover.ts'
import { apply, Config, inject, SETTINGS_NS } from '../src/index.ts'
import type { PluginConfig } from '../src/index.ts'
import { modelCatalogEndpoint } from '../src/oauth.ts'
import { signedInStore } from './store-fixture.ts'

interface SectionHooks {
  validate: (value: unknown) => void
  setSource: (source: () => unknown) => void
  onChange: () => void
}

/** The mocked plugin context with its captured hooks and handles. */
function mockContext(options: { withTools?: boolean } = {}) {
  const disposers: (() => void)[] = []
  const toolDisposers: (() => void)[] = []
  const registeredTools: SiwcDiscoveryToolDefinition[] = []
  const toolDisposeSpy = vi.fn()
  const replaceAdapter = vi.fn()
  const registerAdapter = vi.fn(() => Object.assign(vi.fn(), { replace: replaceAdapter }))
  const replaceDirectory = vi.fn()
  const registerConfigurableProviders = vi.fn(() => Object.assign(vi.fn(), { replace: replaceDirectory }))
  const registerModelDiscovery = vi.fn(() => vi.fn())
  const registerTool = vi.fn((tool: SiwcDiscoveryToolDefinition) => {
    registeredTools.push(tool)
    return toolDisposeSpy
  })
  const installSection = vi.fn((
    _owner: Context,
    ns: string,
    _schema: typeof Config,
    entry: unknown,
    hooks: SectionHooks,
  ) => {
    captured.ns = ns
    captured.entry = entry
    captured.hooks = hooks
  })
  const injected: Record<string, (context: unknown) => void> = {}
  const captured: { ns?: string; entry?: unknown; hooks?: SectionHooks } = {}
  const ctx = {
    llm: { registerAdapter, registerConfigurableProviders, registerModelDiscovery },
    logger: { error: vi.fn(), warn: vi.fn() },
    settings: { installSection },
    ...(options.withTools ? { tools: { register: registerTool } } : {}),
    effect: (execute: () => () => void) => {
      disposers.push(execute())
    },
    inject: (names: readonly string[], callback: (context: unknown) => void) => {
      for (const name of names) injected[name] = callback
    },
  }
  const toolsCtx = {
    ...(options.withTools ? { tools: { register: registerTool } } : {}),
    effect: (execute: () => () => void) => {
      toolDisposers.push(execute())
    },
  }
  return {
    ctx,
    toolsCtx,
    disposers,
    toolDisposers,
    registeredTools,
    toolDisposeSpy,
    registerTool,
    captured,
    replaceAdapter,
    replaceDirectory,
    registerAdapter,
    registerConfigurableProviders,
    registerModelDiscovery,
    installSection,
    injected,
  }
}

function storeConfig(): PluginConfig {
  return { storePath: join(mkdtempSync(join(tmpdir(), 'dsh-siwc-test-')), 'accounts.json') }
}

describe('apply', () => {
  it('registers the siwc-dsh-core route, directory entry, discovery hook, and a settings section', () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())

    expect(inject).toEqual(['llm'])

    expect(mock.registerAdapter).toHaveBeenCalledTimes(1)
    expect(mock.registerAdapter.mock.calls[0][0]).toEqual(['siwc-dsh-core'])
    expect(mock.registerAdapter.mock.calls[0][1]).toBeInstanceOf(ChatGptSiwcAdapter)

    expect(mock.registerConfigurableProviders).toHaveBeenCalledTimes(1)
    expect(mock.registerConfigurableProviders.mock.calls[0][0]).toEqual([
      expect.objectContaining({ provider: 'siwc-dsh-core', settingsNs: SETTINGS_NS, settingsPath: [] }),
    ])

    expect(mock.registerModelDiscovery).toHaveBeenCalledTimes(1)
    expect(mock.registerModelDiscovery.mock.calls[0][0]).toBe(SETTINGS_NS)

    // The settings section is installed for the optional service, with the
    // composition entry already schema-resolved.
    expect(mock.injected['settings']).toBeDefined()
    mock.injected['settings'](mock.ctx)
    expect(mock.installSection).toHaveBeenCalledTimes(1)
    expect(mock.captured.ns).toBe(SETTINGS_NS)
    expect(mock.captured.entry).toMatchObject({ provider: 'siwc-dsh-core', agentNameHint: 'DSH SIWC' })

    // Two effects hold: the registrations' teardown and the discovery offer.
    expect(mock.disposers).toHaveLength(2)

    // Without a tools service mounted, apply still loaded cleanly and invoking
    // the optional tools hook without tools.register is a safe no-op.
    expect(mock.injected['tools']).toBeDefined()
    expect(() => mock.injected['tools'](mock.toolsCtx)).not.toThrow()
    expect(mock.registeredTools).toHaveLength(0)
  })

  it('registers siwc_discover via optional tools service, executes end-to-end, and disposes on unload', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [{ slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', contextWindow: 272000, reasoningEfforts: ['medium', 'high'] }],
    )

    const mock = mockContext({ withTools: true })
    apply(mock.ctx as never, { storePath: store.path, provider: 'custom-siwc', agentNameHint: 'Custom Agent' })

    expect(mock.injected['tools']).toBeDefined()
    mock.injected['tools'](mock.toolsCtx)

    expect(mock.registerTool).toHaveBeenCalledTimes(1)
    const tool = mock.registeredTools[0]!
    expect(tool.name).toBe('siwc_discover')
    expect(tool.isConcurrencySafe({})).toBe(true)
    expect(tool.isConcurrencySafe({ refresh: true })).toBe(false)

    const report = await tool.execute({ action: 'all', refresh: false, lang: 'en' }, {})
    expect(report.plugin.provider).toBe('custom-siwc')
    expect(report.plugin.agentNameHint).toBe('Custom Agent')
    expect(report.auth.signedIn).toBe(true)
    expect(report.auth.planGranted).toBe(true)
    expect(report.models.source).toBe('cache')
    expect(report.models.items).toEqual([
      { slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', contextWindow: 272000, efforts: ['medium', 'high'], imageInput: false },
    ])

    // Unloading disposes the registered siwc_discover tool handle.
    expect(mock.toolDisposers).toHaveLength(1)
    expect(mock.toolDisposeSpy).not.toHaveBeenCalled()
    for (const dispose of mock.toolDisposers) dispose()
    expect(mock.toolDisposeSpy).toHaveBeenCalledTimes(1)
  })

  it('swaps the route atomically when a settings change renames the provider', () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())
    mock.injected['settings'](mock.ctx)
    const hooks = mock.captured.hooks!

    hooks.setSource(() => ({ provider: 'renamed', agentNameHint: 'DeepSeek Harness' }))
    hooks.onChange()
    expect(mock.replaceAdapter).toHaveBeenCalledWith(['renamed'])
    expect(mock.replaceDirectory).toHaveBeenCalledWith([
      expect.objectContaining({ provider: 'renamed', settingsNs: SETTINGS_NS }),
    ])

    // A change that does not move the route re-judges nothing.
    hooks.onChange()
    expect(mock.replaceAdapter).toHaveBeenCalledTimes(1)
  })

  it('keeps the previous route serving when a settings change is refused', () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())
    mock.injected['settings'](mock.ctx)
    const hooks = mock.captured.hooks!
    mock.replaceAdapter.mockImplementationOnce(() => { throw new Error('route collision') })

    hooks.setSource(() => ({ provider: 'colliding', agentNameHint: 'DeepSeek Harness' }))
    expect(() => { hooks.onChange() }).not.toThrow()
    expect(mock.ctx.logger.error).toHaveBeenCalled()
  })

  it('refuses settings writes it cannot act on', () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())
    mock.injected['settings'](mock.ctx)
    const hooks = mock.captured.hooks!

    expect(() => { hooks.validate({ provider: '  ', agentNameHint: 'x' }) }).toThrow(/must not be empty/u)
    expect(() => { hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', reasoningEffort: 'mega' }) }).toThrow(/unsupported reasoning effort/u)
    expect(() => { hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', reasoningEffort: 'high' }) }).not.toThrow()
  })

  it('rolls back the adapter when the directory refuses a rename', () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())
    mock.injected['settings'](mock.ctx)
    mock.replaceDirectory.mockImplementationOnce(() => { throw new Error('directory collision') })
    mock.captured.hooks!.setSource(() => ({ provider: 'renamed', agentNameHint: 'DeepSeek Harness' }))
    mock.captured.hooks!.onChange()
    expect(mock.replaceAdapter.mock.calls).toEqual([[['renamed']], [['siwc-dsh-core']]])
  })

  it('rejects invalid composition before registering credentials or routes', () => {
    for (const config of [{ provider: ' ' }, { agentNameHint: ' ' }, { reasoningEffort: 'mega' }, { apiBaseUrl: 'http://example.com/v1' }, { apiBaseUrl: 'https://user:secret@example.com/v1' }, { apiBaseUrl: 'https://example.com/v1?token=secret' }, { apiBaseUrl: 'https://example.com/v1' }, { apiBaseUrl: 'https://api.openai.com.evil.com/v1' }]) {
      const mock = mockContext()
      expect(() => apply(mock.ctx as never, config)).toThrow()
      expect(mock.registerAdapter).not.toHaveBeenCalled()
    }
  })

  it('rejects malformed modelOverrides before registering routes', () => {
    for (const modelOverrides of [
      { m: { contextWindow: 0 } },
      { m: { contextWindow: 1.5 } },
      { m: { efforts: ['mega'] } },
      { ' ': { contextWindow: 1000 } },
    ]) {
      const mock = mockContext()
      expect(() => apply(mock.ctx as never, { ...storeConfig(), modelOverrides })).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
      expect(mock.registerAdapter).not.toHaveBeenCalled()
    }
  })

  it('accepts well-formed modelOverrides and re-validates them on settings writes', () => {
    const mock = mockContext()
    apply(mock.ctx as never, { ...storeConfig(), modelOverrides: { m: { contextWindow: 272000, efforts: ['low', 'high'] } } })
    expect(mock.registerAdapter).toHaveBeenCalledTimes(1)
    mock.injected['settings'](mock.ctx)
    const hooks = mock.captured.hooks!
    expect(() => hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', modelOverrides: { m: { efforts: ['mega'] } } })).toThrow(/unsupported reasoning effort/u)
    expect(() => hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', modelOverrides: { m: { contextWindow: 1000 } } })).not.toThrow()
  })

  it('accepts the public API origin and loopback hosts as token destinations', () => {
    for (const apiBaseUrl of ['https://api.openai.com/v1', 'https://API.openai.com:443/v1', 'http://127.0.0.1:8787/v1', 'http://[::1]:8080/v1', 'http://localhost:3000/v1']) {
      const mock = mockContext()
      expect(() => apply(mock.ctx as never, { ...storeConfig(), apiBaseUrl })).not.toThrow()
      expect(mock.registerAdapter).toHaveBeenCalledTimes(1)
    }
  })

  it('refuses a saved settings change that would send the token to another origin', () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())
    mock.injected['settings'](mock.ctx)
    for (const apiBaseUrl of ['https://api.openai.com.evil.com/v1', 'https://api.openai.com./v1', 'https://api.openai.com:8443/v1']) {
      expect(() => mock.captured.hooks!.validate({ provider: 'chatgpt', agentNameHint: 'DeepSeek Harness', apiBaseUrl }))
        .toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    }
  })

  it('serves model discovery from the store, honoring cancellation', async () => {
    const mock = mockContext()
    apply(mock.ctx as never, storeConfig())
    const discover = mock.registerModelDiscovery.mock.calls[0][1] as
      (request: unknown, signal?: AbortSignal) => Promise<unknown[]>

    // Signed out with nothing cached: the empty catalog.
    await expect(discover({})).resolves.toEqual([])

    // Aborted before the call: settles immediately with nothing.
    await expect(discover({}, AbortSignal.abort())).resolves.toEqual([])
  })

  it('registerModelDiscovery falls back to cached models on network error or timeout, and respects abort', async () => {
    const store = await signedInStore({ plan: true })
    await store.saveModels(
      { client_id: 'oaiapp_test', subject: 'sub-1' },
      modelCatalogEndpoint(),
      [
        { slug: 'gpt-6.2', displayName: 'GPT 6.2', visibility: 'list', contextWindow: 272000, inputModalities: ['text', 'image'] },
        { slug: 'gpt-hidden', displayName: 'Hidden', visibility: 'hide', contextWindow: 272000 },
        { slug: 'codex-auto-review', displayName: 'Auto Review', visibility: 'hide' },
      ],
    )
    let mode: 'network' | 'timeout' | 'abort' = 'network'
    const ac = new AbortController()
    const fetchSpy = vi.fn(async () => {
      if (mode === 'network') throw new TypeError('network down')
      if (mode === 'timeout') throw new DOMException('timed out', 'TimeoutError')
      ac.abort()
      throw new Error('aborted')
    })
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const mock = mockContext()
      apply(mock.ctx as never, {
        storePath: store.path,
        contextBudget: 500000,
        includeHiddenModels: true,
        modelOverrides: { 'gpt-6.2': { contextWindow: 128000 } },
      })
      const discover = mock.registerModelDiscovery.mock.calls[0][1] as
        (request: unknown, signal?: AbortSignal) => Promise<unknown[]>

      const offlineFallback = await discover({})
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(offlineFallback).toEqual([
        { id: 'gpt-6.2', name: 'GPT 6.2', contextWindow: 128000, inputModalities: ['text', 'image'] },
        { id: 'gpt-hidden', name: 'Hidden', contextWindow: 272000, inputModalities: ['text'] },
      ])

      mode = 'timeout'
      const timeoutFallback = await discover({})
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(timeoutFallback).toEqual(offlineFallback)

      mode = 'abort'
      await expect(discover({}, ac.signal)).resolves.toEqual([])
      expect(fetchSpy).toHaveBeenCalledTimes(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('validates serviceTier, contextBudget, and includeHiddenModels on apply() and settings hooks', () => {
    for (const bad of [
      { serviceTier: 'turbo' },
      { contextBudget: 0 },
      { contextBudget: -10 },
      { contextBudget: 1.5 },
      { includeHiddenModels: 'yes' },
    ]) {
      const mock = mockContext()
      expect(() => apply(mock.ctx as never, { ...storeConfig(), ...(bad as object) }))
        .toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    }

    const mock = mockContext()
    apply(mock.ctx as never, {
      ...storeConfig(),
      serviceTier: 'priority',
      contextBudget: 128000,
      includeHiddenModels: true,
    })
    mock.injected['settings'](mock.ctx)
    const hooks = mock.captured.hooks!
    expect(() => hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', serviceTier: 'priority', contextBudget: 272000, includeHiddenModels: true })).not.toThrow()
    expect(() => hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', serviceTier: 'fast' })).toThrow(/unsupported service tier/u)
    expect(() => hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', contextBudget: 0 })).toThrow(/context budget/u)
    expect(() => hooks.validate({ provider: 'chatgpt', agentNameHint: 'x', includeHiddenModels: 'true' })).toThrow(/includeHiddenModels/u)
  })

})
