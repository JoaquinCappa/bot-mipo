import { prisma } from '../../db/prisma.js';
import { ensureAuthKvTable } from '../postgres-auth-state.js';

export interface ChatContextEntry {
  senderName: string;
  telefono: string | null;
  isFromBot: boolean;
  isFromAdmin?: boolean;
  text: string;
  timestampIso: string;
}

const MAX_MESSAGES_PER_CHAT = 60;
const CONTEXT_DB_KEY_PREFIX = 'ctx:';
const SENA_NOTIFIED_PREFIX = 'sena_sent:';

const chatMemory = new Map<string, ChatContextEntry[]>();
const senaSentMemory = new Map<string, number>();

function pushInMemory(chatJid: string, entry: ChatContextEntry): ChatContextEntry[] {
  const list = chatMemory.get(chatJid) ?? [];
  list.push(entry);
  if (list.length > MAX_MESSAGES_PER_CHAT) {
    list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
  }
  chatMemory.set(chatJid, list);
  return list;
}

export async function recordChatMessage(
  chatJid: string,
  entry: Omit<ChatContextEntry, 'timestampIso'>
): Promise<void> {
  const fullEntry: ChatContextEntry = {
    ...entry,
    text: entry.text.slice(0, 700),
    timestampIso: new Date().toISOString(),
  };

  const list = pushInMemory(chatJid, fullEntry);

  // Persistir tanto el contexto del grupo (45 msgs) como los privados (25 msgs) en PostgreSQL
  const maxPersist = chatJid.endsWith('@g.us') ? 45 : 25;
  try {
    await ensureAuthKvTable();
    const dbKey = `${CONTEXT_DB_KEY_PREFIX}${chatJid}`;
    const json = JSON.stringify(list.slice(-maxPersist));
    await prisma.$executeRaw`
      INSERT INTO _sys_kv_store (key, value, updated_at)
      VALUES (${dbKey}, ${json}, NOW())
      ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            updated_at = NOW()
    `;
  } catch {
    // No bloquear el flujo por persistencia de contexto
  }
}

export async function getRecentChatContext(
  chatJid: string,
  limit = 30
): Promise<ChatContextEntry[]> {
  let list = chatMemory.get(chatJid);

  if (!list) {
    try {
      await ensureAuthKvTable();
      const dbKey = `${CONTEXT_DB_KEY_PREFIX}${chatJid}`;
      const rows = await prisma.$queryRaw<Array<{ value: string }>>`
        SELECT value FROM _sys_kv_store WHERE key = ${dbKey} LIMIT 1
      `;
      if (rows[0]?.value) {
        const parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed)) {
          list = parsed as ChatContextEntry[];
          chatMemory.set(chatJid, list);
        }
      }
    } catch {
      list = [];
    }
  }

  return (list ?? []).slice(-limit);
}

export async function formatarContextoChat(
  chatJid: string | null,
  limit = 30
): Promise<string> {
  if (!chatJid) return '(Sin mensajes recientes registrados)';
  const entries = await getRecentChatContext(chatJid, limit);
  if (entries.length === 0) return '(Sin mensajes recientes registrados)';

  return entries
    .map((e) => {
      const hora = new Intl.DateTimeFormat('es-AR', {
        timeZone: 'America/Argentina/Mendoza',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(e.timestampIso));
      const autor = e.isFromBot
        ? 'Fulbi (Bot)'
        : e.isFromAdmin
          ? 'Mi Potrero (Admin humano)'
          : e.senderName;
      return `[${hora}] ${autor}: ${e.text}`;
    })
    .join('\n');
}

/**
 * Lleva registro de cuántos cupos ya se le notificaron por privado a cada usuario en un partido,
 * ya sea por Fulbi o manualmente por el administrador (evita reenviar el pedido de seña repetido).
 */
export async function getSenaNotifiedCount(
  partidoId: string,
  userKey: string
): Promise<number> {
  const memKey = `${partidoId}:${userKey}`;
  if (senaSentMemory.has(memKey)) {
    return senaSentMemory.get(memKey)!;
  }

  try {
    await ensureAuthKvTable();
    const dbKey = `${SENA_NOTIFIED_PREFIX}${memKey}`;
    const rows = await prisma.$queryRaw<Array<{ value: string }>>`
      SELECT value FROM _sys_kv_store WHERE key = ${dbKey} LIMIT 1
    `;
    const count = rows[0]?.value ? Number(rows[0].value) : 0;
    const safeCount = Number.isFinite(count) ? count : 0;
    senaSentMemory.set(memKey, safeCount);
    return safeCount;
  } catch {
    return 0;
  }
}

export async function incrementSenaNotifiedCount(
  partidoId: string,
  userKey: string,
  addedSlots = 1
): Promise<void> {
  const prev = await getSenaNotifiedCount(partidoId, userKey);
  const next = prev + Math.max(1, addedSlots);
  const memKey = `${partidoId}:${userKey}`;
  senaSentMemory.set(memKey, next);

  try {
    await ensureAuthKvTable();
    const dbKey = `${SENA_NOTIFIED_PREFIX}${memKey}`;
    await prisma.$executeRaw`
      INSERT INTO _sys_kv_store (key, value, updated_at)
      VALUES (${dbKey}, ${String(next)}, NOW())
      ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            updated_at = NOW()
    `;
  } catch {
    // Ignorar error de guardado
  }
}
