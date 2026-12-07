import { useCallback, useEffect, useId, useState } from "react";

/**
 * Manages mobile navigation drawer open state, unique ARIA id, Escape-to-close,
 * and automatic close when the route path changes.
 */
export function useMobileDrawer(resetKey?: string) {
  const [isOpen, setIsOpen] = useState(false);
  const drawerId = useId();

  const close = useCallback(() => setIsOpen(false), []);
  const toggle = useCallback(() => setIsOpen((prev) => !prev), []);

  useEffect(() => {
    if (resetKey !== undefined) {
      setIsOpen(false);
    }
  }, [resetKey]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);

  return { isOpen, drawerId, close, toggle };
}
