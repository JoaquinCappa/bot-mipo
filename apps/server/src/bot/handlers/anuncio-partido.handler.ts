import {
  DEFAULT_CUPOS_POR_FORMATO,
  type CreatePartidoInput,
  type FormatoJuego,
} from '@mi-potrero/shared';
import { prisma } from '../../db/prisma.js';
import {
  crearPartido,
  finalizarPartido,
} from '../../modules/partidos/partidos.service.js';
import { formatearMensajePartido } from '../templates/messages.js';

const DIAS_SEMANA: Record<string, number> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sabado: 6,
};

function quitarTildes(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function capitalizarFrase(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Parsea un anuncio natural de partido escrito en español argentino.
 * Ejemplo: "sábado 19 horas en cancha Mendoza Fútbol a 6000 pesos"
 * Zona horaria fija de referencia: Argentina (UTC-03:00).
 */
export function parsearAnuncioPartido(
  rawTexto: string,
  esComandoExplicito = false,
  nowUtcMs = Date.now()
): CreatePartidoInput | null {
  // Tomar la primera línea significativa para el encabezado del anuncio
  const primeraLinea =
    rawTexto
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';

  if (primeraLinea.length < 10) return null;

  const lineaSinComando = primeraLinea.replace(/^!crear\s+/i, '').trim();
  const norm = quitarTildes(lineaSinComando).toLowerCase();

  // Si NO es comando explícito (!crear), exigir indicador de lugar ("en", "cancha", "complejo", "predio", "club")
  if (
    !esComandoExplicito &&
    !/\b(?:en|cancha|complejo|predio|club)\b/i.test(norm)
  ) {
    return null;
  }

  // 1. Extraer COSTO TURNO opcional (ej: "costo 45000" o "turno 45.000")
  let costoTurno = 0;
  let trabajo = lineaSinComando;

  const costoMatch = trabajo.match(
    /\bcosto(?:\s+(?:del\s+)?turno|\s+cancha)?\s*:?\s*\$?\s*(\d{1,3}(?:\.\d{3})+|\d{4,7})\b/i
  );
  if (costoMatch?.[1]) {
    costoTurno = Number(costoMatch[1].replace(/\./g, ''));
    trabajo = trabajo.replace(costoMatch[0], ' ');
  }

  // 2. Extraer PRECIO POR JUGADOR (ej: "a 6000 pesos", "a $6.000", "$6000", "6000 pesos", "6000 c/u")
  let precioJugador: number | null = null;
  const precioPatrones = [
    /(?:\ba\s+\$?\s*|\$\s*)(\d{1,3}(?:\.\d{3})+|\d{4,6})(?:\s*(?:pesos|ars|c\/u|por\s+jugador|p\/j|cada\s+uno))?\b/i,
    /\b(\d{1,3}(?:\.\d{3})+|\d{4,6})\s*(?:pesos|ars|c\/u|por\s+jugador|p\/j|cada\s+uno)\b/i,
    /\b(\d{1,3}(?:\.\d{3})+|\d{4,6})\s*$/,
  ];

  for (const regex of precioPatrones) {
    const m = trabajo.match(regex);
    if (m?.[1]) {
      const val = Number(m[1].replace(/\./g, ''));
      if (val >= 1000 && val <= 100000) {
        precioJugador = val;
        trabajo = trabajo.replace(m[0], ' ');
        break;
      }
    }
  }

  if (precioJugador === null) return null;

  // 3. Extraer FORMATO (F5 / F7) y CUPOS opcionales
  let formato: FormatoJuego = 'F5';
  const f7Regex = /\b(?:f\s*7|futbol\s*7|fútbol\s*7|7\s*vs\.?\s*7|7v7)\b/i;
  const f5Regex = /\b(?:f\s*5|futbol\s*5|fútbol\s*5|5\s*vs\.?\s*5|5v5)\b/i;

  if (f7Regex.test(trabajo)) {
    formato = 'F7';
    trabajo = trabajo.replace(f7Regex, ' ');
  } else if (f5Regex.test(trabajo)) {
    formato = 'F5';
    trabajo = trabajo.replace(f5Regex, ' ');
  }

  let cupos = DEFAULT_CUPOS_POR_FORMATO[formato];
  const cuposMatch = trabajo.match(
    /\b(\d{1,2})\s*(?:cupos|lugares|jugadores)\b/i
  );
  if (cuposMatch?.[1]) {
    const parsedCupos = Number(cuposMatch[1]);
    if (parsedCupos >= 4 && parsedCupos <= 30) {
      cupos = parsedCupos;
    }
    trabajo = trabajo.replace(cuposMatch[0], ' ');
  }

  // 4. Extraer HORA (ej: "a las 19:30 hs", "19 horas", "21hs", "20:30")
  let targetHour: number | null = null;
  let targetMinute = 0;

  const horaPatrones: Array<{ regex: RegExp; hasMinutesGroup: boolean }> = [
    {
      regex:
        /(?:\ba\s+las\s+)?\b([01]?\d|2[0-3])(?:[:\.]([0-5]\d))?\s*(?:hs\.?|horas?|hrs\.?)\b/i,
      hasMinutesGroup: true,
    },
    {
      regex: /(?:\ba\s+las\s+)?\b([01]?\d|2[0-3]):([0-5]\d)\b/i,
      hasMinutesGroup: true,
    },
    {
      regex: /\ba\s+las\s+([01]?\d|2[0-3])\b/i,
      hasMinutesGroup: false,
    },
  ];

  for (const { regex, hasMinutesGroup } of horaPatrones) {
    const m = trabajo.match(regex);
    if (m?.[1]) {
      targetHour = Number(m[1]);
      targetMinute = hasMinutesGroup && m[2] ? Number(m[2]) : 0;
      trabajo = trabajo.replace(m[0], ' ');
      break;
    }
  }

  if (targetHour === null) return null;

  // 5. Extraer DÍA / FECHA con reloj de Argentina (UTC-3 fijo todo el año)
  const AR_OFFSET_MS = -3 * 60 * 60 * 1000;
  const arNow = new Date(nowUtcMs + AR_OFFSET_MS);
  const arYear = arNow.getUTCFullYear();
  const arMonth = arNow.getUTCMonth();
  const arDate = arNow.getUTCDate();
  const arWeekday = arNow.getUTCDay();
  const arMinutesNow = arNow.getUTCHours() * 60 + arNow.getUTCMinutes();

  let fechaUtcMs: number | null = null;

  // 5a. ¿Tiene fecha explícita DD/MM? (y opcionalmente día de semana delante)
  const fechaExplicitaMatch = trabajo.match(
    /(?:\b(?:el\s+)?(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\s+)?\b([0-3]?\d)\/([01]?\d)(?:\/(\d{2,4}))?\b/i
  );

  if (fechaExplicitaMatch?.[1] && fechaExplicitaMatch?.[2]) {
    const dd = Number(fechaExplicitaMatch[1]);
    const mm = Number(fechaExplicitaMatch[2]) - 1;
    let yyyy = arYear;
    if (fechaExplicitaMatch[3]) {
      const rawY = Number(fechaExplicitaMatch[3]);
      yyyy = rawY < 100 ? 2000 + rawY : rawY;
    } else {
      const candidateMs = Date.UTC(yyyy, mm, dd, targetHour + 3, targetMinute);
      if (candidateMs < nowUtcMs - 12 * 60 * 60 * 1000) {
        yyyy += 1;
      }
    }
    fechaUtcMs = Date.UTC(yyyy, mm, dd, targetHour + 3, targetMinute, 0, 0);
    trabajo = trabajo.replace(fechaExplicitaMatch[0], ' ');
  } else {
    // 5b. Palabras relativas (pasado mañana, mañana, hoy) o día de la semana
    const relPasadoManana = /\bpasado\s+ma[ñn]ana\b/i;
    const relManana = /\bma[ñn]ana\b/i;
    const relHoy = /\bhoy\b/i;
    const diaSemanaRegex =
      /\b(?:el\s+|este\s+)?(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\b/i;

    let daysToAdd: number | null = null;

    if (relPasadoManana.test(trabajo)) {
      daysToAdd = 2;
      trabajo = trabajo.replace(relPasadoManana, ' ');
    } else if (relManana.test(trabajo)) {
      daysToAdd = 1;
      trabajo = trabajo.replace(relManana, ' ');
    } else if (relHoy.test(trabajo)) {
      daysToAdd = 0;
      trabajo = trabajo.replace(relHoy, ' ');
    } else {
      const dm = trabajo.match(diaSemanaRegex);
      if (dm?.[1]) {
        const key = quitarTildes(dm[1]).toLowerCase();
        const targetDow = DIAS_SEMANA[key];
        if (targetDow !== undefined) {
          let diff = (targetDow - arWeekday + 7) % 7;
          if (diff === 0 && targetHour * 60 + targetMinute <= arMinutesNow) {
            diff = 7;
          }
          daysToAdd = diff;
          trabajo = trabajo.replace(dm[0], ' ');
        }
      }
    }

    if (daysToAdd === null) return null;

    fechaUtcMs = Date.UTC(
      arYear,
      arMonth,
      arDate + daysToAdd,
      targetHour + 3,
      targetMinute,
      0,
      0
    );
  }

  // 6. Extraer CANCHA limpiando conectores y palabras introductorias sobrantes
  let canchaLimpia = trabajo
    .replace(
      /^\s*(?:che\s+|muchachos\s+|gente\s+|chicos\s+)?(?:hay\s+partido|partido|sale\s+partido|armamos\s+partido|jugamos|turno|futbol|fútbol)\b[\s,:\-]*/i,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();

  // Si quedó "en cancha Mendoza Fútbol" o "cancha Mendoza Fútbol en ...", tomar desde "en " si aparece
  const enMatch = canchaLimpia.match(/\ben\s+(.+)$/i);
  if (enMatch?.[1]) {
    canchaLimpia = enMatch[1].trim();
  }

  // Limpiar signos sueltos o preposiciones residuales en los bordes
  canchaLimpia = canchaLimpia
    .replace(/^[\s,.\-:;()]+|[\s,.\-:;()]+$/g, '')
    .replace(/^(?:la\s+|el\s+)(?=cancha\b|complejo\b)/i, '')
    .replace(/\s+(?:a|por|de|el|la)$/i, '')
    .trim();

  if (canchaLimpia.length < 3) {
    return null;
  }

  return {
    fecha_hora: new Date(fechaUtcMs).toISOString(),
    cancha: capitalizarFrase(canchaLimpia),
    formato,
    cupos,
    costo_turno: costoTurno,
    precio_jugador: precioJugador,
  };
}

/**
 * Cierra partidos abiertos anteriores y crea el nuevo partido anunciado por Mi Potrero,
 * devolviendo el mensaje con la lista numerada lista para ir llenándose.
 */
export async function crearPartidoDesdeAnuncioWhatsApp(
  input: CreatePartidoInput
): Promise<string> {
  // Cerrar partidos abiertos previos para que este nuevo turno sea el único partido activo
  const abiertosPrevios = await prisma.partido.findMany({
    where: { estado: { in: ['abierto', 'completo'] } },
    include: { inscripciones: true },
  });

  const ahora = Date.now();
  for (const prev of abiertosPrevios) {
    const activasCount = prev.inscripciones.filter((i) => i.activa).length;
    if (prev.fecha_hora.getTime() <= ahora && activasCount > 0) {
      await finalizarPartido(prev.id).catch(() => {});
    } else {
      await prisma.partido.update({
        where: { id: prev.id },
        data: { estado: activasCount > 0 ? 'finalizado' : 'cancelado' },
      });
    }
  }

  const nuevoPartido = await crearPartido(input);

  return [
    `✅ *¡Partido armado!* Ya está abierta la lista para anotarse:`,
    '',
    formatearMensajePartido(nuevoPartido),
  ].join('\n');
}
