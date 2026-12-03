/**
 * DSH -> SIWC request mapper (lane8 §5, migration step M4).
 *
 * `serializeRequest` keeps its exported contract: it turns a harness
 * `GenerateOptions` into the portable `SiwcRequest` IR and renders it through
 * the core wire builder (`siwc-core/core/wire/request`). The plan-usage contract —
 * `store:false`, `stream:true`, system prompts as top-level `instructions`
 * (never `role:"system"` input items), function tools only, no refused fields —
 * is enforced by the builder; this layer rethrows the builder's `SiwcError` as
 * the host's `LlmError` with the identical code and message.
 *
 * Attachments: a surface image in a USER message is carried as `input_image`
 * (a `data:` URL of the request version the adapter read from the host's
 * attachment service) when — and only when — the adapter passes `images`,
 * which it does only for a model whose catalog row discloses image input. The
 * image is preceded by the host's own handle text (`requestImageHandleText`), so
 * the model can name the attachment. Everything else keeps the text projection:
 * every image on a text-only route (`textOnlyImageText`), an offloaded image on
 * an image route (`offloadedImageText`), every file (`fileHandleText`), and any
 * attachment nested in a tool result, because a function output is a string on
 * this route. The projection lives in the mapper's complete block walk so it
 * also enters tool-result content, which `projectImagesForTextModel` does not
 * walk. With `images` absent the wire bytes are exactly the pre-image-input
 * bytes (golden fixtures). Images only ever ride in user input items, which
 * follow the top-level `instructions`, so they never sit before the stable
 * system prefix. The portable builder still refuses a bare image reference.
 *
 * Prompt caching (0.2.1-rc.5):
 * - `prompt_cache_key` = the harness session id (hashed when longer than
 *   64 chars), stable across every turn of one session.
 * - The adapter mirrors this value in the `session-id` request header as a
 *   cache-affinity hint. Cache-hit effectiveness remains route-dependent.
 * - Only the LEADING system messages become `instructions`. A later system
 *   message (DSH sends one when the prompt changes, because the adapter
 *   declares `systemPromptUpdate: 'in-history'`) becomes a developer item
 *   in place, so the cached prefix above it survives.
 *
 * Reasoning replay: with `store: false` there is no server-side state, so
 * the request asks for `reasoning.encrypted_content` and the adapter keeps
 * each completed reasoning item in the message's ReplayEnvelope. Replay
 * only happens when the envelope's key matches this account + model.
 *
 * @module dsh-chatgpt-siwc/serialize
 */

import { LlmError, fileHandleText, offloadedImageText, requestImageHandleText, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message, ModelModality } from '@deepseek-ai/dsh-llm'
import { createHash } from 'node:crypto'
import { SiwcError } from 'siwc-core/errors'
import { setHasher } from 'siwc-core/hasher'
import { buildResponsesRequest } from 'siwc-core/core/wire/request'
import type { ResponsesRequest } from 'siwc-core/core/wire/request'
import type { SiwcAssistantPart, SiwcInputPart, SiwcItem, SiwcRequest, SiwcReplayRecord } from 'siwc-core/core/ir'
import type { PreparedImage } from './images.ts'
import { SERIALIZABLE_INPUT_MODALITIES as RAW_SERIALIZABLE_INPUT_MODALITIES } from './modalities.ts'

export { EFFORT_MAP, promptCacheKey, replayKey } from 'siwc-core/core/wire/request'
export type { ResponsesInputItem, ResponsesRequest } from 'siwc-core/core/wire/request'

// M10: the Node build injects the platform hasher. The core wire builder ships a
// byte-identical pure-TS SHA-256 default for portable runtimes; here the host swaps
// in node:crypto so every wire body this mapper renders uses the platform digest.
setHasher({ sha256Hex: input => createHash('sha256').update(input).digest('hex') })

/** Legacy 0.1.x histories remain serializable; 0.2.x uses first-class tool messages. */
type InputBlock = ContentBlock | { type: 'tool-result'; toolCallId: string; content: readonly InputBlock[] }

/** Adapter-private replay data for one response (see ReplayEnvelope). */
export interface SiwcReplayResponse { v: 1; key: string }
/** One per emitted block: a reasoning block's native item, or null. */
export type SiwcReplayBlock = { encrypted_content: string; summary: { type: 'summary_text'; text: string }[] } | null

/**
 * The input modalities a serialized request can carry. Images ride as
 * `input_image` data URLs in user messages when the adapter resolved their
 * bytes; the adapter's modality declaration is the catalog's advertised set
 * intersected with this one, so only a model that discloses image input is
 * ever declared image-capable. Files are never carried (handle text only).
 */
export const SERIALIZABLE_INPUT_MODALITIES: readonly ModelModality[] = RAW_SERIALIZABLE_INPUT_MODALITIES

/** Image request versions keyed by attachment id, prepared by the adapter for an image-capable model. */
export type SerializeImages = ReadonlyMap<string, PreparedImage>

function flattenText(blocks: readonly InputBlock[]): string {
  return blocks.filter(block => block.type === 'text').map(block => block.text).join('')
}

function replayBlocksFor(message: Message, key: string | undefined): readonly SiwcReplayBlock[] | undefined {
  if (key === undefined || message.role !== 'assistant') return undefined
  const state = (message.source as { replayState?: unknown }).replayState as { response?: unknown; blocks?: unknown } | undefined
  const response = state?.response as Partial<SiwcReplayResponse> | undefined
  if (response?.v !== 1 || response.key !== key || !Array.isArray(state?.blocks)) return undefined
  if (state.blocks.length !== message.content.length) return undefined
  return state.blocks as SiwcReplayBlock[]
}

