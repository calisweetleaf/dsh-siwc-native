/**
 * The unsupported-content boundary.
 *
 * A route that cannot carry attachment bytes must not fail the request. The
 * host owns the shared projection vocabulary — `textOnlyImageText`,
 * `fileHandleText`, `projectImagesForTextModel`, `projectFilesToText` — so a
 * session containing an attachment stays sendable. These tests pin that the
 * mapper uses the host's own text verbatim, including occurrences nested in a
 * tool result (which the host's surface walk does not enter), instead of a hard
 * UNSUPPORTED_CONTENT throw that poisons every later request.
 *
 * The portable core builder still refuses raw image/file IR — it holds no
 * attachment bytes — and that invariant is pinned here too.
 */
import { describe, expect, it, vi } from 'vitest'
import { MessageId, fileHandleText, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import { buildResponsesRequest } from 'siwc-core/core/wire/request'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import { serializeRequest } from '../src/serialize.ts'
import { signedInStore } from './store-fixture.ts'

const imageAttachment = {
  attachmentId: 'sha256:synthetic-image-fixture',
  mediaType: 'image/png',
  bytes: 12,
  width: 2,
  height: 2,
  name: 'fixture.png',
}

const fileAttachment = {
  attachmentId: 'sha256:synthetic-file-fixture',
  name: 'fixture.txt',
  bytes: 12,
}

const imageBlock = { type: 'image', attachment: imageAttachment } as ContentBlock
const fileBlock = { type: 'file', attachment: fileAttachment } as ContentBlock

/** The host's own text, computed from the host's own functions. */
const IMAGE_TEXT = textOnlyImageText(imageAttachment as never)
const FILE_TEXT = fileHandleText(fileAttachment as never, undefined)

function userMessage(content: readonly ContentBlock[], id = 'attachment-fixture'): Message {
  return { id: MessageId(id), role: 'user', content, source: { kind: 'user' } }
}

function toolResultImage(callId: string): ContentBlock {
  return { type: 'tool-result', toolCallId: callId as never, content: [imageBlock] } as ContentBlock
}

const baseOptions: GenerateOptions = {
  provider: 'siwc-dsh-core',
  model: 'gpt-fixture',
  messages: [],
}

function serialize(content: readonly ContentBlock[]) {
  return serializeRequest({ ...baseOptions, messages: [userMessage(content)] })
}

/** Every model-visible string in one wire body, in wire order. */
function wireTexts(body: ReturnType<typeof serializeRequest>): string[] {
  const texts: string[] = []
  for (const item of body.input) {
    if (item.type === 'message') {
      for (const part of item.content) texts.push(part.text)
    } else if (item.type === 'function_call_output') {
      texts.push(item.output)
    }
  }
  return texts
}

function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function sseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

const completionFrames = [
  sse('response.output_text.delta', { output_index: 0, delta: 'ok' }),
  sse('response.completed', {
    response: { usage: { input_tokens: 4, output_tokens: 2, input_tokens_details: { cached_tokens: 0 } } },
  }),
]

describe('SIWC attachment projection boundary', () => {
  it.each([
    ['image', imageBlock, IMAGE_TEXT],
    ['file', fileBlock, FILE_TEXT],
  ] as const)('projects a surface %s occurrence instead of failing the request', (_kind, block, expected) => {
    const body = serialize([{ type: 'text', text: 'inspect this' }, block])
    expect(wireTexts(body).join('')).toContain(expected)
    expect(body.store).toBe(false)
    expect(body.stream).toBe(true)
  })

  it('uses the host image placeholder verbatim, with no local substitute', () => {
    expect(IMAGE_TEXT).toContain('image omitted')
    expect(wireTexts(serialize([imageBlock])).join('')).toContain(IMAGE_TEXT)
  })

  it('uses the host file handle verbatim, with no local substitute', () => {
    expect(FILE_TEXT).toContain('fixture.txt')
    expect(wireTexts(serialize([fileBlock])).join('')).toContain(FILE_TEXT)
  })

  it('projects an image nested in a tool result, which the host surface walk does not enter', () => {
    const body = serialize([toolResultImage('fixture-call')])
    const output = body.input.find(item => item.type === 'function_call_output')
    expect(output).toBeDefined()
    expect((output as { output: string }).output).toContain(IMAGE_TEXT)
  })

  it('keeps a later turn sendable after an earlier turn carried an image', () => {
    const body = serializeRequest({
      ...baseOptions,
      messages: [
        userMessage([{ type: 'text', text: 'first' }, imageBlock], 'm1'),
        userMessage([toolResultImage('c1')], 'm2'),
        userMessage([{ type: 'text', text: 'still here' }], 'm3'),
      ],
    })
    const joined = wireTexts(body).join('')
    expect(joined).toContain('still here')
    expect(joined).toContain(IMAGE_TEXT)
  })

  it('projects every image of a multi-image message in request order', () => {
    const secondAttachment = { ...imageAttachment, attachmentId: 'sha256:second-image-fixture' }
    const second = { type: 'image', attachment: secondAttachment } as ContentBlock
    const joined = wireTexts(serialize([
      { type: 'text', text: 'alpha' }, imageBlock, { type: 'text', text: 'beta' }, second,
    ])).join('')
    expect(joined).toContain(IMAGE_TEXT)
    expect(joined).toContain(textOnlyImageText(secondAttachment as never))
    expect(joined.indexOf('alpha')).toBeLessThan(joined.indexOf('beta'))
  })

  it('projects an offloaded image occurrence to the same stable text', () => {
    const offloaded = { type: 'image', attachment: imageAttachment, offloaded: true } as ContentBlock
    expect(wireTexts(serialize([offloaded])).join('')).toContain(IMAGE_TEXT)
  })

  it('leaves a text-only request byte-identical: projection is a no-op', () => {
    const body = serialize([{ type: 'text', text: 'hello' }])
    expect(body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
    ])
  })

  it.each([
    ['image', imageBlock, 'image omitted'],
    ['file', fileBlock, 'fixture.txt'],
  ] as const)('dispatches the provider request for %s input', async (_kind, block, fragment) => {
    const fetchFn = vi.fn<typeof fetch>(async () => sseResponse(completionFrames))
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn })
    for await (const _chunk of adapter.stream({
      ...baseOptions,
      messages: [userMessage([{ type: 'text', text: 'inspect this' }, block])],
    })) {
      // The request must reach the provider rather than fail locally.
    }
    const request = fetchFn.mock.calls
      .map(call => ({ url: String(call[0]), body: String(call[1]?.body ?? '') }))
      .find(call => call.url.includes('/responses'))
    expect(request).toBeDefined()
    expect(request!.body).toContain(fragment)
    expect(JSON.parse(request!.body).store).toBe(false)
  })

  it('still refuses raw image IR at the portable core boundary, which holds no bytes', () => {
    expect(() => buildResponsesRequest({
      model: 'gpt-fixture',
      items: [{ role: 'user', id: 'u1', parts: [{ kind: 'image', ref: 'sha256:synthetic-image-fixture' }] }],
    })).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTENT' }))
  })

  it('still refuses raw file IR at the portable core boundary, which holds no bytes', () => {
    expect(() => buildResponsesRequest({
      model: 'gpt-fixture',
      items: [{ role: 'user', id: 'u1', parts: [{ kind: 'file', ref: 'sha256:synthetic-file-fixture' }] }],
    })).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTENT' }))
  })
})
