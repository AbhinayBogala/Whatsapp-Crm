'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  BadgeCheck,
  Camera,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  UserRound,
} from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { cn } from '@/lib/utils';
import {
  AUTOMATION_LIMITS,
  BUSINESS_CATEGORIES,
  PHOTO_MAX_BYTES,
  PHOTO_TYPES,
  PROFILE_LIMITS,
  WHATSAPP_MANAGER_URL,
  type BusinessProfile,
  type Command,
  type ConversationalAutomation,
  type DisplayNameInfo,
  type OfficialAccountInfo,
} from '@/lib/whatsapp/business-profile';

type Part<T> = { data: T; error?: undefined } | { data?: undefined; error: string };

interface ProfileResponse {
  connected: boolean;
  profile?: Part<BusinessProfile>;
  displayName?: Part<DisplayNameInfo>;
  official?: Part<OfficialAccountInfo>;
  automation?: Part<ConversationalAutomation>;
  readReceipts?: { enabled: boolean; available: boolean };
}

/** Turn an API answer into a message: a translated key, or Meta's text. */
function useApiError() {
  const t = useTranslations('Settings.waProfile.errors');
  return (json: { errorKey?: string; values?: Record<string, number>; error?: string } | null) => {
    if (json?.errorKey) {
      return t.has(json.errorKey) ? t(json.errorKey, json.values ?? {}) : t('badRequest');
    }
    return json?.error ?? t('generic');
  };
}

async function send(url: string, init: RequestInit) {
  const res = await fetch(url, init);
  const json = (await res.json().catch(() => null)) as {
    errorKey?: string;
    values?: Record<string, number>;
    error?: string;
  } | null;
  return { ok: res.ok, json };
}

