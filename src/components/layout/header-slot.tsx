"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** id of the spot in the top bar (next to the page title) pages can fill. */
export const HEADER_SLOT_ID = "page-header-slot";

/**
 * Render children into the top bar, beside the page title. Used on
 * phones and tablets, where the inbox puts its refresh button and the
 * 24-hour timer up there to free room in the chat header.
 */
export function HeaderSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTarget(document.getElementById(HEADER_SLOT_ID));
  }, []);
  return target ? createPortal(children, target) : null;
}
