/**
 * A6/A8 image carriage — the portable core's own contract.
 *
 * ADDENDUM-A A2 books the hard image refusal as an engine bug, A6 lists image
 * input as a capability to add, and A8 names it an opening nobody on the SIWC
 * route has. These pin the core half: an image whose request-version bytes the
 * host resolved renders as `input_image`, while a bare reference, a file, and
 * any attachment inside a function output stay refused. The core does no I/O.
 */
import { describe, expect, it } from 'vitest'
import { buildResponsesRequest } from 'siwc-core/core/wire/request'
import { SiwcError } from 'siwc-core/errors'
import type { SiwcInputPart } from 'siwc-core/core/ir'

const INLINE = { mediaType: 'image/png', base64: 'iVBORw0KGgo=' }
const image = (ref = 'sha256:x'): SiwcInputPart => ({ kind: 'image', ref, inline: INLINE })
const user = (id: string, parts: readonly SiwcInputPart[]) => ({ role: 'user', id, parts } as const)
const caught = (fn: () => unknown): unknown => { try { fn() } catch (e) { return e } return undefined }
const items = (parts: readonly SiwcInputPart[]) => buildResponsesRequest({ model: 'm', items: [user('u1', parts)] }).input

describe('core image carriage (resolved bytes -> input_image)', () => {
  it('renders one inline image as a data URL', () => {
    expect(items([image()])).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }] },
    ])
  })

  it.each(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])('carries %s verbatim in the data URL', mediaType => {
    const body = buildResponsesRequest({ model: 'm', items: [user('u1', [{ kind: 'image', ref: 'sha256:x', inline: { mediaType, base64: 'QUJD' } }])] })
    expect(body.input[0]).toEqual({ type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:${mediaType};base64,QUJD` }] })
  })

  it('keeps the image in its exact position among surrounding text', () => {
    expect(items([{ kind: 'text', text: 'before' }, image(), { kind: 'text', text: 'after' }])).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'before' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'after' }] },
    ])
  })

  it('carries several images in order without merging them', () => {
    const body = buildResponsesRequest({
      model: 'm',
      items: [user('u1', [
        { kind: 'image', ref: 'sha256:a', inline: { mediaType: 'image/png', base64: 'QQ==' } },
        { kind: 'image', ref: 'sha256:b', inline: { mediaType: 'image/webp', base64: 'Qg==' } },
      ])],
    })
    expect(body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,QQ==' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/webp;base64,Qg==' }] },
    ])
  })

  it('emits no empty text message for an image-only item', () => {
    const body = buildResponsesRequest({ model: 'm', items: [user('u1', [image()])] })
    expect(body.input).toHaveLength(1)
    expect(JSON.stringify(body)).not.toContain('input_text')
  })

  it('keeps a function output between two images in order', () => {
    expect(items([image('sha256:a'), { kind: 'tool-result', callId: 'c1', parts: [{ kind: 'text', text: 'pong' }] }, image('sha256:b')])).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }] },
      { type: 'function_call_output', call_id: 'c1', output: 'pong' },
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }] },
    ])
  })

  it('still enforces the plan-usage contract by omission when images are present', () => {
    const body = buildResponsesRequest({ model: 'm', items: [user('u1', [{ kind: 'text', text: 'look' }, image()])] })
    expect(body.store).toBe(false)
    expect(body.stream).toBe(true)
    for (const refused of ['max_output_tokens', 'temperature', 'top_p', 'prompt_cache_retention', 'truncation', 'metadata', 'user']) {
      expect(Object.keys(body)).not.toContain(refused)
    }
  })
})

describe('core image carriage keeps every refusal that is still true', () => {
  it('refuses a bare image reference, which carries no bytes', () => {
    const error = caught(() => buildResponsesRequest({ model: 'm', items: [user('u-img', [{ kind: 'image', ref: 'sha256:x' }])] }))
    expect(error).toBeInstanceOf(SiwcError)
    expect((error as SiwcError).code).toBe('UNSUPPORTED_CONTENT')
    expect((error as SiwcError).message).toBe('ChatGPT plan route does not accept image input (message u-img); the request was not sent.')
  })

  it('refuses a file part: files never reach a provider natively', () => {
    const error = caught(() => buildResponsesRequest({ model: 'm', items: [user('u-file', [{ kind: 'file', ref: 'sha256:f' }])] }))
    expect(error).toBeInstanceOf(SiwcError)
    expect((error as SiwcError).message).toBe('ChatGPT plan route does not accept file input (message u-file); the request was not sent.')
  })

  it('refuses an image inside a tool result even when its bytes were resolved', () => {
    const error = caught(() => buildResponsesRequest({ model: 'm', items: [user('u-nested', [{ kind: 'tool-result', callId: 'c1', parts: [image()] }])] }))
    expect(error).toBeInstanceOf(SiwcError)
    expect((error as SiwcError).code).toBe('UNSUPPORTED_CONTENT')
  })

  it('refuses an image on a tool item, whose output is a string', () => {
    expect(() => buildResponsesRequest({ model: 'm', items: [{ role: 'tool', id: 't1', callId: 'c1', parts: [image()] }] }))
      .toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTENT' }))
  })

  it.each([
    ['empty base64', { mediaType: 'image/png', base64: '' }],
    ['empty media type', { mediaType: '', base64: 'QUJD' }],
  ])('refuses an %s payload rather than sending a broken data URL', (_label, inline) => {
    const error = caught(() => buildResponsesRequest({ model: 'm', items: [user('u-empty', [{ kind: 'image', ref: 'sha256:x', inline }])] }))
    expect(error).toBeInstanceOf(SiwcError)
    expect((error as SiwcError).code).toBe('UNSUPPORTED_CONTENT')
    expect((error as SiwcError).message).toBe('ChatGPT plan route cannot send an empty image payload (message u-empty); the request was not sent.')
  })
})
