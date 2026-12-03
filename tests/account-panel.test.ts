import { afterEach, describe, expect, it, vi } from 'vitest'
import { SiwcAccountController } from '../src/client/account-controller.ts'
import { SiwcAccountPanel } from '../src/client/card.tsx'
import { cardEn, cardZh } from '../src/client/locales.ts'

const url = 'https://auth.openai.com/authorize?state=test'
const idle = { signedIn: false }
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
afterEach(() => { vi.unstubAllGlobals() })
function fixture(initial: object = idle) {
  const popup = { opener: {}, location: { href: 'about:blank' }, close: vi.fn() }
  vi.stubGlobal('window', { open: vi.fn(() => popup) })
  const off = vi.fn(async () => {})
  const remote = {
    getStatus: vi.fn(async () => ({ ok: true, value: initial })),
    startSignIn: vi.fn(async (_clientId?: string) => ({ ok: true, value: { id: 'owned', authorizationUrl: url } })),
    cancelSignIn: vi.fn(async (_id: string) => ({ ok: true, value: { signedIn: false, attempt: { id: 'owned', phase: 'cancelled' } } })),
    signOut: vi.fn(async () => ({ ok: true, value: { revoked: false } })),
  }
  const controller = new SiwcAccountController({ remote: { $mount: async () => off }, inject: (_names: string[], callback: (ctx: unknown) => () => void) => { const dispose = callback({ remote: { siwcAccount: remote } }); return { dispose: async () => dispose() } } } as never)
  return { controller, remote, popup, off }
}
describe('account panel state', () => {
  it('renders a localized failed-attempt alert with a usable retry action', () => {
    for (const dictionary of [cardEn, cardZh]) {
      const retry = vi.fn()
      const element = SiwcAccountPanel({
        t: (key) => dictionary[key as keyof typeof dictionary] ?? key,
        state: { busy: false, loading: false, confirmSignOut: false, status: { signedIn: false, attempt: { id: 'failed', phase: 'failed', error: 'sensitive details are not displayed' } } },
        face: { signIn: retry } as never,
      })
      const children = element.props.children as Array<{ props?: { role?: string; children?: unknown; onClick?: () => void } } | null>
      expect(children.find(child => child?.props?.role === 'alert')?.props?.children).toBe(dictionary.signInFailed)
      const footer = children.find(child => Array.isArray(child?.props?.children) && (child?.props?.children as Array<{ props?: { onClick?: unknown } } | null>).some(item => item?.props?.onClick === retry))
      expect(footer).toBeDefined()
    }
  })
  it('opens the handoff immediately and keeps its link when status polling fails', async () => {
    const f = fixture()
    await tick()
    f.remote.getStatus.mockRejectedValue(new Error('temporary connection failure'))
    await f.controller.signIn()
    expect(f.popup.location.href).toBe(url)
    expect(f.controller.inject().hooks.siwcAccount.getSnapshot().status?.attempt?.authorizationUrl).toBe(url)
    await f.controller.dispose()
    expect(f.remote.cancelSignIn).toHaveBeenCalledWith('owned')
    expect(f.off).toHaveBeenCalledOnce()
  })
  it('does not automatically cancel an attempt owned by another tab', async () => {
    const f = fixture({ signedIn: false, attempt: { id: 'other', phase: 'waiting', authorizationUrl: url } })
    await tick()
    await f.controller.dispose()
    expect(f.remote.cancelSignIn).not.toHaveBeenCalled()
    expect(f.off).toHaveBeenCalledOnce()
  })
  it('reauthorizes the existing registration instead of creating another app', async () => {
    const f = fixture({ signedIn: true, account: { clientId: 'oaiapp_test', scopes: [], planGranted: false } })
    await tick()
    await f.controller.signIn()
    expect(f.remote.startSignIn).toHaveBeenCalledWith('oaiapp_test')
    await f.controller.dispose()
  })
})


describe('local spend meter panel', () => {
  const usage = { requests: 3, inputTokens: 120, cacheReadTokens: 40, outputTokens: 60, reasoningTokens: 10, since: '2026-12-02T00:00:00.000Z', lastAt: '2026-12-02T01:00:00.000Z' }
  it('renders the meter with the manage-usage link only when usage is recorded', () => {
    for (const dictionary of [cardEn, cardZh]) {
      const withUsage = SiwcAccountPanel({
        t: (key) => dictionary[key as keyof typeof dictionary] ?? key,
        state: { busy: false, loading: false, confirmSignOut: false, status: { signedIn: true, account: { clientId: 'oaiapp_test', scopes: [], planGranted: true, usage } } },
        face: {} as never,
      })
      const children = withUsage.props.children as Array<{ props?: { className?: string; children?: unknown } } | null>
      const meter = children.find(child => child?.props?.className === 'siwc-account-usage')
      expect(meter).toBeDefined()
      const meterChildren = meter!.props!.children as Array<{ props?: { href?: string } } | string | null>
      expect(meterChildren.some(item => typeof item === 'object' && item !== null && item.props?.href === 'https://chatgpt.com/settings/usage')).toBe(true)
      const withoutUsage = SiwcAccountPanel({
        t: (key) => dictionary[key as keyof typeof dictionary] ?? key,
        state: { busy: false, loading: false, confirmSignOut: false, status: { signedIn: true, account: { clientId: 'oaiapp_test', scopes: [], planGranted: true } } },
        face: {} as never,
      })
      expect((withoutUsage.props.children as Array<{ props?: { className?: string } } | null>).some(child => child?.props?.className === 'siwc-account-usage')).toBe(false)
    }
  })
})


