/**
 * Localized account-changed refusals in the accounts store.
 *
 * cf9c5d7 (2.0.2) replaced the rc.3 `SiwcError.fromKey('catalogAccountChanged',
 * 'CATALOG_ACCOUNT_CHANGED')` with a plain English Error and dropped the key.
 * These pin the restored catalog refusal and the same treatment for the two
 * usage-recording refusals: stable code, English `.message` from the
 * dictionary, zh rendering through localizeError, and nothing written.
 */
import { describe, expect, it } from 'vitest'
import { localizeError, SiwcError } from 'siwc-core/errors'
import { errorEn, errorZh } from 'siwc-core/locales/errors'
import { signedInStore } from './store-fixture.ts'

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p } catch (e) { return e } return undefined }

describe('account-changed refusals are localized SiwcErrors', () => {
  it('catalogAccountChanged keeps the rc.3 EN and zh-CN text', () => {
    expect(errorEn.catalogAccountChanged).toBe('The signed-in account changed during catalog refresh. Refresh the model index again.')
    expect(errorZh.catalogAccountChanged).toBe('刷新目录期间，登录账户已更改。请重新刷新模型索引。')
  })

  it('saveModels refuses a changed account with CATALOG_ACCOUNT_CHANGED and writes nothing', async () => {
    const store = await signedInStore()
    const before = JSON.stringify(await store.active())
    const err = await caught(store.saveModels({ client_id: 'oaiapp_test', subject: 'someone-else' }, 'https://api.openai.com/v1/models', [{ slug: 'm', displayName: 'M', visibility: 'list' }]))
    expect(err).toBeInstanceOf(SiwcError)
    expect((err as SiwcError).code).toBe('CATALOG_ACCOUNT_CHANGED')
    expect((err as SiwcError).message).toBe(errorEn.catalogAccountChanged)
    expect(localizeError(err, 'zh')).toBe(errorZh.catalogAccountChanged)
    expect(localizeError(err, 'en')).toBe(errorEn.catalogAccountChanged)
    expect(JSON.stringify(await store.active())).toBe(before)
  })

  it('recordUsage refuses a changed account with USAGE_ACCOUNT_CHANGED', async () => {
    const store = await signedInStore()
    const err = await caught(store.recordUsage({ client_id: 'oaiapp_test', subject: 'someone-else' }, { inputTokens: 5 }))
    expect((err as SiwcError).code).toBe('USAGE_ACCOUNT_CHANGED')
    expect((err as SiwcError).message).toBe(errorEn.usageAccountChanged)
    expect(localizeError(err, 'zh')).toBe(errorZh.usageAccountChanged)
    expect((await store.active())!.usage).toBeUndefined()
  })

  it('recordUsageWindow refuses a changed account with USAGE_WINDOW_ACCOUNT_CHANGED', async () => {
    const store = await signedInStore()
    const err = await caught(store.recordUsageWindow({ client_id: 'unknown-client', subject: 'sub-1' }, { capturedAt: new Date(0).toISOString(), headers: {} }))
    expect((err as SiwcError).code).toBe('USAGE_WINDOW_ACCOUNT_CHANGED')
    expect((err as SiwcError).message).toBe(errorEn.usageWindowAccountChanged)
    expect(localizeError(err, 'zh')).toBe(errorZh.usageWindowAccountChanged)
    expect((await store.active())!.usageWindow).toBeUndefined()
  })

  it('the matching account still records normally', async () => {
    const store = await signedInStore()
    await store.recordUsage({ client_id: 'oaiapp_test', subject: 'sub-1' }, { inputTokens: 5 })
    expect((await store.active())!.usage?.inputTokens).toBe(5)
  })
})
