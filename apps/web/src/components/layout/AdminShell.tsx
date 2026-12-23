'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Bot,
  CalendarDays,
  LogOut,
  QrCode,
  Smartphone,
  Sparkles,
  Trophy,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { BotStatusDTO } from '@mi-potrero/shared';
import { api } from '@/lib/api';

export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [botStatus, setBotStatus] = useState<BotStatusDTO | null>(null);
  const [botError, setBotError] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [showAiModal, setShowAiModal] = useState(false);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [groupsList, setGroupsList] = useState<
    Array<{ id: string; subject: string; size: number }>
  >([]);
  const [selectedGroupJid, setSelectedGroupJid] = useState<string>('');
  const [groupContextFeed, setGroupContextFeed] = useState<
    Array<{ senderName: string; isFromBot: boolean; text: string; timestampIso: string }>
  >([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [savingAiKey, setSavingAiKey] = useState(false);

  async function openGroupModal() {
    setShowGroupModal(true);
    setLoadingGroups(true);
    try {
      const [gRes, dRes] = await Promise.all([
        api.getBotGroups(),
        api.getBotDebug(),
      ]);
      setGroupsList(gRes.groups);
      setSelectedGroupJid(gRes.activeGroupJid || '');
      setGroupContextFeed(dRes.groupContext);
    } finally {
      setLoadingGroups(false);
    }
  }

  async function handleSaveActiveGroup(groupJid: string) {
    setSelectedGroupJid(groupJid);
    const updated = await api.setBotActiveGroup(groupJid);
    setBotStatus(updated);
    const dRes = await api.getBotDebug();
    setGroupContextFeed(dRes.groupContext);
  }

  async function handleSaveAiKey(e: React.FormEvent) {
    e.preventDefault();
    setSavingAiKey(true);
    try {
      const updated = await api.setFulbiAiKey(aiKeyInput.trim());
      setBotStatus(updated);
      setAiKeyInput('');
      setShowAiModal(false);
    } finally {
      setSavingAiKey(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function loadBot() {
      try {
        const status = await api.getBotStatus();
        if (active) {
          setBotStatus(status);
          setBotError(false);
        }
      } catch {
        if (active) setBotError(true);
      }
    }

    void loadBot();
    const timer = setInterval(loadBot, 6000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  const navItems = [
    {
      href: '/partidos',
      label: 'Tablero de Partidos',
      icon: CalendarDays,
      active: pathname.startsWith('/partidos'),
    },
    {
      href: '/jugadores',
      label: 'CRM de Jugadores',
      icon: Users,
      active: pathname.startsWith('/jugadores'),
    },
  ];

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-slate-50">
      {/* Sidebar */}
      <aside className="w-full md:w-64 bg-potrero-950 text-white flex flex-col justify-between shrink-0">
        <div>
          <div className="px-5 py-5 border-b border-emerald-900/60 flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center">
              <Trophy className="h-5 w-5 text-emerald-300" />
            </div>
            <div>
              <span className="font-bold text-base tracking-tight block">
                Mi Potrero
              </span>
              <span className="text-xs text-emerald-300/80 block">
                Gestión & Bot WhatsApp
              </span>
            </div>
          </div>

          <nav className="p-3 space-y-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                    item.active
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-emerald-100/80 hover:bg-emerald-900/50 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Estado del Bot y Logout */}
        <div className="p-3 border-t border-emerald-900/60 space-y-2.5">
          <div className="rounded-xl bg-emerald-900/40 border border-emerald-800/60 p-3 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-emerald-200/80 font-medium flex items-center gap-1">
                <Bot className="h-3.5 w-3.5 text-emerald-300" />
                {botStatus?.botName || 'Fulbi'}
              </span>
              {botError ? (
                <span className="inline-flex items-center gap-1 text-rose-300 font-semibold">
                  <WifiOff className="h-3.5 w-3.5" /> API Offline
                </span>
              ) : botStatus?.connected ? (
                <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                  <Wifi className="h-3.5 w-3.5" /> Conectado
                </span>
              ) : botStatus?.state === 'qr_ready' ? (
                <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                  <QrCode className="h-3.5 w-3.5" /> Esperando QR
                </span>
              ) : (
                <span className="text-slate-300">
                  {botStatus?.state === 'disabled' ? 'Deshabilitado' : 'Conectando...'}
                </span>
              )}
            </div>

            {botStatus?.phoneNumber && (
              <div className="flex items-center gap-1.5 text-emerald-100/90 truncate">
                <Smartphone className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span>+{botStatus.phoneNumber}</span>
              </div>
            )}

            {botStatus?.aliasPago && (
              <div className="text-[11px] text-emerald-200/70 truncate">
                Alias: <span className="font-mono text-emerald-200">{botStatus.aliasPago}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowAiModal(true)}
              className={`w-full mt-1 inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 px-2.5 text-xs font-semibold transition-colors ${
                botStatus?.aiConfigured
                  ? 'bg-emerald-800/80 hover:bg-emerald-800 text-emerald-200 border border-emerald-700'
                  : 'bg-indigo-500 hover:bg-indigo-400 text-white'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {botStatus?.aiConfigured ? 'IA de Fulbi activa (Editar)' : 'Activar IA de Fulbi (Gratis)'}
            </button>

            {botStatus?.connected && (
              <button
                type="button"
                onClick={openGroupModal}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 px-2.5 text-xs font-semibold bg-emerald-900/80 hover:bg-emerald-800 text-emerald-100 border border-emerald-700/70 transition-colors"
              >
                <Users className="h-3.5 w-3.5" />
                Grupo y Contexto en vivo
              </button>
            )}

            {botStatus?.state === 'qr_ready' && botStatus.qrDataUrl && (
              <button
                type="button"
                onClick={() => setShowQrModal(true)}
                className="w-full mt-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold py-1.5 px-2.5 text-xs transition-colors"
              >
                <QrCode className="h-3.5 w-3.5" />
                Ver QR para vincular
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-emerald-200/80 hover:text-white hover:bg-emerald-900/50 transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            Cerrar sesión
          </button>
        </div>
      </aside>

      {/* Contenido principal */}
      <main className="flex-1 min-w-0 p-4 md:p-7 max-w-7xl mx-auto w-full">
        {children}
      </main>

      {/* Modal de QR de WhatsApp */}
      {showQrModal && botStatus?.qrDataUrl && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6 space-y-4 text-center">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-base">
                Vincular Bot de WhatsApp
              </h3>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Abrí WhatsApp en el teléfono del bot → <b>Dispositivos vinculados</b> →{' '}
              <b>Vincular un dispositivo</b> y escaneá este código:
            </p>
            <div className="flex justify-center p-3 bg-slate-50 rounded-xl border border-slate-200">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={botStatus.qrDataUrl}
                alt="Código QR WhatsApp Baileys"
                className="w-60 h-60"
              />
            </div>
            <p className="text-[11px] text-slate-500">
              El código se actualiza automáticamente si expira.
            </p>
          </div>
        </div>
      )}

      {/* Modal de Grupo Activo y Contexto en vivo */}
      {showGroupModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                <Users className="h-5 w-5 text-emerald-600" />
                Grupo de WhatsApp y Contexto
              </h3>
              <button
                type="button"
                onClick={() => setShowGroupModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Grupo principal de Mi Potrero
              </label>
              <select
                disabled={loadingGroups}
                value={selectedGroupJid}
                onChange={(e) => handleSaveActiveGroup(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="">
                  {loadingGroups ? 'Cargando grupos...' : 'Detectar automáticamente'}
                </option>
                {groupsList.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.subject} ({g.size} miembros)
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  Últimos mensajes leídos por Fulbi
                </span>
                <button
                  type="button"
                  onClick={openGroupModal}
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  Refrescar
                </button>
              </div>
              <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
                {groupContextFeed.length === 0 ? (
                  <p className="text-slate-500">
                    Todavía no llegaron mensajes del grupo desde esta sesión. Apenas alguien escriba en el grupo aparecerá acá.
                  </p>
                ) : (
                  groupContextFeed.map((m, i) => (
                    <div key={i} className="leading-snug">
                      <span className="font-bold text-slate-800">
                        {m.isFromBot ? '🤖 Fulbi' : m.senderName}:
                      </span>{' '}
                      <span className="text-slate-600">{m.text}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de configuración de IA de Fulbi (Gemini Gratis) */}
      {showAiModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveAiKey}
            className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-indigo-600" />
                Cerebro IA de Fulbi (Gemini Gratis)
              </h3>
              <button
                type="button"
                onClick={() => setShowAiModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="text-xs text-slate-600 space-y-2">
              <p>
                Con una API Key gratuita de Google AI Studio, <b>Fulbi</b> responde con IA real conectada a tu base de datos y deriva a ustedes lo que no pueda resolver.
              </p>
              <p>
                1. Entrá gratis a{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="text-indigo-600 font-semibold underline"
                >
                  aistudio.google.com/apikey
                </a>{' '}
                → <b>Create API Key</b>.
              </p>
              <p>2. Pegá la clave acá abajo (queda guardada en tu base de Neon):</p>
            </div>

            <input
              type="password"
              required
              value={aiKeyInput}
              onChange={(e) => setAiKeyInput(e.target.value)}
              placeholder="AIzaSy..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAiModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingAiKey}
                className="px-5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white shadow-sm"
              >
                {savingAiKey ? 'Guardando...' : 'Activar Fulbi IA'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
