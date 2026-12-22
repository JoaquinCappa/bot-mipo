'use client';

import { useState } from 'react';
import { Check, ExternalLink, FileText, X, XCircle } from 'lucide-react';
import type { InscripcionDTO } from '@mi-potrero/shared';
import { resolveComprobanteProxyUrl } from '@/lib/api';

interface ComprobanteModalProps {
  inscripcion: InscripcionDTO | null;
  onClose: () => void;
  onApprove: (inscripcionId: string) => Promise<void>;
  onReject: (inscripcionId: string, motivo?: string) => Promise<void>;
}

export function ComprobanteModal({
  inscripcion,
  onClose,
  onApprove,
  onReject,
}: ComprobanteModalProps) {
  const [motivoRechazo, setMotivoRechazo] = useState('');
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  if (!inscripcion) return null;

  const proxyUrl = resolveComprobanteProxyUrl(inscripcion.comprobante_url);
  const isPdf = Boolean(proxyUrl?.toLowerCase().endsWith('.pdf'));

  async function handleApproveClick() {
    if (!inscripcion) return;
    setSubmitting(true);
    try {
      await onApprove(inscripcion.id);
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRejectConfirm() {
    if (!inscripcion) return;
    setSubmitting(true);
    try {
      await onReject(inscripcion.id, motivoRechazo.trim() || undefined);
      setShowRejectInput(false);
      setMotivoRechazo('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
              <FileText className="h-4 w-4 text-emerald-600" />
              Comprobante de {inscripcion.jugador.nombre}
            </h3>
            <p className="text-xs text-slate-500">
              Tel: {inscripcion.jugador.telefono} • Estado actual:{' '}
              <span className="font-semibold uppercase">
                {inscripcion.estado_pago.replace('_', ' ')}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {proxyUrl && (
              <a
                href={proxyUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 px-2.5 py-1.5 rounded-lg bg-emerald-50"
              >
                Abrir aparte <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-100 p-4 flex items-center justify-center min-h-[340px]">
          {!proxyUrl ? (
            <p className="text-sm text-slate-500">
              Esta inscripción no tiene archivo adjunto.
            </p>
          ) : isPdf ? (
            <iframe
              src={proxyUrl}
              title={`Comprobante PDF ${inscripcion.jugador.nombre}`}
              className="w-full h-[460px] rounded-xl border border-slate-300 bg-white"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={proxyUrl}
              alt={`Comprobante de ${inscripcion.jugador.nombre}`}
              className="max-h-[500px] w-auto rounded-xl shadow-md object-contain bg-white"
            />
          )}
        </div>

        <div className="px-5 py-4 border-t border-slate-200 bg-white space-y-3">
          {showRejectInput && (
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={motivoRechazo}
                onChange={(e) => setMotivoRechazo(e.target.value)}
                placeholder="Motivo opcional (ej: Monto incorrecto o imagen borrosa)"
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
              <button
                type="button"
                disabled={submitting}
                onClick={handleRejectConfirm}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold px-4 py-2 text-xs"
              >
                Confirmar rechazo y avisar por WhatsApp
              </button>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5">
            {!showRejectInput ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowRejectInput(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold px-4 py-2 text-xs transition-colors"
              >
                <XCircle className="h-4 w-4" />
                Rechazar pago
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowRejectInput(false)}
                className="text-xs text-slate-500 hover:text-slate-700 px-3 py-2"
              >
                Cancelar
              </button>
            )}

            {inscripcion.estado_pago !== 'pagado' && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleApproveClick}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold px-4 py-2 text-xs transition-colors shadow-sm"
              >
                <Check className="h-4 w-4" />
                {submitting ? 'Procesando...' : 'Aprobar pago y confirmar jugador'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
