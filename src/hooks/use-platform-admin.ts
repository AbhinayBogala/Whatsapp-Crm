"use client";

import { useEffect, useState } from "react";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";

/**
 * True when the signed-in user is a platform (SaaS) admin.
 *
 * Purely cosmetic — it decides whether the sidebar shows the "Master
 * control" link. RLS lets a user read only their own `platform_admins`
 * row, and the /admin page and API re-check on the server, so a false
 * positive here could not expose anything. Any error (including the
 * table not existing on an install without migration 060) reads as
 * "not an admin".
 */
export function usePlatformAdmin(): boolean {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [adminUserId, setAdminUserId] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    createClient()
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!cancelled) setAdminUserId(!error && data ? userId : null);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Compared against the current user so a sign-out / account switch
  // never leaves the previous user's answer on screen.
  return !!userId && adminUserId === userId;
}
