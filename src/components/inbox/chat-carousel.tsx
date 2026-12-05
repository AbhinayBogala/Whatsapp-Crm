"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, ImageIcon, Phone, Play, Reply } from "lucide-react";
import { useTranslations } from "next-intl";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { WhatsAppText } from "@/components/campaigns/carousel-preview";
import { cn } from "@/lib/utils";
import type { CarouselButton, CarouselCard } from "@/types";

const CARD_WIDTH = 216;
const GAP = 8;

/**
 * The cards of a carousel template message in the chat thread, drawn
 * under the message bubble the way WhatsApp shows them: a swipeable row
 * (arrows on a mouse), live buttons, a dot per card, and the image
 * opening full size on tap.
 */
export function ChatCarousel({ cards, align }: { cards: CarouselCard[]; align: "start" | "end" }) {
  const t = useTranslations("Inbox.bubble");
  const scroller = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);
  const [viewing, setViewing] = useState<CarouselCard | null>(null);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setIndex(Math.min(cards.length - 1, Math.round(el.scrollLeft / (CARD_WIDTH + GAP))));
    setCanPrev(el.scrollLeft > 4);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, [cards.length]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const go = (to: number) => {
    const el = scroller.current;
    if (!el) return;
    const target = Math.max(0, Math.min(cards.length - 1, to));
    el.scrollTo({ left: target * (CARD_WIDTH + GAP), behavior: "smooth" });
  };

  // Swiping the cards must not trigger the row's swipe-to-reply or
  // long-press menu.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div className={cn("mt-1.5 flex w-full flex-col", align === "end" ? "items-end" : "items-start")}>
      <div className="group/carousel relative w-full max-w-full">
        <div
          ref={scroller}
          onScroll={measure}
          onTouchStart={stop}
          onTouchMove={stop}
          onTouchEnd={stop}
          onContextMenu={stop}
          onPointerDown={stop}
          className={cn(
            "flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain pb-1 scrollbar-none",
            align === "end" && cards.length * (CARD_WIDTH + GAP) < 480 && "justify-end",
          )}
          style={{ touchAction: "pan-x pan-y", scrollPaddingInline: 0 }}
        >
          {cards.map((card, i) => (
            <ChatCarouselCard
              key={i}
              card={card}
              position={t("carouselPosition", { n: i + 1, total: cards.length })}
              onOpen={() => setViewing(card)}
            />
          ))}
        </div>

        {canPrev && (
          <ArrowButton side="left" label={t("carouselPrev")} onClick={() => go(index - 1)}>
            <ChevronLeft className="h-4 w-4" />
          </ArrowButton>
        )}
        {canNext && (
          <ArrowButton side="right" label={t("carouselNext")} onClick={() => go(index + 1)}>
            <ChevronRight className="h-4 w-4" />
          </ArrowButton>
        )}
      </div>

      {cards.length > 1 && (
        <div className="mt-1 flex items-center gap-1 px-1" aria-hidden>
          {cards.map((_, i) => (
            <button
              key={i}
              type="button"
              tabIndex={-1}
              onClick={() => go(i)}
              className={cn(
                "h-1.5 rounded-full transition-all",
                i === index ? "w-4 bg-primary" : "w-1.5 bg-muted-foreground/40 hover:bg-muted-foreground/70",
              )}
            />
          ))}
        </div>
      )}

      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-w-[min(92vw,900px)] border-0 bg-transparent p-0 shadow-none sm:max-w-[min(92vw,900px)]">
          <DialogTitle className="sr-only">{viewing?.title || t("carouselImage")}</DialogTitle>
          {viewing &&
            (viewing.media_type === "video" ? (
              <video src={viewing.media_url} controls autoPlay className="max-h-[80vh] w-full rounded-lg bg-black" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={viewing.media_url} alt={viewing.title || ""} className="max-h-[80vh] w-full rounded-lg object-contain" />
            ))}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ArrowButton({
  side,
  label,
  onClick,
  children,
}: {
  side: "left" | "right";
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn(
        "absolute top-[52px] hidden h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-background/95 text-foreground shadow-md transition-opacity hover:bg-muted [@media(pointer:fine)]:flex",
        "opacity-0 group-hover/carousel:opacity-100 focus-visible:opacity-100",
        side === "left" ? "left-1" : "right-1",
      )}
    >
      {children}
    </button>
  );
}

function ChatCarouselCard({
  card,
  position,
  onOpen,
}: {
  card: CarouselCard;
  position: string;
  onOpen: () => void;
}) {
  const title = card.title?.trim();
  const description = card.title !== undefined || card.description !== undefined
    ? card.description?.trim()
    : card.body_text;

  return (
    <div
      style={{ width: CARD_WIDTH }}
      className="flex shrink-0 snap-start flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm"
      aria-label={position}
    >
      <button
        type="button"
        onClick={onOpen}
        disabled={!card.media_url}
        className="relative block aspect-[1.91/1] w-full bg-muted"
        aria-label={title || position}
      >
        {card.media_url ? (
          card.media_type === "video" ? (
            <>
              <video src={card.media_url} className="h-full w-full object-cover" muted playsInline preload="metadata" />
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white">
                  <Play className="h-4 w-4" />
                </span>
              </span>
            </>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={card.media_url} alt="" loading="lazy" className="h-full w-full object-cover" />
          )
        ) : (
          <span className="flex h-full w-full items-center justify-center text-muted-foreground">
            <ImageIcon className="h-6 w-6" />
          </span>
        )}
      </button>

      <div className="flex-1 px-3 py-2 text-[13px] leading-snug">
        {title && <p className="font-semibold">{title}</p>}
        {description && (
          <p className={cn("whitespace-pre-wrap break-words", title && "text-muted-foreground")}>
            <WhatsAppText text={description} />
          </p>
        )}
      </div>

      <div>
        {card.buttons.map((b, i) => (
          <CardButton key={i} button={b} />
        ))}
      </div>
    </div>
  );
}

function CardButton({ button }: { button: CarouselButton }) {
  const base =
    "flex w-full items-center justify-center gap-1.5 border-t border-border px-2 py-2 text-[13px] font-medium text-primary";
  if (button.type === "URL" && /^https?:\/\//i.test(button.url)) {
    return (
      <a
        href={button.url}
        target="_blank"
        rel="noopener noreferrer"
        title={button.url}
        className={cn(base, "transition-colors hover:bg-primary/5")}
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{button.text}</span>
      </a>
    );
  }
  if (button.type === "PHONE_NUMBER") {
    return (
      <a href={`tel:${button.phone_number}`} title={button.phone_number} className={cn(base, "transition-colors hover:bg-primary/5")}>
        <Phone className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{button.text}</span>
      </a>
    );
  }
  return (
    <span className={base}>
      <Reply className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{button.text}</span>
    </span>
  );
}
