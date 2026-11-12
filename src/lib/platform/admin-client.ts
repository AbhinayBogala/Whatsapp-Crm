import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Lazy, shared service-role client for the platform (SaaS operator)
// layer. Mirrors src/lib/flows/admin-client.ts.
//
// Everything the master dashboard reads crosses account boundaries, so
// it cannot go through the RLS-scoped SSR client. Callers MUST verify
// the caller with `requirePlatformAdmin()` before touching this.
let _adminClient: SupabaseClient | null = null

export function supabaseAdmin(): SupabaseClient {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    )
  }
  return _adminClient
}
