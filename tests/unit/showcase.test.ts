import { describe, expect, it } from 'vitest';
import {
  SHOWCASE_CAPTION_MAX_CHARS,
  buildRandomMediaKey,
  inspectImageBytes,
  isAllowedDiscordMediaUrl,
  parseAllowedClipUrl,
  sanitizeShowcaseCaption,
} from '@barudak-waluh/shared';
import {
  CLIENT_MAX_RAW_IMAGE_BYTES,
  ShowcaseImagePrepError,
  computeScaledDimensions,
  prepareShowcaseImage,
} from '../../apps/web/src/lib/showcase-image';

function makeMinimalPng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  // PNG magic
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR length (13) + 'IHDR'
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeMinimalJpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(13);
  // SOI + SOF0 marker (FF C0), length 9, precision 8, height, width
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x09, 0x08], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  return bytes;
}

function makeMinimalWebp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  // RIFF....WEBPVP8X
  bytes.set([0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

describe('Showcase binary image inspection & allow-lists (TB-027 / T-050)', () => {
  it('validates PNG, JPEG, and WebP magic bytes and pixel dimensions', () => {
    expect(inspectImageBytes(makeMinimalPng(1280, 720))).toEqual({
      ok: true,
      mimeType: 'image/png',
      width: 1280,
      height: 720,
      sizeBytes: 24,
    });
    expect(inspectImageBytes(makeMinimalJpeg(800, 600))).toEqual({
      ok: true,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
      sizeBytes: 13,
    });
    expect(inspectImageBytes(makeMinimalWebp(1024, 768))).toEqual({
      ok: true,
      mimeType: 'image/webp',
      width: 1024,
      height: 768,
      sizeBytes: 30,
    });
  });

  it('rejects SVG, HTML, GIF, oversized dimensions (>4000 px), and empty payloads', () => {
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(inspectImageBytes(svgBytes)).toEqual({ ok: false, reason: 'unsupported_signature' });

    const gifBytes = new TextEncoder().encode('GIF89a000000000000');
    expect(inspectImageBytes(gifBytes)).toEqual({ ok: false, reason: 'unsupported_signature' });

    expect(inspectImageBytes(new Uint8Array(0))).toEqual({ ok: false, reason: 'empty' });
    expect(inspectImageBytes(makeMinimalPng(4001, 500))).toEqual({
      ok: false,
      reason: 'dimensions_exceeded',
    });
  });

  it('allows only HTTPS YouTube/Twitch clip URLs and Discord CDN media URLs', () => {
    expect(parseAllowedClipUrl('https://www.youtube.com/watch?v=abc123')).toEqual({
      url: 'https://www.youtube.com/watch?v=abc123',
      provider: 'youtube',
    });
    expect(parseAllowedClipUrl('https://clips.twitch.tv/AwesomeClip')).toEqual({
      url: 'https://clips.twitch.tv/AwesomeClip',
      provider: 'twitch',
    });
    expect(parseAllowedClipUrl('http://youtube.com/watch?v=abc')).toBeNull();
    expect(parseAllowedClipUrl('https://evil.example/youtube.com')).toBeNull();
    expect(parseAllowedClipUrl('javascript:alert(1)')).toBeNull();

    expect(isAllowedDiscordMediaUrl('https://cdn.discordapp.com/attachments/1/2/a.png')).toBe(true);
    expect(isAllowedDiscordMediaUrl('https://media.discordapp.net/attachments/1/2/a.webp')).toBe(
      true,
    );
    expect(isAllowedDiscordMediaUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedDiscordMediaUrl('https://evil.example/img.png')).toBe(false);
  });

  it('sanitizes captions and generates random keys without user filenames', () => {
    const safe = sanitizeShowcaseCaption('  Clutch @everyone \u202Eace!\n' + 'x'.repeat(200));
    expect(safe).not.toContain('@everyone');
    expect(safe.length).toBeLessThanOrEqual(SHOWCASE_CAPTION_MAX_CHARS);

    const key1 = buildRandomMediaKey('showcase', 'webp');
    const key2 = buildRandomMediaKey('showcase', 'webp');
    expect(key1).toMatch(/^showcase\/[a-f0-9]{32}\.webp$/);
    expect(key1).not.toBe(key2);
  });

  it('supports extended JPEG SOF markers and rejects premature SOS scans without SOF', () => {
    const sof9Jpeg = new Uint8Array(13);
    sof9Jpeg.set([0xff, 0xd8, 0xff, 0xc9, 0x00, 0x09, 0x08], 0);
    const view = new DataView(sof9Jpeg.buffer);
    view.setUint16(7, 1080, false);
    view.setUint16(9, 1920, false);
    expect(inspectImageBytes(sof9Jpeg)).toEqual({
      ok: true,
      mimeType: 'image/jpeg',
      width: 1920,
      height: 1080,
      sizeBytes: 13,
    });

    const prematureSos = new Uint8Array([
      0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9,
    ]);
    expect(inspectImageBytes(prematureSos)).toEqual({ ok: false, reason: 'corrupt_header' });
  });

  it('downscales >4000 px and >5 MB camera photos in memory while blocking SVG/GIF/oversized inputs', async () => {
    expect(computeScaledDimensions(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(computeScaledDimensions(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(computeScaledDimensions(1280, 720, 1600)).toEqual({ width: 1280, height: 720 });

    // 1. Compact <=1600 px image takes fast in-memory path without invoking browser canvas decoder
    let decoderCalled = false;
    const compact = await prepareShowcaseImage(
      new Blob([makeMinimalPng(1280, 720).slice()], { type: 'image/png' }),
      {
        decodeImage: async () => {
          decoderCalled = true;
          throw new Error('should not decode compact image');
        },
      },
    );
    expect(decoderCalled).toBe(false);
    expect(compact.width).toBe(1280);
    expect(compact.height).toBe(720);
    expect(compact.mimeType).toBe('image/png');
    expect(compact.fileName).toBe('showcase.png');

    // 2. iPhone 12 MP (4032x3024) & >5 MB (6.2 MB) JPEG is downscaled to 1600x1200 WebP <=5 MB
    const oversizedIphoneJpeg = new Uint8Array(6_200_000);
    // SOI + SOF0 (4032x3024) + APP1 filler segment? Better: SOI + SOF0 + EOI with valid trailing or APP1
    oversizedIphoneJpeg.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x09, 0x08], 0);
    const jView = new DataView(oversizedIphoneJpeg.buffer);
    jView.setUint16(7, 3024, false);
    jView.setUint16(9, 4032, false);

    let closedHandle = false;
    const resized = await prepareShowcaseImage(
      new Blob([oversizedIphoneJpeg], { type: 'image/jpeg' }),
      {
        decodeImage: async () => ({
          width: 4032,
          height: 3024,
          drawTo() {},
          close() {
            closedHandle = true;
          },
        }),
        encodeResized: async ({ targetWidth, targetHeight }) =>
          new Blob([makeMinimalWebp(targetWidth, targetHeight).slice()], { type: 'image/webp' }),
      },
    );
    expect(closedHandle).toBe(true);
    expect(resized.width).toBe(1600);
    expect(resized.height).toBe(1200);
    expect(resized.mimeType).toBe('image/webp');
    expect(resized.fileName).toBe('showcase.webp');
    expect(inspectImageBytes(new Uint8Array(await resized.blob.arrayBuffer())).ok).toBe(true);

    // 3. Rejects spoofed SVG, empty blobs, and >25 MB payloads before invoking decodeImage
    let svgDecoded = false;
    await expect(
      prepareShowcaseImage(
        new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/png' }),
        {
          decodeImage: async () => {
            svgDecoded = true;
            throw new Error('unreachable');
          },
        },
      ),
    ).rejects.toBeInstanceOf(ShowcaseImagePrepError);
    expect(svgDecoded).toBe(false);

    await expect(
      prepareShowcaseImage(
        new Blob([new Uint8Array(CLIENT_MAX_RAW_IMAGE_BYTES + 1)], { type: 'image/jpeg' }),
      ),
    ).rejects.toMatchObject({ reason: 'too_large' });
  });
});
