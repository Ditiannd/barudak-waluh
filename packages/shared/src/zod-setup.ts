import { z } from 'zod';

// Disable Zod v4's `new Function()` JIT probe globally before any schema parses so
// strict CSP (no 'unsafe-eval') and Cloudflare Workers emit zero CSP eval violations (docs/FACTS.md #48).
z.config({ jitless: true });

export { z };
