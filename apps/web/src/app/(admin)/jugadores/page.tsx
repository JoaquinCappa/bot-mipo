'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, ShieldAlert, Sparkles, UserCheck, Users } from 'lucide-react';
import type {
  EtiquetaJugador,
  FormatoJuego,
  JugadorDTO,
  UpdateJugadorInput,
} from '@mi-potrero/shared';
import { api } from '@/lib/api';
import {
  JugadoresFilters,
  type ConfiabilidadTier,
} from '@/components/jugadores/JugadoresFilters';
import { JugadoresTable } from '@/components/jugadores/JugadoresTable';

export default function JugadoresCrmPage() {
  const [jugadores, setJugadores] = useState<JugadorDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [formato, setFormato] = useState<FormatoJuego | ''>('');
  const [etiqueta, setEtiqueta] = useState<EtiquetaJugador | ''>('');
  const [confiabilidadTier, setConfiabilidadTier] =
    useState<ConfiabilidadTier>('todas');

  const cargarJugadores = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.listarJugadores({
        formato,
        etiqueta,
        search,
      });
      setJugadores(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo cargar el padrón de jugadores'
      );
    } finally {
      setLoading(false);
    }
  }, [formato, etiqueta, search]);

  useEffect(() => {
    const debounce = setTimeout(() => {
      void cargarJugadores();
    }, 200);
    return () => clearTimeout(debounce);
  }, [cargarJugadores]);

  const jugadoresFiltrados = useMemo(() => {
    return jugadores.filter((j) => {
      if (confiabilidadTier === 'alta') return j.confiabilidad >= 85;
      if (confiabilidadTier === 'media') {
        return j.confiabilidad >= 60 && j.confiabilidad < 85;
      }
      if (confiabilidadTier === 'baja') return j.confiabilidad < 60;
      return true;
    });
  }, [jugadores, confiabilidadTier]);

  async function handleUpdateJugador(id: string, input: UpdateJugadorInput) {
    await api.actualizarJugador(id, input);
    await cargarJugadores();
  }

  const totalCumplidores = jugadores.filter(
    (j) => j.etiqueta === 'cumplidor'
  ).length;
  const totalNuevos = jugadores.filter((j) => j.etiqueta === 'nuevo').length;
  const totalAlertas = jugadores.filter(
    (j) => j.etiqueta === 'advertido' || j.etiqueta === 'lista_negra'
  ).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            CRM de Jugadores
          </h1>
          <p className="text-sm text-slate-500">
            Historial automático de asistencias, penalizaciones por bajas tardías (&lt;24h) y segmentación por formato.
          </p>
        </div>

        <button
          type="button"
          onClick={cargarJugadores}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium px-3.5 py-2 text-xs shadow-sm self-start sm:self-auto"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Actualizar padrón
        </button>
      </div>

      {/* Mini KPIs CRM */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-bold text-slate-900">
              {jugadores.length}
            </div>
            <div className="text-xs text-slate-500">Total registrados</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <UserCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-bold text-emerald-700">
              {totalCumplidores}
            </div>
            <div className="text-xs text-slate-500">Cumplidores</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-bold text-blue-700">{totalNuevos}</div>
            <div className="text-xs text-slate-500">Nuevos</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-bold text-rose-600">
              {totalAlertas}
            </div>
            <div className="text-xs text-slate-500">Advertidos / Bloqueados</div>
          </div>
        </div>
      </div>

      <JugadoresFilters
        search={search}
        onSearchChange={setSearch}
        formato={formato}
        onFormatoChange={setFormato}
        confiabilidadTier={confiabilidadTier}
        onConfiabilidadTierChange={setConfiabilidadTier}
        etiqueta={etiqueta}
        onEtiquetaChange={setEtiqueta}
      />

      {error && (
        <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {loading && jugadores.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
          Cargando CRM de jugadores...
        </div>
      ) : (
        <JugadoresTable
          jugadores={jugadoresFiltrados}
          onUpdate={handleUpdateJugador}
        />
      )}
    </div>
  );
}
