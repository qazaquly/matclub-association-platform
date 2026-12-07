import { headers } from "next/headers";
import { cache } from "react";
import { ensureDatabase } from "@/db/bootstrap";
import { queryDatabase } from "@/db";
import { readCookie, sessionCredentialTag, upgradeSessionCookie, verifySessionToken } from "./security";
import type { SessionPayload } from "./security";
import type { AppUser } from "./types";

async function getSessionUser({ userId, sessionId, issuedAt, credentialTag }: SessionPayload) {
  await ensureDatabase();
  const [user] = await queryDatabase<{ appUser: AppUser; passwordHash: string; passwordChanged: boolean }>(`
    SELECT u.password_hash AS "passwordHash",
      EXISTS (
        SELECT 1 FROM audit_logs a WHERE a.target_entity = 'user' AND a.target_entity_id = u.id
          AND a.action_type IN ('account.password_reset', 'production_bootstrap.password_set')
          AND a.created_at >= $3::timestamp
      ) AS "passwordChanged",
      jsonb_build_object(
        'id', u.id, 'email', u.email,
        'emailVerifiedAt', to_char(u.email_verified_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'fullName', p.full_name, 'profileId', p.id,
        'membershipStatus', p.membership_status, 'branchId', p.branch_id,
        'sessionId', $2::text,
        'roles', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'assignmentId', ur.id, 'slug', r.slug, 'nameKk', r.name_kk,
            'accessLevel', r.access_level, 'scopeType', ur.scope_type, 'scopeId', ur.scope_id
          ) ORDER BY r.access_level, r.name_kk)
          FROM user_roles ur JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = u.id AND ur.revoked_at IS NULL
        ), '[]'::jsonb),
        'permissions', COALESCE((
          SELECT jsonb_agg(DISTINCT perm.slug)
          FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id
          JOIN permissions perm ON perm.id = rp.permission_id
          WHERE ur.user_id = u.id AND ur.revoked_at IS NULL
        ), '[]'::jsonb)
      ) AS "appUser"
    FROM users u JOIN person_profiles p ON p.user_id = u.id
    WHERE u.id = $1 AND u.status = 'active' AND u.archived_at IS NULL AND u.password_hash IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM audit_logs a WHERE a.actor_user_id = u.id
          AND a.target_entity = 'user' AND a.target_entity_id = u.id
          AND a.action_type = 'auth.logout' AND a.session_id = $2
      )
    LIMIT 1
  `, [userId, sessionId, new Date(issuedAt * 1000).toISOString()]);
  if (!user) return null;
  if (credentialTag && credentialTag !== await sessionCredentialTag(user.passwordHash)) return null;
  if (!credentialTag && user.passwordChanged) return null;
  return { appUser: user.appUser, passwordHash: user.passwordHash };
}

export async function authenticateCookie(cookieHeader: string | null) {
  const token = readCookie(cookieHeader, "phase1_session");
  if (!token) return null;
  const payload = await verifySessionToken(token);
  if (!payload) return null;
  return (await getSessionUser(payload))?.appUser ?? null;
}

export async function renewPreviousSession(request: Request) {
  const token = readCookie(request.headers.get("cookie"), "phase1_session");
  if (!token || token.startsWith("v2.")) return null;
  const payload = await verifySessionToken(token);
  if (!payload) return null;
  const user = await getSessionUser(payload);
  if (!user) return null;
  return upgradeSessionCookie(payload, user.passwordHash, new URL(request.url).protocol === "https:");
}

export async function authenticateRequest(request: Request) {
  return authenticateCookie(request.headers.get("cookie"));
}

export const getCurrentUser = cache(async () => {
  const requestHeaders = await headers();
  return authenticateCookie(requestHeaders.get("cookie"));
});
