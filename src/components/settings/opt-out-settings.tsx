"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BellOff, Loader2, MessageSquareReply } from "lucide-react";
import { useTranslations } from "next-intl";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  DEFAULT_OPT_IN_REPLY,
  DEFAULT_OPT_OUT_REPLY,
} from "@/lib/messaging/opt-out";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SettingsPanelHead } from "./settings-panel-head";

const REPLY_MAX_LENGTH = 1024;

interface Saved {
  enabled: boolean;
  optOutReply: string;
  optInReply: string;
}

/**
 * Opt-out (STOP) settings (migration 063).
 *
 * When a customer replies STOP, the contact is marked opted out, gets
 * one confirmation, and is skipped by every broadcast. START opts them
 * back in. Stored on the `accounts` row (admins only, via RLS).
 */
export function OptOutSettings() {
  const supabase = useMemo(() => createClient(), []);
  const { accountId, canEditSettings } = useAuth();
  const t = useTranslations("Settings.optOut");

  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [optOutReply, setOptOutReply] = useState("");
  const [optInReply, setOptInReply] = useState("");
  const [optedOutCount, setOptedOutCount] = useState<number | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const [{ data, error }, countRes] = await Promise.all([
        supabase
          .from("accounts")
          .select("opt_out_enabled, opt_out_reply, opt_in_reply")
          .eq("id", accountId)
          .maybeSingle(),
        supabase
          .from("contacts")
          .select("id", { count: "exact", head: true })
          .eq("account_id", accountId)
          .not("opted_out_at", "is", null),
      ]);
      if (cancelled) return;
      if (error || !data) {
        setUnavailable(true);
        setLoading(false);
        return;
      }
      const next: Saved = {
        enabled: data.opt_out_enabled !== false,
        optOutReply: (data.opt_out_reply as string | null) ?? "",
        optInReply: (data.opt_in_reply as string | null) ?? "",
      };
      setSaved(next);
      setEnabled(next.enabled);
      setOptOutReply(next.optOutReply);
      setOptInReply(next.optInReply);
      setOptedOutCount(countRes.error ? null : (countRes.count ?? 0));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase]);

  const readOnly = !canEditSettings;
  const dirty =
    !!saved &&
    (saved.enabled !== enabled ||
      saved.optOutReply !== optOutReply ||
      saved.optInReply !== optInReply);

  async function handleSave() {
    if (!accountId || !dirty) return;
    setSaving(true);
    const outTrim = optOutReply.trim();
    const inTrim = optInReply.trim();
    const { error } = await supabase
      .from("accounts")
      .update({
        opt_out_enabled: enabled,
        opt_out_reply: outTrim || null,
        opt_in_reply: inTrim || null,
      })
      .eq("id", accountId);
    setSaving(false);
    if (error) {
      toast.error(t("saveFailed"));
      return;
    }
    setOptOutReply(outTrim);
    setOptInReply(inTrim);
    setSaved({ enabled, optOutReply: outTrim, optInReply: inTrim });
    toast.success(t("saveSuccess"));
  }

  return (
    <section className="max-w-2xl animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-5 animate-spin text-primary" />
        </div>
      ) : unavailable ? (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            {t("unavailable")}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-foreground">
                <BellOff className="size-4 text-primary" />
                {t("keywordsTitle")}
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                {t("keywordsDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
                <div>
                  <p className="text-sm font-medium text-foreground">{t("enable")}</p>
                  <p className="text-xs text-muted-foreground">{t("enableDesc")}</p>
                </div>
                <Switch
                  checked={enabled}
                  onCheckedChange={setEnabled}
                  disabled={readOnly}
                  aria-label={t("enable")}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-md border border-border p-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("stopWords")}
                  </p>
                  <p className="mt-1 font-mono text-sm text-foreground">
                    STOP · STOP ALL · UNSUBSCRIBE · OPT OUT
                  </p>
                </div>
                <div className="rounded-md border border-border p-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("startWords")}
                  </p>
                  <p className="mt-1 font-mono text-sm text-foreground">
                    START · SUBSCRIBE · UNSTOP · OPT IN
                  </p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{t("exactMatchNote")}</p>

              {optedOutCount !== null && (
                <p className="text-sm text-foreground">
                  {t("optedOutCount", { count: optedOutCount })}
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-foreground">
                <MessageSquareReply className="size-4 text-primary" />
                {t("repliesTitle")}
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                {t("repliesDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2">
                <Label htmlFor="opt-out-reply" className="text-muted-foreground">
                  {t("optOutReplyLabel")}
                </Label>
                <Textarea
                  id="opt-out-reply"
                  value={optOutReply}
                  onChange={(e) => setOptOutReply(e.target.value.slice(0, REPLY_MAX_LENGTH))}
                  placeholder={DEFAULT_OPT_OUT_REPLY}
                  rows={3}
                  disabled={readOnly}
                  className="border-border bg-muted text-foreground"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="opt-in-reply" className="text-muted-foreground">
                  {t("optInReplyLabel")}
                </Label>
                <Textarea
                  id="opt-in-reply"
                  value={optInReply}
                  onChange={(e) => setOptInReply(e.target.value.slice(0, REPLY_MAX_LENGTH))}
                  placeholder={DEFAULT_OPT_IN_REPLY}
                  rows={2}
                  disabled={readOnly}
                  className="border-border bg-muted text-foreground"
                />
              </div>
              <p className="text-xs text-muted-foreground">{t("emptyUsesDefault")}</p>
            </CardContent>
          </Card>

          {readOnly ? (
            <p className="text-xs text-muted-foreground">{t("adminOnlyHint")}</p>
          ) : (
            <Button
              onClick={handleSave}
              disabled={saving || !dirty}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {saving ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("saving")}
                </>
              ) : (
                t("save")
              )}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
