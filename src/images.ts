/**
 * Image input preparation for the SIWC route (provider layer, no host imports).
 *
 * DSH hands an adapter durable image references (`ImageBlock.attachment`, an
 * `ImageAttachmentRef` from `@deepseek-ai/dsh-attachment`), never bytes, URLs or
 * paths. The bytes live in the host's attachment service (`ctx.attachments`),
 * which exposes `readImageRequest(ref, target, signal)` (a deterministic request
 * version sized to the route's `imageRequestTarget`) and the older
 * `readImage(ref, signal)` (the verified normalized bytes). This module reads
 * one request version per unique surface attachment, validates it, and hands
 * `serialize.ts` the inline payload the core wire builder renders as an
 * `input_image` `data:` URL.
 *
 * Validation, in order, before anything reaches the wire:
 * - media type must be png / jpeg / webp / gif (the route's documented set and
 *   DSH's `ImageMediaType`), on the reference AND on the returned version;
 * - the returned bytes must carry that format's magic number (a mislabeled or
 *   corrupt payload is refused locally instead of spending plan usage);
 * - one image may not exceed {@link MAX_IMAGE_BYTES} after the store's
 *   re-encode to the route target.
 *
 * Privacy: no function here logs, and every error message names only the
 * attachment's short id, its media type and byte counts — never image bytes or
 * base64.
 *
 * @module dsh-chatgpt-siwc/images
 */

/** Media types this route carries (OpenAI "Images and vision": PNG, JPEG, WEBP, non-animated GIF). */
export const SUPPORTED_IMAGE_MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const)
export type SupportedImageMediaType = typeof SUPPORTED_IMAGE_MEDIA_TYPES[number]

/**
 * Largest encoded request version of one image this adapter sends (20 MiB).
 * A local, conservative cap well under the public route's 512 MB request
 * payload; the attachment store is asked for a version no larger than this.
 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/**
 * Accumulated base64 length of every image one request may carry (64 MiB).
 * Over it, the adapter fails with DSH's `IMAGE_OFFLOAD_REQUIRED` so the host
 * offloads the oldest occurrences and retries, instead of sending a body the
 * server may refuse after plan usage was spent.
 */
export const MAX_REQUEST_IMAGE_BASE64_BYTES = 64 * 1024 * 1024

/** Image occurrences one request may carry (OpenAI documents up to 1,500). */
export const MAX_REQUEST_IMAGES = 1500

