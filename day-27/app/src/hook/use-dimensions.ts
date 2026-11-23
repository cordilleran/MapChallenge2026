import { useLayoutEffect, useState, type RefObject } from "react";

// Shared hook (d3 skill, references/responsiveness.md): measure a div before first paint and on every resize.
export const useDimensions = (ref: RefObject<HTMLDivElement | null>) => {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ width: el.offsetWidth, height: el.offsetHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
};