export function WhatsAppProfile() {
  const t = useTranslations('Settings.waProfile');
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped on every load, so the forms start again from Meta's values.
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/whatsapp/profile', { cache: 'no-store' });
      const json = (await res.json().catch(() => null)) as ProfileResponse | null;
      if (!res.ok || !json) throw new Error(t('loadFailed'));
      setData(json);
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            {t('refresh')}
          </Button>
        }
      />
      {loading && !data ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <Notice tone="error">{error}</Notice>
      ) : data && !data.connected ? (
        <Notice tone="info">{t('notConnected')}</Notice>
      ) : data ? (
        <div className="space-y-5">
          <ProfileCard key={`p${version}`} part={data.profile} name={data.displayName?.data ?? null} onSaved={load} />
          <DisplayNameCard part={data.displayName} onSaved={load} />
          <OfficialCard part={data.official} onSaved={load} />
          <ReadReceiptsCard key={`r${version}`} value={data.readReceipts} onSaved={load} />
          <AutomationCard key={`a${version}`} part={data.automation} onSaved={load} />
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------
// Shared bits
// ------------------------------------------------------------

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Notice({ tone, children }: { tone: 'error' | 'info' | 'warn' | 'ok'; children: ReactNode }) {
  return (
    <div
      className={cn(
        'rounded-lg border px-3 py-2.5 text-sm',
        tone === 'error' && 'border-red-500/30 bg-red-500/5 text-red-500',
        tone === 'warn' && 'border-amber-500/30 bg-amber-500/5 text-amber-600 dark:text-amber-300',
        tone === 'ok' && 'border-emerald-500/30 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400',
        tone === 'info' && 'border-border bg-muted/40 text-muted-foreground',
      )}
    >
      {children}
    </div>
  );
}

function Counter({ value, max }: { value: string; max: number }) {
  return (
    <span
      className={cn(
        'text-[11px] tabular-nums',
        value.length > max ? 'text-red-500' : 'text-muted-foreground',
      )}
    >
      {value.length}/{max}
    </span>
  );
}

function Field({
  label,
  hint,
  counter,
  children,
}: {
  label: string;
  hint?: ReactNode;
  counter?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label className="text-xs text-muted-foreground">{label}</Label>
        {counter}
      </div>
      {children}
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function StatusChip({ status }: { status: string | null }) {
  const t = useTranslations('Settings.waProfile.status');
  const s = (status ?? 'NONE').toUpperCase();
  const tone =
    s === 'APPROVED' || s === 'AVAILABLE_WITHOUT_REVIEW'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : s === 'PENDING_REVIEW' || s === 'PENDING' || s === 'UNDER_REVIEW'
        ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300'
        : s === 'DECLINED' || s === 'REJECTED' || s === 'EXPIRED' || s === 'CANCELLED'
          ? 'border-red-500/30 bg-red-500/10 text-red-500'
          : 'border-border bg-muted text-muted-foreground';
  return (
    <span className={cn('inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium', tone)}>
      {t.has(s) ? t(s) : s}
    </span>
  );
}

const selectClass =
  'h-9 w-full rounded-md border border-border bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

// ------------------------------------------------------------
// Profile: photo, bio, category, description, address, email, links
// ------------------------------------------------------------

function ProfileCard({
  part,
  name,
  onSaved,
}: {
  part?: Part<BusinessProfile>;
  name: DisplayNameInfo | null;
  onSaved: () => void;
}) {
  const t = useTranslations('Settings.waProfile');
  const tc = useTranslations('Settings.waProfile.categories');
  const apiError = useApiError();
  const p = part?.data;
  const [about, setAbout] = useState(p?.about ?? '');
  const [vertical, setVertical] = useState(p?.vertical ?? '');
  const [description, setDescription] = useState(p?.description ?? '');
  const [address, setAddress] = useState(p?.address ?? '');
  const [email, setEmail] = useState(p?.email ?? '');
  const [site1, setSite1] = useState(p?.websites[0] ?? '');
  const [site2, setSite2] = useState(p?.websites[1] ?? '');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (part?.error) {
    return (
      <Section title={t('profileTitle')}>
        <Notice tone="error">{part.error}</Notice>
      </Section>
    );
  }
  if (!p) return null;

  const dirty =
    about !== p.about ||
    vertical !== p.vertical ||
    description !== p.description ||
    address !== p.address ||
    email !== p.email ||
    site1 !== (p.websites[0] ?? '') ||
    site2 !== (p.websites[1] ?? '');

  const save = async () => {
    setSaving(true);
    const { ok, json } = await send('/api/whatsapp/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Only what changed, so an empty field nobody touched (Meta won't
      // accept an empty About) never blocks saving the rest.
      body: JSON.stringify({
        profile: {
          ...(about !== p.about ? { about } : {}),
          ...(vertical !== p.vertical ? { vertical } : {}),
          ...(description !== p.description ? { description } : {}),
          ...(address !== p.address ? { address } : {}),
          ...(email !== p.email ? { email } : {}),
          ...(site1 !== (p.websites[0] ?? '') || site2 !== (p.websites[1] ?? '')
            ? { websites: [site1, site2] }
            : {}),
        },
      }),
    });
    setSaving(false);
    if (!ok) {
      toast.error(apiError(json));
      return;
    }
    toast.success(t('profileSaved'));
    onSaved();
  };

  const upload = async (file: File) => {
    if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) {
      toast.error(t('errors.photoType'));
      return;
    }
    if (file.size > PHOTO_MAX_BYTES) {
      toast.error(t('errors.photoTooBig', { max: 5 }));
      return;
    }
    setUploading(true);
    const form = new FormData();
    form.append('file', file);
    const { ok, json } = await send('/api/whatsapp/profile/photo', { method: 'POST', body: form });
    setUploading(false);
    if (!ok) {
      toast.error(apiError(json));
      return;
    }
    toast.success(t('photoSaved'));
    onSaved();
  };

  return (
    <Section title={t('profileTitle')} description={t('profileDesc')}>
      <div className="flex flex-col gap-5 md:flex-row">
        {/* Photo + name, the way customers see the top of the chat. */}
        <div className="flex shrink-0 flex-row items-center gap-4 md:w-44 md:flex-col md:text-center">
          <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-full border border-border bg-muted">
            {p.profilePictureUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- Meta CDN URL, changes per upload
              <img src={p.profilePictureUrl} alt={t('photoAlt')} className="h-full w-full object-cover" />
            ) : (
              <UserRound className="absolute inset-0 m-auto h-10 w-10 text-muted-foreground" />
            )}
            {uploading && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                <Loader2 className="h-6 w-6 animate-spin text-white" />
              </div>
            )}
          </div>
          <div className="min-w-0 space-y-1.5 md:w-full">
            <p className="truncate text-sm font-semibold text-foreground">
              {name?.verifiedName ?? '—'}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept={PHOTO_TYPES.join(',')}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void upload(f);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
            >
              <Camera className="h-3.5 w-3.5" />
              {t('changePhoto')}
            </Button>
            <p className="text-[11px] text-muted-foreground">{t('photoHint')}</p>
          </div>
        </div>

        <div className="min-w-0 flex-1 space-y-4">
          <Field
            label={t('about')}
            hint={t('aboutHint')}
            counter={<Counter value={about} max={PROFILE_LIMITS.about} />}
          >
            <Textarea value={about} onChange={(e) => setAbout(e.target.value)} rows={2} />
          </Field>
          <Field label={t('category')}>
            <select value={vertical} onChange={(e) => setVertical(e.target.value)} className={selectClass}>
              <option value="">{t('categoryNone')}</option>
              {BUSINESS_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {tc(c)}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={t('descriptionLabel')}
            counter={<Counter value={description} max={PROFILE_LIMITS.description} />}
          >
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
          </Field>
          <Field label={t('address')} counter={<Counter value={address} max={PROFILE_LIMITS.address} />}>
            <Textarea value={address} onChange={(e) => setAddress(e.target.value)} rows={2} />
          </Field>
          <Field label={t('email')}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label={t('websites')} hint={t('websitesHint')}>
            <div className="space-y-2">
              <Input
                value={site1}
                onChange={(e) => setSite1(e.target.value)}
                placeholder="https://yourbusiness.com"
              />
              <Input
                value={site2}
                onChange={(e) => setSite2(e.target.value)}
                placeholder="https://instagram.com/yourbusiness"
              />
            </div>
          </Field>
          <div className="flex justify-end">
            <Button onClick={() => void save()} disabled={!dirty || saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('save')}
            </Button>
          </div>
        </div>
      </div>
    </Section>
  );
}

