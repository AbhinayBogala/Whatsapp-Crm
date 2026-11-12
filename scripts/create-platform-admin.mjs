#!/usr/bin/env node
// ============================================================
// Create (or promote) a platform admin — the SaaS operator who can
// open the master control dashboard at /admin.
//
// Usage (from the repo root):
//
//   PLATFORM_ADMIN_EMAIL=you@example.com \
//   PLATFORM_ADMIN_PASSWORD='a-strong-password' \
//   node scripts/create-platform-admin.mjs
//
// PowerShell:
//
//   $env:PLATFORM_ADMIN_EMAIL = 'you@example.com'
//   $env:PLATFORM_ADMIN_PASSWORD = 'a-strong-password'
//   node scripts/create-platform-admin.mjs
//
// - Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from
//   the environment, falling back to .env.local.
// - If no user has that email, one is created (email pre-confirmed)
//   with the given password. If the user already exists, the password
//   is left alone unless PLATFORM_ADMIN_RESET_PASSWORD=1 is set.
// - Then adds the user to `platform_admins`. That table comes from
//   migration 060 — apply it first, or the script stops after the
//   user step and tells you so. Safe to re-run.
//
// Credentials are taken from the environment on purpose: never put a
// password in this file or commit one to the repo.
// ============================================================

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

function loadEnvLocal() {
  let raw;
  try {
    raw = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

loadEnvLocal();

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.PLATFORM_ADMIN_PASSWORD;
const resetPassword = process.env.PLATFORM_ADMIN_RESET_PASSWORD === "1";

if (!url || !serviceKey) {
  fail("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (env or .env.local).");
}
if (!email) fail("PLATFORM_ADMIN_EMAIL is required.");

const supabase = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function findUserByEmail(target) {
  const PER_PAGE = 1000;
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page,
      perPage: PER_PAGE,
    });
    if (error) fail(`Could not list users: ${error.message}`);
    const hit = data.users.find((u) => u.email?.toLowerCase() === target);
    if (hit) return hit;
    if (data.users.length < PER_PAGE) return null;
  }
}

let user = await findUserByEmail(email);

if (!user) {
  if (!password) fail("PLATFORM_ADMIN_PASSWORD is required to create a new user.");
  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: "Platform Admin" },
  });
  if (error) fail(`Could not create user: ${error.message}`);
  user = data.user;
  console.log(`✓ Created user ${email}`);
} else if (resetPassword) {
  if (!password) fail("PLATFORM_ADMIN_PASSWORD is required with PLATFORM_ADMIN_RESET_PASSWORD=1.");
  const { error } = await supabase.auth.admin.updateUserById(user.id, { password });
  if (error) fail(`Could not reset password: ${error.message}`);
  console.log(`✓ User ${email} already existed — password reset`);
} else {
  console.log(`✓ User ${email} already exists — password left unchanged`);
}

const { error: adminError } = await supabase
  .from("platform_admins")
  .upsert({ user_id: user.id }, { onConflict: "user_id" });

if (adminError) {
  if (adminError.code === "PGRST205" || adminError.code === "42P01") {
    fail(
      "The platform_admins table does not exist yet. Apply " +
        "supabase/migrations/060_platform_admin.sql, then run this script again.",
    );
  }
  fail(`Could not add platform admin: ${adminError.message}`);
}

console.log(`✓ ${email} is a platform admin — sign in and open /admin`);
