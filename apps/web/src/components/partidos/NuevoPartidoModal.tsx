'use client';

import { useState } from 'react';
import { CalendarPlus, X } from 'lucide-react';
import {
  DEFAULT_CUPOS_POR_FORMATO,
  type CreatePartidoInput,
  type FormatoJuego,
} from '@mi-potrero/shared';
import { formatARS, toLocalDatetimeInputValue } from '@/lib/format';

interface NuevoPartidoModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (input: CreatePartidoInput) => Promise<void>;
}

export function NuevoPartidoModal({
  open,
  onClose,
  onCreate,
}: NuevoPartidoModalProps) {
  const defaultDate = new Date(Date.now() + 48 * 60 * 60 * 1000);
  defaultDate.setMinutes(0, 0, 0);
  defaultDate.setHours(21);

  const [cancha, setCancha] = useState('El Potrero Mendoza - Cancha 1');
  const [fechaHoraLocal, setFechaHoraLocal] = useState(
    toLocalDatetimeInputValue(defaultDate)
  );
  const [formato, setFormato] = useState<FormatoJuego>('F5');
  const [cupos, setCupos] = useState<number>(DEFAULT_CUPOS_POR_FORMATO.F5);
  const [costoTurno, setCostoTurno] = useState<number>(45000);
  const [precioJugador, setPrecioJugador] = useState<number>(6000);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  function handleFormatoChange(nuevoFormato: FormatoJuego) {
    setFormato(nuevoFormato);
    setCupos(DEFAULT_CUPOS_POR_FORMATO[nuevoFormato]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const isoDate = new Date(fechaHoraLocal).toISOString();
      await onCreate({
        cancha,
        fecha_hora: isoDate,
        formato,
        cupos,
        costo_turno: costoTurno,
        precio_jugador: precioJugador,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creando el partido');
    } finally {
      setSaving(false);
    }
  }

  const gananciaProyectada = cupos * precioJugador - costoTurno;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
            <CalendarPlus className="h-5 w-5 text-emerald-600" />
            Programar Nuevo Partido
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Cancha / Complejo
            </label>
            <input
              type="text"
              required
              value={cancha}
              onChange={(e) => setCancha(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Fecha y Hora
              </label>
              <input
                type="datetime-local"
                required
                value={fechaHoraLocal}
                onChange={(e) => setFechaHoraLocal(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Formato
                </label>
                <select
                  value={formato}
                  onChange={(e) =>
                    handleFormatoChange(e.target.value as FormatoJuego)
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="F5">F5</option>
                  <option value="F7">F7</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Cupos
                </label>
                <input
                  type="number"
                  min={2}
                  max={30}
                  required
                  value={cupos}
                  onChange={(e) => setCupos(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Costo del Turno (ARS)
              </label>
              <input
                type="number"
                min={0}
                step={500}
                required
                value={costoTurno}
                onChange={(e) => setCostoTurno(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Precio por Jugador (ARS)
              </label>
              <input
                type="number"
                min={0}
                step={500}
                required
                value={precioJugador}
                onChange={(e) => setPrecioJugador(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 flex items-center justify-between text-xs">
            <span className="text-slate-600">
              Ganancia neta proyectada a cancha llena ({cupos} ×{' '}
              {formatARS(precioJugador)}):
            </span>
            <span
              className={`font-bold text-sm ${
                gananciaProyectada >= 0 ? 'text-emerald-700' : 'text-rose-600'
              }`}
            >
              {gananciaProyectada > 0 ? '+' : ''}
              {formatARS(gananciaProyectada)}
            </span>
          </div>

          {error && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white shadow-sm"
            >
              {saving ? 'Creando...' : 'Publicar Partido'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
