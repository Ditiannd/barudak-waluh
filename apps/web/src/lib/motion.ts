/**
 * Progressive scroll-reveal controller (TB-030, docs/DESIGN.md §12).
 * Adds `rvon` to `document.body` only when JS is enabled and reduced motion is off,
 * then reveals each `[data-reveal]` element once via a single IntersectionObserver.
 */
export function initScrollReveals(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  if (typeof IntersectionObserver === 'undefined') {
    return;
  }

  const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
  if (targets.length === 0) {
    return;
  }

  document.body.classList.add('rvon');

  const reveal = (el: HTMLElement) => {
    el.classList.add('is-revealed');
  };

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          reveal(entry.target as HTMLElement);
          observer.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.08, rootMargin: '0px 0px -32px 0px' },
  );

  for (const el of targets) {
    observer.observe(el);
  }

  // Fallback timer reveals anything already on or above the current viewport.
  window.setTimeout(() => {
    for (const el of targets) {
      if (el.classList.contains('is-revealed')) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight) {
        reveal(el);
        observer.unobserve(el);
      }
    }
  }, 600);
}
