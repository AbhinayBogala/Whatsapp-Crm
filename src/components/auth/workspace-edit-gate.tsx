'use client';

import Link from 'next/link';
import { Eye, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { buttonVariants } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';

/**
 * Wraps a create/edit page (new automation, edit flow, new broadcast…).
 * Only owners and admins get the editor; agents (who only chat) and
 * viewers see a short view-only note with a way back. The API refuses
 * their writes too (migration 078 and the route guards).
 */
export function WorkspaceEditGate({
  backHref,
  children,
}: {
  backHref: string;
  children: ReactNode;
}) {
  const t = useTranslations('Common.viewOnly');
  const { profileLoading } = useAuth();
  const canManage = useCan('manage-workspace');

  if (profileLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (canManage) return <>{children}</>;

  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-12 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Eye className="h-5 w-5" />
      </span>
      <p className="text-sm font-medium text-foreground">{t('title')}</p>
      <p className="text-sm text-muted-foreground">{t('body')}</p>
      <Link href={backHref} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
        {t('back')}
      </Link>
    </div>
  );
}
