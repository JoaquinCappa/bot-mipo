export function esTelefonoPlaceholder(input?: string | null): boolean {
  if (!input) return false;
  return input.startsWith('invitado_') || input.startsWith('lid_');
}

/**
 * Normaliza un JID o número telefónico a dígitos puros E.164 sin '+'
 * Ej: "5492615551234:14@s.whatsapp.net" -> "5492615551234"
 */
export function normalizarTelefono(input: string): string {
  const withoutDomain = input.split('@')[0] ?? input;
  const withoutDevice = withoutDomain.split(':')[0] ?? withoutDomain;
  return withoutDevice.replace(/\D/g, '');
}

/**
 * Conserva identificadores placeholder internos ("invitado_...", "lid_...") sin quitarles el prefijo
 * y normaliza a dígitos cualquier teléfono o JID real.
 */
export function normalizarClaveTelefono(input: string): string {
  const trimmed = input.trim();
  if (esTelefonoPlaceholder(trimmed)) return trimmed;
  return normalizarTelefono(trimmed);
}

/**
 * Normaliza un identificador @lid quitando sufijo de dispositivo
 * Ej: "9988776655:2@lid" -> "9988776655@lid"
 */
export function normalizarLid(jid?: string | null): string | null {
  if (!jid || !jid.endsWith('@lid')) return null;
  const base = (jid.split('@')[0] ?? '').split(':')[0] ?? '';
  return base ? `${base}@lid` : null;
}

export function esJidTelefono(jid?: string | null): boolean {
  if (!jid) return false;
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@c.us');
}

export function telefonoToJid(telefono: string): string {
  const clean = normalizarTelefono(telefono);
  return `${clean}@s.whatsapp.net`;
}

export function formatearFechaHoraAR(date: Date): string {
  return new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Mendoza',
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatearMonedaARS(monto: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(monto);
}
