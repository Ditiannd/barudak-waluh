import { useEffect } from 'preact/hooks';
import { initScrollReveals } from '../lib/motion';

/**
 * Headless Preact island (client:load) that initializes progressive IntersectionObserver
 * scroll reveals without adding any author inline script under strict CSP (TB-030, T-080).
 */
export default function MotionReveals() {
  useEffect(() => {
    initScrollReveals();
  }, []);

  return null;
}
