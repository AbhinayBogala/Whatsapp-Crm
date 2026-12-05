"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, ImageIcon, Phone, Play, Reply } from "lucide-react";

import { cn } from "@/lib/utils";
import type { CarouselButton } from "@/types";

/** What the preview needs from a card, whether saved or still being edited. */
export interface PreviewCard {
  media_type: "image" | "video";
  media_url: string;
  title?: string;
  description?: string;
  /** Used when there is no separate title/description (synced cards). */
  body_text?: string;
  buttons: CarouselButton[];
}

const BUTTON_ICONS = {
  URL: ExternalLink,
  QUICK_REPLY: Reply,
  PHONE_NUMBER: Phone,
} as const;

/** WhatsApp's *bold*, _italic_ and ~strike~ in message text. */
export function WhatsAppText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(<Fragment key={key++}>{text.slice(last, m.index)}</Fragment>);
    const inner = m[0].slice(1, -1);
    if (m[0][0] === "*") parts.push(<strong key={key++}>{inner}</strong>);
    else if (m[0][0] === "_") parts.push(<em key={key++}>{inner}</em>);
    else parts.push(<s key={key++}>{inner}</s>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
  return <>{parts}</>;
}

function cardText(card: PreviewCard): { title: string; description: string } {
  if (card.title !== undefined || card.description !== undefined) {
    return { title: (card.title ?? "").trim(), description: (card.description ?? "").trim() };
  }
  return { title: "", description: card.body_text ?? "" };
}

