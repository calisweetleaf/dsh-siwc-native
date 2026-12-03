/**
 * Image input on the SIWC route (forge/2026-12-03-image-input).
 *
 * Pins: surface user images become `input_image` data URLs only for a model
 * whose catalog row discloses image input; every other model keeps the host's
 * text projection byte-for-byte; bad media types, mislabeled bytes, oversize
 * images and over-budget requests fail before any send; images never precede
 * the stable system prefix; and no image bytes reach errors or the prefix
 * instrument.
 */
import { describe, expect, it, vi } from 'vitest'
import { IMAGE_OFFLOAD_REQUIRED_CODE, MessageId, requestImageHandleText, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import { serializeRequest, SERIALIZABLE_INPUT_MODALITIES } from '../src/serialize.ts'
import {
  MAX_IMAGE_BYTES, MAX_REQUEST_IMAGE_BASE64_BYTES, prepareImageVersions, siwcImageRequestTarget, sniffImageMediaType, validateImageVersion,
} from '../src/images.ts'
import type { PreparedImage, SiwcImageReader, SiwcImageRef } from '../src/images.ts'
import { signedInStore } from './store-fixture.ts'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const GIF = new TextEncoder().encode('GIF89a......')
const WEBP = new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 ')])
const b64 = (data: Uint8Array) => Buffer.from(data).toString('base64')

const ref = (id = 'sha256:aaaaaaaaaaaaaaaa', mediaType = 'image/png', bytes = PNG.byteLength): SiwcImageRef =>
  ({ attachmentId: id, mediaType, bytes, width: 2, height: 2, name: 'fixture.png' })
const imageBlock = (r: SiwcImageRef = ref(), offloaded = false): ContentBlock =>
  ({ type: 'image', attachment: r, ...(offloaded ? { offloaded: true } : {}) } as unknown as ContentBlock)
const user = (id: string, content: ContentBlock[]): Message =>
  ({ id: MessageId(id), role: 'user', content, source: { kind: 'user' } } as Message)
const system = (text: string): Message =>
  ({ id: MessageId('sys'), role: 'system', content: [{ type: 'text', text }], source: { kind: 'system-prompt' } } as Message)

function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}
function okStream(): Response {
  const enc = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode(sse('response.output_text.delta', { output_index: 0, delta: 'ok' })))
      c.enqueue(enc.encode(sse('response.completed', { response: { usage: { input_tokens: 10, output_tokens: 1, input_tokens_details: { cached_tokens: 0 } } } })))
      c.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}
async function drain(stream: AsyncIterable<StreamChunk>): Promise<{ chunks: StreamChunk[]; error?: { code?: unknown; message: string; offloadImages?: unknown } }> {
  const chunks: StreamChunk[] = []
  try {
    for await (const c of stream) chunks.push(c)
  } catch (e) {
    const err = e as { code?: unknown; message: string; failure?: { offloadImages?: unknown } }
    return { chunks, error: { code: err.code, message: err.message, offloadImages: err.failure?.offloadImages } }
  }
  return { chunks }
}

/** A signed-in adapter whose catalog has one vision and one text-only model. */
async function harness(reader?: SiwcImageReader, extra: Partial<ConstructorParameters<typeof ChatGptSiwcAdapter>[0]> = {}) {
  const store = await signedInStore()
  const account = (await store.active())!
  await store.saveModels(account, 'https://api.openai.com/v1/models', [
    { slug: 'vision-model', displayName: 'Vision', visibility: 'list', inputModalities: ['text', 'image'] },
    { slug: 'text-model', displayName: 'Text', visibility: 'list', inputModalities: ['text'] },
    { slug: 'silent-model', displayName: 'Silent', visibility: 'list' },
  ])
  const bodies: Record<string, unknown>[] = []
  const fetchFn = vi.fn<typeof fetch>(async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return okStream()
  })
  const adapter = new ChatGptSiwcAdapter({ store, fetchFn, ...(reader ? { attachments: () => reader } : {}), ...extra })
  return { adapter, bodies, fetchFn }
}

function storeReader(table: Record<string, { data: Uint8Array; mediaType: string }>): SiwcImageReader & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    calls,
    async readImageRequest(r, target) {
      calls.push({ id: r.attachmentId, target })
      const hit = table[r.attachmentId]
      if (!hit) throw new Error('/home/user/.dsh/attachments/secret-path missing')
      return { data: hit.data, mediaType: hit.mediaType, bytes: hit.data.byteLength, width: 2, height: 2 }
    },
  }
}

