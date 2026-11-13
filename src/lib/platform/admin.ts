// ============================================================
// Platform (SaaS operator) layer — server only.
//
// The level above accounts: who may open the master dashboard, and
// the cross-account read model it renders. Imports the SSR client
// (next/headers), so pulling this into a client component fails the
// build — that is the boundary check.
//
// Authorisation model
// -------------------
// `platform_admins` (migration 060) is the single source of truth.
// Every entry point calls `getPlatformAdmin()` / `requirePlatformAdmin()`
// FIRST and only then reaches for the service-role client, which
// bypasses RLS and can therefore see every account.
// ============================================================

import { createClient } from "@/lib/supabase/server";
import { ForbiddenError, UnauthorizedError } from "@/lib/auth/account";
import { isAccountRole, type AccountRole } from "@/lib/auth/roles";

import { supabaseAdmin } from "./admin-client";
import {
  buildInviteTree,
  type InviteNode,
  type TreeMember,
} from "./invite-tree";

export type WhatsappAccess = "pending" | "granted" | "revoked";

export const WHATSAPP_ACCESS_VALUES: readonly WhatsappAccess[] = [
  "pending",
  "granted",
  "revoked",
] as const;

export function isWhatsappAccess(value: unknown): value is WhatsappAccess {
  return (
    typeof value === "string" &&
    (WHATSAPP_ACCESS_VALUES as readonly string[]).includes(value)
  );
}

export interface PlatformAdminContext {
  userId: string;
  email: string | null;
}

/**
 * Resolve the caller as a platform admin, or `null` if they are
 * signed out / not an admin / the platform tables are not installed.
 * Fails closed: any lookup error is treated as "not an admin".
 */
export async function getPlatformAdmin(): Promise<PlatformAdminContext | null> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return null;

  const { data, error: adminErr } = await supabaseAdmin()
    .from("platform_admins")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (adminErr) {
    console.error("[getPlatformAdmin] lookup failed:", adminErr.message);
    return null;
  }
  if (!data) return null;

  return { userId: user.id, email: user.email ?? null };
}

/** Like `getPlatformAdmin`, but throws the typed 401 / 403 errors for API routes. */
export async function requirePlatformAdmin(): Promise<PlatformAdminContext> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) throw new UnauthorizedError();

  const admin = await getPlatformAdmin();
  if (!admin) throw new ForbiddenError("Platform admin access required");
  return admin;
}

// ------------------------------------------------------------
// Read model
// ------------------------------------------------------------

export interface PendingInvite {
  id: string;
  role: AccountRole;
  label: string | null;
  invitedByName: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface PlatformAccount {
  id: string;
  name: string;
  createdAt: string;
  owner: { userId: string; name: string; email: string } | null;
  memberCount: number;
  whatsappAccess: WhatsappAccess;
  /** null = no number linked; otherwise the stored connection status. */
  whatsappStatus: "connected" | "disconnected" | null;
  /** Most recent sign-in across the account's members. */
  lastSignInAt: string | null;
  /** Invite chain, rooted at the owner. */
  tree: InviteNode[];
  pendingInvites: PendingInvite[];
}

export interface PlatformOverview {
  accounts: PlatformAccount[];
  totals: {
    accounts: number;
    users: number;
    pendingAccess: number;
    whatsappConnected: number;
  };
}

interface AccountRow {
  id: string;
  name: string;
  owner_user_id: string;
  created_at: string;
}
interface ProfileRow {
  user_id: string;
  full_name: string | null;
  email: string | null;
  account_id: string | null;
  account_role: string | null;
}
interface AccessRow {
  account_id: string;
  whatsapp_access: string;
}
interface ConfigRow {
  account_id: string;
  status: string | null;
}
interface LineageDbRow {
  user_id: string;
  account_id: string;
  invited_by_user_id: string | null;
  joined_at: string | null;
}
interface InvitationRow {
  id: string;
  account_id: string;
  role: string;
  label: string | null;
  created_by_user_id: string | null;
  created_at: string;
  expires_at: string;
}

/** Supabase caps a single select at 1000 rows; page until exhausted. */
async function selectAll<T>(table: string, columns: string): Promise<T[]> {
  const PAGE = 1000;
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin()
      .from(table)
      .select(columns)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    const page = (data ?? []) as unknown as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** user_id → last_sign_in_at, from the auth admin API. */
async function loadLastSignIns(): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const PER_PAGE = 1000;
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabaseAdmin().auth.admin.listUsers({
      page,
      perPage: PER_PAGE,
    });
    if (error) {
      // Non-fatal: the dashboard still renders, without "last active".
      console.error("[loadLastSignIns] listUsers failed:", error.message);
      return result;
    }
    for (const u of data.users) {
      if (u.last_sign_in_at) result.set(u.id, u.last_sign_in_at);
    }
    if (data.users.length < PER_PAGE) return result;
  }
}

