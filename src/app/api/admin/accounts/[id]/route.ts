// ============================================================
// DELETE /api/admin/accounts/[id]
//
// Platform admin only. Permanently deletes an account, all of its
// data, and its members' sign-ins. See `deletePlatformAccount`.
// ============================================================

import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
import {
  deletePlatformAccount,
  requirePlatformAdmin,
} from "@/lib/platform/admin";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requirePlatformAdmin();

    const limit = checkRateLimit(
      `platform:delete:${admin.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invalid account id" }, { status: 400 });
    }

    const result = await deletePlatformAccount(admin, id);
    switch (result.status) {
      case "not_found":
        return NextResponse.json({ error: "Account not found" }, { status: 404 });
      case "own_account":
        return NextResponse.json(
          { error: "You cannot delete your own account" },
          { status: 409 },
        );
      case "has_platform_admin":
        return NextResponse.json(
          {
            error:
              "This account contains a platform admin and cannot be deleted",
          },
          { status: 409 },
        );
      case "deleted":
        return NextResponse.json({
          account_id: id,
          users_deleted: result.usersDeleted,
          users_failed: result.usersFailed,
        });
    }
  } catch (err) {
    return toErrorResponse(err);
  }
}
