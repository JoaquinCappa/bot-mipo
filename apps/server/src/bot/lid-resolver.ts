import type { Contact, GroupMetadata } from '@whiskeysockets/baileys';
import { normalizarLid, normalizarTelefono } from '../utils/phone.js';
import { readKvJson, writeKvJson } from './postgres-auth-state.js';

export interface GroupSummaryDTO {
  id: string;
  subject: string;
  size: number;
}

interface StoredParticipantRecord {
  phone: string | null;
  lid: string | null;
  name: string | null;
}

interface ContactsCacheSnapshot {
  lidToPhone: Array<[string, string]>;
  phoneToName: Array<[string, string]>;
  groupParticipants?: Record<string, StoredParticipantRecord[]>;
}

const CONTACTS_CACHE_KEY = 'sys:contacts_cache_v1';

const lidToPhoneMap = new Map<string, string>();
const phoneToNameMap = new Map<string, string>();
const groupsCache = new Map<string, GroupSummaryDTO>();

interface GroupMemberIndex {
  phones: Set<string>;
  phoneTails10: Set<string>;
  lids: Set<string>;
  records: StoredParticipantRecord[];
}

const groupMembersMap = new Map<string, GroupMemberIndex>();

let persistTimer: NodeJS.Timeout | null = null;

function normNombre(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getOrCreateGroupIndex(groupId: string): GroupMemberIndex {
  let entry = groupMembersMap.get(groupId);
  if (!entry) {
    entry = {
      phones: new Set(),
      phoneTails10: new Set(),
      lids: new Set(),
      records: [],
    };
    groupMembersMap.set(groupId, entry);
  }
  return entry;
}

function indexParticipantRecord(
  index: GroupMemberIndex,
  rec: StoredParticipantRecord
): void {
  if (rec.phone) {
    index.phones.add(rec.phone);
    if (rec.phone.length >= 10) {
      index.phoneTails10.add(rec.phone.slice(-10));
    }
  }
  if (rec.lid) {
    index.lids.add(rec.lid);
  }

  const existing = index.records.find(
    (r) =>
      (rec.lid && r.lid === rec.lid) ||
      (rec.phone && r.phone === rec.phone)
  );
  if (existing) {
    if (!existing.phone && rec.phone) existing.phone = rec.phone;
    if (!existing.lid && rec.lid) existing.lid = rec.lid;
    if (rec.name && (!existing.name || rec.name.length > existing.name.length)) {
      existing.name = rec.name;
    }
  } else {
    index.records.push(rec);
  }
}

function schedulePersistContactsCache(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const groupObj: Record<string, StoredParticipantRecord[]> = {};
    for (const [gid, idx] of groupMembersMap.entries()) {
      groupObj[gid] = idx.records.slice(0, 300);
    }
    const snapshot: ContactsCacheSnapshot = {
      lidToPhone: Array.from(lidToPhoneMap.entries()).slice(-1000),
      phoneToName: Array.from(phoneToNameMap.entries()).slice(-1000),
      groupParticipants: groupObj,
    };
    void writeKvJson(CONTACTS_CACHE_KEY, snapshot);
  }, 2500);
}

export async function loadContactsCache(): Promise<void> {
  const snap = await readKvJson<ContactsCacheSnapshot>(CONTACTS_CACHE_KEY);
  if (!snap) return;

  for (const [lid, phone] of snap.lidToPhone ?? []) {
    if (lid && phone) lidToPhoneMap.set(lid, phone);
  }
  for (const [k, name] of snap.phoneToName ?? []) {
    if (k && name) phoneToNameMap.set(k, name);
  }
  if (snap.groupParticipants) {
    for (const [gid, recs] of Object.entries(snap.groupParticipants)) {
      const idx = getOrCreateGroupIndex(gid);
      for (const r of recs) {
        indexParticipantRecord(idx, r);
      }
    }
  }
}

