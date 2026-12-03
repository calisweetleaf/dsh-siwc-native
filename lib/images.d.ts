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
export declare const SUPPORTED_IMAGE_MEDIA_TYPES: readonly ["image/png", "image/jpeg", "image/webp", "image/gif"];
export type SupportedImageMediaType = typeof SUPPORTED_IMAGE_MEDIA_TYPES[number];
/**
 * Largest encoded request version of one image this adapter sends (20 MiB).
 * A local, conservative cap well under the public route's 512 MB request
 * payload; the attachment store is asked for a version no larger than this.
 */
export declare const MAX_IMAGE_BYTES: number;
/**
 * Accumulated base64 length of every image one request may carry (64 MiB).
 * Over it, the adapter fails with DSH's `IMAGE_OFFLOAD_REQUIRED` so the host
 * offloads the oldest occurrences and retries, instead of sending a body the
 * server may refuse after plan usage was spent.
 */
export declare const MAX_REQUEST_IMAGE_BASE64_BYTES: number;
/** Image occurrences one request may carry (OpenAI documents up to 1,500). */
export declare const MAX_REQUEST_IMAGES = 1500;
/** Structural subset of DSH's `ImageAttachmentRef` (dsh-attachment 0.2.2-rc.1). */
export interface SiwcImageRef {
    attachmentId: string;
    mediaType: string;
    bytes: number;
    width: number;
    height: number;
    name?: string;
}
/** Structural subset of DSH's `ImageRequestTarget`. */
export interface SiwcImageTarget {
    width: number;
    height: number;
    maxBytes: number;
}
/** Structural subset of DSH's `AttachmentStore` read surface. Either method suffices. */
export interface SiwcImageReader {
    readImageRequest?(ref: SiwcImageRef, target: SiwcImageTarget, signal?: AbortSignal): Promise<{
        data: Uint8Array;
        mediaType: string;
        bytes: number;
        width: number;
        height: number;
    }>;
    readImage?(ref: SiwcImageRef, signal?: AbortSignal): Promise<{
        ref: SiwcImageRef;
        data: Uint8Array;
    }>;
}
/** One validated request version, ready for the wire. */
export interface PreparedImage {
    mediaType: SupportedImageMediaType;
    /** Canonical base64 of the exact request-version bytes. */
    base64: string;
    /** Encoded byte length of the request version (pre-base64). */
    bytes: number;
    width: number;
    height: number;
}
/** A local refusal; the adapter maps `code` onto the harness LlmError. */
export declare class ImageInputError extends Error {
    readonly code: 'UNSUPPORTED_CONTENT' | 'ATTACHMENT_READ_FAILED';
    constructor(message: string, code: 'UNSUPPORTED_CONTENT' | 'ATTACHMENT_READ_FAILED');
}
/** Short, non-secret label for one attachment in messages (never a path or bytes). */
export declare function imageLabel(ref: Pick<SiwcImageRef, 'attachmentId'>): string;
export declare function isSupportedImageMediaType(value: unknown): value is SupportedImageMediaType;
/** The format the bytes' magic number proves, or undefined. */
export declare function sniffImageMediaType(data: Uint8Array): SupportedImageMediaType | undefined;
/** The request target this route asks the store for: source dimensions, bytes capped. */
export declare function siwcImageRequestTarget(ref: Pick<SiwcImageRef, 'width' | 'height' | 'bytes'>): SiwcImageTarget;
/** Refuse a reference whose declared shape this route cannot carry, before any read. */
export declare function assertImageRef(value: unknown): SiwcImageRef;
/**
 * Validate one read request version and encode it. Throws before encoding when
 * the bytes are empty, oversize, of an unsupported type, or not the format
 * they claim to be.
 */
export declare function validateImageVersion(ref: SiwcImageRef, version: {
    data: unknown;
    mediaType: unknown;
    width?: unknown;
    height?: unknown;
}): PreparedImage;
/**
 * Read and validate the request version of every unique attachment, keyed by
 * attachment id. Prefers `readImageRequest` (sized to the route target) and
 * falls back to `readImage` for an older store.
 */
export declare function prepareImageVersions(refs: readonly SiwcImageRef[], reader: SiwcImageReader | undefined, target: (ref: SiwcImageRef) => SiwcImageTarget, signal?: AbortSignal): Promise<Map<string, PreparedImage>>;
