-- ============================================================
-- 060 — Platform (SaaS) control layer
--
-- Adds the level ABOVE accounts that the product was missing:
--
--   1. `platform_admins` — the operators of the SaaS. Membership is
--      what unlocks the master dashboard at /admin.
--   2. `account_access` — per-account switch the platform admin
--      controls. Signups stay open, but an account cannot link a
--      WhatsApp number until `whatsapp_access = 'granted'`.
--   3. `account_invite_lineage` — durable "who invited whom" record.
--      `account_invitations` rows are hard-deleted on revoke, so the
--      chain is copied out at redemption time by a trigger.
--   4. `platform_audit_log` — every action taken from the master
--      dashboard.
--
-- Everything the master dashboard reads goes through the service
-- role after a server-side `platform_admins` check, so the three
-- operator tables have RLS enabled with NO policies (deny by
-- default). The only client-readable surfaces are:
--   - a user's own `platform_admins` row (drives the sidebar link)
--   - an account's own `account_access` row (drives the "awaiting
--     approval" notice in Settings → WhatsApp)
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ============================================================
-- PLATFORM ADMINS
-- ============================================================
CREATE TABLE IF NOT EXISTS platform_admins (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;

-- A user may see whether THEY are a platform admin; nothing else.
-- No INSERT / UPDATE / DELETE policy: rows are managed with the
-- service role only (scripts/create-platform-admin.mjs).
DROP POLICY IF EXISTS platform_admins_select_self ON platform_admins;
CREATE POLICY platform_admins_select_self ON platform_admins FOR SELECT
  USING (auth.uid() = user_id);

-- ============================================================
-- ACCOUNT ACCESS
--
-- A separate table rather than a column on `accounts`: the
-- `accounts_update` policy lets account admins update their own
-- account row, so a column there would be self-grantable.
--
-- A missing row means 'pending' — new signups need no trigger
-- change to start out locked.
-- ============================================================
CREATE TABLE IF NOT EXISTS account_access (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  whatsapp_access TEXT NOT NULL DEFAULT 'pending'
    CHECK (whatsapp_access IN ('pending', 'granted', 'revoked')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE account_access ENABLE ROW LEVEL SECURITY;

-- Members may read their own account's access state. Writes are
-- service-role only (no policy).
DROP POLICY IF EXISTS account_access_select ON account_access;
CREATE POLICY account_access_select ON account_access FOR SELECT
  USING (is_account_member(account_id));

-- Grandfather accounts that already linked a number before this
-- gate existed, so applying the migration never cuts off a live
-- WhatsApp connection.
INSERT INTO account_access (account_id, whatsapp_access)
SELECT DISTINCT wc.account_id, 'granted'
FROM whatsapp_config wc
ON CONFLICT (account_id) DO NOTHING;

-- SECURITY DEFINER so the whatsapp_config policies below can read
-- account_access without depending on its RLS.
CREATE OR REPLACE FUNCTION account_has_whatsapp_access(
  target_account_id UUID
) RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM account_access aa
    WHERE aa.account_id = target_account_id
      AND aa.whatsapp_access = 'granted'
  );
$$;

ALTER FUNCTION account_has_whatsapp_access(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION account_has_whatsapp_access(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION account_has_whatsapp_access(UUID) TO authenticated, service_role;

-- ============================================================
-- GATE whatsapp_config WRITES ON PLATFORM ACCESS
--
-- This is the real enforcement — the API route check and the
-- Settings notice are UX on top of it. Linking (INSERT) and
-- re-pointing (UPDATE) both require access; SELECT and DELETE are
-- unchanged so a revoked account can still see and disconnect its
-- number.
-- ============================================================
DROP POLICY IF EXISTS whatsapp_config_insert ON whatsapp_config;
CREATE POLICY whatsapp_config_insert ON whatsapp_config FOR INSERT
  WITH CHECK (
    is_account_member(account_id, 'admin')
    AND account_has_whatsapp_access(account_id)
  );

DROP POLICY IF EXISTS whatsapp_config_update ON whatsapp_config;
CREATE POLICY whatsapp_config_update ON whatsapp_config FOR UPDATE
  USING (
    is_account_member(account_id, 'admin')
    AND account_has_whatsapp_access(account_id)
  );

-- ============================================================
-- INVITE LINEAGE
--
-- One row per user who joined an account through an invitation:
-- who invited them, into which account, with which role. Read by
-- the master dashboard to draw the invite chain.
-- ============================================================
CREATE TABLE IF NOT EXISTS account_invite_lineage (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  invited_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  role account_role_enum NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_account_invite_lineage_account
  ON account_invite_lineage(account_id);

-- RLS on, no policies: service role only.
ALTER TABLE account_invite_lineage ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION record_invite_lineage()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.accepted_by_user_id IS NOT NULL
     AND (OLD.accepted_by_user_id IS DISTINCT FROM NEW.accepted_by_user_id) THEN
    INSERT INTO account_invite_lineage
      (user_id, account_id, invited_by_user_id, role, joined_at)
    VALUES
      (NEW.accepted_by_user_id, NEW.account_id, NEW.created_by_user_id,
       NEW.role, COALESCE(NEW.accepted_at, NOW()))
    ON CONFLICT (user_id) DO UPDATE
      SET account_id         = EXCLUDED.account_id,
          invited_by_user_id = EXCLUDED.invited_by_user_id,
          role               = EXCLUDED.role,
          joined_at          = EXCLUDED.joined_at;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION record_invite_lineage() OWNER TO postgres;
REVOKE ALL ON FUNCTION record_invite_lineage() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_record_invite_lineage ON account_invitations;
CREATE TRIGGER trg_record_invite_lineage
  AFTER UPDATE OF accepted_by_user_id ON account_invitations
  FOR EACH ROW EXECUTE FUNCTION record_invite_lineage();

-- Backfill from invitations that were redeemed before this
-- migration and have not been deleted since. Latest redemption wins.
INSERT INTO account_invite_lineage
  (user_id, account_id, invited_by_user_id, role, joined_at)
SELECT DISTINCT ON (ai.accepted_by_user_id)
       ai.accepted_by_user_id, ai.account_id, ai.created_by_user_id,
       ai.role, COALESCE(ai.accepted_at, ai.created_at)
FROM account_invitations ai
WHERE ai.accepted_by_user_id IS NOT NULL
ORDER BY ai.accepted_by_user_id, ai.accepted_at DESC NULLS LAST
ON CONFLICT (user_id) DO NOTHING;

-- ============================================================
-- PLATFORM AUDIT LOG
-- ============================================================
CREATE TABLE IF NOT EXISTS platform_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_audit_log_created
  ON platform_audit_log(created_at DESC);

-- RLS on, no policies: service role only.
ALTER TABLE platform_audit_log ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- TABLE PRIVILEGES
--
-- Stated explicitly rather than inherited from the project's default
-- privileges, so the result is the same on every install: signed-in
-- users can only SELECT the two tables that have a SELECT policy
-- (RLS then narrows that to their own rows); everything else is
-- service-role only; anon gets nothing.
-- ============================================================
REVOKE ALL ON platform_admins, account_access, account_invite_lineage, platform_audit_log
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON platform_admins, account_access TO authenticated;

GRANT ALL ON platform_admins, account_access, account_invite_lineage, platform_audit_log
  TO service_role;
