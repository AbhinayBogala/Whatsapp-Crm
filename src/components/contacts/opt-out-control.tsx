"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { BellOff, BellRing, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { canManageWorkspace } from "@/lib/auth/roles";
import { cn } from "@/lib/utils";

interface OptOutState {
  optedOutAt: string | null;
  source: "keyword" | "manual" | "api" | null;
}

/**
 * Shows whether a contact has opted out of broadcasts (replied STOP,
 * migration 063) and lets an agent change it by hand.
 *
 * Loads its own state rather than trusting the contact object it is
 * given, which can be a snapshot taken before the customer replied
 * STOP. Renders nothing before migration 063 is applied.
 */
export function OptOutControl({
  contactId,
  className,
  compact = false,
}: {
  contactId: string;
  className?: string;
  /** Smaller layout for the inbox sidebar. */
  compact?: boolean;
}) {
  const t = useTranslations("OptOut");
  const { accountRole } = useAuth();
  // Contact settings are for owners and admins (agents only chat).
  const canSendMessages = !!accountRole && canManageWorkspace(accountRole);
  const [state, setState] = useState<OptOutState | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await createClient()
      .from("contacts")
      .select("opted_out_at, opt_out_source")
      .eq("id", contactId)
      .maybeSingle();
    if (error || !data) {
      setState(null);
      return;
    }
    setState({
      optedOutAt: (data.opted_out_at as string | null) ?? null,
      source: (data.opt_out_source as OptOutState["source"]) ?? null,
    });
  }, [contactId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function toggle() {
    if (!state) return;
    const optingOut = !state.optedOutAt;
    setSaving(true);
    const patch = optingOut
      ? { opted_out_at: new Date().toISOString(), opt_out_source: "manual" as const }
      : { opted_out_at: null, opt_out_source: null };
    const { error } = await createClient()
      .from("contacts")
      .update(patch)
      .eq("id", contactId);
    setSaving(false);
    if (error) {
      toast.error(t("toastFailed"));
      return;
    }
    setState({ optedOutAt: patch.opted_out_at, source: patch.opt_out_source });
    toast.success(optingOut ? t("toastOptedOut") : t("toastOptedIn"));
  }

  if (!state) return null;

  const optedOut = !!state.optedOutAt;
  const sourceLabel =
    state.source === "keyword"
      ? t("sourceKeyword")
      : state.source === "api"
        ? t("sourceApi")
        : t("sourceManual");
  const date = state.optedOutAt
    ? new Date(state.optedOutAt).toLocaleDateString(undefined, { dateStyle: "medium" })
    : "";

  return (
    <div
      className={cn(
        "rounded-lg border px-3 py-2.5",
        optedOut
          ? "border-red-500/25 bg-red-500/5"
          : "border-border bg-transparent",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        {optedOut ? (
          <BellOff className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
        ) : (
          <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        )}
        <div className="min-w-0 flex-1 text-left">
          <p className={cn("text-sm font-medium", optedOut ? "text-red-600 dark:text-red-400" : "text-foreground")}>
            {optedOut ? t("optedOut") : t("subscribed")}
          </p>
          <p className="text-xs text-muted-foreground">
            {optedOut ? t("optedOutDetail", { source: sourceLabel, date }) : t("subscribedDetail")}
          </p>
        </div>
      </div>
      {canSendMessages && (
        <button
          type="button"
          onClick={toggle}
          disabled={saving}
          className={cn(
            "mt-2 inline-flex items-center gap-1.5 text-xs font-medium transition-colors disabled:opacity-60",
            optedOut ? "text-primary hover:text-primary/80" : "text-muted-foreground hover:text-red-500",
            compact ? "" : "ml-6.5",
          )}
        >
          {saving && <Loader2 className="h-3 w-3 animate-spin" />}
          {optedOut ? t("resubscribe") : t("markOptedOut")}
        </button>
      )}
    </div>
  );
}
