/**
 * The host-agnostic SIWC account session engine (lane8 §1.3, M7; moved into siwc-core at M9, patch 0028). Owns the
 * sign-in attempt state machine: the LiveAttempt lifecycle, the startSignIn
 * urlReady/reporter/running choreography, the cancel/sign-out concurrency guards
 * and aborts, dispose, the token-free status/diagnose projections, and the pure
 * handoff-URL / error-sanitizing helpers.
 *
 * No host imports and no `node:*`. The host-coupled mechanisms arrive BY REFERENCE
 * through `SiwcSessionHost`: `newId` (node:crypto randomUUID), `emit`
 * (ctx.emit('llm/adapters-updated')), `log` (ctx.logger), `auth.login`/`auth.logout`
 * (oauth.ts), `doctorReport` (doctor.ts) and the `isSignedIn`/`planGranted`
 * predicates (store.ts, host-coupled at runtime). `SiwcError` is host-free and
 * imported directly; the account/store/oauth types come from the core type contract
 * (type-only, erased). The
 * Typert `SiwcAccountController` becomes a façade delegating here.
 *
 * @module siwc-core/core/account/session
 */
import { SiwcError } from '../../errors.ts'
import { toSafeCatalogModel } from '../../account-types.ts'
import type { SiwcAccountAttempt, SiwcAccountStatus, SiwcSignInStart, SiwcSignOutResult } from '../../account-types.ts'
import type { LoginOptions, LoginReporter, LoginResult } from '../../oauth-types.ts'
import type { AccountRecord, SiwcAccountsStore } from '../../store-types.ts'

/** The real host mechanisms, injected by reference (no namesake copies). */
export interface SiwcSessionHost {
  store: () => SiwcAccountsStore
  agentNameHint: () => string
  auth: { login: (options: LoginOptions) => Promise<LoginResult>; logout: (store: SiwcAccountsStore) => Promise<SiwcSignOutResult> }
  newId: () => string
  emit: () => void
  log: (level: 'info' | 'warn', text: string) => void
  isSignedIn: (account: AccountRecord | undefined) => account is AccountRecord
  planGranted: (account: AccountRecord | undefined) => boolean
  doctorReport: (store: SiwcAccountsStore) => Promise<Record<string, unknown>>
  refreshCatalog?: () => Promise<void>
}

interface LiveAttempt extends SiwcAccountAttempt { controller: AbortController; finished: boolean; running?: Promise<void> }

export class SiwcAccountSession {
  private attempt: LiveAttempt | undefined
  private signingOut = false

  constructor(private readonly host: SiwcSessionHost) {}

  async getStatus(): Promise<SiwcAccountStatus> {
    const account = await this.host.store().active()
    const planReady = this.host.planGranted(account)
    return {
      signedIn: this.host.isSignedIn(account),
      ...(account ? { account: {
        ...(account.email ? { email: account.email } : {}), ...(account.name ? { name: account.name } : {}),
        clientId: account.client_id, scopes: [...account.scopes], planGranted: planReady,
        ...(account.expires_at === undefined ? {} : { accessTokenExpiresAt: new Date(account.expires_at).toISOString() }),
        ...(account.usage === undefined ? {} : { usage: { ...account.usage } }),
        ...(planReady && Array.isArray(account.models) ? { catalog: account.models.map(toSafeCatalogModel) } : {}),
        ...(planReady && typeof account.modelsFetchedAt === 'number' && Number.isFinite(account.modelsFetchedAt)
          ? { catalogUpdatedAt: new Date(account.modelsFetchedAt).toISOString() }
          : {}),
        usageWindow: account.usageWindow ?? null,
      } } : {}),
      ...(this.attempt ? { attempt: this.publicAttempt(this.attempt) } : {}),
    }
  }

  async refreshCatalog(): Promise<SiwcAccountStatus> {
    await this.host.refreshCatalog?.()
    return this.getStatus()
  }

