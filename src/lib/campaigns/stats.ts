import type { Broadcast } from '@/types';

/**
 * Campaign numbers, straight from the broadcast's counters. Those are
 * kept by the database trigger from each recipient's status, which the
 * WhatsApp webhook moves to delivered / read / failed using Meta's
 * message id. Nothing here is estimated.
 *
 * Meta reports "read" only when the customer has read receipts on, so
 * the read rate is a floor, not an exact figure.
 */
export interface CampaignStats {
  recipients: number;
  /** Accepted by Meta (sent, and everything after it). */
  submitted: number;
  delivered: number;
  read: number;
  failed: number;
  pending: number;
  deliveryRate: number | null;
  readRate: number | null;
  failureRate: number | null;
}

function rate(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

export function campaignStats(
  b: Pick<Broadcast, 'total_recipients' | 'sent_count' | 'delivered_count' | 'read_count' | 'failed_count'>,
): CampaignStats {
  const recipients = b.total_recipients ?? 0;
  const submitted = b.sent_count ?? 0;
  const delivered = b.delivered_count ?? 0;
  const read = b.read_count ?? 0;
  const failed = b.failed_count ?? 0;
  return {
    recipients,
    submitted,
    delivered,
    read,
    failed,
    pending: Math.max(0, recipients - submitted - failed),
    deliveryRate: rate(delivered, submitted),
    readRate: rate(read, delivered),
    failureRate: rate(failed, recipients),
  };
}

/** Totals across campaigns, with rates worked out from the totals. */
export function sumCampaignStats(list: Parameters<typeof campaignStats>[0][]): CampaignStats {
  const total = list.reduce(
    (acc, b) => ({
      total_recipients: acc.total_recipients + (b.total_recipients ?? 0),
      sent_count: acc.sent_count + (b.sent_count ?? 0),
      delivered_count: acc.delivered_count + (b.delivered_count ?? 0),
      read_count: acc.read_count + (b.read_count ?? 0),
      failed_count: acc.failed_count + (b.failed_count ?? 0),
    }),
    { total_recipients: 0, sent_count: 0, delivered_count: 0, read_count: 0, failed_count: 0 },
  );
  return campaignStats(total);
}

export function formatRate(value: number | null): string {
  return value === null ? '—' : `${value}%`;
}
