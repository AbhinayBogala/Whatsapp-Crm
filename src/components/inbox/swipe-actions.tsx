"use client";

import { useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface SwipeAction {
  key: string;
  label: string;
  icon: ReactNode;
  /** Background colour classes for the button. */
  className: string;
  onClick: () => void;
}

const BUTTON_WIDTH = 72;
const LONG_PRESS_MS = 450;

/**
 * A chat row that, on touch screens, swipes left to show action
 * buttons (mute, archive, delete) and long-presses to start selecting,
 * like WhatsApp. Mouse users get the same long-press; swiping is touch
 * only so text selection and clicks on desktop are unaffected.
 */
export function SwipeActions({
  actions,
  open,
  onOpenChange,
  onLongPress,
  disabled,
  children,
}: {
  actions: SwipeAction[];
  /** Buttons showing. Only one row is open at a time (the list decides). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLongPress: () => void;
  /** While selecting chats: no swiping, no long-press. */
  disabled?: boolean;
  children: ReactNode;
}) {
  const width = actions.length * BUTTON_WIDTH;
  const [dragX, setDragX] = useState<number | null>(null);
  const gesture = useRef<{ x: number; y: number; dir: "h" | "v" | null; base: number } | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A long-press or a swipe must not also count as a tap on the row.
  const suppressClick = useRef(false);
  // Phones follow a touch with fake mouse events; those are ignored.
  const lastTouchAt = useRef(0);

  const clearPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const startPress = () => {
    clearPress();
    if (disabled) return;
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      suppressClick.current = true;
      navigator.vibrate?.(15);
      onOpenChange(false);
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    lastTouchAt.current = Date.now();
    suppressClick.current = false;
    gesture.current = { x: t.clientX, y: t.clientY, dir: null, base: open ? -width : 0 };
    startPress();
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const g = gesture.current;
    if (!g) return;
    const t = e.touches[0];
    const dx = t.clientX - g.x;
    const dy = t.clientY - g.y;
    if (!g.dir) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      clearPress();
      g.dir = Math.abs(dx) > Math.abs(dy) ? "h" : "v";
    }
    if (g.dir !== "h" || disabled || actions.length === 0) return;
    suppressClick.current = true;
    setDragX(Math.max(-width - 24, Math.min(0, g.base + dx)));
  };

  const onTouchEnd = () => {
    lastTouchAt.current = Date.now();
    clearPress();
    const g = gesture.current;
    gesture.current = null;
    if (g?.dir === "h" && dragX !== null) {
      onOpenChange(dragX < -width / 2);
    }
    setDragX(null);
  };

  const offset = dragX ?? (open ? -width : 0);

  return (
    <div className="relative overflow-hidden">
      {actions.length > 0 && (offset < 0 || open) && (
        <div className="absolute inset-y-0 right-0 flex" style={{ width }} aria-hidden={!open}>
          {actions.map((a) => (
            <button
              key={a.key}
              type="button"
              tabIndex={open ? 0 : -1}
              onClick={() => {
                onOpenChange(false);
                a.onClick();
              }}
              className={cn(
                "flex h-full flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium text-white",
                a.className,
              )}
            >
              {a.icon}
              {a.label}
            </button>
          ))}
        </div>
      )}
      <div
        className={cn("relative bg-card select-none", dragX === null && "transition-transform duration-200")}
        style={{
          transform: offset ? `translateX(${offset}px)` : undefined,
          touchAction: "pan-y",
          WebkitTouchCallout: "none",
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onMouseDown={(e) => {
          if (e.button !== 0 || Date.now() - lastTouchAt.current < 800) return;
          suppressClick.current = false;
          startPress();
        }}
        onMouseUp={() => {
          if (Date.now() - lastTouchAt.current >= 800) clearPress();
        }}
        onMouseLeave={clearPress}
        onContextMenu={(e) => {
          // Phones open a context menu on long-press; ours replaces it.
          if (suppressClick.current || pressTimer.current) e.preventDefault();
        }}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (open) {
            e.preventDefault();
            e.stopPropagation();
            onOpenChange(false);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
