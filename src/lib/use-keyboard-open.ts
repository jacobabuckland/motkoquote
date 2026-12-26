"use client";

import { useEffect, useState } from "react";

// True while the on-screen keyboard is up: the visual viewport shrinks well
// below the layout viewport. The tab bar steps aside, and the composer drops to
// the bottom edge, rather than riding up over the field being typed in.
export const useKeyboardOpen = (): boolean => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const check = () => setOpen(window.innerHeight - vv.height > 150);
    check();
    vv.addEventListener("resize", check);
    return () => vv.removeEventListener("resize", check);
  }, []);
  return open;
};