// ------------------------------------------------------------
// Display name
// ------------------------------------------------------------

function DisplayNameCard({ part, onSaved }: { part?: Part<DisplayNameInfo>; onSaved: () => void }) {
  const t = useTranslations('Settings.waProfile');
  const apiError = useApiError();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'request' | 'apply' | null>(null);
  const d = part?.data;

  const request = async () => {
    setBusy('request');
    const { ok, json } = await send('/api/whatsapp/profile/display-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    setBusy(null);
    if (!ok) {
      toast.error(apiError(json));
      return;
    }
    setName('');
    toast.success(t('nameRequested'));
    onSaved();
  };

  const apply = async () => {
    setBusy('apply');
    const { ok, json } = await send('/api/whatsapp/profile/display-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'apply', pin }),
    });
    setBusy(null);
    setPin('');
    if (!ok) {
      toast.error(apiError(json));
      return;
    }
    toast.success(t('nameApplied'));
    onSaved();
  };

  return (
    <Section title={t('nameTitle')} description={t('nameDesc')}>
      {part?.error ? (
        <Notice tone="error">{part.error}</Notice>
      ) : d ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('currentName')}</span>
            <span className="font-semibold text-foreground">{d.verifiedName ?? '—'}</span>
            <StatusChip status={d.nameStatus} />
          </div>
          {d.newDisplayName && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('requestedName')}</span>
              <span className="font-semibold text-foreground">{d.newDisplayName}</span>
              <StatusChip status={d.newNameStatus} />
            </div>
          )}
          {d.newDisplayName && (d.newNameStatus ?? '').toUpperCase() === 'APPROVED' && (
            <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
              <p className="text-sm text-foreground">{t('applyHint')}</p>
              <div className="flex flex-wrap gap-2">
                <Input
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={t('pinPlaceholder')}
                  className="w-40"
                  aria-label={t('pinPlaceholder')}
                />
                <Button onClick={() => void apply()} disabled={pin.length !== 6 || busy !== null}>
                  {busy === 'apply' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('applyName')}
                </Button>
              </div>
            </div>
          )}
          <Field label={t('newName')} hint={t('newNameHint')}>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
              <Button
                variant="outline"
                onClick={() => void request()}
                disabled={name.trim().length < 3 || busy !== null}
                className="shrink-0"
              >
                {busy === 'request' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('requestName')}
              </Button>
            </div>
          </Field>
        </div>
      ) : null}
    </Section>
  );
}

