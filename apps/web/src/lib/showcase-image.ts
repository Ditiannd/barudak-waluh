import {
  SHOWCASE_MAX_IMAGE_BYTES,
  SHOWCASE_MAX_INPUT_DIMENSION,
  SHOWCASE_MAX_OUTPUT_DIMENSION,
  inspectImageBytes,
  type AllowedImageMimeType,
} from '@barudak-waluh/shared';

/** Maximum raw client image size accepted before browser downscaling (25 MB). */
export const CLIENT_MAX_RAW_IMAGE_BYTES = 25 * 1024 * 1024;
/** Maximum raw client pixel dimension accepted before browser downscaling (16384 px). */
export const CLIENT_MAX_RAW_DIMENSION = 16_384;

export type ShowcaseImageErrorReason = 'invalid_format' | 'too_large';

export class ShowcaseImagePrepError extends Error {
  readonly reason: ShowcaseImageErrorReason;

  constructor(reason: ShowcaseImageErrorReason, message?: string) {
    super(message ?? reason);
    this.name = 'ShowcaseImagePrepError';
    this.reason = reason;
  }
}

export interface PreparedShowcaseImage {
  blob: Blob;
  fileName: string;
  mimeType: AllowedImageMimeType;
  width: number;
  height: number;
}

export interface DecodedImageHandle {
  width: number;
  height: number;
  drawTo(ctx: CanvasRenderingContext2D, targetWidth: number, targetHeight: number): void;
  close(): void;
}

export interface ShowcaseImageRuntime {
  decodeImage?: ((blob: Blob) => Promise<DecodedImageHandle>) | undefined;
  encodeResized?:
    | ((input: {
        decoded: DecodedImageHandle;
        sourceMimeType: AllowedImageMimeType;
        targetWidth: number;
        targetHeight: number;
      }) => Promise<Blob>)
    | undefined;
}

function extensionForMime(mime: AllowedImageMimeType): 'webp' | 'png' | 'jpg' {
  if (mime === 'image/png') {
    return 'png';
  }
  if (mime === 'image/jpeg') {
    return 'jpg';
  }
  return 'webp';
}

function toArrayBufferSlice(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Computes target dimensions fitting within `maxSide` while preserving aspect ratio. */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxSide: number = SHOWCASE_MAX_OUTPUT_DIMENSION,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSide) {
    return { width, height };
  }
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new ShowcaseImagePrepError('invalid_format'));
      }
    };
    reader.onerror = () => reject(new ShowcaseImagePrepError('invalid_format'));
    reader.readAsDataURL(blob);
  });
}

async function defaultDecodeImage(blob: Blob): Promise<DecodedImageHandle> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        width: bitmap.width,
        height: bitmap.height,
        drawTo(ctx, targetWidth, targetHeight) {
          ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
        },
        close() {
          bitmap.close();
        },
      };
    } catch {
      // Fall back to CSP-safe data: URL Image element if createImageBitmap fails on a platform quirk.
    }
  }

  // Uses data: URL rather than blob: URL so strict `img-src 'self' data:` CSP is respected.
  const dataUrl = await blobToDataUrl(blob);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new ShowcaseImagePrepError('invalid_format'));
    el.src = dataUrl;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (width < 1 || height < 1) {
    throw new ShowcaseImagePrepError('invalid_format');
  }

  return {
    width,
    height,
    drawTo(ctx, targetWidth, targetHeight) {
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    },
    close() {
      img.src = '';
    },
  };
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: AllowedImageMimeType,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function defaultEncodeResized(input: {
  decoded: DecodedImageHandle;
  sourceMimeType: AllowedImageMimeType;
  targetWidth: number;
  targetHeight: number;
}): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = input.targetWidth;
  canvas.height = input.targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new ShowcaseImagePrepError('invalid_format');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  input.decoded.drawTo(ctx, input.targetWidth, input.targetHeight);

  // Prefer WebP first; note WebKit may silently fall back to `image/png` per HTML canvas spec.
  const webpCandidate = await canvasToBlob(canvas, 'image/webp', 0.86);
  if (
    webpCandidate &&
    webpCandidate.type === 'image/webp' &&
    webpCandidate.size <= SHOWCASE_MAX_IMAGE_BYTES
  ) {
    return webpCandidate;
  }

  // If WebKit returned `image/png` and the original upload was PNG within 5 MB, preserve alpha.
  if (
    input.sourceMimeType === 'image/png' &&
    webpCandidate &&
    webpCandidate.type === 'image/png' &&
    webpCandidate.size <= SHOWCASE_MAX_IMAGE_BYTES
  ) {
    return webpCandidate;
  }

  const jpegHigh = await canvasToBlob(canvas, 'image/jpeg', 0.86);
  if (jpegHigh && jpegHigh.size <= SHOWCASE_MAX_IMAGE_BYTES) {
    return jpegHigh;
  }

  const jpegCompact = await canvasToBlob(canvas, 'image/jpeg', 0.72);
  if (jpegCompact && jpegCompact.size <= SHOWCASE_MAX_IMAGE_BYTES) {
    return jpegCompact;
  }

  throw new ShowcaseImagePrepError('too_large');
}

