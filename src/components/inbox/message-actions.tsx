"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { CornerUpLeft, Copy, FileAudio, Languages, SmilePlus, Star } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { shouldOpenTouchToolbar } from "@/lib/inbox/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { Message } from "@/types";
import { useTranslations } from "next-intl";

// WhatsApp's own quick-reaction bar starts with these six. Picking the same
// set keeps the affordance familiar without pulling in a 300KB emoji library.
const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** How far a swipe must go to reply, and how far the bubble follows. */
const SWIPE_TRIGGER = 56;
const SWIPE_MAX = 80;

interface MessageActionsProps {
  message: Message;
  onReply: () => void;
  onReact: (emoji: string) => void;
  /** Star / unstar for this teammate (migration 066). */
  starred?: boolean;
  onToggleStar?: () => void;
  /** Customer text: translate into the agent's language. */
  onTranslate?: () => void;
  /** Voice note: turn into text. */
  onTranscribe?: () => void;
  /** Shown under the bubble: a translation or a transcript. */
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Hover/long-press toolbar wrapper around a `<MessageBubble>`. The bubble
 * itself stays a pure presenter — this component owns the action surface so
 * the bubble's render path is unaffected when the toolbar isn't visible.
 */
export function MessageActions({
  message,
  onReply,
  onReact,
  starred = false,
  onToggleStar,
  onTranslate,
  onTranscribe,
  footer,
  children,
}: MessageActionsProps) {
  const t = useTranslations("Inbox.actions");

  // Touch devices have no hover. Long-press fires `contextmenu`; we capture
  // it, suppress the native menu, and pin the toolbar open until the user
  // interacts elsewhere.
  const [touchOpen, setTouchOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const lastPointerType = useRef<string | null>(null);

  // Swipe right on a message to reply, like WhatsApp (touch only).
  const [swipeX, setSwipeX] = useState(0);
  const swipe = useRef<{ x: number; y: number; dir: "h" | "v" | null; armed: boolean } | null>(null);

  // Long-press opens the toolbar (star, reply, copy…). Our own timer,
  // because iPhones never send the "contextmenu" event on long-press.
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const clearPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const touch = e.touches[0];
    swipe.current = { x: touch.clientX, y: touch.clientY, dir: null, armed: false };
    clearPress();
    const onLink = e.target instanceof Element && !!e.target.closest("a[href], button, audio, video");
    if (onLink) return;
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      navigator.vibrate?.(15);
      setTouchOpen(true);
    }, 450);
  };

  // Tapping anywhere else closes the long-press toolbar.
  useEffect(() => {
    if (!touchOpen) return;
    const close = (e: Event) => {
      if (rowRef.current && e.target instanceof Node && rowRef.current.contains(e.target)) return;
      setTouchOpen(false);
    };
    document.addEventListener("touchstart", close, { passive: true });
    document.addEventListener("mousedown", close);
    return () => {
      document.removeEventListener("touchstart", close);
      document.removeEventListener("mousedown", close);
    };
  }, [touchOpen]);

  const handleTouchMove = (e: React.TouchEvent) => {
    const s = swipe.current;
    if (!s) return;
    const touch = e.touches[0];
    const dx = touch.clientX - s.x;
    const dy = touch.clientY - s.y;
    if (!s.dir) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      clearPress();
      // Vertical first means the user is scrolling: leave it alone.
      s.dir = Math.abs(dx) > Math.abs(dy) && dx > 0 ? "h" : "v";
    }
    if (s.dir !== "h") return;
    const x = Math.max(0, Math.min(dx, SWIPE_MAX));
    const armed = x >= SWIPE_TRIGGER;
    if (armed && !s.armed) navigator.vibrate?.(10);
    s.armed = armed;
    setSwipeX(x);
  };

  const handleTouchEnd = () => {
    clearPress();
    const s = swipe.current;
    swipe.current = null;
    if (s?.dir === "h" && s.armed) onReply();
    setSwipeX(0);
  };

  const isAgent =
    message.sender_type === "agent" || message.sender_type === "bot";

  const handleContextMenu = (e: React.MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const openToolbar = shouldOpenTouchToolbar({
      pointerType: lastPointerType.current,
      coarsePointer: window.matchMedia("(hover: none) and (pointer: coarse)").matches,
      onLink: Boolean(target?.closest("a[href]")),
    });
    if (!openToolbar) return;
    e.preventDefault();
    setTouchOpen(true);
  };

  const handleCopy = async () => {
    const text = message.content_text ?? "";
    if (!text) {
      toast.error(t("nothingToCopy"));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
    setTouchOpen(false);
  };

  const handlePickEmoji = (emoji: string) => {
    onReact(emoji);
    setPickerOpen(false);
    setTouchOpen(false);
  };

  const handleReply = () => {
    onReply();
    setTouchOpen(false);
  };

  const runAndClose = (fn?: () => void) => () => {
    fn?.();
    setTouchOpen(false);
  };

  // Row alignment lives here (not in MessageBubble) so the `group/actions`
  // hover region matches the bubble's content width — hovering empty space
  // in the row no longer reveals the toolbar.
  return (
    <div
      ref={rowRef}
      id={`msg-${message.id}`}
      className={cn(
        // Phones: no text-selection pop-up fighting the long-press.
        "flex w-full scroll-mt-20 [@media(pointer:coarse)]:select-none",
        isAgent ? "justify-end" : "justify-start",
      )}
      onPointerDown={(e) => {
        lastPointerType.current = e.pointerType;
      }}
      onContextMenu={handleContextMenu}
      onBlur={() => setTouchOpen(false)}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      // Let the browser scroll vertically; horizontal moves are the swipe.
      style={{ touchAction: "pan-y", WebkitTouchCallout: "none" }}
    >
      {/* `min-w-0` lets this flex child actually respect the 75% cap.
       *  Default `min-width: auto` lets content (a long quote preview,
       *  an unbroken URL) push past the cap and shove the row past
       *  100%, which used to bleed across into the contact-sidebar
       *  area. See issue #165. */}
      <div
        className={cn(
          "group/actions relative min-w-0 max-w-[75%]",
          swipeX === 0 && "transition-transform duration-200",
        )}
        style={swipeX ? { transform: `translateX(${swipeX}px)` } : undefined}
      >
        {/* Reply arrow, centred in the gap the bubble leaves as it slides. */}
        {swipeX > 0 && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 flex h-8 w-8 items-center justify-center rounded-full bg-muted text-muted-foreground shadow-sm"
            style={{
              left: -swipeX / 2 - 16,
              opacity: Math.min(1, swipeX / SWIPE_TRIGGER),
              transform: `translateY(-50%) scale(${swipeX >= SWIPE_TRIGGER ? 1 : 0.6 + (0.4 * swipeX) / SWIPE_TRIGGER})`,
            }}
          >
            <CornerUpLeft className="h-4 w-4" />
          </span>
        )}
        {children}
        {starred && (
          <Star
            aria-label={t("starred")}
            className={cn(
              "absolute -bottom-1 h-3.5 w-3.5 fill-amber-400 text-amber-400 drop-shadow",
              isAgent ? "-left-1.5" : "-right-1.5",
            )}
          />
        )}
        {footer}
      <div
        data-touch-open={touchOpen || pickerOpen ? "true" : undefined}
        className={cn(
          "absolute -top-3 z-10 flex h-7 items-center gap-0.5 rounded-full border border-border bg-popover/95 px-1 shadow-md backdrop-blur-sm transition-opacity",
          // Opened by long-press: bigger buttons for fingers, above the bubble.
          "data-[touch-open=true]:-top-11 data-[touch-open=true]:h-10 data-[touch-open=true]:gap-1 data-[touch-open=true]:px-2 [&[data-touch-open=true]>*]:h-8 [&[data-touch-open=true]>*]:w-8 [&[data-touch-open=true]_svg]:h-4 [&[data-touch-open=true]_svg]:w-4",
          "opacity-0 group-hover/actions:opacity-100 group-focus-within/actions:opacity-100",
          "data-[touch-open=true]:opacity-100",
          isAgent ? "right-3" : "left-3",
        )}
      >
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger
            className="flex h-5 w-5 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground"
            aria-label={t("react")}
          >
            <SmilePlus className="h-3.5 w-3.5" />
          </PopoverTrigger>
          <PopoverContent
            className="flex w-auto flex-row gap-1 p-1.5"
            sideOffset={6}
          >
            {QUICK_EMOJIS.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => handlePickEmoji(e)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-lg leading-none transition-transform hover:scale-125 hover:bg-muted"
                aria-label={t("reactWith", { emoji: e })}
              >
                {e}
              </button>
            ))}
          </PopoverContent>
        </Popover>
        <button
          type="button"
          onClick={handleReply}
          className="flex h-5 w-5 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground"
          aria-label={t("reply")}
        >
          <CornerUpLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleCopy}
          className="flex h-5 w-5 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground"
          aria-label={t("copyText")}
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        {onToggleStar && (
          <button
            type="button"
            onClick={runAndClose(onToggleStar)}
            className="flex h-5 w-5 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground"
            aria-label={starred ? t("unstar") : t("star")}
            title={starred ? t("unstar") : t("star")}
          >
            <Star className={cn("h-3.5 w-3.5", starred && "fill-amber-400 text-amber-400")} />
          </button>
        )}
        {onTranslate && (
          <button
            type="button"
            onClick={runAndClose(onTranslate)}
            className="flex h-5 w-5 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground"
            aria-label={t("translate")}
            title={t("translate")}
          >
            <Languages className="h-3.5 w-3.5" />
          </button>
        )}
        {onTranscribe && (
          <button
            type="button"
            onClick={runAndClose(onTranscribe)}
            className="flex h-5 w-5 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground"
            aria-label={t("transcribe")}
            title={t("transcribe")}
          >
            <FileAudio className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      </div>
    </div>
  );
}
