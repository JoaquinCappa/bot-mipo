export function formatARS(amount: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatFechaHora(iso: string): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat('es-AR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function buildWhatsAppLink(telefono: string): string | null {
  if (telefono.startsWith('lid_') || telefono.startsWith('invitado_')) return null;
  const clean = telefono.replace(/\D/g, '');
  return clean ? `https://wa.me/${clean}` : null;
}

export function formatTelefonoDisplay(telefono: string): string {
  if (telefono.startsWith('invitado_')) return 'Anotado en lista (sin tel.)';
  if (telefono.startsWith('lid_')) return 'WhatsApp vinculado';
  return telefono;
}

export function toLocalDatetimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
