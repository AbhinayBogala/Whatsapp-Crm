"use client";

import { useState } from "react";
import { List, Reply } from "lucide-react";
import { cn } from "@/lib/utils";
import type { InteractiveMessagePayload } from "@/lib/whatsapp/interactive";

/**
 * WhatsApp-style read-only render of an interactive message. Used both
 * in the builder's live preview and by the inbox message bubble so a
 * sent buttons/list message shows the same way it does on the phone.
 *
 * Read-only by default — the customer taps the buttons/rows on their own
 * device. A host that simulates the conversation (the automation live
 * preview) passes `onReply` to make them tappable: buttons fire directly,
 * and a list opens its rows in place. Kept namespace-free so it can
 * be dropped into the composer, the automation builder, and the
 * quick-replies manager without namespace coupling: the three fallback
 * labels shown for empty fields default to plain English, and a host
 * that has a translator can pass its own via `labels`.
 */
export interface InteractivePreviewLabels {
  /** Shown in place of an empty body. */
  body?: string;
  /** Shown in place of an untitled reply button. */
  button?: string;
  /** Shown in place of an empty list button label. */
  menu?: string;
}

export function InteractivePreview({
  payload,
  className,
  labels,
  onReply,
}: {
  payload: InteractiveMessagePayload;
  className?: string;
  labels?: InteractivePreviewLabels;
  /** Makes the options tappable; receives the tapped button / row. */
  onReply?: (reply: { id: string; title: string }) => void;
}) {
  const [listOpen, setListOpen] = useState(false);
  const bodyLabel = labels?.body ?? "Message body…";
  const buttonLabel = labels?.button ?? "Button";
  const menuLabel = labels?.menu ?? "Menu";
  return (
    <div
      className={cn(
        "w-full max-w-[260px] overflow-hidden rounded-lg bg-card text-foreground shadow-sm ring-1 ring-border",
        className,
      )}
    >
      <div className="px-3 py-2">
        {payload.header ? (
          <p className="mb-1 break-words text-sm font-semibold">
            {payload.header}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap break-words text-sm">
          {payload.body || (
            <span className="text-muted-foreground">{bodyLabel}</span>
          )}
        </p>
        {payload.footer ? (
          <p className="mt-1 break-words text-[11px] text-muted-foreground">
            {payload.footer}
          </p>
        ) : null}
      </div>

      {payload.kind === "buttons" ? (
        <div className="flex flex-col border-t border-border">
          {payload.buttons.map((b, i) => (
            <button
              key={b.id || i}
              type="button"
              disabled={!onReply}
              onClick={() => onReply?.({ id: b.id, title: b.title })}
              className={cn(
                "flex items-center justify-center gap-1.5 border-t border-border py-2 text-sm font-medium text-primary first:border-t-0",
                onReply && "transition-colors hover:bg-primary/10",
              )}
            >
              <Reply className="h-3.5 w-3.5" />
              <span className="truncate">{b.title || buttonLabel}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <button
            type="button"
            disabled={!onReply}
            aria-expanded={onReply ? listOpen : undefined}
            onClick={() => setListOpen((open) => !open)}
            className={cn(
              "flex w-full items-center justify-center gap-1.5 border-t border-border py-2 text-sm font-medium text-primary",
              onReply && "transition-colors hover:bg-primary/10",
            )}
          >
            <List className="h-3.5 w-3.5" />
            <span className="truncate">{payload.button_label || menuLabel}</span>
          </button>
          {onReply && listOpen && (
            <div className="border-t border-border">
              {payload.sections.map((section, si) => (
                <div key={si}>
                  {section.title ? (
                    <p className="px-3 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {section.title}
                    </p>
                  ) : null}
                  {section.rows.map((row, ri) => (
                    <button
                      key={row.id || ri}
                      type="button"
                      onClick={() => {
                        setListOpen(false);
                        onReply({ id: row.id, title: row.title });
                      }}
                      className="block w-full px-3 py-1.5 text-left transition-colors hover:bg-primary/10"
                    >
                      <span className="block truncate text-sm">{row.title}</span>
                      {row.description ? (
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {row.description}
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
