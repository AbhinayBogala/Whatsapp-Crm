"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Smartphone } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import type { WeeklyHours } from "@/lib/messaging/business-hours";
import { formatProfileHours } from "@/lib/messaging/profile-hours";

type State =
  | { kind: "loading" }
  | { kind: "not_connected" }
  | { kind: "error"; message: string }
  | { kind: "ready"; onProfile: boolean };

/**
 * "Show on WhatsApp profile": keeps a "🕘 Business hours" section at the
 * end of the WhatsApp profile description (Meta's API has no hours
 * field). Updated again after every save on this page while it is on.
 */
export function ProfileHoursCard({
  hours,
  dirty,
  readOnly,
  savedVersion,
}: {
  /** The hours on screen, for the preview. */
  hours: WeeklyHours;
  /** Unsaved changes on the page: the switch waits for Save. */
  dirty: boolean;
  readOnly: boolean;
  /** Goes up after each successful save, to push the new hours. */
  savedVersion: number;
}) {
  const t = useTranslations("Settings.businessHours.profile");
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const lastPushed = useRef(savedVersion);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/whatsapp/profile/hours")
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && data.connected === false) setState({ kind: "not_connected" });
        else if (!res.ok) setState({ kind: "error", message: data.error || t("loadFailed") });
        else setState({ kind: "ready", onProfile: data.onProfile === true });
      })
      .catch(() => !cancelled && setState({ kind: "error", message: t("loadFailed") }));
    return () => {
      cancelled = true;
    };
  }, [t]);

  async function push(show: boolean, quiet = false): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/whatsapp/profile/hours", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ show }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(
          data.errorKey === "hoursTooLong"
            ? t("tooLong", { over: data.values?.over ?? 0 })
            : data.error || t("failed"),
          { duration: 10_000 },
        );
        return;
      }
      setState({ kind: "ready", onProfile: show });
      if (!quiet || show) toast.success(show ? t("shown") : t("removed"));
    } catch {
      toast.error(t("failed"));
    } finally {
      setBusy(false);
    }
  }

  // After a save on this page, send the new hours to the profile.
  useEffect(() => {
    if (savedVersion === lastPushed.current) return;
    lastPushed.current = savedVersion;
    if (state.kind === "ready" && state.onProfile) void push(true, true);
    // push/state are read at save time on purpose; only a new save triggers this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedVersion]);

  const onProfile = state.kind === "ready" && state.onProfile;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Smartphone className="size-4 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t("desc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium text-foreground">{t("switch")}</p>
            <p className="text-xs text-muted-foreground">
              {state.kind === "not_connected"
                ? t("notConnected")
                : state.kind === "error"
                  ? state.message
                  : dirty
                    ? t("saveFirst")
                    : onProfile
                      ? t("onHint")
                      : t("offHint")}
            </p>
          </div>
          {state.kind === "loading" || busy ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : (
            <Switch
              checked={onProfile}
              onCheckedChange={(v) => void push(!!v)}
              disabled={readOnly || dirty || state.kind !== "ready"}
              aria-label={t("switch")}
            />
          )}
        </div>
        <div className="rounded-xl bg-[#0b141a] p-3">
          <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-white/50">{t("preview")}</p>
          <p className="whitespace-pre-line text-[13px] leading-relaxed text-white">{formatProfileHours(hours)}</p>
        </div>
        <p className="text-xs text-muted-foreground">{t("note")}</p>
      </CardContent>
    </Card>
  );
}
