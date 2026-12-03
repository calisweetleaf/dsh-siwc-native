/**
 * The ChatGPT SIWC settings card: a staged form over the plugin's settings
 * namespace, bound to the Plugins page's `plugins.item` slot.
 *
 * @module dsh-chatgpt-siwc/client/controller
 */

import { RESPONSES_EFFORTS } from 'siwc-core/constants'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm as SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  SiwcCardForm,
  booleanField,
  modelOverridesField,
  positiveIntField,
  selectField,
  textField,
  type SiwcCardActions,
  type SiwcCardShell,
  type SiwcFieldState,
} from './card-form.ts'
import type { SiwcAccountController, AccountFace, AccountState } from './account-controller.ts'

/** The settings section this card edits — the server Config keys, one-to-one. */
export interface SiwcCardConfig {
  /** Provider route harness configs select this provider by. */
  provider?: string
  /** App name shown at the first sign-in consent screen. */
  agentNameHint?: string
  /** Reasoning effort materialized when a call names none; empty keeps the model default. */
  reasoningEffort?: string
  /** Service tier preference (`'default'` omits `service_tier`; `'priority'` requests Fast tier when supported). */
  serviceTier?: 'default' | 'priority'
  /** Global context budget cap in tokens (clamped to catalog `contextWindow`). */
  contextBudget?: number
  /** Include `visibility: 'hide'` models in discovery/picker output. */
  includeHiddenModels?: boolean
  /** Per-model metadata corrections (`contextWindow` / `efforts` per model id). */
  modelOverrides?: Record<string, { contextWindow?: number; efforts?: string[] }>
  /** Public API base the plan token is scoped to. */
  apiBaseUrl?: string
  /** Accounts file override; empty uses the Harness home default. */
  storePath?: string
}

/** Same reasoning controls as the native provider picker. */
export const EFFORT_OPTIONS = RESPONSES_EFFORTS

/** Supported service tier values for the settings select control. */
export const SERVICE_TIER_OPTIONS = ['default', 'priority'] as const

/** What the card renders: the shared shell plus one state per field. */
export interface SiwcCardState extends SiwcCardShell {
  provider: SiwcFieldState
  agentNameHint: SiwcFieldState
  reasoningEffort: SiwcFieldState
  serviceTier: SiwcFieldState
  contextBudget: SiwcFieldState
  includeHiddenModels: SiwcFieldState
  modelOverrides: SiwcFieldState
  apiBaseUrl: SiwcFieldState
  storePath: SiwcFieldState
}

/** The registration-side face the card's slot entry injects. */
export interface SiwcCardFace extends SiwcCardActions, AccountFace {
  hooks: {
    /** Card snapshot bound by the renderer as useSiwcCard. */
    siwcCard: SnapshotStore<SiwcCardState>
    siwcAccount: AccountFace['hooks']['siwcAccount']
  }
}

/** Bridges the plugin's settings namespace onto the card's staged form. */
export class SiwcCardController {
  private readonly form: SiwcCardForm<SiwcCardConfig>
  private readonly store: SnapshotStore<SiwcCardState>

  /**
   * @param scope - the bound settings scope for the plugin's namespace.
   */
  constructor(scope: SettingsScope<SiwcCardConfig>, private readonly account?: SiwcAccountController) {
    this.form = new SiwcCardForm<SiwcCardConfig>(scope, [
      textField('provider'),
      textField('agentNameHint'),
      selectField('reasoningEffort', EFFORT_OPTIONS),
      selectField('serviceTier', SERVICE_TIER_OPTIONS),
      positiveIntField('contextBudget'),
      booleanField('includeHiddenModels'),
      modelOverridesField('modelOverrides', EFFORT_OPTIONS),
      textField('apiBaseUrl'),
      textField('storePath'),
    ])
    this.store = this.form.bind(() => this.projection())
  }

  private projection(): SiwcCardState {
    return {
      ...this.form.shell(),
      provider: this.form.field('provider'),
      agentNameHint: this.form.field('agentNameHint'),
      reasoningEffort: this.form.field('reasoningEffort'),
      serviceTier: this.form.field('serviceTier'),
      contextBudget: this.form.field('contextBudget'),
      includeHiddenModels: this.form.field('includeHiddenModels'),
      modelOverrides: this.form.field('modelOverrides'),
      apiBaseUrl: this.form.field('apiBaseUrl'),
      storePath: this.form.field('storePath'),
    }
  }

  /**
   * Build the face the card's slot registration injects.
   * @returns the card's snapshot and its form actions.
   */
  inject(): SiwcCardFace {
    const account = this.account?.inject()
    const fallback = account ?? emptyAccountFace()
    return { ...fallback, hooks: { siwcCard: this.store, siwcAccount: fallback.hooks.siwcAccount }, ...this.form.actions() }
  }

  /** Drop the form's projection listeners; the scope's own lifecycle is separate. */
  dispose(): void {
    this.form.dispose()
  }
}

function emptyAccountFace(): AccountFace {
  const store = createSnapshotStore<AccountState>({ busy: false, loading: false, confirmSignOut: false })
  return { hooks: { siwcAccount: store }, refresh() {}, refreshCatalog() {}, signIn() {}, cancel() {}, requestSignOut() {}, cancelSignOut() {}, signOut() {} }
}