describe('v2.2.0 panel telemetry, catalog table, and refreshCatalog (D7)', () => {
  it('renders Cache Hit %, Cached Catalog table + Refresh Catalog button, and passive usage window only when present', () => {
    const usage = { requests: 3, inputTokens: 120, cacheReadTokens: 40, outputTokens: 60, reasoningTokens: 10, since: '2026-12-02T00:00:00.000Z', lastAt: '2026-12-02T01:00:00.000Z' }
    const catalog = [
      { slug: 'gpt-6.2', displayName: 'GPT 6.2', contextWindow: 272000, maxContextWindow: 872000, efforts: ['low', 'high'], fastAvailable: true, visibility: 'list' },
    ]
    const usageWindow = {
      capturedAt: '2026-12-02T01:00:00.000Z',
      primary: { usedPercent: 40, windowMinutes: 300, resetAfterSeconds: 600 },
      headers: { 'x-codex-primary-used-percent': '40' },
    }
    const refreshCatalog = vi.fn()
    for (const dictionary of [cardEn, cardZh]) {
      const t = (key: string, params?: Record<string, unknown>) => {
        let msg = String(dictionary[key as keyof typeof dictionary] ?? key)
        if (params) for (const [k, v] of Object.entries(params)) msg = msg.replaceAll(`{${k}}`, String(v))
        return msg
      }
      const withAll = SiwcAccountPanel({
        t,
        state: {
          busy: false,
          loading: false,
          confirmSignOut: false,
          status: { signedIn: true, account: { clientId: 'oaiapp_test', scopes: [], planGranted: true, usage, catalog, catalogUpdatedAt: '2026-12-02T01:00:00.000Z', usageWindow } },
        },
        face: { refreshCatalog } as never,
      })
      const children = withAll.props.children as Array<{ props?: { className?: string; children?: unknown } } | null>
      const meter = children.find(child => child?.props?.className === 'siwc-account-usage')
      expect(JSON.stringify(meter)).toContain('25%')
      const catEl = children.find(child => child?.props?.className === 'siwc-catalog')
      expect(catEl).toBeDefined()
      expect(JSON.stringify(catEl)).toContain('gpt-6.2')
      expect(JSON.stringify(catEl)).toContain(dictionary.catalogFastBadge)
      const winEl = children.find(child => (child as { type?: { name?: string }; props?: { window?: unknown } } | null)?.props?.window !== undefined)
      expect(winEl).toBeDefined()

      const withoutWin = SiwcAccountPanel({
        t,
        state: {
          busy: false,
          loading: false,
          confirmSignOut: false,
          status: { signedIn: true, account: { clientId: 'oaiapp_test', scopes: [], planGranted: true, usage, catalog, usageWindow: null } },
        },
        face: { refreshCatalog } as never,
      })
      const childrenNoWin = withoutWin.props.children as Array<{ props?: { window?: unknown } } | null>
      expect(childrenNoWin.some(child => child?.props?.window !== undefined)).toBe(false)
    }
  })

  it('client SiwcAccountController.refreshCatalog() calls remote.refreshCatalog and updates status', async () => {
    const f = fixture({ signedIn: true, account: { clientId: 'oaiapp_test', scopes: [], planGranted: true } })
    const refreshedStatus = {
      signedIn: true,
      account: {
        clientId: 'oaiapp_test',
        scopes: ['chatgpt.tokens.use.direct'],
        planGranted: true,
        catalog: [{ slug: 'gpt-fresh', displayName: 'GPT Fresh', efforts: ['high'], fastAvailable: true }],
      },
    }
    ;(f.remote as Record<string, unknown>).refreshCatalog = vi.fn(async () => ({ ok: true, value: refreshedStatus }))
    await tick()
    f.controller.inject().refreshCatalog()
    await vi.waitFor(() => {
      expect(f.controller.inject().hooks.siwcAccount.getSnapshot().status).toEqual(refreshedStatus)
    })
    await f.controller.dispose()
  })
})