describe('serializer: image parts', () => {
  const opts = (messages: Message[]): GenerateOptions => ({ provider: 'p', model: 'm', messages })
  const prepared = (data = PNG, mediaType: PreparedImage['mediaType'] = 'image/png'): PreparedImage =>
    ({ mediaType, base64: b64(data), bytes: data.byteLength, width: 2, height: 2 })

  it('declares image as a serializable modality', () => {
    expect(SERIALIZABLE_INPUT_MODALITIES).toEqual(['text', 'image'])
  })

  it('renders a prepared surface image as input_image after the host handle text, in position', () => {
    const r = ref()
    const images = new Map([[r.attachmentId, prepared()]])
    const body = serializeRequest(opts([user('u1', [{ type: 'text', text: 'look' }, imageBlock(r), { type: 'text', text: 'after' }])]), { images })
    const handle = requestImageHandleText(r as never, { width: 2, height: 2 })
    expect(body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: `look\n${handle}` }] },
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${b64(PNG)}` }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'after' }] },
    ])
  })

  it.each([['image/jpeg', JPEG], ['image/webp', WEBP], ['image/gif', GIF]] as const)('carries %s verbatim', (mediaType, data) => {
    const r = ref('sha256:bbbbbbbbbbbbbbbb', mediaType, data.byteLength)
    const body = serializeRequest(opts([user('u1', [imageBlock(r)])]), { images: new Map([[r.attachmentId, prepared(data, mediaType)]]) })
    expect(JSON.stringify(body.input)).toContain(`"image_url":"data:${mediaType};base64,${b64(data)}"`)
  })

  it('without images keeps the text projection byte-identical to the pre-image serializer', () => {
    const r = ref()
    const body = serializeRequest(opts([user('u1', [{ type: 'text', text: 'look' }, imageBlock(r)])]))
    expect(body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: `look\n${textOnlyImageText(r as never)}` }] },
    ])
  })

  it('projects an offloaded image to the host offload text on an image route', () => {
    const body = serializeRequest(opts([user('u1', [imageBlock(ref(), true)])]), { images: new Map() })
    expect(JSON.stringify(body)).toContain('image omitted to fit request image limits')
    expect(JSON.stringify(body)).not.toContain('input_image')
  })

  it('keeps an image nested in a tool result as text even on an image route', () => {
    const r = ref()
    const nested = { type: 'tool-result', toolCallId: 'c1', content: [imageBlock(r)] } as unknown as ContentBlock
    const body = serializeRequest(opts([user('u1', [nested])]), { images: new Map([[r.attachmentId, prepared()]]) })
    expect(body.input).toEqual([{ type: 'function_call_output', call_id: 'c1', output: textOnlyImageText(r as never) }])
  })

  it('refuses a surface image the adapter did not prepare instead of dropping it', () => {
    expect(() => serializeRequest(opts([user('u1', [imageBlock()])]), { images: new Map() })).toThrow(/not prepared/u)
  })

  it('never puts an image before the stable system prefix', () => {
    const r = ref()
    const images = new Map([[r.attachmentId, prepared()]])
    const withImage = serializeRequest(opts([system('STABLE PREFIX'), user('u1', [imageBlock(r)])]), { images })
    const textOnly = serializeRequest(opts([system('STABLE PREFIX'), user('u1', [{ type: 'text', text: 'hi' }])]))
    expect(withImage.instructions).toBe('STABLE PREFIX')
    expect(withImage.instructions).toBe(textOnly.instructions)
    expect(JSON.stringify(withImage.instructions)).not.toContain('base64')
    expect(withImage.tools).toEqual(textOnly.tools)
  })
})

describe('image validation helpers', () => {
  it('sniffs every supported format and rejects unknown bytes', () => {
    expect(sniffImageMediaType(PNG)).toBe('image/png')
    expect(sniffImageMediaType(JPEG)).toBe('image/jpeg')
    expect(sniffImageMediaType(GIF)).toBe('image/gif')
    expect(sniffImageMediaType(WEBP)).toBe('image/webp')
    expect(sniffImageMediaType(new TextEncoder().encode('<svg></svg>'))).toBeUndefined()
  })

  it('caps the request target bytes but keeps the source dimensions', () => {
    expect(siwcImageRequestTarget({ width: 4000, height: 3000, bytes: 50 * 1024 * 1024 })).toEqual({ width: 4000, height: 3000, maxBytes: MAX_IMAGE_BYTES })
    expect(siwcImageRequestTarget({ width: 2, height: 2, bytes: 12 })).toEqual({ width: 2, height: 2, maxBytes: 12 })
  })

  it('refuses oversize, mislabeled, unsupported and empty versions without echoing bytes', () => {
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1); big.set(PNG)
    expect(() => validateImageVersion(ref(), { data: big, mediaType: 'image/png' })).toThrow(/at most 20971520 bytes per image/u)
    expect(() => validateImageVersion(ref(), { data: JPEG, mediaType: 'image/png' })).toThrow(/labeled image\/png but its bytes are image\/jpeg/u)
    expect(() => validateImageVersion(ref(), { data: PNG, mediaType: 'image/svg+xml' })).toThrow(/PNG, JPEG, WEBP and GIF only/u)
    expect(() => validateImageVersion(ref(), { data: new Uint8Array(), mediaType: 'image/png' })).toThrow(/no bytes/u)
  })

  it('prefers readImageRequest and falls back to readImage', async () => {
    const viaRequest = storeReader({ 'sha256:aaaaaaaaaaaaaaaa': { data: PNG, mediaType: 'image/png' } })
    const got = await prepareImageVersions([ref(), ref()], viaRequest, siwcImageRequestTarget)
    expect(viaRequest.calls).toHaveLength(1) // de-duplicated by attachment id
    expect(got.get('sha256:aaaaaaaaaaaaaaaa')?.base64).toBe(b64(PNG))
    const legacy: SiwcImageReader = { readImage: async r => ({ ref: r, data: PNG }) }
    expect((await prepareImageVersions([ref()], legacy, siwcImageRequestTarget)).get('sha256:aaaaaaaaaaaaaaaa')?.mediaType).toBe('image/png')
  })
})

describe('adapter: per-model gating and wire behavior', () => {
  const reader = () => storeReader({
    'sha256:aaaaaaaaaaaaaaaa': { data: PNG, mediaType: 'image/png' },
    'sha256:jjjjjjjjjjjjjjjj': { data: JPEG, mediaType: 'image/png' }, // mislabeled
  })

  it('declares image input only for the image-disclosing model', async () => {
    const { adapter } = await harness()
    expect((await adapter.resolveModel('p', 'vision-model')).inputModalities).toEqual(['text', 'image'])
    expect((await adapter.resolveModel('p', 'text-model')).inputModalities).toEqual(['text'])
    expect((await adapter.resolveModel('p', 'silent-model')).inputModalities).toEqual(['text'])
  })

  it('sends input_image for the vision model', async () => {
    const r = reader()
    const { adapter, bodies } = await harness(r)
    const out = await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', [{ type: 'text', text: 'look' }, imageBlock()])] }))
    expect(out.error).toBeUndefined()
    expect(JSON.stringify(bodies[0])).toContain(`"image_url":"data:image/png;base64,${b64(PNG)}"`)
    expect(r.calls).toEqual([{ id: 'sha256:aaaaaaaaaaaaaaaa', target: { width: 2, height: 2, maxBytes: PNG.byteLength } }])
  })

  it('preserves two surface images in order in one request and on the next turn', async () => {
    const a = ref()
    const b = ref('sha256:bbbbbbbbbbbbbbbb', 'image/jpeg', JPEG.byteLength)
    const r = storeReader({
      [a.attachmentId]: { data: PNG, mediaType: 'image/png' },
      [b.attachmentId]: { data: JPEG, mediaType: 'image/jpeg' },
    })
    const { adapter, bodies } = await harness(r)
    const first = user('u1', [imageBlock(a), { type: 'text', text: 'then' }, imageBlock(b)])
    const options = { provider: 'p', model: 'vision-model' }
    const turn1 = await drain(adapter.stream({ ...options, messages: [first] }))
    const turn2 = await drain(adapter.stream({
      ...options,
      messages: [first, user('u2', [{ type: 'text', text: 'compare them again' }])],
    }))
    expect([turn1.error, turn2.error]).toEqual([undefined, undefined])
    expect(bodies).toHaveLength(2)
    for (const body of bodies) {
      const input = body.input as { content?: { type: string; image_url?: string }[] }[]
      expect(input.flatMap(item => item.content ?? [])
        .filter(part => part.type === 'input_image').map(part => part.image_url)).toEqual([
        `data:image/png;base64,${b64(PNG)}`,
        `data:image/jpeg;base64,${b64(JPEG)}`,
      ])
      expect(body.store).toBe(false)
    }
  })

  it.each(['text-model', 'silent-model', 'uncatalogued-model'])('falls back to the host text projection for %s and reads no bytes', async model => {
    const r = reader()
    const { adapter, bodies } = await harness(r)
    const input: GenerateOptions = { provider: 'p', model, messages: [user('u1', [{ type: 'text', text: 'look' }, imageBlock()])] }
    const out = await drain(adapter.stream(input))
    expect(out.error).toBeUndefined()
    expect(r.calls).toEqual([])
    expect(JSON.stringify(bodies[0])).not.toContain('input_image')
    // Byte-identical to what the serializer produced before image input existed.
    expect(JSON.stringify(bodies[0]!.input)).toBe(JSON.stringify(serializeRequest(input).input))
  })

  it('does not change a text-only request body on the vision model', async () => {
    const r = reader()
    const { adapter, bodies } = await harness(r)
    const input: GenerateOptions = { provider: 'p', model: 'vision-model', messages: [user('u1', [{ type: 'text', text: 'hi' }])] }
    await drain(adapter.stream(input))
    expect(r.calls).toEqual([])
    expect(JSON.stringify(bodies[0]!.input)).toBe(JSON.stringify(serializeRequest(input).input))
  })

  it('fails with UNSUPPORTED_CONTENT before sending when bytes do not match the label', async () => {
    const { adapter, fetchFn } = await harness(reader())
    const out = await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', [imageBlock(ref('sha256:jjjjjjjjjjjjjjjj'))])] }))
    expect(out.error?.code).toBe('UNSUPPORTED_CONTENT')
    expect(out.error?.message).not.toContain(b64(JPEG))
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('fails with UNSUPPORTED_CONTENT for an unsupported reference media type without reading', async () => {
    const r = reader()
    const { adapter, fetchFn } = await harness(r)
    const out = await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', [imageBlock(ref('sha256:aaaaaaaaaaaaaaaa', 'image/bmp'))])] }))
    expect(out.error?.code).toBe('UNSUPPORTED_CONTENT')
    expect(out.error?.message).toMatch(/image\/bmp/u)
    expect(r.calls).toEqual([])
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('fails clearly when the vision model is used without the attachment service', async () => {
    const { adapter, fetchFn } = await harness(undefined)
    const out = await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', [imageBlock()])] }))
    expect(out.error?.code).toBe('UNSUPPORTED_CONTENT')
    expect(out.error?.message).toMatch(/attachment service/u)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('withholds the store error text (which may carry a host path)', async () => {
    const { adapter } = await harness(storeReader({}))
    const out = await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', [imageBlock()])] }))
    expect(out.error?.code).toBe('UNSUPPORTED_CONTENT')
    expect(out.error?.message).not.toContain('/home/')
  })

  it('asks the host to offload when the request is over the image budget', async () => {
    // Each version is 13 MiB encoded -> ~17.3 MiB base64; four exceed the 64 MiB budget.
    const big = new Uint8Array(13 * 1024 * 1024); big.set(PNG)
    const table: Record<string, { data: Uint8Array; mediaType: string }> = {}
    const blocks: ContentBlock[] = []
    for (const c of 'abcd') {
      const id = `sha256:${c.repeat(16)}`
      table[id] = { data: big, mediaType: 'image/png' }
      blocks.push(imageBlock(ref(id, 'image/png', big.byteLength)))
    }
    const { adapter, fetchFn } = await harness(storeReader(table))
    const out = await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', blocks)] }))
    expect(4 * Math.ceil(big.byteLength / 3) * 4).toBeGreaterThan(MAX_REQUEST_IMAGE_BASE64_BYTES)
    expect(out.error?.code).toBe(IMAGE_OFFLOAD_REQUIRED_CODE)
    expect(out.error?.offloadImages).toBe(1)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('keeps image bytes out of the prefix-cache instrument', async () => {
    const records: unknown[] = []
    const { adapter } = await harness(reader(), { prefixLog: record => { records.push(record) } })
    await drain(adapter.stream({ provider: 'p', model: 'vision-model', messages: [user('u1', [imageBlock()])], sessionId: 's1' as never }))
    expect(records).toHaveLength(1)
    expect(JSON.stringify(records)).not.toContain(b64(PNG))
  })
})

describe('discover flags reflect real image behavior', () => {
  it('marks image-disclosing models and does not claim text-only when one exists', async () => {
    const { discoverSiwc } = await import('../src/discover.ts')
    const store = await signedInStore()
    const account = (await store.active())!
    await store.saveModels(account, 'https://api.openai.com/v1/models', [
      { slug: 'vision-model', displayName: 'Vision', visibility: 'list', inputModalities: ['text', 'image'] },
      { slug: 'text-model', displayName: 'Text', visibility: 'list', inputModalities: ['text'] },
    ])
    const report = await discoverSiwc({ store })
    expect(report.models.items.map(item => [item.slug, item.imageInput])).toEqual([['vision-model', true], ['text-model', false]])
    expect(report.capabilities).toMatchObject({ surfaceImageInput: true, textOnlyInput: false, fileInput: false, toolResultAttachmentInput: false })
  })

  it('reports textOnlyInput when the known catalog has no image-disclosing model', async () => {
    const { discoverSiwc } = await import('../src/discover.ts')
    const store = await signedInStore()
    const account = (await store.active())!
    await store.saveModels(account, 'https://api.openai.com/v1/models', [
      { slug: 'text-model', displayName: 'Text', visibility: 'list', inputModalities: ['text'] },
    ])
    const report = await discoverSiwc({ store })
    expect(report.capabilities).toMatchObject({ surfaceImageInput: true, textOnlyInput: true })
  })
})
