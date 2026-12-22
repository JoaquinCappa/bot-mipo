import { env } from '../../config/env.js';
import { darDeBajaInscripcion } from '../../modules/inscripciones/inscripciones.service.js';

export async function handleBajaCommand(params: {
  telefono: string | null;
  whatsappLid: string | null;
}): Promise<string> {
  const resultado = await darDeBajaInscripcion({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
  });

  const { inscripcion, partido, esBajaTardia, teniaPagoAprobado } = resultado;
  const cuposStr = `${partido.metricas.cupos_ocupados}/${partido.cupos}`;

  const lineas = [
    `🔄 *Baja procesada* para *${inscripcion.jugador.nombre}*.`,
    `👥 Cupos ahora: *${cuposStr}* (${partido.estado === 'abierto' ? '🟢 hay lugar libre' : partido.estado}).`,
  ];

  if (esBajaTardia) {
    lineas.push(
      `⚠️ *Atención:* Al faltar menos de ${env.HORAS_LIMITE_BAJA}h para el partido, se registró como *baja tardía* en tu historial.`
    );
  } else {
    lineas.push(
      `✅ Avisaste con más de ${env.HORAS_LIMITE_BAJA}h de anticipación (sin penalización).`
    );
  }

  if (teniaPagoAprobado) {
    lineas.push(
      `💬 Como tu pago ya figuraba aprobado, le avisamos al administrador para gestionar tu saldo.`
    );
  }

  return lineas.join('\n');
}
