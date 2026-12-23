import { prisma } from '../../db/prisma.js';
import { ensureAuthKvTable } from '../postgres-auth-state.js';

export interface ChatContextEntry {
  senderName: string;
  telefono: string | null;
  isFromBot: boolean;
  text: string;
  timestampIso: string;
}

const MAX_MESSAGES_PER_CHAT = 30;
const CONTEXT_DB_KEY_PREFIX = 'ctx:';

const chatMemory = new Map<string, ChatContextEntry[]>();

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
    text: entry.text.slice(0, 600),
    timestampIso: new Date().toISOString(),
  };

  const list = pushInMemory(chatJid, fullEntry);

  // Persistir el contexto del grupo en PostgreSQL para sobrevivir reinicios en Render
  if (chatJid.endsWith('@g.us')) {
    try {
      await ensureAuthKvTable();
      const dbKey = `${CONTEXT_DB_KEY_PREFIX}${chatJid}`;
      const json = JSON.stringify(list.slice(-20));
      await prisma.$executeRaw`
        INSERT INTO _sys_kv_store (key, value, updated_at)
        VALUES (${dbKey}, ${json}, NOW())
        ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value,
              updated_at = NOW()
      `;
    } catch {
      // No bloquear flujo por error de persistencia de contexto
    }
  }
}

export async function getRecentChatContext(
  chatJid: string,
  limit = 15
): Promise<ChatContextEntry[]> {
  let list = chatMemory.get(chatJid);

  if (!list && chatJid.endsWith('@g.us')) {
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
  limit = 15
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
      const autor = e.isFromBot ? 'Fulbi (Bot)' : e.senderName;
      return `[${hora}] ${autor}: ${e.text}`;
    })
    .join('\n');
}
