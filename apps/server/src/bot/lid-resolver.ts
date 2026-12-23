import type { Contact, GroupMetadata } from '@whiskeysockets/baileys';
import { normalizarLid, normalizarTelefono } from '../utils/phone.js';

export interface GroupSummaryDTO {
  id: string;
  subject: string;
  size: number;
}

const lidToPhoneMap = new Map<string, string>();
const phoneToNameMap = new Map<string, string>();
const groupsCache = new Map<string, GroupSummaryDTO>();

export function registerLidMapping(
  lid?: string | null,
  phoneOrJid?: string | null
): void {
  const cleanLid = normalizarLid(lid);
  const cleanPhone = phoneOrJid ? normalizarTelefono(phoneOrJid) : '';
  if (cleanLid && cleanPhone && cleanPhone.length >= 8 && cleanPhone.length <= 15) {
    lidToPhoneMap.set(cleanLid, cleanPhone);
  }
}

export function registerContactName(
  jidOrPhone?: string | null,
  name?: string | null
): void {
  const cleanName = name?.trim();
  if (!jidOrPhone || !cleanName) return;
  const key = jidOrPhone.endsWith('@lid')
    ? normalizarLid(jidOrPhone)
    : normalizarTelefono(jidOrPhone);
  if (key) {
    phoneToNameMap.set(key, cleanName);
  }
}

export function ingestContacts(contacts: Partial<Contact>[]): void {
  for (const c of contacts) {
    if (c.lid && (c.id || (c as { phoneNumber?: string }).phoneNumber)) {
      const pn =
        (c as { phoneNumber?: string }).phoneNumber ||
        (c.id && !c.id.endsWith('@lid') ? c.id : null);
      if (pn) registerLidMapping(c.lid, pn);
    }
    if (c.id && (c.notify || c.name || c.verifiedName)) {
      registerContactName(c.id, c.notify || c.name || c.verifiedName);
    }
  }
}

export function ingestGroupsMetadata(
  groupsRecord: Record<string, GroupMetadata>
): GroupSummaryDTO[] {
  groupsCache.clear();
  for (const [groupId, meta] of Object.entries(groupsRecord)) {
    groupsCache.set(groupId, {
      id: groupId,
      subject: meta.subject || groupId,
      size: meta.size || meta.participants?.length || 0,
    });

    for (const p of meta.participants ?? []) {
      const pAny = p as {
        id?: string;
        jid?: string;
        lid?: string;
        phoneNumber?: string;
      };
      const candidateLid =
        pAny.lid || (pAny.id?.endsWith('@lid') ? pAny.id : null);
      const candidatePn =
        pAny.phoneNumber ||
        (pAny.jid && !pAny.jid.endsWith('@lid') ? pAny.jid : null) ||
        (pAny.id && !pAny.id.endsWith('@lid') ? pAny.id : null);

      if (candidateLid && candidatePn) {
        registerLidMapping(candidateLid, candidatePn);
      }
    }
  }
  return Array.from(groupsCache.values());
}

export function getCachedGroups(): GroupSummaryDTO[] {
  return Array.from(groupsCache.values());
}

export function resolvePhoneFromLid(lid?: string | null): string | null {
  const cleanLid = normalizarLid(lid);
  if (!cleanLid) return null;
  return lidToPhoneMap.get(cleanLid) ?? null;
}

export function resolveKnownName(
  telefono?: string | null,
  lid?: string | null
): string | null {
  if (telefono) {
    const byPhone = phoneToNameMap.get(normalizarTelefono(telefono));
    if (byPhone) return byPhone;
  }
  if (lid) {
    const cleanLid = normalizarLid(lid);
    if (cleanLid) {
      const byLid = phoneToNameMap.get(cleanLid);
      if (byLid) return byLid;
    }
  }
  return null;
}