/**
 * Reads an `<input type="file">` selection immediately into memory (preventing stale iOS Safari
 * PHPicker file handles while typing captions) and automatically downscales oversized PNG/JPEG/WebP
 * photos (such as 4032x3024 or 5712x4284 iPhone photos) to <= 1600 px and <= 5 MB before upload.
 */
export async function prepareShowcaseImage(
  file: Blob,
  runtime: ShowcaseImageRuntime = {},
): Promise<PreparedShowcaseImage> {
  if (file.size === 0) {
    throw new ShowcaseImagePrepError('invalid_format');
  }
  if (file.size > CLIENT_MAX_RAW_IMAGE_BYTES) {
    throw new ShowcaseImagePrepError('too_large');
  }

  let rawBytes: Uint8Array;
  try {
    rawBytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new ShowcaseImagePrepError('invalid_format');
  }

  // Fast path: already valid PNG/JPEG/WebP within the 1600 px output ceiling & 5 MB size limit.
  // Materialize as a fresh in-memory ArrayBuffer Blob so iOS Safari never streams a stale handle.
  const serverReady = inspectImageBytes(
    rawBytes,
    SHOWCASE_MAX_INPUT_DIMENSION,
    SHOWCASE_MAX_IMAGE_BYTES,
  );
  if (
    serverReady.ok &&
    serverReady.width <= SHOWCASE_MAX_OUTPUT_DIMENSION &&
    serverReady.height <= SHOWCASE_MAX_OUTPUT_DIMENSION
  ) {
    const ext = extensionForMime(serverReady.mimeType);
    return {
      blob: new Blob([toArrayBufferSlice(rawBytes)], { type: serverReady.mimeType }),
      fileName: `showcase.${ext}`,
      mimeType: serverReady.mimeType,
      width: serverReady.width,
      height: serverReady.height,
    };
  }

  // Verify binary magic bytes up to 16384 px / 25 MB before invoking any browser decoder
  // so SVGs, HTML, GIFs, and corrupt files are strictly rejected prior to canvas decoding.
  const rawCheck = inspectImageBytes(
    rawBytes,
    CLIENT_MAX_RAW_DIMENSION,
    CLIENT_MAX_RAW_IMAGE_BYTES,
  );
  if (!rawCheck.ok) {
    throw new ShowcaseImagePrepError(
      rawCheck.reason === 'too_large' ? 'too_large' : 'invalid_format',
    );
  }

  const inMemorySource = new Blob([toArrayBufferSlice(rawBytes)], { type: rawCheck.mimeType });
  const decodeFn = runtime.decodeImage ?? defaultDecodeImage;
  const encodeFn = runtime.encodeResized ?? defaultEncodeResized;

  let outBlob: Blob;
  try {
    const decoded = await decodeFn(inMemorySource);
    try {
      const scaled = computeScaledDimensions(
        decoded.width,
        decoded.height,
        SHOWCASE_MAX_OUTPUT_DIMENSION,
      );
      outBlob = await encodeFn({
        decoded,
        sourceMimeType: rawCheck.mimeType,
        targetWidth: scaled.width,
        targetHeight: scaled.height,
      });
    } finally {
      decoded.close();
    }
  } catch (err) {
    if (serverReady.ok) {
      const ext = extensionForMime(serverReady.mimeType);
      return {
        blob: inMemorySource,
        fileName: `showcase.${ext}`,
        mimeType: serverReady.mimeType,
        width: serverReady.width,
        height: serverReady.height,
      };
    }
    if (err instanceof ShowcaseImagePrepError) {
      throw err;
    }
    throw new ShowcaseImagePrepError('invalid_format');
  }

  const outBytes = new Uint8Array(await outBlob.arrayBuffer());
  const verifiedOut = inspectImageBytes(
    outBytes,
    SHOWCASE_MAX_INPUT_DIMENSION,
    SHOWCASE_MAX_IMAGE_BYTES,
  );
  if (!verifiedOut.ok) {
    throw new ShowcaseImagePrepError(
      verifiedOut.reason === 'too_large' ? 'too_large' : 'invalid_format',
    );
  }

  const ext = extensionForMime(verifiedOut.mimeType);
  return {
    blob: new Blob([toArrayBufferSlice(outBytes)], { type: verifiedOut.mimeType }),
    fileName: `showcase.${ext}`,
    mimeType: verifiedOut.mimeType,
    width: verifiedOut.width,
    height: verifiedOut.height,
  };
}
