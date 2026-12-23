'use client';

import {
  AlertCircle,
  Banknote,
  Percent,
  Receipt,
  TrendingUp,
} from 'lucide-react';
import type { PartidoDetalleDTO } from '@mi-potrero/shared';
import { formatARS } from '@/lib/format';

export function PartidoKpiCards({
  partido,
  onEditCostoTurno,
}: {
  partido: PartidoDetalleDTO;
  onEditCostoTurno?: () => void;
}) {
  const { metricas } = partido;
  const cuposLibres = Math.max(0, metricas.cupos_totales - metricas.cupos_ocupados);
  const gananciaPositiva = metricas.ganancia_neta >= 0;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {/* 1. Ocupación % */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Ocupación
          </span>
          <div className="h-8 w-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Percent className="h-4 w-4" />
          </div>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-3xl font-bold text-slate-900">
            {metricas.ocupacion_porcentaje}%
          </span>
          <span className="text-sm font-medium text-slate-500">
            ({metricas.cupos_ocupados}/{metricas.cupos_totales} cupos)
          </span>
        </div>
        <div className="mt-3 w-full h-2 rounded-full bg-slate-100 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${
              metricas.ocupacion_porcentaje >= 100
                ? 'bg-emerald-600'
                : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, metricas.ocupacion_porcentaje)}%` }}
          />
        </div>
        <p className="mt-2 text-xs text-slate-500">
          {cuposLibres === 0
            ? 'Cancha completa'
            : `Quedan ${cuposLibres} ${cuposLibres === 1 ? 'lugar libre' : 'lugares libres'}`}
        </p>
      </div>

      {/* 2. Cobrado Confirmado */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Cobrado Confirmado
          </span>
          <div className="h-8 w-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
            <Banknote className="h-4 w-4" />
          </div>
        </div>
        <div className="text-3xl font-bold text-slate-900">
          {formatARS(metricas.cobrado_confirmado)}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
            {metricas.pagados_count} pagados
          </span>
          {metricas.por_revisar_count > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
              <AlertCircle className="h-3 w-3" />
              {metricas.por_revisar_count} por revisar
            </span>
          )}
          <span className="text-slate-500">
            {metricas.pendientes_count} pend.
          </span>
        </div>
      </div>

      {/* 3. Costo Turno */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Costo del Turno
          </span>
          <div className="flex items-center gap-1.5">
            {onEditCostoTurno && (
              <button
                type="button"
                onClick={onEditCostoTurno}
                className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-md transition-colors"
              >
                Editar costo
              </button>
            )}
            <div className="h-8 w-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center">
              <Receipt className="h-4 w-4" />
            </div>
          </div>
        </div>
        <div className="text-3xl font-bold text-slate-900">
          {formatARS(metricas.costo_turno)}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Precio por jugador:{' '}
          <span className="font-semibold text-slate-700">
            {formatARS(partido.precio_jugador)}
          </span>
        </p>
      </div>

      {/* 4. Ganancia Neta (Cobrado - Costo Turno) */}
      <div
        className={`rounded-2xl border p-5 shadow-sm ${
          gananciaPositiva
            ? 'bg-emerald-50/60 border-emerald-200'
            : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Ganancia Neta Real
          </span>
          <div
            className={`h-8 w-8 rounded-lg flex items-center justify-center ${
              gananciaPositiva
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-rose-50 text-rose-600'
            }`}
          >
            <TrendingUp className="h-4 w-4" />
          </div>
        </div>
        <div
          className={`text-3xl font-bold ${
            gananciaPositiva ? 'text-emerald-700' : 'text-rose-600'
          }`}
        >
          {metricas.ganancia_neta > 0 ? '+' : ''}
          {formatARS(metricas.ganancia_neta)}
        </div>
        <p className="mt-2 text-xs text-slate-600">
          Cancha llena (100%):{' '}
          <span className="font-semibold text-slate-800">
            {metricas.ganancia_proyectada > 0 ? '+' : ''}
            {formatARS(metricas.ganancia_proyectada)}
          </span>
        </p>
      </div>
    </div>
  );
}
