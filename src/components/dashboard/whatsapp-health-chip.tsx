'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'

import { useAuth } from '@/hooks/use-auth'
import { createClient } from '@/lib/supabase/client'
import type { PhoneHealth } from '@/lib/whatsapp/phone-health'
import { cn } from '@/lib/utils'

import { Skeleton } from './skeleton'

const DOT_CLASS = {
  GREEN: 'bg-status-good',
  YELLOW: 'bg-status-warning',
  RED: 'bg-status-critical',
  UNKNOWN: 'bg-muted-foreground/60',
} as const

/**
 * The chip is filled from two sources:
 *
 *   1. `status` — connected / revoked / not connected, read straight
 *      from the database. Two small queries, so it answers at once and
 *      is never stale.
 *   2. `health` — number, quality and daily limit from Meta, through
 *      /api/whatsapp/health. A Meta round-trip, so it lands later and
 *      only adds detail to a chip that is already on screen.
 *
 * Waiting on Meta for the whole chip is what made it pop in late.
 */
type Status = 'connected' | 'revoked' | 'disconnected'

/** Last answer per account, so coming back to the dashboard paints the
 *  chip immediately while the fresh read runs behind it. */
const lastKnown = new Map<string, { status: Status; health: PhoneHealth | null }>()

async function readStatus(accountId: string): Promise<Status | null> {
  const supabase = createClient()
  const [access, config] = await Promise.all([
    supabase
      .from('account_access')
      .select('whatsapp_access')
      .eq('account_id', accountId)
      .maybeSingle(),
    supabase
      .from('whatsapp_config')
      .select('status')
      .eq('account_id', accountId)
      .maybeSingle(),
  ])
  // A missing account_access table (older install) just means "not revoked".
  if (access.data?.whatsapp_access === 'revoked') return 'revoked'
  if (config.error) return null
  return config.data?.status === 'connected' ? 'connected' : 'disconnected'
}

export function WhatsAppHealthChip() {
  const t = useTranslations('Dashboard.overview.health')
  const format = useFormatter()
  const { accountId, canEditSettings } = useAuth()

  const cached = accountId ? lastKnown.get(accountId) : undefined
  const [status, setStatus] = useState<Status | null>(cached?.status ?? null)
  const [health, setHealth] = useState<PhoneHealth | null>(cached?.health ?? null)

  // Status: on mount, and again whenever the tab is looked at, so a
  // revoke or grant made meanwhile shows without a reload.
  useEffect(() => {
    if (!accountId) return
    let cancelled = false

    const refresh = () => {
      readStatus(accountId)
        .then((next) => {
          if (cancelled || !next) return
          setStatus(next)
          lastKnown.set(accountId, {
            status: next,
            health: lastKnown.get(accountId)?.health ?? null,
          })
        })
        .catch(() => {})
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }

    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [accountId])

  // Detail from Meta — only worth asking for a connected number.
  useEffect(() => {
    if (!accountId || status !== 'connected') return
    let cancelled = false
    fetch('/api/whatsapp/health')
      .then((res) => (res.ok ? (res.json() as Promise<PhoneHealth>) : null))
      .then((body) => {
        if (cancelled || !body) return
        setHealth(body)
        lastKnown.set(accountId, { status: 'connected', health: body })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [accountId, status])

  // Same footprint as the chip, so nothing shifts when it fills in.
  if (!status) return <Skeleton className="h-8 w-44 rounded-lg" />

  const revoked = status === 'revoked'
  const detail = status === 'connected' && health?.state === 'connected' ? health : null

  const limit =
    detail?.limit?.kind === 'unlimited'
      ? t('unlimited')
      : detail?.limit
        ? t('perDay', { count: format.number(detail.limit.perDay, { notation: 'compact' }) })
        : null

  const label = revoked
    ? t('revoked')
    : status === 'disconnected'
      ? t('disconnected')
      : detail
        ? [t('connected'), detail.displayPhoneNumber, t(`quality.${detail.quality}`), limit]
            .filter(Boolean)
            .join(' · ')
        : t('connected')

  const dot =
    revoked || status === 'disconnected'
      ? DOT_CLASS.RED
      : detail
        ? DOT_CLASS[detail.quality]
        : DOT_CLASS.GREEN

  const chipClass = cn(
    'inline-flex h-8 max-w-full items-center gap-2 rounded-lg border px-2.5 text-xs transition-colors',
    revoked
      ? 'border-red-500/30 bg-red-500/10 font-medium text-red-500'
      : 'border-border bg-card text-muted-foreground',
  )
  const content = (
    <>
      <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden />
      <span className="truncate">{label}</span>
    </>
  )

  // Only owners and admins can open the WhatsApp settings; everyone else
  // sees the status without a way in.
  if (!canEditSettings) {
    return (
      <span title={revoked ? t('revokedTitle') : t('title')} className={chipClass}>
        {content}
      </span>
    )
  }

  return (
    <Link
      href="/settings?tab=whatsapp"
      title={revoked ? t('revokedTitle') : t('title')}
      className={cn(
        chipClass,
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        !revoked && 'hover:text-foreground',
      )}
    >
      {content}
    </Link>
  )
}
