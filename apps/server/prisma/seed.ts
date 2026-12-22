import fs from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env.js';

const prisma = new PrismaClient();

function generarPdfComprobanteDemo(): Buffer {
  const streamContent = [
    'BT',
    '/F1 18 Tf',
    '50 740 Td',
    '(COMPROBANTE DE TRANSFERENCIA) Tj',
    '/F1 12 Tf',
    '0 -35 Td',
    '(Destino: Mi Potrero Futbol - Alias: mipotrero.futbol.mp) Tj',
    '0 -22 Td',
    '(Remitente: Lucas Gomez - Tel: 5492615001003) Tj',
    '0 -22 Td',
    '(Importe transferido: $ 6.000 ARS) Tj',
    '0 -22 Td',
    '(Concepto: Seña / Turno Sintetico Mi Potrero) Tj',
    '0 -22 Td',
    '(Operacion Nro: MP-20261222-984120) Tj',
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'latin1')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

async function main() {
  console.log('🌱 Sembrando datos iniciales de Mi Potrero...');

  await fs.mkdir(env.STORAGE_DIR, { recursive: true });
  const demoFilename = 'demo_comprobante_lucas.pdf';
  await fs.writeFile(
    path.join(env.STORAGE_DIR, demoFilename),
    generarPdfComprobanteDemo()
  );

  const jugadoresSeed = [
    {
      telefono: '5492615001001',
      nombre: 'Joaquín (Capitán)',
      formato: 'F5' as const,
      asistencias: 14,
      bajas_tardias: 0,
      etiqueta: 'cumplidor' as const,
    },
    {
      telefono: '5492615001002',
      nombre: 'Matías Armani',
      formato: 'F5' as const,
      asistencias: 11,
      bajas_tardias: 0,
      etiqueta: 'cumplidor' as const,
    },
    {
      telefono: '5492615001003',
      nombre: 'Lucas Gómez',
      formato: 'F7' as const,
      asistencias: 6,
      bajas_tardias: 2,
      etiqueta: 'advertido' as const,
    },
    {
      telefono: '5492615001004',
      nombre: 'Nicolás Sosa',
      formato: 'F5' as const,
      asistencias: 1,
      bajas_tardias: 0,
      etiqueta: 'nuevo' as const,
    },
    {
      telefono: '5492615001005',
      nombre: 'Franco Pereyra',
      formato: 'F7' as const,
      asistencias: 9,
      bajas_tardias: 1,
      etiqueta: 'cumplidor' as const,
    },
    {
      telefono: '5492615001006',
      nombre: 'Tomás Quiroga',
      formato: 'F5' as const,
      asistencias: 2,
      bajas_tardias: 4,
      etiqueta: 'lista_negra' as const,
    },
  ];

  const jugadoresCreados = [];
  for (const j of jugadoresSeed) {
    const record = await prisma.jugador.upsert({
      where: { telefono: j.telefono },
      update: {
        nombre: j.nombre,
        formato: j.formato,
        asistencias: j.asistencias,
        bajas_tardias: j.bajas_tardias,
        etiqueta: j.etiqueta,
      },
      create: j,
    });
    jugadoresCreados.push(record);
  }

  const partidoAbierto = await prisma.partido.findFirst({
    where: { estado: { in: ['abierto', 'completo'] } },
  });

  if (!partidoAbierto) {
    const fechaTurno = new Date(Date.now() + 48 * 60 * 60 * 1000);
    fechaTurno.setMinutes(0, 0, 0);
    fechaTurno.setHours(21);

    const partido = await prisma.partido.create({
      data: {
        fecha_hora: fechaTurno,
        cancha: 'El Potrero Mendoza - Cancha 1 (Sintético)',
        formato: 'F5',
        cupos: 10,
        costo_turno: 45000,
        precio_jugador: 6000,
        estado: 'abierto',
      },
    });

    await prisma.inscripcion.createMany({
      data: [
        {
          partido_id: partido.id,
          jugador_id: jugadoresCreados[0]!.id,
          estado_pago: 'pagado',
          activa: true,
        },
        {
          partido_id: partido.id,
          jugador_id: jugadoresCreados[1]!.id,
          estado_pago: 'pagado',
          activa: true,
        },
        {
          partido_id: partido.id,
          jugador_id: jugadoresCreados[2]!.id,
          estado_pago: 'por_revisar',
          comprobante_url: `/api/comprobantes/${demoFilename}`,
          activa: true,
        },
        {
          partido_id: partido.id,
          jugador_id: jugadoresCreados[3]!.id,
          estado_pago: 'pendiente',
          activa: true,
        },
      ],
    });

    console.log(`✅ Partido demo creado: ${partido.cancha} (${partido.id})`);
  } else {
    console.log(`ℹ️ Ya existe un partido activo (${partidoAbierto.id}), omitiendo creación de partido demo.`);
  }

  console.log('✅ Seed finalizado correctamente.');
}

main()
  .catch((err) => {
    console.error('❌ Error en seed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