export function registerLidMapping(
  lid?: string | null,
  phoneOrJid?: string | null
): void {
  const cleanLid = normalizarLid(lid);
  const cleanPhone = phoneOrJid ? normalizarTelefono(phoneOrJid) : '';
  if (cleanLid && cleanPhone && cleanPhone.length >= 8 && cleanPhone.length <= 15) {
    const prev = lidToPhoneMap.get(cleanLid);
    lidToPhoneMap.set(cleanLid, cleanPhone);
    if (prev !== cleanPhone) {
      schedulePersistContactsCache();
    }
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
    const prev = phoneToNameMap.get(key);
    phoneToNameMap.set(key, cleanName);
    if (prev !== cleanName) {
      schedulePersistContactsCache();
    }
  }
}

export function ingestContacts(contacts: Partial<Contact>[]): void {
  for (const c of contacts) {
    const cAny = c as Contact & { phoneNumber?: string };
    const pn =
      cAny.phoneNumber || (c.id && !c.id.endsWith('@lid') ? c.id : null);
    if (c.lid && pn) {
      registerLidMapping(c.lid, pn);
    }
    const label = c.notify || c.name || c.verifiedName;
    if (label) {
      if (c.id) registerContactName(c.id, label);
      if (c.lid) registerContactName(c.lid, label);
      if (pn) registerContactName(pn, label);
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

    const existing = groupMembersMap.get(groupId);
    const nextIdx: GroupMemberIndex = {
      phones: new Set(),
      phoneTails10: new Set(),
      lids: new Set(),
      records: [],
    };

    for (const p of meta.participants ?? []) {
      const pAny = p as {
        id?: string;
        jid?: string;
        lid?: string;
        phoneNumber?: string;
        notify?: string;
        name?: string;
        verifiedName?: string;
      };
      const candidateLid = normalizarLid(
        pAny.lid || (pAny.id?.endsWith('@lid') ? pAny.id : null)
      );
      const rawPn =
        pAny.phoneNumber ||
        (pAny.jid && !pAny.jid.endsWith('@lid') ? pAny.jid : null) ||
        (pAny.id && !pAny.id.endsWith('@lid') ? pAny.id : null);
      const candidatePn = rawPn ? normalizarTelefono(rawPn) : null;
      const validPhone =
        candidatePn && candidatePn.length >= 8 && candidatePn.length <= 15
          ? candidatePn
          : candidateLid
            ? lidToPhoneMap.get(candidateLid) ?? null
            : null;

      if (candidateLid && validPhone) {
        registerLidMapping(candidateLid, validPhone);
      }

      const rawLabel =
        pAny.notify ||
        pAny.name ||
        pAny.verifiedName ||
        (validPhone ? phoneToNameMap.get(validPhone) : undefined) ||
        (candidateLid ? phoneToNameMap.get(candidateLid) : undefined) ||
        existing?.records.find(
          (r) =>
            (candidateLid && r.lid === candidateLid) ||
            (validPhone && r.phone === validPhone)
        )?.name ||
        null;

      if (rawLabel) {
        if (validPhone) registerContactName(validPhone, rawLabel);
        if (candidateLid) registerContactName(candidateLid, rawLabel);
      }

      indexParticipantRecord(nextIdx, {
        phone: validPhone,
        lid: candidateLid,
        name: rawLabel,
      });
    }

    groupMembersMap.set(groupId, nextIdx);
  }
  schedulePersistContactsCache();
  return Array.from(groupsCache.values());
}

/**
 * Registra en caliente a quien acaba de hablar en el grupo para enriquecer su pushName + @lid/teléfono
 */
export function observeGroupParticipant(params: {
  groupId: string;
  phone?: string | null;
  lid?: string | null;
  pushName?: string | null;
}): void {
  if (!params.groupId.endsWith('@g.us')) return;
  const idx = getOrCreateGroupIndex(params.groupId);
  const cleanPhone =
    params.phone && !params.phone.startsWith('invitado_') && !params.phone.startsWith('lid_')
      ? normalizarTelefono(params.phone)
      : null;
  const cleanLid = normalizarLid(params.lid);
  const label = params.pushName?.trim() || null;

  if (cleanLid && cleanPhone) {
    registerLidMapping(cleanLid, cleanPhone);
  }
  if (label) {
    if (cleanPhone) registerContactName(cleanPhone, label);
    if (cleanLid) registerContactName(cleanLid, label);
  }

  indexParticipantRecord(idx, {
    phone: cleanPhone,
    lid: cleanLid,
    name: label,
  });
  schedulePersistContactsCache();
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

function getEffectiveGroupIndex(groupId?: string | null): GroupMemberIndex | null {
  if (groupId && groupMembersMap.has(groupId)) {
    const idx = groupMembersMap.get(groupId)!;
    if (idx.records.length > 0 || idx.phones.size > 0 || idx.lids.size > 0) {
      return idx;
    }
  }
  // Fallback si sólo se cargó 1 grupo en memoria
  if (!groupId && groupMembersMap.size === 1) {
    return Array.from(groupMembersMap.values())[0] ?? null;
  }
  return null;
}

function matchesMemberName(candidateName: string, queryNorm: string): boolean {
  const candNorm = normNombre(candidateName);
  if (!candNorm || !queryNorm) return false;
  if (candNorm === queryNorm) return true;
  const candTokens = candNorm.split(' ');
  const queryTokens = queryNorm.split(' ');
  // Si el query es 1 sola palabra (ej: "mati", "jhoan") y coincide con el primer nombre de WhatsApp ("Mati Perez")
  if (queryTokens.length === 1 && candTokens[0] === queryTokens[0]) {
    return true;
  }
  return false;
}

/**
 * Busca si un nombre escrito en una lista coincide de forma ÚNICA con un integrante real del grupo.
 */
export function resolveGroupMemberByName(
  groupId: string | null,
  nombre: string,
  excludePhones: Set<string>,
  excludeLids: Set<string>
): StoredParticipantRecord | null {
  const idx = getEffectiveGroupIndex(groupId);
  if (!idx) return null;

  const queryNorm = normNombre(nombre);
  if (!queryNorm || queryNorm.length < 2) return null;

  const matches = idx.records.filter((r) => {
    if (!r.name || (!r.phone && !r.lid)) return false;
    if (r.phone && excludePhones.has(r.phone)) return false;
    if (r.lid && excludeLids.has(r.lid)) return false;
    return matchesMemberName(r.name, queryNorm);
  });

  if (matches.length === 1) {
    return matches[0]!;
  }
  return null;
}

/**
 * Verifica si un jugador inscripto forma parte del grupo activo de WhatsApp.
 * Devuelve `null` si todavía no hay padrón del grupo cargado.
 */
export function isPlayerInGroup(params: {
  groupId: string | null;
  telefono: string;
  whatsappLid: string | null;
  nombre: string;
}): boolean | null {
  const idx = getEffectiveGroupIndex(params.groupId);
  if (!idx) return null;

  const cleanLid = normalizarLid(params.whatsappLid);
  if (cleanLid && idx.lids.has(cleanLid)) {
    return true;
  }

  const isRealPhone =
    !params.telefono.startsWith('invitado_') &&
    !params.telefono.startsWith('lid_');

  if (isRealPhone) {
    const cleanPhone = normalizarTelefono(params.telefono);
    if (cleanPhone && idx.phones.has(cleanPhone)) {
      return true;
    }
    if (cleanPhone.length >= 10 && idx.phoneTails10.has(cleanPhone.slice(-10))) {
      return true;
    }
    // Si tiene teléfono real y NO figura entre los miembros actuales del grupo
    return false;
  }

  // Para anotados por nombre / invitados sin teléfono aún: verificar si ese nombre figura en los miembros conocidos del grupo
  const namedRecords = idx.records.filter((r) => Boolean(r.name));
  const queryNorm = normNombre(params.nombre);
  if (queryNorm) {
    const nameMatch = namedRecords.some((r) =>
      matchesMemberName(r.name!, queryNorm)
    );
    if (nameMatch) {
      return true;
    }
  }

  // Si WhatsApp todavía expuso muy pocos nombres del grupo (ej. privacidad de contactos), no afirmar falso negativo
  const minNamedRequired = Math.min(5, Math.ceil(idx.records.length * 0.2));
  if (namedRecords.length < minNamedRequired) {
    return null;
  }

  return false;
}
