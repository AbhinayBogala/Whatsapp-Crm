'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Bug, ImagePlus, Loader2, Video, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { usePlatformAdmin } from '@/hooks/use-platform-admin';
import { notifyBugReportsChanged, useOpenBugReports } from '@/hooks/use-open-bug-reports';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  BUG_ATTACHMENT_MAX_BYTES,
  BUG_BODY_MAX,
  BUG_IMAGE_TYPES,
  BUG_MAX_ATTACHMENTS,
  BUG_REPORT_BUCKET,
  BUG_TITLE_MAX,
  BUG_VIDEO_TYPES,
  attachmentKind,
  bugAttachmentPath,
} from '@/lib/bug-reports';

interface Picked {
  file: File;
  kind: 'image' | 'video';
  preview: string;
}

/**
 * Header button: report a problem straight to the platform admin, with
 * a title, a description and up to three screenshots or recordings.
 */
export function ReportBugButton() {
  const t = useTranslations('BugReport');
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<Picked[]>([]);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Platform admins see how many reports are still open, live.
  const isPlatformAdmin = usePlatformAdmin();
  const openReports = useOpenBugReports(isPlatformAdmin);

  const reset = () => {
    files.forEach((f) => URL.revokeObjectURL(f.preview));
    setTitle('');
    setBody('');
    setFiles([]);
  };

  const pick = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const file of Array.from(list)) {
      if (next.length >= BUG_MAX_ATTACHMENTS) {
        toast.error(t('tooMany', { max: BUG_MAX_ATTACHMENTS }));
        break;
      }
      const kind = attachmentKind(file.type);
      if (!kind) {
        toast.error(t('badType', { name: file.name }));
        continue;
      }
      if (file.size > BUG_ATTACHMENT_MAX_BYTES) {
        toast.error(t('tooBig', { name: file.name, max: 50 }));
        continue;
      }
      next.push({ file, kind, preview: URL.createObjectURL(file) });
    }
    setFiles(next);
    if (inputRef.current) inputRef.current.value = '';
  };

  const remove = (i: number) => {
    URL.revokeObjectURL(files[i].preview);
    setFiles(files.filter((_, j) => j !== i));
  };

  const send = async () => {
    if (!user) return;
    if (!title.trim()) {
      toast.error(t('titleRequired'));
      return;
    }
    setSending(true);
    try {
      const supabase = createClient();
      const attachments = [];
      for (const f of files) {
        const path = bugAttachmentPath(user.id, f.file.name);
        const { error } = await supabase.storage
          .from(BUG_REPORT_BUCKET)
          .upload(path, f.file, { contentType: f.file.type, upsert: false });
        if (error) throw new Error(t('uploadFailed', { name: f.file.name }));
        attachments.push({ path, type: f.kind, name: f.file.name, size: f.file.size });
      }
      const res = await fetch('/api/bug-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          body,
          attachments,
          page_url: window.location.href,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t('sendFailed'));
      toast.success(t('sent'));
      notifyBugReportsChanged();
      reset();
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('sendFailed'));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={
          openReports > 0 ? `${t('button')} · ${t('openCount', { count: openReports })}` : t('button')
        }
        title={openReports > 0 ? t('openCount', { count: openReports }) : t('button')}
        className="relative flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Bug className="size-[18px]" />
        {openReports > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-background">
            {openReports > 99 ? '99+' : openReports}
          </span>
        )}
      </button>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (sending) return;
          setOpen(o);
        }}
      >
        <DialogContent className="bg-popover border-border sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-popover-foreground">
              <Bug className="size-4 text-primary" />
              {t('title')}
            </DialogTitle>
            <DialogDescription>{t('desc')}</DialogDescription>
          </DialogHeader>

          {isPlatformAdmin && (
            <Link
              href="/admin#bug-reports"
              onClick={() => setOpen(false)}
              className="flex items-center justify-between rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-foreground hover:bg-primary/10"
            >
              <span>{t('viewReports', { count: openReports })}</span>
              <span aria-hidden>→</span>
            </Link>
          )}

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-muted-foreground">{t('titleLabel')}</Label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={BUG_TITLE_MAX}
                placeholder={t('titlePlaceholder')}
                className="bg-muted border-border"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-muted-foreground">{t('bodyLabel')}</Label>
              <Textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={BUG_BODY_MAX}
                rows={5}
                placeholder={t('bodyPlaceholder')}
                className="resize-none bg-muted border-border"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">
                {t('attachLabel', { max: BUG_MAX_ATTACHMENTS })}
              </Label>
              {files.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {files.map((f, i) => (
                    <div key={f.preview} className="relative overflow-hidden rounded-md border border-border bg-muted">
                      {f.kind === 'image' ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={f.preview} alt={f.file.name} className="h-20 w-full object-cover" />
                      ) : (
                        <video src={f.preview} className="h-20 w-full object-cover" muted />
                      )}
                      <span className="absolute bottom-1 left-1 rounded bg-black/60 p-0.5 text-white">
                        {f.kind === 'image' ? <ImagePlus className="size-3" /> : <Video className="size-3" />}
                      </span>
                      <button
                        type="button"
                        onClick={() => remove(i)}
                        disabled={sending}
                        aria-label={t('remove')}
                        className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {files.length < BUG_MAX_ATTACHMENTS && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => inputRef.current?.click()}
                  disabled={sending}
                  className="gap-1.5"
                >
                  <ImagePlus className="size-3.5" />
                  {t('attach')}
                </Button>
              )}
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={[...BUG_IMAGE_TYPES, ...BUG_VIDEO_TYPES].join(',')}
                className="hidden"
                onChange={(e) => pick(e.target.files)}
              />
              <p className="text-[11px] text-muted-foreground">{t('attachHint')}</p>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={sending}>
              {t('cancel')}
            </Button>
            <Button onClick={send} disabled={sending || !title.trim()} className="gap-1.5">
              {sending && <Loader2 className="size-3.5 animate-spin" />}
              {sending ? t('sending') : t('send')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
