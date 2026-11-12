// ============================================================
// PATCH /api/admin/accounts/[id]/access
//
// Platform admin only. Sets whether an account may link a WhatsApp
// number: { whatsapp_access: 'granted' | 'revoked' | 'pending' }.
//
// The gate itself lives in the `whatsapp_config` RLS policies
// (migration 060); this route only flips the switch they read.
// ============================================================

import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
import {
  isWhatsappAccess,
  requirePlatformAdmin,
  setWhatsappAccess,
} from "@/lib/platform/admin";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requirePlatformAdmin();

    const limit = checkRateLimit(
      `platform:access:${admin.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invalid account id" }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as {
      whatsapp_access?: unknown;
    } | null;
    if (!isWhatsappAccess(body?.whatsapp_access)) {
      return NextResponse.json(
        { error: "whatsapp_access must be 'granted', 'revoked' or 'pending'" },
        { status: 400 },
      );
    }

    const found = await setWhatsappAccess(admin, id, body.whatsapp_access);
    if (!found) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    return NextResponse.json({
      account_id: id,
      whatsapp_access: body.whatsapp_access,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
