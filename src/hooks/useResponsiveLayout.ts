import { useEffect, useState } from "react";

export function useResponsiveLayout() {
  const [isTabletOrDesktop, setIsTabletOrDesktop] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth >= 900;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setIsTabletOrDesktop(window.innerWidth >= 900);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return { isTabletOrDesktop };
}
