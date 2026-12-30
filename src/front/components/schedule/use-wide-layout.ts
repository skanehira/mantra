import { useCallback, useState } from "react";

export const wideLayoutMinRem = 56;

export function useWideLayout() {
  const [wide, setWide] = useState(false);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const target =
      element.closest<HTMLElement>("[data-split-window], [data-main-window]") ?? element;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const measure = () => {
      const width = target.getBoundingClientRect().width / rem;
      setWide(width >= wideLayoutMinRem);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return { wide, attach };
}
