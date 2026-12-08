"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Clock, Loader2, MoonStar } from "lucide-react";
import { useTranslations } from "next-intl";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  AWAY_MESSAGE_MAX_LENGTH,
  DEFAULT_AWAY_MESSAGE,
  DEFAULT_WEEKLY_HOURS,
  WEEKDAYS,
  isValidTime,
  isValidTimeZone,
  isWithinBusinessHours,
  parseWeeklyHours,
  type WeeklyHours,
  type Weekday,
} from "@/lib/messaging/business-hours";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { ProfileHoursCard } from "./profile-hours-card";
import { SettingsPanelHead } from "./settings-panel-head";

interface Saved {
  enabled: boolean;
  timezone: string;
  hours: WeeklyHours;
  awayMessage: string;
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function allTimeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] })
      .supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  if (current && !zones.includes(current)) zones = [current, ...zones];
  return zones;
}

/**
 * Business hours + away message (migration 063).
 *
 * Outside the hours set here, a customer who writes in gets the away
 * message once (at most every 12 hours per conversation). Skipped while
 * the AI agent is set to auto-reply, since it already answers 24/7.
 * Stored on the `accounts` row; the accounts_update RLS policy keeps
 * writes to admins, so other members see it read-only.
 */
export function BusinessHoursSettings() {
  const supabase = useMemo(() => createClient(), []);
  const { accountId, canEditSettings } = useAuth();
  const t = useTranslations("Settings.businessHours");

  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [timezone, setTimezone] = useState("UTC");
  const [hours, setHours] = useState<WeeklyHours>(DEFAULT_WEEKLY_HOURS);
  const [awayMessage, setAwayMessage] = useState("");
  // Goes up after each save, so the WhatsApp profile card can follow.
  const [savedVersion, setSavedVersion] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("accounts")
        .select("business_hours_enabled, business_hours_timezone, business_hours, away_message")
        .eq("id", accountId)
        .maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        setUnavailable(true);
        setLoading(false);
        return;
      }
      // A never-configured account still has the 'UTC' column default;
      // suggest the browser's zone instead, which is almost always right.
      const storedTz = data.business_hours_timezone as string | null;
      const tz =
        !data.business_hours_enabled && (!storedTz || storedTz === "UTC")
          ? browserTimeZone()
          : storedTz || "UTC";
      const next: Saved = {
        enabled: data.business_hours_enabled === true,
        timezone: tz,
        hours: parseWeeklyHours(data.business_hours),
        awayMessage: (data.away_message as string | null) ?? "",
      };
      setSaved(next);
      setEnabled(next.enabled);
      setTimezone(next.timezone);
      setHours(next.hours);
      setAwayMessage(next.awayMessage);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase]);

  const zones = useMemo(() => allTimeZones(timezone), [timezone]);
  const readOnly = !canEditSettings;

  const dirty =
    !!saved &&
    (saved.enabled !== enabled ||
      saved.timezone !== timezone ||
      saved.awayMessage !== awayMessage ||
      JSON.stringify(saved.hours) !== JSON.stringify(hours));

  const timesValid = WEEKDAYS.every(
    (d) => isValidTime(hours[d].open) && isValidTime(hours[d].close),
  );
  const anyDayOn = WEEKDAYS.some((d) => hours[d].enabled);
  const openNow =
    isValidTimeZone(timezone) && timesValid
      ? isWithinBusinessHours(hours, timezone)
      : null;

  function updateDay(day: Weekday, patch: Partial<WeeklyHours[Weekday]>) {
    setHours((prev) => ({ ...prev, [day]: { ...prev[day], ...patch } }));
  }

  async function handleSave() {
    if (!accountId || !dirty) return;
    if (!timesValid) {
      toast.error(t("invalidTimes"));
      return;
    }
    if (!isValidTimeZone(timezone)) {
      toast.error(t("invalidTimezone"));
      return;
    }
    setSaving(true);
    const trimmed = awayMessage.trim();
    const { error } = await supabase
      .from("accounts")
      .update({
        business_hours_enabled: enabled,
        business_hours_timezone: timezone,
        business_hours: hours,
        away_message: trimmed || null,
      })
      .eq("id", accountId);
    setSaving(false);
    if (error) {
      toast.error(t("saveFailed"));
      return;
    }
    setAwayMessage(trimmed);
    setSaved({ enabled, timezone, hours, awayMessage: trimmed });
    setSavedVersion((v) => v + 1);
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
                <MoonStar className="size-4 text-primary" />
                {t("awayTitle")}
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                {t("awayDesc")}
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

              <div className="grid gap-2">
                <Label htmlFor="away-message" className="text-muted-foreground">
                  {t("messageLabel")}
                </Label>
                <Textarea
                  id="away-message"
                  value={awayMessage}
                  onChange={(e) => setAwayMessage(e.target.value.slice(0, AWAY_MESSAGE_MAX_LENGTH))}
                  placeholder={DEFAULT_AWAY_MESSAGE}
                  rows={3}
                  disabled={readOnly}
                  className="border-border bg-muted text-foreground"
                />
                <p className="text-xs text-muted-foreground">
                  {t("messageHint", { count: awayMessage.length, max: AWAY_MESSAGE_MAX_LENGTH })}
                </p>
              </div>
              <p className="text-xs text-muted-foreground">{t("aiNote")}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-foreground">
                <Clock className="size-4 text-primary" />
                {t("hoursTitle")}
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                {openNow === null
                  ? t("hoursDesc")
                  : openNow
                    ? t("openNow")
                    : t("closedNow")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2 sm:max-w-xs">
                <Label htmlFor="business-tz" className="text-muted-foreground">
                  {t("timezone")}
                </Label>
                <select
                  id="business-tz"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  disabled={readOnly}
                  className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </div>

              <div className="divide-y divide-border rounded-md border border-border">
                {WEEKDAYS.map((day) => {
                  const d = hours[day];
                  return (
                    <div
                      key={day}
                      className="flex flex-wrap items-center gap-3 px-3 py-2.5"
                    >
                      <Switch
                        checked={d.enabled}
                        onCheckedChange={(v) => updateDay(day, { enabled: v })}
                        disabled={readOnly}
                        aria-label={t(`days.${day}`)}
                      />
                      <span className="w-24 text-sm font-medium text-foreground">
                        {t(`days.${day}`)}
                      </span>
                      {d.enabled ? (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
                          <Input
                            type="time"
                            value={d.open}
                            onChange={(e) => updateDay(day, { open: e.target.value })}
                            disabled={readOnly}
                            aria-label={t("opensAt", { day: t(`days.${day}`) })}
                            className="h-8 w-28 border-border bg-muted text-foreground"
                          />
                          <span>{t("to")}</span>
                          <Input
                            type="time"
                            value={d.close}
                            onChange={(e) => updateDay(day, { close: e.target.value })}
                            disabled={readOnly}
                            aria-label={t("closesAt", { day: t(`days.${day}`) })}
                            className="h-8 w-28 border-border bg-muted text-foreground"
                          />
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">{t("closed")}</span>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">{t("overnightHint")}</p>
              {enabled && !anyDayOn && (
                <p className="text-xs text-amber-600 dark:text-amber-400">{t("allClosedWarning")}</p>
              )}
            </CardContent>
          </Card>

          <ProfileHoursCard hours={hours} dirty={dirty} readOnly={readOnly} savedVersion={savedVersion} />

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
