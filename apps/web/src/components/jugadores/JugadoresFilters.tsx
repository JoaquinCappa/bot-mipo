'use client';

import { Filter, Search } from 'lucide-react';
import type { EtiquetaJugador, FormatoJuego } from '@mi-potrero/shared';

export type ConfiabilidadTier = 'todas' | 'alta' | 'media' | 'baja';

interface JugadoresFiltersProps {
  search: string;
  onSearchChange: (v: string) => void;
  formato: FormatoJuego | '';
  onFormatoChange: (v: FormatoJuego | '') => void;
  confiabilidadTier: ConfiabilidadTier;
  onConfiabilidadTierChange: (v: ConfiabilidadTier) => void;
  etiqueta: EtiquetaJugador | '';
  onEtiquetaChange: (v: EtiquetaJugador | '') => void;
}

export function JugadoresFilters({
  search,
  onSearchChange,
  formato,
  onFormatoChange,
  confiabilidadTier,
  onConfiabilidadTierChange,
  etiqueta,
  onEtiquetaChange,
}: JugadoresFiltersProps) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col lg:flex-row items-stretch lg:items-center gap-3">
      <div className="relative flex-1">
        <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Buscar por nombre o teléfono..."
          className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 mr-1">
          <Filter className="h-3.5 w-3.5" /> Filtros:
        </div>

        {/* Filtro Formato */}
        <select
          value={formato}
          onChange={(e) => onFormatoChange(e.target.value as FormatoJuego | '')}
          className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        >
          <option value="">Formato: Todos (F5 y F7)</option>
          <option value="F5">Solo F5</option>
          <option value="F7">Solo F7</option>
        </select>

        {/* Filtro Confiabilidad */}
        <select
          value={confiabilidadTier}
          onChange={(e) =>
            onConfiabilidadTierChange(e.target.value as ConfiabilidadTier)
          }
          className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        >
          <option value="todas">Confiabilidad: Todas</option>
          <option value="alta">Alta (≥ 85%)</option>
          <option value="media">Media (60% – 84%)</option>
          <option value="baja">Baja (&lt; 60%)</option>
        </select>

        {/* Filtro Etiqueta */}
        <select
          value={etiqueta}
          onChange={(e) =>
            onEtiquetaChange(e.target.value as EtiquetaJugador | '')
          }
          className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        >
          <option value="">Etiqueta: Todas</option>
          <option value="cumplidor">Cumplidor</option>
          <option value="nuevo">Nuevo</option>
          <option value="advertido">Advertido</option>
          <option value="lista_negra">Lista negra</option>
        </select>
      </div>
    </div>
  );
}