/** One card, as WhatsApp draws it. */
export function CarouselCardView({
  card,
  width = 220,
  active = false,
  compact = false,
  fill = false,
  onClick,
}: {
  card: PreviewCard;
  width?: number;
  /** Take the width of the parent (a grid cell) instead of a fixed width. */
  fill?: boolean;
  active?: boolean;
  /** Smaller text, one-line title and two-line description, for lists. */
  compact?: boolean;
  onClick?: () => void;
}) {
  const { title, description } = cardText(card);
  return (
    <div
      onClick={onClick}
      style={fill ? undefined : { width }}
      className={cn(
        fill && "w-full min-w-0",
        "flex shrink-0 snap-start flex-col overflow-hidden rounded-lg bg-white text-[#111b21] shadow-sm dark:bg-[#202c33] dark:text-[#e9edef]",
        onClick && "cursor-pointer",
        active && "ring-2 ring-primary",
      )}
    >
      <div className="relative aspect-[1.91/1] w-full bg-[#e9edef] dark:bg-[#2a3942]">
        {card.media_url ? (
          card.media_type === "video" ? (
            <>
              <video src={card.media_url} className="h-full w-full object-cover" muted playsInline preload="metadata" />
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white">
                  <Play className="h-4 w-4" />
                </span>
              </span>
            </>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={card.media_url} alt={title || "Card image"} loading="lazy" className="h-full w-full object-cover" />
          )
        ) : (
          <span className="flex h-full w-full items-center justify-center text-[#8696a0]">
            <ImageIcon className="h-7 w-7" />
          </span>
        )}
      </div>
      <div
        className={cn(
          "leading-snug",
          compact ? "min-h-[58px] px-2.5 py-2 text-xs" : "min-h-[44px] px-2.5 py-2 text-[13px]",
        )}
      >
        {title && <p className={cn("font-semibold", compact && "truncate")}>{title}</p>}
        {description && (
          <p
            className={cn(
              "break-words",
              compact ? "line-clamp-2 opacity-80" : "whitespace-pre-wrap",
            )}
            title={compact ? description : undefined}
          >
            <WhatsAppText text={description} />
          </p>
        )}
        {!title && !description && <p className="text-[#8696a0]">…</p>}
      </div>
      <div className="mt-auto">
        {card.buttons.map((b, i) => {
          const Icon = BUTTON_ICONS[b.type] ?? ExternalLink;
          return (
            <div
              key={i}
              className={cn(
                "flex items-center justify-center gap-1.5 border-t border-black/10 px-2 font-medium text-[#027eb5] dark:border-white/10 dark:text-[#53bdeb]",
                compact ? "py-1.5 text-xs" : "py-2 text-[13px]",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{b.text || "Button"}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The horizontally scrolling row of cards. */
export function CarouselStrip({
  cards,
  cardWidth = 220,
  activeIndex,
  onCardClick,
  compact = false,
  className,
}: {
  cards: PreviewCard[];
  cardWidth?: number;
  activeIndex?: number;
  onCardClick?: (index: number) => void;
  compact?: boolean;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  // Compact rows share the width between the cards so they all fit; they
  // scroll only when there is no room, and a fade on the edge shows it.
  useEffect(() => {
    const el = row.current;
    if (!el || !compact) return;
    const measure = () =>
      setMore({
        left: el.scrollLeft > 2,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
      });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [compact, cards.length]);

  if (compact) {
    return (
      <div className={cn("relative", className)}>
        <div
          ref={row}
          className="grid snap-x snap-mandatory grid-flow-col gap-2 overflow-x-auto pb-1 scrollbar-none"
          style={{ gridAutoColumns: `minmax(${Math.min(cardWidth, 132)}px, ${cardWidth}px)` }}
        >
          {cards.map((card, i) => (
            <CarouselCardView
              key={i}
              card={card}
              fill
              compact
              active={activeIndex === i}
              onClick={onCardClick ? () => onCardClick(i) : undefined}
            />
          ))}
        </div>
        {more.left && (
          <span className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-card to-transparent" />
        )}
        {more.right && (
          <span className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-card to-transparent" />
        )}
      </div>
    );
  }

  return (
    <div className={cn("flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 scrollbar-none", className)}>
      {cards.map((card, i) => (
        <CarouselCardView
          key={i}
          card={card}
          width={cardWidth}
          active={activeIndex === i}
          onClick={onCardClick ? () => onCardClick(i) : undefined}
        />
      ))}
    </div>
  );
}

/** A row of small card images, for tight spaces such as pickers. */
export function CarouselThumbs({ cards, className }: { cards: PreviewCard[]; className?: string }) {
  const shown = cards.slice(0, 4);
  const more = cards.length - shown.length;
  return (
    <div
      className={cn("grid gap-1", className)}
      style={{ gridTemplateColumns: `repeat(${Math.max(shown.length, 2)}, minmax(0, 1fr))` }}
    >
      {shown.map((card, i) => (
        <div key={i} className="relative aspect-[1.91/1] overflow-hidden rounded-md bg-muted">
          {card.media_url ? (
            card.media_type === "video" ? (
              <>
                <video src={card.media_url} className="h-full w-full object-cover" muted playsInline preload="metadata" />
                <span className="absolute inset-0 flex items-center justify-center">
                  <Play className="h-3.5 w-3.5 text-white drop-shadow" />
                </span>
              </>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={card.media_url} alt="" loading="lazy" className="h-full w-full object-cover" />
            )
          ) : (
            <span className="flex h-full w-full items-center justify-center text-muted-foreground">
              <ImageIcon className="h-4 w-4" />
            </span>
          )}
          {more > 0 && i === shown.length - 1 && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-xs font-semibold text-white">
              +{more}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * A phone-style WhatsApp chat showing the message bubble followed by the
 * cards, the way the customer will see it.
 */
export function WhatsAppCarouselPreview({
  body,
  cards,
  businessName,
  activeIndex,
  onCardClick,
}: {
  body: string;
  cards: PreviewCard[];
  businessName?: string;
  activeIndex?: number;
  onCardClick?: (index: number) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-[340px] overflow-hidden rounded-[28px] border-[6px] border-[#1f2c34] bg-[#1f2c34] shadow-xl">
      <div className="flex items-center gap-2 bg-[#008069] px-3 py-2.5 text-white dark:bg-[#1f2c34]">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-xs font-semibold">
          {(businessName || "B").slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{businessName || "Your business"}</p>
          <p className="text-[11px] text-white/75">Business account</p>
        </div>
      </div>
      <div
        className="min-h-[420px] space-y-2 px-2.5 py-3"
        style={{ background: "#efeae2" }}
      >
        <div className="max-w-[88%] rounded-lg rounded-tl-none bg-white px-2.5 py-1.5 text-[13.5px] leading-snug text-[#111b21] shadow-sm">
          <p className="whitespace-pre-wrap break-words">
            {body.trim() ? <WhatsAppText text={body} /> : <span className="text-[#8696a0]">Your message appears here</span>}
          </p>
          <p className="mt-0.5 text-right text-[10px] text-[#667781]">
            {new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          </p>
        </div>
        {cards.length > 0 && (
          <CarouselStrip cards={cards} cardWidth={230} activeIndex={activeIndex} onCardClick={onCardClick} />
        )}
      </div>
    </div>
  );
}
