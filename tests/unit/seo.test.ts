import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  buildRobotsTxt,
  buildSecurityTxt,
  buildSeoMetadata,
  buildSitemapXml,
} from '../../apps/web/src/lib/seo';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('SEO, Open Graph, robots.txt, and sitemap (T-042 / N6)', () => {
  it('builds absolute canonical and Open Graph URLs for Discord and WhatsApp previews', () => {
    const meta = buildSeoMetadata({
      siteUrl: 'https://barudakwaluh.example.com/nested',
      siteName: 'Barudak Waluh',
      pathname: '/',
      title: 'Barudak Waluh',
      description: 'Komunitas Discord santai',
      ogImageAlt: 'Barudak Waluh',
      lang: 'id',
    });

    expect(meta.canonicalUrl).toBe('https://barudakwaluh.example.com/');
    expect(meta.ogImageUrl).toBe('https://barudakwaluh.example.com/og-card.png');
    expect(meta.ogLocale).toBe('id_ID');

    const enMeta = buildSeoMetadata({
      siteUrl: 'https://barudakwaluh.example.com',
      siteName: 'Barudak Waluh',
      pathname: 'en',
      title: 'Barudak Waluh',
      description: 'Relaxed Discord community',
      ogImageAlt: 'Barudak Waluh',
      lang: 'en',
    });
    expect(enMeta.canonicalUrl).toBe('https://barudakwaluh.example.com/en');
    expect(enMeta.ogLocale).toBe('en_US');
  });

  it('generates robots.txt disallowing private/internal routes and linking sitemap.xml', () => {
    const robots = buildRobotsTxt('https://barudakwaluh.example.com');
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toContain('Disallow: /auth/');
    expect(robots).toContain('Disallow: /dashboard/');
    expect(robots).toContain('Disallow: /tokens');
    expect(robots).toContain('Sitemap: https://barudakwaluh.example.com/sitemap.xml');
  });

  it('generates valid sitemap.xml listing only public indexable routes', () => {
    const xml = buildSitemapXml('https://barudakwaluh.example.com', ['/', '/']);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://barudakwaluh.example.com/</loc>');
    expect(xml).not.toContain('/tokens');
    expect(xml).not.toContain('/api');
  });

  it('ships a valid 1200x630 PNG OG image under WhatsApp 300 KB limit and an SVG favicon', () => {
    const ogBuffer = readFileSync(resolve(process.cwd(), 'apps/web/public/og-card.png'));
    expect(ogBuffer.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    // PNG IHDR width/height live at big-endian bytes 16..24.
    const width = ogBuffer.readUInt32BE(16);
    const height = ogBuffer.readUInt32BE(20);
    expect(width).toBe(OG_IMAGE_WIDTH);
    expect(height).toBe(OG_IMAGE_HEIGHT);
    expect(ogBuffer.byteLength).toBeLessThan(300_000);

    const favicon = readFileSync(resolve(process.cwd(), 'apps/web/public/favicon.svg'), 'utf8');
    expect(favicon).toContain('<svg');
    expect(favicon).toContain('#C81E27');
  });

  it('generates RFC 9116 /.well-known/security.txt with expiry, canonical URL, and optional email (T-085)', () => {
    const fixedExpiry = new Date('2027-06-01T00:00:00.000Z');
    const withoutEmail = buildSecurityTxt({
      siteUrl: 'https://barudakwaluh.example.com',
      expiresAt: fixedExpiry,
    });
    expect(withoutEmail).toContain('Contact: https://barudakwaluh.example.com/contact');
    expect(withoutEmail).not.toContain('mailto:');
    expect(withoutEmail).toContain('Expires: 2027-06-01T00:00:00Z');
    expect(withoutEmail).toContain('Preferred-Languages: id, en');
    expect(withoutEmail).toContain(
      'Canonical: https://barudakwaluh.example.com/.well-known/security.txt',
    );
    expect(withoutEmail).toContain('Policy: https://barudakwaluh.example.com/privacy');

    const withEmail = buildSecurityTxt({
      siteUrl: 'https://barudakwaluh.example.com',
      securityEmail: 'security@barudakwaluh.example.com',
      expiresAt: fixedExpiry,
    });
    expect(withEmail).toContain('Contact: mailto:security@barudakwaluh.example.com');
    expect(withEmail).toContain('Contact: https://barudakwaluh.example.com/contact');
  });
});
