import { describe, expect, it } from 'vitest';
import {
  SHOWCASE_CAPTION_MAX_CHARS,
  buildRandomMediaKey,
  inspectImageBytes,
  isAllowedDiscordMediaUrl,
  parseAllowedClipUrl,
  sanitizeShowcaseCaption,
} from '@barudak-waluh/shared';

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
});
