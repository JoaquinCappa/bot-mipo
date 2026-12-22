import { env } from '../../config/env.js';
import { telefonoToJid } from '../../utils/phone.js';

type WhatsAppSenderFn = (jid: string, text: string) => Promise<boolean>;

let senderFn: WhatsAppSenderFn | null = null;

export function registerWhatsAppSender(fn: WhatsAppSenderFn): void {
  senderFn = fn;
}

export async function notifyPlayerWhatsApp(params: {
  telefono: string;
  whatsappLid?: string | null;
  message: string;
}): Promise<boolean> {
  if (!senderFn) return false;

  // Si el teléfono es sintético de LID ("lid_..."), enviamos directo al JID @lid
  const targetJid =
    params.telefono.startsWith('lid_') && params.whatsappLid
      ? params.whatsappLid
      : telefonoToJid(params.telefono);

  try {
    return await senderFn(targetJid, params.message);
  } catch (err) {
    console.error('[WhatsAppNotifier] Error enviando DM al jugador:', err);
    return false;
  }
}

export async function notifyAdminWhatsApp(message: string): Promise<boolean> {
  if (!senderFn || !env.ADMIN_NOTIFY_PHONE) return false;
  try {
    return await senderFn(telefonoToJid(env.ADMIN_NOTIFY_PHONE), message);
  } catch (err) {
    console.error('[WhatsAppNotifier] Error notificando al admin:', err);
    return false;
  }
}