/** Structural subset of DSH's `ImageAttachmentRef` (dsh-attachment 0.2.2-rc.1). */
export interface SiwcImageRef {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

/** Structural subset of DSH's `ImageRequestTarget`. */
export interface SiwcImageTarget { width: number; height: number; maxBytes: number }

/** Structural subset of DSH's `AttachmentStore` read surface. Either method suffices. */
export interface SiwcImageReader {
  readImageRequest?(ref: SiwcImageRef, target: SiwcImageTarget, signal?: AbortSignal): Promise<{
    data: Uint8Array; mediaType: string; bytes: number; width: number; height: number
  }>
  readImage?(ref: SiwcImageRef, signal?: AbortSignal): Promise<{ ref: SiwcImageRef; data: Uint8Array }>
}

/** One validated request version, ready for the wire. */
export interface PreparedImage {
  mediaType: SupportedImageMediaType
  /** Canonical base64 of the exact request-version bytes. */
  base64: string
  /** Encoded byte length of the request version (pre-base64). */
  bytes: number
  width: number
  height: number
}

/** A local refusal; the adapter maps `code` onto the harness LlmError. */
export class ImageInputError extends Error {
  constructor(message: string, readonly code: 'UNSUPPORTED_CONTENT' | 'ATTACHMENT_READ_FAILED') {
    super(message)
    this.name = 'ImageInputError'
  }
}

/** Short, non-secret label for one attachment in messages (never a path or bytes). */
export function imageLabel(ref: Pick<SiwcImageRef, 'attachmentId'>): string {
  const id = String(ref.attachmentId)
  return id.startsWith('sha256:') ? `sha256:${id.slice(7, 15)}` : id.slice(0, 16)
}

export function isSupportedImageMediaType(value: unknown): value is SupportedImageMediaType {
  return typeof value === 'string' && (SUPPORTED_IMAGE_MEDIA_TYPES as readonly string[]).includes(value)
}

/** The format the bytes' magic number proves, or undefined. */
export function sniffImageMediaType(data: Uint8Array): SupportedImageMediaType | undefined {
  const at = (i: number) => data[i]
  const ascii = (start: number, text: string) => [...text].every((c, i) => at(start + i) === c.charCodeAt(0))
  if (data.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)) return 'image/png'
  if (data.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (data.length >= 6 && (ascii(0, 'GIF87a') || ascii(0, 'GIF89a'))) return 'image/gif'
  if (data.length >= 12 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  return undefined
}

/** The request target this route asks the store for: source dimensions, bytes capped. */
export function siwcImageRequestTarget(ref: Pick<SiwcImageRef, 'width' | 'height' | 'bytes'>): SiwcImageTarget {
  return { width: ref.width, height: ref.height, maxBytes: Math.min(ref.bytes, MAX_IMAGE_BYTES) }
}

/** Refuse a reference whose declared shape this route cannot carry, before any read. */
export function assertImageRef(value: unknown): SiwcImageRef {
  const ref = value as Partial<SiwcImageRef> | undefined
  if (ref === null || typeof ref !== 'object' || typeof ref.attachmentId !== 'string' || ref.attachmentId.length === 0) {
    throw new ImageInputError('ChatGPT image input needs a durable image attachment reference; the request was not sent.', 'UNSUPPORTED_CONTENT')
  }
  if (!isSupportedImageMediaType(ref.mediaType)) {
    throw new ImageInputError(
      `ChatGPT image input supports PNG, JPEG, WEBP and GIF only; attachment ${imageLabel(ref as SiwcImageRef)} is ${String(ref.mediaType)}. The request was not sent.`,
      'UNSUPPORTED_CONTENT',
    )
  }
  return ref as SiwcImageRef
}

/**
 * Validate one read request version and encode it. Throws before encoding when
 * the bytes are empty, oversize, of an unsupported type, or not the format
 * they claim to be.
 */
export function validateImageVersion(ref: SiwcImageRef, version: { data: unknown; mediaType: unknown; width?: unknown; height?: unknown }): PreparedImage {
  const label = imageLabel(ref)
  const data = version.data
  if (!(data instanceof Uint8Array) || data.byteLength === 0) {
    throw new ImageInputError(`The attachment service returned no bytes for image ${label}; the request was not sent.`, 'ATTACHMENT_READ_FAILED')
  }
  if (!isSupportedImageMediaType(version.mediaType)) {
    throw new ImageInputError(
      `ChatGPT image input supports PNG, JPEG, WEBP and GIF only; image ${label} was prepared as ${String(version.mediaType)}. The request was not sent.`,
      'UNSUPPORTED_CONTENT',
    )
  }
  if (data.byteLength > MAX_IMAGE_BYTES) {
    throw new ImageInputError(
      `Image ${label} is ${data.byteLength} bytes after re-encoding; this route sends at most ${MAX_IMAGE_BYTES} bytes per image. Attach a smaller image. The request was not sent.`,
      'UNSUPPORTED_CONTENT',
    )
  }
  const sniffed = sniffImageMediaType(data)
  if (sniffed !== version.mediaType) {
    throw new ImageInputError(
      `Image ${label} is labeled ${version.mediaType} but its bytes ${sniffed === undefined ? 'are not a supported image format' : `are ${sniffed}`}; the request was not sent.`,
      'UNSUPPORTED_CONTENT',
    )
  }
  const width = typeof version.width === 'number' && version.width > 0 ? version.width : ref.width
  const height = typeof version.height === 'number' && version.height > 0 ? version.height : ref.height
  return { mediaType: version.mediaType, base64: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'), bytes: data.byteLength, width, height }
}

/**
 * Read and validate the request version of every unique attachment, keyed by
 * attachment id. Prefers `readImageRequest` (sized to the route target) and
 * falls back to `readImage` for an older store.
 */
export async function prepareImageVersions(
  refs: readonly SiwcImageRef[],
  reader: SiwcImageReader | undefined,
  target: (ref: SiwcImageRef) => SiwcImageTarget,
  signal?: AbortSignal,
): Promise<Map<string, PreparedImage>> {
  const prepared = new Map<string, PreparedImage>()
  if (refs.length === 0) return prepared
  if (reader === undefined || (typeof reader.readImageRequest !== 'function' && typeof reader.readImage !== 'function')) {
    throw new ImageInputError(
      'ChatGPT image input needs the harness attachment service, which this composition does not provide; the request was not sent.',
      'UNSUPPORTED_CONTENT',
    )
  }
  for (const ref of refs) {
    if (prepared.has(ref.attachmentId)) continue
    signal?.throwIfAborted()
    let version: { data: unknown; mediaType: unknown; width?: unknown; height?: unknown }
    try {
      if (typeof reader.readImageRequest === 'function') {
        version = await reader.readImageRequest(ref, target(ref), signal)
      } else {
        const stored = await reader.readImage!(ref, signal)
        version = { data: stored.data, mediaType: stored.ref?.mediaType ?? ref.mediaType, width: stored.ref?.width, height: stored.ref?.height }
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // The store's own message may name a host path; keep it out of the model-facing error.
      throw new ImageInputError(`Image ${imageLabel(ref)} could not be read or verified by the attachment service; the request was not sent.`, 'ATTACHMENT_READ_FAILED')
    }
    prepared.set(ref.attachmentId, validateImageVersion(ref, version))
  }
  return prepared
}
