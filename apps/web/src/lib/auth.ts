export const SESSION_COOKIE_NAME = 'mp_admin_session';

function getAdminPassword(): string {
  return process.env.ADMIN_PASSWORD || 'mipotrero-admin-2026';
}

export function getBackendBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '');
}

/**
 * Genera un token determinístico HMAC-SHA256 compatible con Edge Runtime y Node.js
 * sin exponer la clave en texto plano en la cookie del navegador.
 */
export async function computeExpectedSessionToken(): Promise<string> {
  const encoder = new TextEncoder();
  const secretKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(getAdminPassword()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'HMAC',
    secretKey,
    encoder.encode('mi-potrero-internal-admin-v1')
  );

  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifySessionToken(token?: string | null): Promise<boolean> {
  if (!token) return false;
  const expected = await computeExpectedSessionToken();
  return token === expected;
}

export function verifyPassword(candidate: string): boolean {
  return candidate === getAdminPassword();
}

export function getAdminApiKey(): string {
  return getAdminPassword();
}
