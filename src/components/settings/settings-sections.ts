import {
  BellOff,
  Clock,
  Coins,
  CreditCard,
  FileText,
  Inbox,
  KeyRound,
  LifeBuoy,
  LayoutGrid,
  Palette,
  PlugZap,
  Receipt,
  Shield,
  Store,
  Tags,
  User,
  UsersRound,
  Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * Settings information architecture for the redesigned page.
 *
 * The flat tab strip became a grouped left rail with a new Overview
 * landing. The URL query param stays `?tab=` (deep-linkable, and it
 * keeps the existing links in sidebar.tsx / header.tsx working) — we
 * just map the old values onto the new sections.
 */
export const SETTINGS_SECTIONS = [
  'overview',
  'profile',
  'security',
  'appearance',
  'whatsapp',
  'whatsapp-profile',
  'billing',
  'templates',
  'quick-replies',
  'inbox',
  'business-hours',
  'opt-out',
  'fields',
  'deals',
  'payments',
  'members',
  'api',
  'account-help',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const DEFAULT_SECTION: SettingsSection = 'overview';

/** Rail grouping. `adminOnly` items are hidden for non-admins. */
export interface SectionMeta {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
  group: 'top' | 'account' | 'workspace';
}

export const SECTION_META: Record<SettingsSection, SectionMeta> = {
  overview: { id: 'overview', label: 'Overview', icon: LayoutGrid, group: 'top' },
  profile: { id: 'profile', label: 'Your profile', icon: User, group: 'account' },
  security: { id: 'security', label: 'Login & security', icon: Shield, group: 'account' },
  appearance: { id: 'appearance', label: 'Appearance', icon: Palette, group: 'account' },
  whatsapp: { id: 'whatsapp', label: 'WhatsApp', icon: PlugZap, group: 'workspace' },
  'whatsapp-profile': { id: 'whatsapp-profile', label: 'WhatsApp profile', icon: Store, group: 'workspace' },
  billing: { id: 'billing', label: 'Billing & usage', icon: Receipt, group: 'workspace' },
  templates: { id: 'templates', label: 'Templates', icon: FileText, group: 'workspace' },
  'quick-replies': { id: 'quick-replies', label: 'Quick replies', icon: Zap, group: 'workspace' },
  inbox: { id: 'inbox', label: 'Inbox', icon: Inbox, group: 'workspace' },
  'business-hours': { id: 'business-hours', label: 'Business hours', icon: Clock, group: 'workspace' },
  'opt-out': { id: 'opt-out', label: 'Opt-out (STOP)', icon: BellOff, group: 'workspace' },
  fields: { id: 'fields', label: 'Fields & tags', icon: Tags, group: 'workspace' },
  deals: { id: 'deals', label: 'Deals & currency', icon: Coins, group: 'workspace' },
  payments: { id: 'payments', label: 'Payments', icon: CreditCard, group: 'workspace' },
  members: { id: 'members', label: 'Team members', icon: UsersRound, group: 'workspace' },
  api: { id: 'api', label: 'API keys', icon: KeyRound, group: 'workspace' },
  'account-help': { id: 'account-help', label: 'Account help', icon: LifeBuoy, group: 'workspace' },
};

export const RAIL_GROUPS: { label: string | null; group: SectionMeta['group'] }[] = [
  { label: null, group: 'top' },
  { label: 'Account', group: 'account' },
  { label: 'Workspace', group: 'workspace' },
];

/**
 * Sections only owners and admins may open. Agents and viewers don't see
 * them in the rail or the overview, and a link to one lands on Overview.
 * The WhatsApp connection holds the business's Meta access, so it is
 * admin-only end to end (/api/whatsapp/config refuses others too).
 */
export const ADMIN_ONLY_SECTIONS: ReadonlySet<SettingsSection> = new Set<SettingsSection>([
  'whatsapp',
  // What customers see on WhatsApp, and the number's settings.
  'whatsapp-profile',
  // The business's WhatsApp bill and Meta account details.
  'billing',
]);

export function canOpenSection(section: SettingsSection, isAdmin: boolean): boolean {
  return isAdmin || !ADMIN_ONLY_SECTIONS.has(section);
}

function isSection(value: string | null): value is SettingsSection {
  return !!value && (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/**
 * Resolve a raw `?tab=` value to a section. Legacy tabs from the old
 * flat layout collapse onto their new home (Tags + Custom fields → the
 * merged "Fields & tags" section). Anything unknown falls back to the
 * Overview landing.
 */
export function resolveSection(raw: string | null): SettingsSection {
  if (raw === 'tags' || raw === 'custom-fields') return 'fields';
  if (isSection(raw)) return raw;
  return DEFAULT_SECTION;
}
