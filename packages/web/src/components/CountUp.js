// @ts-check

import React, { useEffect, useState } from "react";

const h = React.createElement;

/** @returns {boolean} */
function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * A number that counts up to `value` when it first appears (ease-out, about a
 * second). Rendered on a server, or with reduced motion, it is simply `value`.
 * @param {{ value: number, format?: (n: number) => string, durationMs?: number }} props
 */
export function CountUp({ value, format = String, durationMs = 1100 }) {
  const animate = typeof window !== "undefined" && !prefersReducedMotion();
  const [shown, setShown] = useState(animate ? 0 : value);

  useEffect(() => {
    if (!animate) {
      setShown(value);
      return undefined;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (/** @type {number} */ now) => {
      const t = Math.min(1, (now - start) / durationMs);
      // Ease out: quick start, settles gently on the exact value.
      const eased = 1 - Math.pow(1 - t, 4);
      setShown(t >= 1 ? value : Math.round(value * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return h("span", { className: "count-up" }, format(shown));
}
