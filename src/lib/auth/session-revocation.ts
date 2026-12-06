// ============================================================
// "Sign out of all devices", the receiving side: is this device's
// session older than the user's last sign-out-everywhere?
//
// A token's `iat` (issued at) is when this device last got a token.
// Refresh tokens are revoked by the global sign-out, so no device can
// get a token after it except by signing in again — anything issued
// before revoked_at belongs to a session that was signed out.
// ============================================================

/** Seconds since the epoch the access token was issued, or null. */
export function tokenIssuedAt(accessToken: string | null | undefined): number | null {
  if (!accessToken) return null;
  const part = accessToken.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { iat?: unknown };
    return typeof payload.iat === 'number' ? payload.iat : null;
  } catch {
    return null;
  }
}

/** True when the session (token issued at `iatSeconds`) was signed out. */
export function isSessionRevoked(
  revokedAt: string | null | undefined,
  iatSeconds: number | null,
): boolean {
  if (!revokedAt || iatSeconds == null) return false;
  const revokedMs = Date.parse(revokedAt);
  if (Number.isNaN(revokedMs)) return false;
  // iat is whole seconds: a token from the same second as the revocation
  // counts as revoked (it can't be a sign-in made after the click).
  return revokedMs >= iatSeconds * 1000;
}

// The device that clicked "Sign out of all devices" hears its own
// revocation too. It's already signing out (global), so the listener
// leaves it alone rather than racing it with a local sign-out.
let signingOutEverywhere = false;
export function markSigningOutEverywhere(): void {
  signingOutEverywhere = true;
}
export function isSigningOutEverywhere(): boolean {
  return signingOutEverywhere;
}
