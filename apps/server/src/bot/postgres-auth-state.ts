import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { prisma } from '../db/prisma.js';

const KEY_PREFIX = 'baileys:';

export async function ensureAuthKvTable(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS _sys_kv_store (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function toDbKey(raw: string): string {
  const safe = raw.replace(/\//g, '__').replace(/:/g, '-');
  return `${KEY_PREFIX}${safe}`;
}

async function readSingle(rawName: string): Promise<unknown | null> {
  const dbKey = toDbKey(rawName);
  const rows = await prisma.$queryRaw<Array<{ value: string }>>`
    SELECT value FROM _sys_kv_store WHERE key = ${dbKey} LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  try {
    return JSON.parse(row.value, BufferJSON.reviver);
  } catch {
    return null;
  }
}

async function writeSingle(rawName: string, data: unknown): Promise<void> {
  const dbKey = toDbKey(rawName);
  const serialized = JSON.stringify(data, BufferJSON.replacer);
  await prisma.$executeRaw`
    INSERT INTO _sys_kv_store (key, value, updated_at)
    VALUES (${dbKey}, ${serialized}, NOW())
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value,
          updated_at = NOW()
  `;
}

export async function clearPostgresAuthState(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `DELETE FROM _sys_kv_store WHERE key LIKE 'baileys:%'`
  );
}

const ACTIVE_GROUP_KEY = 'sys:active_group_jid';
let cachedActiveGroupJid: string | null = null;

export function getCachedActiveGroupJid(): string | null {
  return cachedActiveGroupJid;
}

export async function readKvJson<T>(key: string): Promise<T | null> {
  try {
    await ensureAuthKvTable();
    const rows = await prisma.$queryRaw<Array<{ value: string }>>`
      SELECT value FROM _sys_kv_store WHERE key = ${key} LIMIT 1
    `;
    const raw = rows[0]?.value;
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function writeKvJson(key: string, data: unknown): Promise<void> {
  try {
    await ensureAuthKvTable();
    const serialized = JSON.stringify(data);
    await prisma.$executeRaw`
      INSERT INTO _sys_kv_store (key, value, updated_at)
      VALUES (${key}, ${serialized}, NOW())
      ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            updated_at = NOW()
    `;
  } catch (err) {
    console.error(`[SysKV] Error guardando ${key}:`, err);
  }
}

export async function setActiveGroupJid(groupJid: string): Promise<void> {
  if (!groupJid.endsWith('@g.us')) return;
  cachedActiveGroupJid = groupJid;
  try {
    await ensureAuthKvTable();
    await prisma.$executeRaw`
      INSERT INTO _sys_kv_store (key, value, updated_at)
      VALUES (${ACTIVE_GROUP_KEY}, ${groupJid}, NOW())
      ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            updated_at = NOW()
    `;
  } catch (err) {
    console.error('[SysKV] Error guardando active_group_jid:', err);
  }
}

export async function getActiveGroupJid(): Promise<string | null> {
  try {
    await ensureAuthKvTable();
    const rows = await prisma.$queryRaw<Array<{ value: string }>>`
      SELECT value FROM _sys_kv_store WHERE key = ${ACTIVE_GROUP_KEY} LIMIT 1
    `;
    cachedActiveGroupJid = rows[0]?.value ?? null;
    return cachedActiveGroupJid;
  } catch {
    return cachedActiveGroupJid;
  }
}

const GEMINI_KEY_STORE = 'sys:gemini_api_key';
const ESCALATIONS_KEY = 'sys:human_escalations';

let cachedGeminiKey: string | null | undefined = undefined;

export async function getEffectiveGeminiApiKey(
  envFallback: string | null
): Promise<string | null> {
  if (cachedGeminiKey !== undefined) {
    return cachedGeminiKey || envFallback;
  }
  try {
    await ensureAuthKvTable();
    const rows = await prisma.$queryRaw<Array<{ value: string }>>`
      SELECT value FROM _sys_kv_store WHERE key = ${GEMINI_KEY_STORE} LIMIT 1
    `;
    cachedGeminiKey = rows[0]?.value?.trim() || null;
  } catch {
    cachedGeminiKey = null;
  }
  return cachedGeminiKey || envFallback;
}

export async function setStoredGeminiApiKey(apiKey: string): Promise<void> {
  const clean = apiKey.trim();
  await ensureAuthKvTable();
  if (!clean) {
    await prisma.$executeRaw`DELETE FROM _sys_kv_store WHERE key = ${GEMINI_KEY_STORE}`;
    cachedGeminiKey = null;
    return;
  }
  await prisma.$executeRaw`
    INSERT INTO _sys_kv_store (key, value, updated_at)
    VALUES (${GEMINI_KEY_STORE}, ${clean}, NOW())
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value,
          updated_at = NOW()
  `;
  cachedGeminiKey = clean;
}

export interface StoredEscalacion {
  id: string;
  telefono: string;
  nombre: string;
  motivo: string;
  ultimoMensaje: string;
  createdAt: string;
}

export async function listEscalacionesHumanas(): Promise<StoredEscalacion[]> {
  try {
    await ensureAuthKvTable();
    const rows = await prisma.$queryRaw<Array<{ value: string }>>`
      SELECT value FROM _sys_kv_store WHERE key = ${ESCALATIONS_KEY} LIMIT 1
    `;
    if (!rows[0]?.value) return [];
    const parsed = JSON.parse(rows[0].value);
    return Array.isArray(parsed) ? (parsed as StoredEscalacion[]) : [];
  } catch {
    return [];
  }
}

export async function addEscalacionHumana(params: {
  telefono: string;
  nombre: string;
  motivo: string;
  ultimoMensaje: string;
}): Promise<StoredEscalacion> {
  const actuales = await listEscalacionesHumanas();
  const nueva: StoredEscalacion = {
    id: `esc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    telefono: params.telefono,
    nombre: params.nombre,
    motivo: params.motivo,
    ultimoMensaje: params.ultimoMensaje,
    createdAt: new Date().toISOString(),
  };

  // Evitar duplicados seguidos del mismo teléfono reemplazando o agregando arriba (máx 30)
  const filtradas = actuales.filter((e) => e.telefono !== params.telefono);
  const nuevaLista = [nueva, ...filtradas].slice(0, 30);
  const json = JSON.stringify(nuevaLista);

  await prisma.$executeRaw`
    INSERT INTO _sys_kv_store (key, value, updated_at)
    VALUES (${ESCALATIONS_KEY}, ${json}, NOW())
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value,
          updated_at = NOW()
  `;
  return nueva;
}

export async function resolveEscalacionHumana(id: string): Promise<void> {
  const actuales = await listEscalacionesHumanas();
  const restantes = actuales.filter((e) => e.id !== id);
  const json = JSON.stringify(restantes);
  await prisma.$executeRaw`
    INSERT INTO _sys_kv_store (key, value, updated_at)
    VALUES (${ESCALATIONS_KEY}, ${json}, NOW())
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value,
          updated_at = NOW()
  `;
}

async function importLocalAuthFolderIfPresent(localFolder: string): Promise<void> {
  try {
    const files = await fs.readdir(localFolder);
    if (!files.includes('creds.json')) return;

    console.log(
      `🔄 [Baileys] Importando sesión existente (${files.length} archivos) hacia PostgreSQL...`
    );
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const rawContent = await fs.readFile(path.join(localFolder, file), 'utf-8');
      const dbKey = `${KEY_PREFIX}${file}`;
      await prisma.$executeRaw`
        INSERT INTO _sys_kv_store (key, value, updated_at)
        VALUES (${dbKey}, ${rawContent}, NOW())
        ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value,
              updated_at = NOW()
      `;
    }
    console.log('✅ [Baileys] Sesión de WhatsApp migrada a PostgreSQL exitosamente.');
  } catch {
    // Entorno cloud sin carpeta local
  }
}

export async function usePostgresAuthState(localFallbackDir?: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  await ensureAuthKvTable();

  let existingCreds = (await readSingle('creds.json')) as AuthenticationCreds | null;

  if (!existingCreds && localFallbackDir) {
    await importLocalAuthFolderIfPresent(localFallbackDir);
    existingCreds = (await readSingle('creds.json')) as AuthenticationCreds | null;
  }

  const creds: AuthenticationCreds = existingCreds || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          if (ids.length === 0) return data;

          try {
            const keyMap = new Map<string, string>();
            for (const id of ids) {
              keyMap.set(toDbKey(`${type}-${id}.json`), id);
            }

            const dbKeys = Array.from(keyMap.keys());
            const rows = await prisma.$queryRaw<Array<{ key: string; value: string }>>`
              SELECT key, value FROM _sys_kv_store WHERE key = ANY(${dbKeys}::text[])
            `;

            for (const row of rows) {
              const originalId = keyMap.get(row.key);
              if (!originalId) continue;
              try {
                let parsed = JSON.parse(row.value, BufferJSON.reviver);
                if (type === 'app-state-sync-key' && parsed) {
                  parsed = proto.Message.AppStateSyncKeyData.fromObject(parsed);
                }
                data[originalId] = parsed;
              } catch {
                // Ignorar clave corrupta individual
              }
            }
          } catch (err) {
            console.error('[Baileys PG Auth] Error en keys.get:', err);
          }

          return data;
        },
        set: async (data) => {
          try {
            const upserts: Array<{ key: string; value: string }> = [];
            const deletes: string[] = [];

            for (const category of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
              const categoryMap = data[category];
              if (!categoryMap) continue;

              for (const id of Object.keys(categoryMap)) {
                const value = categoryMap[id];
                const dbKey = toDbKey(`${category}-${id}.json`);
                if (value) {
                  upserts.push({
                    key: dbKey,
                    value: JSON.stringify(value, BufferJSON.replacer),
                  });
                } else {
                  deletes.push(dbKey);
                }
              }
            }

            // Ejecutar secuencialmente usando 1 sola conexión para no saturar el pool en Render Free (0.1 vCPU)
            for (const item of upserts) {
              await prisma.$executeRaw`
                INSERT INTO _sys_kv_store (key, value, updated_at)
                VALUES (${item.key}, ${item.value}, NOW())
                ON CONFLICT (key) DO UPDATE
                  SET value = EXCLUDED.value,
                      updated_at = NOW()
              `;
            }

            if (deletes.length > 0) {
              await prisma.$executeRaw`
                DELETE FROM _sys_kv_store WHERE key = ANY(${deletes}::text[])
              `;
            }
          } catch (err) {
            console.error('[Baileys PG Auth] Error en keys.set:', err);
          }
        },
      },
    },
    saveCreds: async () => {
      try {
        await writeSingle('creds.json', creds);
      } catch (err) {
        console.error('[Baileys PG Auth] Error en saveCreds:', err);
      }
    },
  };
}
