import type { ProfileAccent } from '@barudak-waluh/shared';

/** Exact shareable member card dimensions required by docs/BARUDAK-WALUH.md §7 (BW-29). */
export const MEMBER_CARD_WIDTH = 1080;
export const MEMBER_CARD_HEIGHT = 1350;
export const FAVOURITE_GAME_MAX_CHARS = 40;

export interface MemberCardRenderData {
  displayName: string;
  roleLabel: string;
  memberSinceLabel: string | null;
  favouriteGame: string;
  favouriteGameHeading: string;
  accent: ProfileAccent;
  siteName: string;
  footerCaption: string;
}

interface CardPalette {
  bg: string;
  card: string;
  tx: string;
  mu: string;
  ln: string;
  accentBg: string;
  accentFg: string;
}

/** Strips control/bidi characters and bounds card text length for safe Canvas drawing. */
export function sanitizeCardField(raw: string, maxLen: number): string {
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

/** Generates a safe ASCII PNG filename for client-side download. */
export function buildMemberCardFilename(displayName: string): string {
  const slug = displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug ? `barudak-waluh-${slug}.png` : 'barudak-waluh-card.png';
}

function readToken(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const value = style?.getPropertyValue(name).trim();
  return value && value.length > 0 ? value : fallback;
}

function resolvePalette(accent: ProfileAccent): CardPalette {
  const style =
    typeof document !== 'undefined' ? window.getComputedStyle(document.documentElement) : null;
  const bg = readToken(style, '--bg', '#1c0809');
  const card = readToken(style, '--card', '#301216');
  const tx = readToken(style, '--tx', '#ffefe8');
  const mu = readToken(style, '--mu', '#d2aea8');
  const ln = readToken(style, '--ln', '#4a1d22');
  const onRd = readToken(style, '--on-rd', '#ffffff');
  const onBright = readToken(style, '--on-bright-profile', '#17110f');

  const accentTokenByChoice: Record<
    ProfileAccent,
    { bgVar: string; bgFallback: string; fg: string }
  > = {
    red: { bgVar: '--profile-red', bgFallback: '#d7252c', fg: onRd },
    charcoal: { bgVar: '--profile-charcoal', bgFallback: '#17110f', fg: tx },
    amber: { bgVar: '--profile-amber', bgFallback: '#f2a900', fg: onBright },
    green: { bgVar: '--profile-green', bgFallback: '#1f9d55', fg: onBright },
  };
  const chosen = accentTokenByChoice[accent];
  return {
    bg,
    card,
    tx,
    mu,
    ln,
    accentBg: readToken(style, chosen.bgVar, chosen.bgFallback),
    accentFg: chosen.fg,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders the 1080×1350 Dark Red member card onto a client-side Canvas (BW-29).
 * Uses only data the member chose to display; performs zero network calls or uploads.
 */
export function renderMemberCardCanvas(
  canvas: HTMLCanvasElement,
  data: MemberCardRenderData,
): void {
  canvas.width = MEMBER_CARD_WIDTH;
  canvas.height = MEMBER_CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  const palette = resolvePalette(data.accent);
  const safeName = sanitizeCardField(data.displayName, 36) || 'Member';
  const safeRole = sanitizeCardField(data.roleLabel, 24);
  const safeSince = data.memberSinceLabel ? sanitizeCardField(data.memberSinceLabel, 48) : null;
  const safeGame = sanitizeCardField(data.favouriteGame, FAVOURITE_GAME_MAX_CHARS);
  const safeSite = sanitizeCardField(data.siteName, 40) || 'Barudak Waluh';

  // Background
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, MEMBER_CARD_WIDTH, MEMBER_CARD_HEIGHT);

  // Main card frame
  const pad = 72;
  const cardW = MEMBER_CARD_WIDTH - pad * 2;
  const cardH = MEMBER_CARD_HEIGHT - pad * 2;
  drawRoundedRect(ctx, pad, pad, cardW, cardH, 48);
  ctx.fillStyle = palette.card;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = palette.ln;
  ctx.stroke();

  // Top accent ribbon clipped inside card top
  ctx.save();
  drawRoundedRect(ctx, pad, pad, cardW, cardH, 48);
  ctx.clip();
  ctx.fillStyle = palette.accentBg;
  ctx.fillRect(pad, pad, cardW, 28);
  ctx.restore();

  // Brand header
  ctx.fillStyle = palette.mu;
  ctx.font = '700 32px "DM Sans", system-ui, sans-serif';
  ctx.fillText(safeSite.toUpperCase(), pad + 64, pad + 112);

  // Monogram circle
  const cx = pad + 144;
  const cy = pad + 290;
  ctx.beginPath();
  ctx.arc(cx, cy, 80, 0, Math.PI * 2);
  ctx.fillStyle = palette.accentBg;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = palette.ln;
  ctx.stroke();

  ctx.fillStyle = palette.accentFg;
  ctx.font = '800 72px "Bricolage Grotesque", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(safeName.slice(0, 1).toUpperCase(), cx, cy + 4);

  // Reset alignment for body copy
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Role badge
  ctx.font = '700 30px "DM Sans", system-ui, sans-serif';
  const roleWidth = Math.max(160, ctx.measureText(safeRole).width + 56);
  drawRoundedRect(ctx, pad + 64, pad + 420, roleWidth, 58, 29);
  ctx.fillStyle = palette.accentBg;
  ctx.fill();
  ctx.fillStyle = palette.accentFg;
  ctx.fillText(safeRole, pad + 92, pad + 459);

  // Display name
  ctx.fillStyle = palette.tx;
  ctx.font = '800 76px "Bricolage Grotesque", system-ui, sans-serif';
  ctx.fillText(safeName, pad + 64, pad + 585, cardW - 128);

  // Member since
  if (safeSince) {
    ctx.fillStyle = palette.mu;
    ctx.font = '500 34px "DM Sans", system-ui, sans-serif';
    ctx.fillText(safeSince, pad + 64, pad + 655, cardW - 128);
  }

  // Divider
  ctx.strokeStyle = palette.ln;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad + 64, pad + 730);
  ctx.lineTo(pad + cardW - 64, pad + 730);
  ctx.stroke();

  // Optional favourite game block
  if (safeGame) {
    ctx.fillStyle = palette.mu;
    ctx.font = '700 28px "DM Sans", system-ui, sans-serif';
    ctx.fillText(data.favouriteGameHeading.toUpperCase(), pad + 64, pad + 810, cardW - 128);

    ctx.fillStyle = palette.tx;
    ctx.font = '700 46px "Bricolage Grotesque", system-ui, sans-serif';
    ctx.fillText(safeGame, pad + 64, pad + 878, cardW - 128);
  }

  // Footer caption
  ctx.fillStyle = palette.mu;
  ctx.font = '500 28px "DM Sans", system-ui, sans-serif';
  ctx.fillText(data.footerCaption, pad + 64, pad + cardH - 64, cardW - 128);
}

/** Exports the rendered 1080×1350 member card purely client-side as a PNG Blob. */
export async function exportMemberCardPng(data: MemberCardRenderData): Promise<Blob> {
  const canvas = document.createElement('canvas');
  renderMemberCardCanvas(canvas, data);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('PNG export failed'));
      }
    }, 'image/png');
  });
}