/**
 * Everything the master dashboard shows, in one load.
 * Caller MUST have passed `getPlatformAdmin()` first.
 */
export async function loadPlatformOverview(): Promise<PlatformOverview> {
  const [accounts, profiles, access, configs, lineage, invitations, signIns] =
    await Promise.all([
      selectAll<AccountRow>("accounts", "id, name, owner_user_id, created_at"),
      selectAll<ProfileRow>(
        "profiles",
        "user_id, full_name, email, account_id, account_role",
      ),
      selectAll<AccessRow>("account_access", "account_id, whatsapp_access"),
      selectAll<ConfigRow>("whatsapp_config", "account_id, status"),
      selectAll<LineageDbRow>(
        "account_invite_lineage",
        "user_id, account_id, invited_by_user_id, joined_at",
      ),
      selectAll<InvitationRow>(
        "account_invitations",
        "id, account_id, role, label, created_by_user_id, created_at, expires_at, accepted_at",
      ).then((rows) =>
        (rows as (InvitationRow & { accepted_at: string | null })[]).filter(
          (r) => r.accepted_at === null && new Date(r.expires_at) > new Date(),
        ),
      ),
      loadLastSignIns(),
    ]);

  const profileByUser = new Map(profiles.map((p) => [p.user_id, p]));
  const displayName = (p: ProfileRow | undefined): string =>
    p?.full_name?.trim() || p?.email || "Unknown user";

  const profilesByAccount = new Map<string, ProfileRow[]>();
  for (const p of profiles) {
    if (!p.account_id) continue;
    const list = profilesByAccount.get(p.account_id) ?? [];
    list.push(p);
    profilesByAccount.set(p.account_id, list);
  }

  const accessByAccount = new Map(access.map((a) => [a.account_id, a]));
  const configByAccount = new Map(configs.map((c) => [c.account_id, c]));

  const result: PlatformAccount[] = accounts.map((account) => {
    const members = profilesByAccount.get(account.id) ?? [];
    const accountLineage = lineage.filter((l) => l.account_id === account.id);
    const joinedAt = new Map(accountLineage.map((l) => [l.user_id, l.joined_at]));

    const treeMembers: TreeMember[] = members.map((p) => ({
      userId: p.user_id,
      name: displayName(p),
      email: p.email ?? "",
      role: isAccountRole(p.account_role) ? p.account_role : "viewer",
      joinedAt: joinedAt.get(p.user_id) ?? null,
    }));

    const ownerProfile = profileByUser.get(account.owner_user_id);
    const accessValue = accessByAccount.get(account.id)?.whatsapp_access;
    const config = configByAccount.get(account.id);

    const lastSignInAt =
      members
        .map((p) => signIns.get(p.user_id))
        .filter((v): v is string => !!v)
        .sort()
        .at(-1) ?? null;

    return {
      id: account.id,
      name: account.name,
      createdAt: account.created_at,
      owner: ownerProfile
        ? {
            userId: ownerProfile.user_id,
            name: displayName(ownerProfile),
            email: ownerProfile.email ?? "",
          }
        : null,
      memberCount: members.length,
      whatsappAccess: isWhatsappAccess(accessValue) ? accessValue : "pending",
      whatsappStatus: config
        ? config.status === "connected"
          ? "connected"
          : "disconnected"
        : null,
      lastSignInAt,
      tree: buildInviteTree(
        treeMembers,
        accountLineage.map((l) => ({
          userId: l.user_id,
          invitedByUserId: l.invited_by_user_id,
        })),
        account.owner_user_id,
      ),
      pendingInvites: invitations
        .filter((i) => i.account_id === account.id)
        .map((i) => ({
          id: i.id,
          role: isAccountRole(i.role) ? i.role : "viewer",
          label: i.label,
          invitedByName: i.created_by_user_id
            ? displayName(profileByUser.get(i.created_by_user_id))
            : null,
          createdAt: i.created_at,
          expiresAt: i.expires_at,
        })),
    };
  });

  // Newest signups first — that is the queue the operator works.
  result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    accounts: result,
    totals: {
      accounts: result.length,
      users: profiles.length,
      pendingAccess: result.filter((a) => a.whatsappAccess === "pending").length,
      whatsappConnected: result.filter((a) => a.whatsappStatus === "connected")
        .length,
    },
  };
}

