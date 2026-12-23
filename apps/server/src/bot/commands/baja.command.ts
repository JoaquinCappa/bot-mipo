import { env } from '../../config/env.js';
import { darDeBajaInscripcion } from '../../modules/inscripciones/inscripciones.service.js';
import { formatearMensajePartido } from '../templates/messages.js';

export async function handleBajaCommand(params: {
  telefono: string | null;
  whatsappLid: string | null;
}): Promise<string> {
  const resultado = await darDeBajaInscripcion({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
  });

  const { inscripcion, partido, esBajaTardia, teniaPagoAprobado } = resultado;

  const lineas = [`🔄 *Baja registrada:* se liberó el lugar de *${inscripcion.jugador.nombre}*.`];

  if (esBajaTardia) {
    lineas.push(
      `⚠️ _Al faltar menos de ${env.HORAS_LIMITE_BAJA}h para el partido, sumó 1 baja tardía en el historial._`
    );
  } else {
    lineas.push(
      `✅ _Avisó con más de ${env.HORAS_LIMITE_BAJA}h de anticipación (sin penalización)._`
    );
  }

  if (teniaPagoAprobado) {
    lineas.push(
      `💬 _Se avisó al administrador para gestionar la seña abonada._`
    );
  }

  lineas.push('', formatearMensajePartido(partido));

  return lineas.join('\n');
}
