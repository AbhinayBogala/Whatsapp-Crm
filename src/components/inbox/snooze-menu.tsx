"use client";

import { useState } from "react";
import { format } from "date-fns";
import { AlarmClock, AlarmClockOff, CalendarClock } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  SNOOZE_PRESETS,
  isSnoozed,
  snoozePresetUntil,
  validateSnoozeUntil,
} from "@/lib/conversations/snooze";

/** "Snooze" button in the chat header: hide the chat until a time. */
export function SnoozeMenu({
  snoozedUntil,
  disabled,
  onSnooze,
  className,
}: {
  snoozedUntil: string | null | undefined;
  disabled?: boolean;
  /** Null un-snoozes. Resolves when saved. */
  onSnooze: (until: Date | null) => Promise<void>;
  /** Extra classes for the trigger button (placement, visibility). */
  className?: string;
}) {
  const t = useTranslations("Snooze");
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const snoozed = isSnoozed({ snoozed_until: snoozedUntil ?? null });

  function openCustom() {
    const base = snoozePresetUntil("tomorrow");
    setCustom(format(base, "yyyy-MM-dd'T'HH:mm"));
    setCustomOpen(true);
  }

  async function saveCustom() {
    const until = new Date(custom);
    const problem = validateSnoozeUntil(until);
    if (problem) {
      toast.error(problem);
      return;
    }
    await onSnooze(until);
    setCustomOpen(false);
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled}
          title={snoozed ? t("snoozedUntil", { time: format(new Date(snoozedUntil!), "PPp") }) : t("snooze")}
          aria-label={t("snooze")}
          className={cn(
            "inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs hover:bg-muted disabled:opacity-50",
            snoozed ? "text-amber-500" : "text-muted-foreground",
            className,
          )}
        >
          <AlarmClock className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">{snoozed ? t("snoozed") : t("snooze")}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60 border-border bg-popover">
          {SNOOZE_PRESETS.map((preset) => {
            const until = snoozePresetUntil(preset);
            return (
              <DropdownMenuItem
                key={preset}
                onClick={() => void onSnooze(until)}
                className="flex justify-between gap-3 text-sm"
              >
                <span>{t(`preset.${preset}`)}</span>
                <span className="text-xs text-muted-foreground">{format(until, "EEE p")}</span>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuItem onClick={openCustom} className="text-sm">
            <CalendarClock className="mr-2 h-4 w-4" />
            {t("custom")}
          </DropdownMenuItem>
          {snoozed && (
            <>
              <DropdownMenuSeparator className="bg-border" />
              <DropdownMenuItem onClick={() => void onSnooze(null)} className="text-sm text-amber-600">
                <AlarmClockOff className="mr-2 h-4 w-4" />
                {t("unsnooze")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("customTitle")}</DialogTitle>
            <DialogDescription>{t("customDesc")}</DialogDescription>
          </DialogHeader>
          <Input
            type="datetime-local"
            value={custom}
            min={format(new Date(), "yyyy-MM-dd'T'HH:mm")}
            onChange={(e) => setCustom(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCustomOpen(false)}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void saveCustom()} disabled={!custom}>
              <AlarmClock className="h-4 w-4" />
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
