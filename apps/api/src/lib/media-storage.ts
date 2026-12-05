import {
  SHOWCASE_MAX_IMAGE_BYTES,
  SHOWCASE_MAX_INPUT_DIMENSION,
  SHOWCASE_MAX_OUTPUT_DIMENSION,
  buildRandomMediaKey,
  inspectImageBytes,
  isAllowedDiscordMediaUrl,
  type AllowedImageMimeType,
} from '@barudak-waluh/shared';
import { AppError } from './errors';

/** Minimal structural type for Cloudflare Workers `IMAGES` binding (`docs/FACTS.md` #53). */
export interface CloudflareImagesTransformChain {
  transform(options: {
    width?: number;
    height?: number;
    fit?: 'scale-down' | 'contain' | 'cover' | 'crop' | 'pad';
  }): CloudflareImagesTransformChain;
  output(options: {
    format: 'image/webp' | 'image/jpeg' | 'image/png' | 'image/avif';
    quality?: number;
  }): Promise<{ response(): Response }>;
}

export interface CloudflareImagesBinding {
  input(stream: ReadableStream<Uint8Array>): CloudflareImagesTransformChain;
}

/** Injectable image re-encoder for unit/integration tests (mirrors Cloudflare Images output). */
export type ImageReencodeFn = (input: {
  bytes: Uint8Array;
  sourceMimeType: AllowedImageMimeType;
  maxDimension: number;
}) => Promise<{ bytes: Uint8Array; contentType: AllowedImageMimeType }>;

export interface ProcessedImageResult {
  bytes: Uint8Array;
  contentType: AllowedImageMimeType;
  extension: 'webp' | 'png' | 'jpg';
  width: number;
  height: number;
  sizeBytes: number;
}

function mimeToExt(mime: AllowedImageMimeType): 'webp' | 'png' | 'jpg' {
  if (mime === 'image/png') {
    return 'png';
  }
  if (mime === 'image/jpeg') {
    return 'jpg';
  }
  return 'webp';
}

function bytesToReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * Verifies raw image magic bytes & dimensions (<= 5 MB, <= 4000 px), then re-encodes,
 * resizes to <= 1600 px, and strips EXIF/IPTC/XMP metadata via Cloudflare Workers `IMAGES`
 * binding (`docs/SECURITY.md` §6, `docs/FACTS.md` #53). Fails closed if no re-encoder exists.
 */
export async function reencodeAndStripImage(options: {
  bytes: Uint8Array;
  images?: CloudflareImagesBinding | undefined;
  reencodeFn?: ImageReencodeFn | undefined;
}): Promise<ProcessedImageResult> {
  const inspected = inspectImageBytes(
    options.bytes,
    SHOWCASE_MAX_INPUT_DIMENSION,
    SHOWCASE_MAX_IMAGE_BYTES,
  );
  if (!inspected.ok) {
    throw new AppError({
      status: inspected.reason === 'too_large' ? 413 : 400,
      code: 'BAD_REQUEST',
      message: `Invalid image upload (${inspected.reason})`,
    });
  }

  let outputBytes: Uint8Array;
  let outputMime: AllowedImageMimeType;

  if (options.reencodeFn) {
    const out = await options.reencodeFn({
      bytes: options.bytes,
      sourceMimeType: inspected.mimeType,
      maxDimension: SHOWCASE_MAX_OUTPUT_DIMENSION,
    });
    outputBytes = out.bytes;
    outputMime = out.contentType;
  } else if (options.images) {
    try {
      const transformed = await options.images
        .input(bytesToReadableStream(options.bytes))
        .transform({
          width: SHOWCASE_MAX_OUTPUT_DIMENSION,
          height: SHOWCASE_MAX_OUTPUT_DIMENSION,
          fit: 'scale-down',
        })
        .output({ format: 'image/webp', quality: 82 });
      const res = transformed.response();
      outputBytes = new Uint8Array(await res.arrayBuffer());
      outputMime = 'image/webp';
    } catch {
      throw new AppError({
        status: 422,
        code: 'BAD_REQUEST',
        message: 'Could not decode and re-encode uploaded image',
      });
    }
  } else {
    // Fail closed: never write raw, un-re-encoded user bytes into R2 (SECURITY.md §6, R12).
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Image processing service is not configured',
    });
  }

  const verifiedOut = inspectImageBytes(
    outputBytes,
    SHOWCASE_MAX_OUTPUT_DIMENSION,
    SHOWCASE_MAX_IMAGE_BYTES,
  );
  if (!verifiedOut.ok) {
    throw new AppError({
      status: 422,
      code: 'BAD_REQUEST',
      message: `Re-encoded image failed safety check (${verifiedOut.reason})`,
    });
  }

  return {
    bytes: outputBytes,
    contentType: outputMime,
    extension: mimeToExt(outputMime),
    width: verifiedOut.width,
    height: verifiedOut.height,
    sizeBytes: verifiedOut.sizeBytes,
  };
}