/** Append host text as its own part, newline-separated from preceding user text. */
function pushProjectedText(parts: SiwcInputPart[], text: string): void {
  // The newline keeps the placeholder from being glued to the user's own
  // words, because the wire builder concatenates adjacent text parts.
  const previous = parts[parts.length - 1]
  const separator = previous?.kind === 'text' && previous.text.length > 0 && !previous.text.endsWith('\n')
    ? '\n'
    : ''
  parts.push({ kind: 'text', text: separator + text })
}

/**
 * Project input-side content blocks onto IR parts; non-input blocks carry no input form.
 * @param images - prepared versions; present only for a surface user message on an image-capable model.
 */
function inputParts(blocks: readonly InputBlock[], images?: SerializeImages): SiwcInputPart[] {
  const parts: SiwcInputPart[] = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push({ kind: 'text', text: block.text })
    else if (block.type === 'image' && images !== undefined) {
      if (block.offloaded === true) {
        pushProjectedText(parts, offloadedImageText(block.attachment))
        continue
      }
      const id = String(block.attachment.attachmentId)
      const version = images.get(id)
      if (version === undefined) {
        // The adapter prepares every surface occurrence; a gap is a defect, never a silent drop.
        throw new LlmError(`ChatGPT image input was not prepared for attachment ${id.slice(0, 15)}; the request was not sent.`, 'UNSUPPORTED_CONTENT')
      }
      pushProjectedText(parts, requestImageHandleText(block.attachment, version))
      parts.push({ kind: 'image', ref: id, inline: { mediaType: version.mediaType, base64: version.base64 } })
    }
    else if (block.type === 'image' || block.type === 'file') {
      // One walk covers surface occurrences and content nested in a tool
      // result alike. The text is the host's own, verbatim.
      const text = block.type === 'image'
        ? textOnlyImageText(block.attachment)
        : fileHandleText(block.attachment, undefined)
      pushProjectedText(parts, text)
    }
    // Nested content never receives `images`: a function output is a string here.
    else if (block.type === 'tool-result') parts.push({ kind: 'tool-result', callId: String(block.toolCallId), parts: inputParts(block.content) })
  }
  return parts
}

/** Project assistant content blocks onto ordered IR parts (replay indexes by position). */
function assistantParts(blocks: readonly InputBlock[]): SiwcAssistantPart[] {
  const parts: SiwcAssistantPart[] = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push({ kind: 'text', text: block.text })
    else if (block.type === 'reasoning') parts.push({ kind: 'reasoning', text: block.text })
    else if (block.type === 'tool-call') parts.push({ kind: 'tool-call', callId: String(block.id), name: block.name, arguments: block.arguments })
  }
  return parts
}

/**
 * Build one Responses request from a harness request.
 * @param options - the harness request.
 * @param defaults - adapter defaults (reasoning effort when the request names none;
 *   `images` only for an image-capable model — absent, every image is text-projected).
 * @returns the wire body; forbidden fields are absent by construction.
 */
export function serializeRequest(
  options: GenerateOptions,
  defaults: { reasoningEffort?: string; reasoningSummary?: boolean; replayKey?: string; serviceTier?: 'default' | 'priority'; images?: SerializeImages } = {},
): ResponsesRequest {
  const instructions: string[] = []
  if (options.system !== undefined && options.system.length > 0) instructions.push(options.system)

  const items: SiwcItem[] = []
  let leading = true
  for (const message of options.messages as readonly Message[]) {
    if (message.role !== 'system') leading = false
    const id = String(message.id)

    if (message.role === 'tool') {
      items.push({ role: 'tool', id, callId: String(message.toolCallId), parts: inputParts(message.content) })
      continue
    }
    if (message.role === 'system') {
      const text = flattenText(message.content)
      if (text.length === 0) continue
      // Leading prompt -> instructions; a later one stays in place so the
      // cached prefix before it is reused.
      if (leading) instructions.push(text)
      else items.push({ role: 'system', id, parts: [{ kind: 'text', text }] })
      continue
    }
    if ((message.role as string) === 'developer') {
      // Tool-change events etc.; only their text has a Responses form.
      const text = flattenText(message.content)
      if (text.length > 0) items.push({ role: 'developer', id, parts: [{ kind: 'text', text }] })
      continue
    }
    if (message.role === 'assistant') {
      const replay = replayBlocksFor(message, defaults.replayKey)
      const record: SiwcReplayRecord | undefined = replay === undefined
        ? undefined
        : { v: 1, key: defaults.replayKey!, blocks: replay }
      items.push({ role: 'assistant', id, parts: assistantParts(message.content), ...(record === undefined ? {} : { replay: record }) })
      continue
    }
    // User text and function outputs retain their original order.
    items.push({ role: 'user', id, parts: inputParts(message.content, defaults.images) })
  }

  const effort = options.reasoningEffort !== undefined ? String(options.reasoningEffort) : defaults.reasoningEffort
  const request: SiwcRequest = {
    model: options.model,
    ...(instructions.length > 0 ? { system: instructions.join('\n\n') } : {}),
    items,
    ...(options.tools !== undefined && options.tools.length > 0
      ? { tools: options.tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) }
      : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(defaults.reasoningSummary !== undefined ? { reasoningSummary: defaults.reasoningSummary } : {}),
    ...(options.sessionId !== undefined ? { sessionId: String(options.sessionId) } : {}),
    ...(defaults.serviceTier === 'priority' ? { serviceTier: 'priority' as const } : {}),
  }
  try {
    return buildResponsesRequest(request)
  } catch (error) {
    if (error instanceof SiwcError) throw new LlmError(error.message, error.code)
    throw error
  }
}
