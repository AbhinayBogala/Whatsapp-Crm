"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Loader2, Star } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createClient } from "@/lib/supabase/client";

interface StarredRow {
  message_id: string;
  message: {
    id: string;
    content_text: string | null;
    content_type: string;
    sender_type: string;
    created_at: string;
  } | null;
}

/** This teammate's starred messages in one chat (migration 066). */
export function StarredDialog({
  conversationId,
  open,
  onOpenChange,
  onJump,
  contactLabel,
}: {
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Scroll to the message in the thread. */
  onJump: (messageId: string) => void;
  contactLabel: string;
}) {
  const t = useTranslations("ChatExtras");
  const [rows, setRows] = useState<StarredRow[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRows(null);
    createClient()
      .from("starred_messages")
      .select("message_id, message:messages(id, content_text, content_type, sender_type, created_at)")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .then(({ data }) => {
        if (!cancelled) setRows((data ?? []) as unknown as StarredRow[]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, conversationId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
            {t("starredTitle")}
          </DialogTitle>
          <DialogDescription>{t("starredDesc")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-96 space-y-1.5 overflow-y-auto">
          {rows === null ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("starredEmpty")}</p>
          ) : (
            rows.map((r) =>
              r.message ? (
                <button
                  key={r.message_id}
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    onJump(r.message_id);
                  }}
                  className="w-full rounded-lg border border-border p-2.5 text-left hover:bg-muted"
                >
                  <div className="mb-0.5 flex justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-medium">
                      {r.message.sender_type === "customer" ? contactLabel : t("you")}
                    </span>
                    <span>{format(new Date(r.message.created_at), "d MMM yyyy, p")}</span>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-foreground">
                    {r.message.content_text || t("mediaMessage")}
                  </p>
                </button>
              ) : null,
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