/** Stores a processed image in R2 under a random key (never user filenames). */
export async function storeMediaObject(options: {
  bucket: R2Bucket;
  key: string;
  bytes: Uint8Array;
  contentType: AllowedImageMimeType;
}): Promise<void> {
  await options.bucket.put(options.key, options.bytes, {
    httpMetadata: { contentType: options.contentType },
  });
}

/** Best-effort deletion of an R2 object (used on reject, delete, and DELETE /api/me). */
export async function deleteMediaObject(
  bucket: R2Bucket | undefined,
  key: string | null | undefined,
): Promise<void> {
  if (!bucket || !key) {
    return;
  }
  try {
    await bucket.delete(key);
  } catch {
    // Ignore transient R2 delete failure so D1 privacy cleanup always completes.
  }
}

async function readBoundedResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const rawLength = response.headers.get('content-length');
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new AppError({
        status: 413,
        code: 'BAD_REQUEST',
        message: 'Attachment exceeds maximum allowed size',
      });
    }
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new AppError({
        status: 413,
        code: 'BAD_REQUEST',
        message: 'Attachment exceeds maximum allowed size',
      });
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new AppError({
          status: 413,
          code: 'BAD_REQUEST',
          message: 'Attachment exceeds maximum allowed size',
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Mirrors an official Discord CDN image attachment (`cdn.discordapp.com` / `media.discordapp.net`)
 * into R2 via `reencodeAndStripImage()` and persists the key in D1 `media` (`T-050` / `M2`)
 * so gallery image URLs never expire. Blocks redirects and bounds download memory (`SR5-01`).
 */
export async function mirrorDiscordAttachmentToR2(options: {
  db: D1Database;
  bucket: R2Bucket;
  images?: CloudflareImagesBinding | undefined;
  reencodeFn?: ImageReencodeFn | undefined;
  attachmentId: string;
  messageId: string;
  sourceUrl: string;
  nowSeconds: number;
  fetchFn?: typeof fetch | undefined;
}): Promise<{ r2Key: string; contentType: AllowedImageMimeType }> {
  const existing = await options.db
    .prepare('SELECT r2_key, content_type FROM media WHERE attachment_id = ?1')
    .bind(options.attachmentId)
    .first<{ r2_key: string; content_type: string }>();
  if (existing) {
    const mime: AllowedImageMimeType =
      existing.content_type === 'image/png' || existing.content_type === 'image/jpeg'
        ? existing.content_type
        : 'image/webp';
    return { r2Key: existing.r2_key, contentType: mime };
  }

  if (!isAllowedDiscordMediaUrl(options.sourceUrl)) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Attachment URL is not an allowed Discord CDN origin',
    });
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  let rawBytes: Uint8Array;
  try {
    const upstream = await fetchImpl(options.sourceUrl, {
      redirect: 'error',
      signal: controller.signal,
    });
    if (!upstream.ok) {
      throw new AppError({
        status: 502,
        code: 'UPSTREAM_ERROR',
        message: 'Could not download Discord attachment',
      });
    }
    rawBytes = await readBoundedResponseBytes(upstream, SHOWCASE_MAX_IMAGE_BYTES);
  } finally {
    clearTimeout(timer);
  }

  const processed = await reencodeAndStripImage({
    bytes: rawBytes,
    images: options.images,
    reencodeFn: options.reencodeFn,
  });

  const r2Key = buildRandomMediaKey('mirror', processed.extension);
  await storeMediaObject({
    bucket: options.bucket,
    key: r2Key,
    bytes: processed.bytes,
    contentType: processed.contentType,
  });

  try {
    await options.db
      .prepare(
        `INSERT OR IGNORE INTO media (attachment_id, message_id, r2_key, content_type, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)`,
      )
      .bind(
        options.attachmentId,
        options.messageId,
        r2Key,
        processed.contentType,
        options.nowSeconds,
      )
      .run();
  } catch (err) {
    await deleteMediaObject(options.bucket, r2Key);
    throw err;
  }

  return { r2Key, contentType: processed.contentType };
}