/**
 * Set an account's WhatsApp access and record it in the audit log.
 * Returns false when the account does not exist.
 */
export async function setWhatsappAccess(
  admin: PlatformAdminContext,
  accountId: string,
  whatsappAccess: WhatsappAccess,
): Promise<boolean> {
  const db = supabaseAdmin();

  const { data: account, error: accountErr } = await db
    .from("accounts")
    .select("id")
    .eq("id", accountId)
    .maybeSingle();
  if (accountErr) throw new Error(accountErr.message);
  if (!account) return false;

  const { error } = await db.from("account_access").upsert(
    {
      account_id: accountId,
      whatsapp_access: whatsappAccess,
      updated_at: new Date().toISOString(),
      updated_by_user_id: admin.userId,
    },
    { onConflict: "account_id" },
  );
  if (error) throw new Error(error.message);

  const { error: auditErr } = await db.from("platform_audit_log").insert({
    actor_user_id: admin.userId,
    action: `whatsapp_access.${whatsappAccess}`,
    account_id: accountId,
    details: { whatsapp_access: whatsappAccess },
  });
  // The change itself succeeded; a failed audit write must not report
  // the action as failed, but it must not be silent either.
  if (auditErr) {
    console.error("[setWhatsappAccess] audit log write failed:", auditErr.message);
  }

  return true;
}

export type DeleteAccountResult =
  | { status: "not_found" }
  /** The caller's own account — deleting it would lock them out. */
  | { status: "own_account" }
  /** A member is a platform admin; deleting would remove an operator. */
  | { status: "has_platform_admin" }
  | { status: "deleted"; usersDeleted: number; usersFailed: number };

/**
 * Permanently delete an account: the `accounts` row (every domain
 * table hangs off it with ON DELETE CASCADE — contacts, conversations,
 * messages, WhatsApp config, member profiles…) and then the sign-in
 * of each member, so their emails are free to register again.
 *
 * Order matters: `accounts.owner_user_id` is ON DELETE RESTRICT, so
 * the account row has to go before the owner's auth user can.
 *
 * Refuses the caller's own account and any account that contains a
 * platform admin. Storage objects (chat media) are not removed.
 */
export async function deletePlatformAccount(
  admin: PlatformAdminContext,
  accountId: string,
): Promise<DeleteAccountResult> {
  const db = supabaseAdmin();

  const { data: account, error: accountErr } = await db
    .from("accounts")
    .select("id, name, owner_user_id")
    .eq("id", accountId)
    .maybeSingle();
  if (accountErr) throw new Error(accountErr.message);
  if (!account) return { status: "not_found" };

  const { data: members, error: membersErr } = await db
    .from("profiles")
    .select("user_id, email")
    .eq("account_id", accountId);
  if (membersErr) throw new Error(membersErr.message);

  const memberIds = new Set<string>(
    (members ?? []).map((m) => m.user_id as string),
  );
  memberIds.add(account.owner_user_id as string);

  if (memberIds.has(admin.userId)) return { status: "own_account" };

  const { data: admins, error: adminsErr } = await db
    .from("platform_admins")
    .select("user_id")
    .in("user_id", [...memberIds]);
  if (adminsErr) throw new Error(adminsErr.message);
  if (admins && admins.length > 0) return { status: "has_platform_admin" };

  const { error: deleteErr } = await db
    .from("accounts")
    .delete()
    .eq("id", accountId);
  if (deleteErr) throw new Error(deleteErr.message);

  let usersDeleted = 0;
  let usersFailed = 0;
  for (const userId of memberIds) {
    const { error } = await db.auth.admin.deleteUser(userId);
    if (error) {
      usersFailed += 1;
      console.error(
        `[deletePlatformAccount] could not delete user ${userId}:`,
        error.message,
      );
    } else {
      usersDeleted += 1;
    }
  }

  // account_id stays null: the row it would reference is gone. The
  // id and name are kept in `details` so the log is still readable.
  const { error: auditErr } = await db.from("platform_audit_log").insert({
    actor_user_id: admin.userId,
    action: "account.deleted",
    account_id: null,
    details: {
      account_id: accountId,
      name: account.name,
      member_emails: (members ?? []).map((m) => m.email).filter(Boolean),
      users_deleted: usersDeleted,
      users_failed: usersFailed,
    },
  });
  if (auditErr) {
    console.error(
      "[deletePlatformAccount] audit log write failed:",
      auditErr.message,
    );
  }

  return { status: "deleted", usersDeleted, usersFailed };
}