  async startSignIn(clientId?: string): Promise<SiwcSignInStart> {
    if (this.signingOut) throw new SiwcError('ChatGPT sign-out is still in progress', 'SIGN_OUT_IN_PROGRESS')
    if (this.attempt && !this.attempt.finished) throw new SiwcError('a ChatGPT sign-in is already in progress', 'LOGIN_IN_PROGRESS')
    const attempt: LiveAttempt = { id: this.host.newId(), phase: 'waiting', finished: false, controller: new AbortController() }
    this.attempt = attempt
    let resolveUrl!: (url: string) => void, rejectUrl!: (error: Error) => void, hasUrl = false
    const urlReady = new Promise<string>((resolve, reject) => { resolveUrl = resolve; rejectUrl = reject })
    const reporter: LoginReporter = { line: line => {
      const url = authorizeUrlFromLine(line)
      if (!url || hasUrl) return
      hasUrl = true; attempt.authorizationUrl = url; resolveUrl(url)
    }, stage: stage => {
      attempt.stage = stage
      this.host.log('info', `sign-in ${attempt.id.slice(0, 8)}: ${stage}`)
    } }
    const running = this.host.auth.login({ store: this.host.store(), agentNameHint: this.host.agentNameHint(), clientId,
      openBrowser: false, reporter, signal: attempt.controller.signal }).then(() => {
      attempt.phase = 'succeeded'; attempt.authorizationUrl = undefined; this.host.emit()
    }, error => {
      attempt.phase = attempt.controller.signal.aborted ? 'cancelled' : 'failed'
      attempt.authorizationUrl = undefined; attempt.error = safeError(error); attempt.code = errorCode(error)
      // Token-free: SiwcError messages never carry credentials. This is the
      // line an operator reads when the browser tab is gone.
      this.host.log('warn', `sign-in ${attempt.id.slice(0, 8)} ${attempt.phase} at ${attempt.stage ?? 'start'}: ${attempt.code} ${error instanceof Error ? error.message : String(error)}`)
      if (!hasUrl) rejectUrl(error instanceof Error ? error : new Error('ChatGPT sign-in could not start'))
    }).finally(() => { attempt.finished = true })
    attempt.running = running
    try { return { id: attempt.id, authorizationUrl: await urlReady } }
    catch (error) { throw new SiwcError(safeError(error), 'LOGIN_START_FAILED', { cause: error }) }
  }

  async cancelSignIn(attemptId: string): Promise<SiwcAccountStatus> {
    const attempt = this.attempt
    if (attempt?.id === attemptId && !attempt.finished) { attempt.controller.abort(); await attempt.running }
    return this.getStatus()
  }

  async signOut(): Promise<SiwcSignOutResult> {
    if (this.signingOut) throw new SiwcError('ChatGPT sign-out is already in progress', 'SIGN_OUT_IN_PROGRESS')
    this.signingOut = true
    try {
      if (this.attempt && !this.attempt.finished) { this.attempt.controller.abort(); await this.attempt.running }
      const result = await this.host.auth.logout(this.host.store())
      this.host.emit(); return result
    } finally { this.signingOut = false }
  }

  /** Token-free diagnostics (same report as `dsh-chatgpt-siwc doctor`). */
  async diagnose(): Promise<Record<string, unknown>> {
    return { ...(await this.host.doctorReport(this.host.store())), attempt: this.attempt ? this.publicAttempt(this.attempt) : null }
  }

  async dispose(): Promise<void> {
    if (this.attempt && !this.attempt.finished) {
      // A reload or disable while the browser is on ChatGPT closes the loopback
      // listener; say so instead of failing silently.
      this.host.log('warn', `plugin unloading during sign-in ${this.attempt.id.slice(0, 8)} at ${this.attempt.stage ?? 'start'}; the attempt is cancelled`)
      this.attempt.controller.abort(); await this.attempt.running
    }
  }

  private publicAttempt(attempt: LiveAttempt): SiwcAccountAttempt {
    return { id: attempt.id, phase: attempt.phase, ...(attempt.authorizationUrl ? { authorizationUrl: attempt.authorizationUrl } : {}), ...(attempt.error ? { error: attempt.error } : {}), ...(attempt.code ? { code: attempt.code } : {}), ...(attempt.stage ? { stage: attempt.stage } : {}) }
  }
}

function authorizeUrlFromLine(line: string): string | undefined {
  try { const url = new URL(line.trim()); if (url.protocol !== 'https:' || url.searchParams.get('response_type') !== 'code' || url.searchParams.get('code_challenge_method') !== 'S256' || !url.searchParams.get('redirect_uri')?.startsWith('http://127.0.0.1:')) return undefined; url.searchParams.delete('id_token_hint'); return url.toString() } catch { return undefined }
}
function errorCode(error: unknown): string {
  return error instanceof SiwcError && /^[A-Za-z0-9_]+$/u.test(error.code) ? error.code : 'AUTHORIZATION_FAILED'
}
function safeError(error: unknown): string {
  if (error instanceof SiwcError) {
    const code = /^[A-Za-z0-9_]+$/u.test(error.code) ? error.code : 'AUTHORIZATION_FAILED'
    return `${code}: ChatGPT sign-in could not be completed. Try again.`
  }
  return 'ChatGPT sign-in could not be completed on this host. Try again.'
}
