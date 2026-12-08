'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { SettingsPanelHead } from './settings-panel-head';

/** Meta's business support page, where appeals can be sent to Meta. */
export const META_SUPPORT_URL = 'https://www.facebook.com/business-support-home/contact-support';
/** WhatsApp Manager, where a restricted business number asks for a review. */
export const WHATSAPP_MANAGER_URL = 'https://business.facebook.com/wa/manage/home/';

/**
 * Appeal messages are written to Meta, whose support works in English,
 * so they stay English whatever the app language. The details the user
 * types are filled in where they go.
 */
export function instagramAppeal(username: string, contact: string): string {
  const who = [
    username.trim() ? `Instagram username: @${username.trim().replace(/^@/, '')}` : '',
    contact.trim() ? `Email / phone on the account: ${contact.trim()}` : '',
  ].filter(Boolean)
  return [
    'Hello Meta Team,',
    '',
    'I believe my Instagram account was disabled by mistake and without a clear reason.',
    ...(who.length ? ['', ...who] : []),
    '',
    'I have always used Instagram responsibly and followed the Community Guidelines. I do not believe my activity justified such a severe action, especially permanently disabling my account.',
    '',
    'I understand that Meta uses automated systems to detect policy violations. These systems can sometimes make mistakes, and genuine accounts may be flagged incorrectly.',
    '',
    'I respectfully ask your team to carry out a manual review of my account, reconsider the decision, and tell me the specific policy violation if one was found.',
    '',
    'My account holds my time, effort, memories and connections, and it supports my work. Losing access without a clear explanation is very difficult.',
    '',
    'All I am asking for is a fair review and the chance to have an incorrect decision corrected. I am happy to verify my identity if needed.',
    '',
    'Thank you for your time and consideration.',
  ].join('\n')
}

export function whatsappAppeal(business: string, phone: string): string {
  const who = [
    business.trim() ? `Business name: ${business.trim()}` : '',
    phone.trim() ? `WhatsApp Business number: ${phone.trim()}` : '',
  ].filter(Boolean)
  return [
    'Hello Meta Team,',
    '',
    'Our WhatsApp Business number was restricted / banned, and we believe this was a mistake.',
    ...(who.length ? ['', ...who] : []),
    '',
    'We only message customers who contacted us or agreed to hear from us, we answer their questions and orders, and we follow the WhatsApp Business Messaging Policy and Commerce Policy.',
    '',
    'We understand that automated systems protect users from spam, but they can sometimes flag a genuine business incorrectly. This number is how our customers reach us, so the restriction is stopping us from serving them.',
    '',
    'We respectfully ask for a manual review of our number and account, and, if a specific policy was broken, an explanation so we can correct it right away.',
    '',
    'Thank you for your time and help.',
  ].join('\n')
}

function CopyButton({ text, label, copiedLabel }: { text: string; label: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="gap-1.5"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          toast.success(copiedLabel);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error(label);
        }
      }}
    >
      {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
      {label}
    </Button>
  );
}

function AppealCard({
  kind,
  build,
  links,
}: {
  kind: 'instagram' | 'whatsapp';
  build: (a: string, b: string) => string;
  links: { href: string; label: string }[];
}) {
  const t = useTranslations('Settings.accountHelp');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  // Null while untouched: the message follows the fields. Once edited by
  // hand it is the user's own text and stays as they wrote it.
  const [edited, setEdited] = useState<string | null>(null);
  const message = edited ?? build(a, b);
  const steps = t.raw(`${kind}.steps`) as string[];

  return (
    <Card>
      <CardContent className="space-y-4 pt-5">
        <div>
          <h3 className="text-base font-semibold text-foreground">{t(`${kind}.title`)}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t(`${kind}.desc`)}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-muted-foreground">{t(`${kind}.fieldA`)}</Label>
            <Input
              value={a}
              onChange={(e) => setA(e.target.value)}
              placeholder={t(`${kind}.fieldAPlaceholder`)}
              className="bg-muted border-border"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-muted-foreground">{t(`${kind}.fieldB`)}</Label>
            <Input
              value={b}
              onChange={(e) => setB(e.target.value)}
              placeholder={t(`${kind}.fieldBPlaceholder`)}
              className="bg-muted border-border"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-muted-foreground">{t('message')}</Label>
            {edited !== null && (
              <button
                type="button"
                onClick={() => setEdited(null)}
                className="text-xs text-primary hover:underline"
              >
                {t('reset')}
              </button>
            )}
          </div>
          <Textarea
            value={message}
            onChange={(e) => setEdited(e.target.value)}
            rows={12}
            className="bg-muted border-border text-sm leading-relaxed"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <CopyButton text={message} label={t('copy')} copiedLabel={t('copied')} />
          {links.map((l) => (
            <a
              key={l.href}
              href={l.href}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ size: 'sm' }), 'gap-1.5')}
            >
              <ExternalLink className="size-3.5" />
              {l.label}
            </a>
          ))}
        </div>

        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('howTo')}
          </p>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-foreground">
            {steps.map((s, i) => (
              <li key={i} className="leading-relaxed">
                {s}
              </li>
            ))}
          </ol>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Settings → Account help: ready-to-send appeals for a disabled
 * Instagram account or a restricted WhatsApp Business number, with a
 * copy button and links to where Meta takes them.
 */
export function AccountHelp() {
  const t = useTranslations('Settings.accountHelp');
  return (
    <div>
      <SettingsPanelHead title={t('title')} description={t('desc')} />
      <div className="space-y-5">
        <AppealCard
          kind="instagram"
          build={instagramAppeal}
          links={[{ href: META_SUPPORT_URL, label: t('openMetaSupport') }]}
        />
        <AppealCard
          kind="whatsapp"
          build={whatsappAppeal}
          links={[
            { href: WHATSAPP_MANAGER_URL, label: t('openWhatsAppManager') },
            { href: META_SUPPORT_URL, label: t('openMetaSupport') },
          ]}
        />
        <p className="text-xs text-muted-foreground">{t('disclaimer')}</p>
      </div>
    </div>
  );
}