// ------------------------------------------------------------
// Official Business Account (green tick)
// ------------------------------------------------------------

const OBA_OPEN = new Set(['PENDING', 'UNDER_REVIEW', 'APPROVED']);

function OfficialCard({ part, onSaved }: { part?: Part<OfficialAccountInfo>; onSaved: () => void }) {
  const t = useTranslations('Settings.waProfile');
  const apiError = useApiError();
  const [open, setOpen] = useState(false);
  const [website, setWebsite] = useState('');
  const [country, setCountry] = useState('');
  const [language, setLanguage] = useState('');
  const [brand, setBrand] = useState('');
  const [links, setLinks] = useState('');
  const [info, setInfo] = useState('');
  const [saving, setSaving] = useState(false);
  const o = part?.data;
  const status = (o?.status ?? '').toUpperCase();
  const canApply = !OBA_OPEN.has(status);

  const submit = async () => {
    setSaving(true);
    const { ok, json } = await send('/api/whatsapp/profile/official', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        business_website_url: website,
        primary_country_of_operation: country,
        primary_language: language,
        parent_business_or_brand: brand,
        supporting_links: links.split('\n'),
        additional_supporting_information: info,
      }),
    });
    setSaving(false);
    if (!ok) {
      toast.error(apiError(json));
      return;
    }
    toast.success(t('obaSubmitted'));
    setOpen(false);
    onSaved();
  };

  return (
    <Section title={t('obaTitle')} description={t('obaDesc')}>
      {part?.error ? (
        <Notice tone="error">{part.error}</Notice>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <BadgeCheck
              className={cn('h-4 w-4', status === 'APPROVED' ? 'text-emerald-500' : 'text-muted-foreground')}
            />
            <span className="text-muted-foreground">{t('obaStatus')}</span>
            <StatusChip status={o?.status ?? 'NOT_STARTED'} />
          </div>
          {o?.message && <p className="text-xs text-muted-foreground">{o.message}</p>}
          {canApply && (
            <>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                <li>{t('obaRule1')}</li>
                <li>{t('obaRule2')}</li>
                <li>{t('obaRule3')}</li>
                <li>{t('obaRule4')}</li>
              </ul>
              {o && !o.canApplyHere ? (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">{t('obaUseManager')}</p>
                  <a
                    href={WHATSAPP_MANAGER_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonVariants({ variant: 'outline' })}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t('obaOpenManager')}
                  </a>
                </div>
              ) : !open ? (
                <Button variant="outline" onClick={() => setOpen(true)}>
                  {t('obaApply')}
                </Button>
              ) : (
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t('obaWebsite')}>
                      <Input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" />
                    </Field>
                    <Field label={t('obaCountry')}>
                      <Input value={country} onChange={(e) => setCountry(e.target.value)} placeholder="India" />
                    </Field>
                    <Field label={t('obaLanguage')}>
                      <Input value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="English" />
                    </Field>
                    <Field label={t('obaBrand')}>
                      <Input value={brand} onChange={(e) => setBrand(e.target.value)} />
                    </Field>
                  </div>
                  <Field label={t('obaLinks')} hint={t('obaLinksHint')}>
                    <Textarea value={links} onChange={(e) => setLinks(e.target.value)} rows={4} />
                  </Field>
                  <Field label={t('obaInfo')}>
                    <Textarea value={info} onChange={(e) => setInfo(e.target.value)} rows={3} />
                  </Field>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
                      {t('cancel')}
                    </Button>
                    <Button onClick={() => void submit()} disabled={saving || !website || !country}>
                      {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {t('obaSubmit')}
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Section>
  );
}

// ------------------------------------------------------------
// Read receipts
// ------------------------------------------------------------

function ReadReceiptsCard({
  value,
  onSaved,
}: {
  value?: { enabled: boolean; available: boolean };
  onSaved: () => void;
}) {
  const t = useTranslations('Settings.waProfile');
  const apiError = useApiError();
  const [enabled, setEnabled] = useState(value?.enabled ?? true);
  const [saving, setSaving] = useState(false);

  const toggle = async (next: boolean) => {
    setEnabled(next);
    setSaving(true);
    const { ok, json } = await send('/api/whatsapp/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readReceipts: next }),
    });
    setSaving(false);
    if (!ok) {
      setEnabled(!next);
      toast.error(apiError(json));
      return;
    }
    toast.success(next ? t('receiptsOn') : t('receiptsOff'));
    onSaved();
  };

  return (
    <Section title={t('receiptsTitle')}>
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm text-muted-foreground">{t('receiptsDesc')}</p>
        <Switch
          checked={enabled}
          onCheckedChange={(v) => void toggle(v)}
          disabled={saving || value?.available === false}
          aria-label={t('receiptsTitle')}
        />
      </div>
      {value?.available === false && (
        <div className="mt-3">
          <Notice tone="warn">{t('errors.readReceiptsUnavailable')}</Notice>
        </div>
      )}
    </Section>
  );
}

// ------------------------------------------------------------
// Ice breakers and commands
// ------------------------------------------------------------

function AutomationCard({
  part,
  onSaved,
}: {
  part?: Part<ConversationalAutomation>;
  onSaved: () => void;
}) {
  const t = useTranslations('Settings.waProfile');
  const apiError = useApiError();
  const a = part?.data;
  const [prompts, setPrompts] = useState<string[]>(a?.prompts ?? []);
  const [commands, setCommands] = useState<Command[]>(a?.commands ?? []);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const { ok, json } = await send('/api/whatsapp/profile/automation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompts, commands }),
    });
    setSaving(false);
    if (!ok) {
      toast.error(apiError(json));
      return;
    }
    toast.success(t('automationSaved'));
    onSaved();
  };

  if (part?.error) {
    return (
      <Section title={t('automationTitle')}>
        <Notice tone="error">{part.error}</Notice>
      </Section>
    );
  }

  return (
    <Section title={t('automationTitle')} description={t('automationDesc')}>
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            {t('iceBreakers', { max: AUTOMATION_LIMITS.prompts })}
          </p>
          {prompts.map((p, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                value={p}
                maxLength={AUTOMATION_LIMITS.promptLength}
                onChange={(e) => setPrompts((ps) => ps.map((x, j) => (j === i ? e.target.value : x)))}
                placeholder={t('iceBreakerPlaceholder')}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('remove')}
                onClick={() => setPrompts((ps) => ps.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4 text-red-400" />
              </Button>
            </div>
          ))}
          {prompts.length < AUTOMATION_LIMITS.prompts && (
            <Button variant="outline" size="sm" onClick={() => setPrompts((ps) => [...ps, ''])}>
              <Plus className="h-3.5 w-3.5" />
              {t('addIceBreaker')}
            </Button>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t('commands')}</p>
          {commands.map((c, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-lg border border-border p-2 sm:flex-row sm:items-center sm:border-0 sm:p-0">
              <div className="flex items-center gap-1 sm:w-48">
                <span className="text-sm text-muted-foreground">/</span>
                <Input
                  value={c.command_name}
                  maxLength={AUTOMATION_LIMITS.commandName}
                  onChange={(e) =>
                    setCommands((cs) =>
                      cs.map((x, j) => (j === i ? { ...x, command_name: e.target.value } : x)),
                    )
                  }
                  placeholder="menu"
                />
              </div>
              <div className="flex flex-1 items-center gap-2">
                <Input
                  value={c.command_description}
                  maxLength={AUTOMATION_LIMITS.commandDescription}
                  onChange={(e) =>
                    setCommands((cs) =>
                      cs.map((x, j) => (j === i ? { ...x, command_description: e.target.value } : x)),
                    )
                  }
                  placeholder={t('commandHintPlaceholder')}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('remove')}
                  onClick={() => setCommands((cs) => cs.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            </div>
          ))}
          {commands.length < AUTOMATION_LIMITS.commands && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCommands((cs) => [...cs, { command_name: '', command_description: '' }])}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('addCommand')}
            </Button>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground">{t('noEmojiHint')}</p>
        <div className="flex justify-end">
          <Button onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('save')}
          </Button>
        </div>
      </div>
    </Section>
  );
}
