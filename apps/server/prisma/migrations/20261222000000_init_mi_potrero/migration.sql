-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "formato_juego" AS ENUM ('F5', 'F7');

-- CreateEnum
CREATE TYPE "etiqueta_jugador" AS ENUM ('nuevo', 'cumplidor', 'advertido', 'lista_negra');

-- CreateEnum
CREATE TYPE "estado_partido" AS ENUM ('abierto', 'completo', 'finalizado', 'cancelado');

-- CreateEnum
CREATE TYPE "estado_pago" AS ENUM ('pendiente', 'por_revisar', 'pagado');

-- CreateTable
CREATE TABLE "jugadores" (
    "id" UUID NOT NULL,
    "telefono" VARCHAR(30) NOT NULL,
    "whatsapp_lid" VARCHAR(60),
    "nombre" VARCHAR(120) NOT NULL,
    "formato" "formato_juego" NOT NULL DEFAULT 'F5',
    "asistencias" INTEGER NOT NULL DEFAULT 0,
    "bajas_tardias" INTEGER NOT NULL DEFAULT 0,
    "etiqueta" "etiqueta_jugador" NOT NULL DEFAULT 'nuevo',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "jugadores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partidos" (
    "id" UUID NOT NULL,
    "fecha_hora" TIMESTAMPTZ(6) NOT NULL,
    "cancha" VARCHAR(150) NOT NULL,
    "formato" "formato_juego" NOT NULL,
    "cupos" INTEGER NOT NULL,
    "costo_turno" DECIMAL(10,2) NOT NULL,
    "precio_jugador" DECIMAL(10,2) NOT NULL,
    "estado" "estado_partido" NOT NULL DEFAULT 'abierto',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "partidos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inscripciones" (
    "id" UUID NOT NULL,
    "partido_id" UUID NOT NULL,
    "jugador_id" UUID NOT NULL,
    "estado_pago" "estado_pago" NOT NULL DEFAULT 'pendiente',
    "comprobante_url" TEXT,
    "activa" BOOLEAN NOT NULL DEFAULT true,
    "baja_at" TIMESTAMPTZ(6),
    "fue_baja_tardia" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inscripciones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "jugadores_telefono_key" ON "jugadores"("telefono");

-- CreateIndex
CREATE UNIQUE INDEX "jugadores_whatsapp_lid_key" ON "jugadores"("whatsapp_lid");

-- CreateIndex
CREATE INDEX "jugadores_formato_etiqueta_idx" ON "jugadores"("formato", "etiqueta");

-- CreateIndex
CREATE INDEX "partidos_estado_fecha_hora_idx" ON "partidos"("estado", "fecha_hora");

-- CreateIndex
CREATE INDEX "inscripciones_partido_id_activa_idx" ON "inscripciones"("partido_id", "activa");

-- CreateIndex
CREATE INDEX "inscripciones_jugador_id_activa_idx" ON "inscripciones"("jugador_id", "activa");

-- CreateIndex
CREATE UNIQUE INDEX "inscripciones_partido_id_jugador_id_key" ON "inscripciones"("partido_id", "jugador_id");

-- AddForeignKey
ALTER TABLE "inscripciones" ADD CONSTRAINT "inscripciones_partido_id_fkey" FOREIGN KEY ("partido_id") REFERENCES "partidos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inscripciones" ADD CONSTRAINT "inscripciones_jugador_id_fkey" FOREIGN KEY ("jugador_id") REFERENCES "jugadores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

