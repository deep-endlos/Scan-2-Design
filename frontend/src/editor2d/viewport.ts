import { useLayoutEffect, useEffect, useRef, useState } from "react";
export function useViewportWidth(target?: HTMLElement | null) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = target ?? container.current;
    if (!element) return;
    const update = () => setWidth(Math.floor(element.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [target]);
  return { container, width };
}

export function useRasterImage(url: string | undefined) {
  const [loaded, setLoaded] = useState<{
    url: string;
    image?: HTMLImageElement;
  }>();
  useEffect(() => {
    if (!url) return;
    const image = new window.Image();
    image.onload = () => setLoaded({ url, image });
    image.onerror = () => setLoaded({ url });
    image.src = url;
    return () => {
      image.onload = image.onerror = null;
    };
  }, [url]);
  return {
    image: loaded?.url === url ? loaded?.image : undefined,
    failed: url !== undefined && loaded?.url === url && !loaded.image,
  };
}
