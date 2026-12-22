'use client';

import { useState } from 'react';
import { Check, Edit3, MessageCircle, X } from 'lucide-react';
import type {
  EtiquetaJugador,
  FormatoJuego,
  JugadorDTO,
  UpdateJugadorInput,
} from '@mi-potrero/shared';
import { buildWhatsAppLink, formatTelefonoDisplay } from '@/lib/format';

interface JugadoresTableProps {
  jugadores: JugadorDTO[];
  onUpdate: (id: string, input: UpdateJugadorInput) => Promise<void>;
}

const ETIQUETA_STYLES: Record<EtiquetaJugador, string> = {
  cumplidor: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  nuevo: 'bg-blue-50 text-blue-700 border-blue-200',
  advertido: 'bg-amber-100 text-amber-800 border-amber-200',
  lista_negra: 'bg-rose-100 text-rose-800 border-rose-200',
};

const ETIQUETA_LABELS: Record<EtiquetaJugador, string> = {
  cumplidor: 'Cumplidor',
  nuevo: 'Nuevo',
  advertido: 'Advertido',
  lista_negra: 'Lista negra',
};

export function JugadoresTable({ jugadores, onUpdate }: JugadoresTableProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNombre, setEditNombre] = useState('');
  const [editFormato, setEditFormato] = useState<FormatoJuego>('F5');
  const [editEtiqueta, setEditEtiqueta] = useState<EtiquetaJugador>('nuevo');
  const [saving, setSaving] = useState(false);

  function startEditing(j: JugadorDTO) {
    setEditingId(j.id);
    setEditNombre(j.nombre);
    setEditFormato(j.formato);
    setEditEtiqueta(j.etiqueta);
  }

  async function saveEdit(id: string) {
    setSaving(true);
    try {
      await onUpdate(id, {
        nombre: editNombre.trim(),
        formato: editFormato,
        etiqueta: editEtiqueta,
      });
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="py-3 px-4">Jugador</th>
              <th className="py-3 px-4">Formato</th>
              <th className="py-3 px-4">Asistencias</th>
              <th className="py-3 px-4">Bajas Tardías</th>
              <th className="py-3 px-4">Confiabilidad</th>
              <th className="py-3 px-4">Etiqueta</th>
              <th className="py-3 px-4 text-right">Edición</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {jugadores.map((j) => {
              const isEditing = editingId === j.id;
              const waUrl = buildWhatsAppLink(j.telefono);

              return (
                <tr key={j.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-3.5 px-4">
                    {isEditing ? (
                      <input
                        type="text"
                        value={editNombre}
                        onChange={(e) => setEditNombre(e.target.value)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 text-sm w-full max-w-[200px]"
                      />
                    ) : (
                      <div className="font-semibold text-slate-900">
                        {j.nombre}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                      <span>{formatTelefonoDisplay(j.telefono)}</span>
                      {waUrl && (
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-emerald-600 hover:text-emerald-700 font-medium"
                        >
                          <MessageCircle className="h-3 w-3" /> WhatsApp
                        </a>
                      )}
                    </div>
                  </td>

                  <td className="py-3.5 px-4">
                    {isEditing ? (
                      <select
                        value={editFormato}
                        onChange={(e) =>
                          setEditFormato(e.target.value as FormatoJuego)
                        }
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs bg-white"
                      >
                        <option value="F5">F5</option>
                        <option value="F7">F7</option>
                      </select>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold bg-slate-100 text-slate-800">
                        {j.formato}
                      </span>
                    )}
                  </td>

                  <td className="py-3.5 px-4 font-semibold text-slate-800">
                    {j.asistencias}
                  </td>

                  <td className="py-3.5 px-4">
                    <span
                      className={`font-semibold ${
                        j.bajas_tardias > 0 ? 'text-rose-600' : 'text-slate-500'
                      }`}
                    >
                      {j.bajas_tardias}
                    </span>
                  </td>

                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-2.5 min-w-[130px]">
                      <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            j.confiabilidad >= 85
                              ? 'bg-emerald-500'
                              : j.confiabilidad >= 60
                                ? 'bg-amber-500'
                                : 'bg-rose-500'
                          }`}
                          style={{ width: `${j.confiabilidad}%` }}
                        />
                      </div>
                      <span className="text-xs font-bold text-slate-700 w-10 text-right">
                        {j.confiabilidad}%
                      </span>
                    </div>
                  </td>

                  <td className="py-3.5 px-4">
                    {isEditing ? (
                      <select
                        value={editEtiqueta}
                        onChange={(e) =>
                          setEditEtiqueta(e.target.value as EtiquetaJugador)
                        }
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs bg-white"
                      >
                        <option value="nuevo">Nuevo</option>
                        <option value="cumplidor">Cumplidor</option>
                        <option value="advertido">Advertido</option>
                        <option value="lista_negra">Lista negra</option>
                      </select>
                    ) : (
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                          ETIQUETA_STYLES[j.etiqueta]
                        }`}
                      >
                        {ETIQUETA_LABELS[j.etiqueta]}
                      </span>
                    )}
                  </td>

                  <td className="py-3.5 px-4 text-right">
                    {isEditing ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => saveEdit(j.id)}
                          className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                          title="Guardar cambios"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="p-1.5 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"
                          title="Cancelar"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEditing(j)}
                        className="inline-flex items-center gap-1 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 px-2.5 py-1.5 transition-colors"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Editar
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}

            {jugadores.length === 0 && (
              <tr>
                <td
                  colSpan={7}
                  className="py-10 text-center text-sm text-slate-500"
                >
                  No se encontraron jugadores con los filtros seleccionados.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
