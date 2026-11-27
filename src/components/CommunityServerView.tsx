import React, { useEffect, useRef, useState } from 'react';
import {
  Compass,
  Hash,
  MapPin,
  MessageSquare,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  deleteCommunityMessage,
  fetchPublicProfile,
  postCommunityMessage,
  subscribeCommunityMessages,
} from '../services/pocketStoryService';
import {
  COMMUNITY_CHANNELS,
  type CommunityChannelId,
  type CommunityMessage,
  type PublicProfile,
  type UserProfile,
} from '../types';
import { SupportActionIcons } from './SupportActionIcons';

interface CommunityServerViewProps {
  profile: UserProfile;
  isAdmin: boolean;
  isRootAdmin: boolean;
  onOpenProfileTab: () => void;
}

function formatMessageTime(value: unknown): string {
  if (!value) return 'agora';
  let date: Date | null = null;
  if (typeof value === 'number') {
    date = new Date(value);
  } else if (typeof value === 'object') {
    const rec = value as { toDate?: () => Date; seconds?: number };
    if (typeof rec.toDate === 'function') date = rec.toDate();
    else if (typeof rec.seconds === 'number') date = new Date(rec.seconds * 1000);
  }
  if (!date || Number.isNaN(date.getTime())) return 'agora';
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function CommunityServerView({
  profile,
  isAdmin,
  isRootAdmin,
  onOpenProfileTab,
}: CommunityServerViewProps) {
  const [activeChannel, setActiveChannel] = useState<CommunityChannelId>('geral');
  const [messages, setMessages] = useState<CommunityMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inspectedUser, setInspectedUser] = useState<PublicProfile | null>(null);
  const [loadingUserCard, setLoadingUserCard] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsub = subscribeCommunityMessages(activeChannel, (list) => {
      setMessages(list);
    });
    return () => unsub();
  }, [activeChannel]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, activeChannel]);

  const channelInfo =
    COMMUNITY_CHANNELS.find((c) => c.id === activeChannel) || COMMUNITY_CHANNELS[0];

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || sending) return;
    setErrorMsg(null);
    setSending(true);
    try {
      await postCommunityMessage(activeChannel, profile, isAdmin || isRootAdmin, draft);
      setDraft('');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível enviar sua mensagem agora.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleInspectUser = async (msg: CommunityMessage) => {
    setLoadingUserCard(true);
    setInspectedUser({
      uid: msg.userId,
      displayName: msg.authorName,
      photoUrl: msg.authorPhotoUrl,
      originLocation: msg.authorOrigin,
      currentLocation: msg.authorLocation,
      role: msg.authorRole === 'autor' ? 'autor' : 'leitor',
    });
    const remote = await fetchPublicProfile(msg.userId);
    if (remote) {
      setInspectedUser(remote);
    }
    setLoadingUserCard(false);
  };

  const profileNeedsLocationOrBio =
    !profile.bio?.trim() || !profile.originLocation?.trim() || !profile.currentLocation?.trim();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#B11C43] dark:text-[#FF5C82] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5" />
            <span>Comunidade KomaFolio</span>
          </p>
          <h1 className="font-serif-editorial text-2xl sm:text-3xl font-bold text-[#1E2028] dark:text-white mt-0.5">
            Servidor da Comunidade
          </h1>
          <p className="text-xs sm:text-sm text-[#575368] dark:text-slate-400 mt-1">
            Espaço público para todos os leitores e criadores se encontrarem, indicarem obras e conversarem nos canais abertos — sem chat direto privado (DM).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <SupportActionIcons compact />
          {profileNeedsLocationOrBio && (
            <button
              type="button"
              onClick={onOpenProfileTab}
              className="min-h-[38px] px-4 rounded-2xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-xs font-semibold inline-flex items-center gap-2 shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Completar foto, bio e localização</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Channels Sidebar */}
        <aside className="lg:col-span-4 bg-white dark:bg-[#141A24] rounded-3xl p-4 border border-[#EAE4F7] dark:border-slate-800 space-y-3">
          <p className="text-xs font-bold uppercase tracking-wider text-[#6B667A] dark:text-slate-400 px-2">
            Salas do Servidor
          </p>

          <div className="flex lg:flex-col gap-2 overflow-x-auto pb-1 lg:pb-0">
            {COMMUNITY_CHANNELS.map((ch) => {
              const active = ch.id === activeChannel;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActiveChannel(ch.id)}
                  className={`text-left px-3.5 py-2.5 rounded-2xl transition-colors cursor-pointer shrink-0 lg:shrink lg:w-full ${
                    active
                      ? 'bg-[#B11C43] text-white shadow-sm'
                      : 'bg-[#FAF8FF] dark:bg-[#0B0F17] text-[#1E2028] dark:text-slate-200 hover:bg-[#F3EFFB] dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold">
                    <Hash className="w-3.5 h-3.5 shrink-0" />
                    <span>{ch.label.replace(/^#/, '')}</span>
                  </div>
                  <p
                    className={`hidden lg:block text-[11px] mt-0.5 line-clamp-2 ${
                      active ? 'text-white/85' : 'text-[#6B667A] dark:text-slate-400'
                    }`}
                  >
                    {ch.description}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 p-3.5 text-xs space-y-1.5">
            <p className="font-bold text-[#1E2028] dark:text-white flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5 text-[#0EA5A4]" />
              <span>Convivência aberta e segura</span>
            </p>
            <p className="text-[11px] text-[#575368] dark:text-slate-400 leading-relaxed">
              Todas as conversas acontecem aqui nas salas públicas do servidor ou nos comentários das obras. Clique no nome ou foto de qualquer membro para ver bio, de onde é e onde está.
            </p>
          </div>
        </aside>

        {/* Active Channel Chat Area */}
        <section className="lg:col-span-8 bg-white dark:bg-[#141A24] rounded-3xl border border-[#EAE4F7] dark:border-slate-800 flex flex-col h-[560px] overflow-hidden">
          <header className="px-5 py-4 border-b border-[#EAE4F7] dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-display text-base font-bold text-[#1E2028] dark:text-white flex items-center gap-1.5">
                <Hash className="w-4 h-4 text-[#B11C43]" />
                <span>{channelInfo.label.replace(/^#/, '')}</span>
              </h2>
              <p className="text-xs text-[#6B667A] dark:text-slate-400 truncate">
                {channelInfo.description}
              </p>
            </div>
            <span className="font-mono-nums text-[11px] font-semibold px-2.5 py-1 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-[#575368] dark:text-slate-300 shrink-0">
              {messages.length} msgs
            </span>
          </header>

          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3 bg-[#FAF8FF]/60 dark:bg-[#0B0F17]/50">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-2">
                <MessageSquare className="w-8 h-8 text-[#B5AEC8]" />
                <p className="text-sm font-semibold text-[#1E2028] dark:text-white">
                  O canal {channelInfo.label} está novinho em folha!
                </p>
                <p className="text-xs text-[#6B667A] dark:text-slate-400 max-w-sm">
                  Puxe o primeiro assunto, conte o que está lendo ou diga de onde você fala.
                </p>
              </div>
            ) : (
              messages.map((msg) => {
                const isOwn = msg.userId === profile.uid;
                const canDelete = isOwn || isAdmin || isRootAdmin;
                return (
                  <article
                    key={msg.messageId}
                    className={`rounded-2xl p-3.5 border transition-colors ${
                      isOwn
                        ? 'bg-[#FFF5F7] dark:bg-[#1E1622] border-[#F5C2D0] dark:border-[#B11C43]/40'
                        : 'bg-white dark:bg-[#141A24] border-[#EAE4F7] dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => handleInspectUser(msg)}
                        title="Ver perfil público"
                        className="w-10 h-10 rounded-xl overflow-hidden bg-[#0EA5A4] text-white font-display font-bold text-sm flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        {msg.authorPhotoUrl ? (
                          <img
                            src={msg.authorPhotoUrl}
                            alt={msg.authorName}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          msg.authorName.charAt(0).toUpperCase()
                        )}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={() => handleInspectUser(msg)}
                              className="text-xs font-bold text-[#1E2028] dark:text-white hover:text-[#B11C43] cursor-pointer truncate"
                            >
                              {msg.authorName}
                            </button>
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-lg inline-flex items-center gap-1 ${
                                msg.authorRole === 'admin'
                                  ? 'bg-[#B11C43] text-white'
                                  : msg.authorRole === 'autor'
                                    ? 'bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4]'
                                    : 'bg-[#F3EFFB] dark:bg-slate-800 text-[#575368] dark:text-slate-300'
                              }`}
                            >
                              {msg.authorRole === 'admin' && (
                                <ShieldCheck className="w-3 h-3" />
                              )}
                              {msg.authorRole === 'admin'
                                ? 'Admin'
                                : msg.authorRole === 'autor'
                                  ? 'Autor'
                                  : 'Leitor'}
                            </span>
                            {(msg.authorOrigin || msg.authorLocation) && (
                              <span className="text-[11px] text-[#6B667A] dark:text-slate-400 inline-flex items-center gap-1 truncate">
                                <MapPin className="w-3 h-3 text-[#0EA5A4] shrink-0" />
                                <span>
                                  {msg.authorOrigin ? `De ${msg.authorOrigin}` : ''}
                                  {msg.authorOrigin && msg.authorLocation ? ' · ' : ''}
                                  {msg.authorLocation ? `Em ${msg.authorLocation}` : ''}
                                </span>
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[10px] text-[#847E96] font-mono-nums">
                              {formatMessageTime(msg.createdAt)}
                            </span>
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => deleteCommunityMessage(msg.messageId)}
                                aria-label="Remover mensagem"
                                className="text-slate-400 hover:text-[#B11C43] p-1 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <p className="text-sm text-[#1E2028] dark:text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
                          {msg.text}
                        </p>
                      </div>
                    </div>
                  </article>
                );
              })
            )}
            <div ref={listEndRef} />
          </div>

          <form
            onSubmit={handleSend}
            className="p-3.5 sm:p-4 border-t border-[#EAE4F7] dark:border-slate-800 bg-white dark:bg-[#141A24] space-y-2"
          >
            {errorMsg && (
              <p className="text-xs text-[#B11C43] dark:text-[#FF5C82]">{errorMsg}</p>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={600}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`Conversar em ${channelInfo.label}...`}
                className="flex-1 min-h-[44px] px-4 rounded-2xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-[#B11C43]/30"
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                className="min-h-[44px] px-4 sm:px-5 rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-45 cursor-pointer shrink-0"
              >
                <Send className="w-4 h-4" />
                <span className="hidden sm:inline">{sending ? 'Enviando...' : 'Enviar'}</span>
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Public Profile Viewer Modal (strictly no DMs) */}
      {inspectedUser && (
        <div
          className="fixed inset-0 z-50 bg-[#1E2028]/70 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Perfil público de ${inspectedUser.displayName}`}
        >
          <div className="w-full max-w-md bg-white dark:bg-[#141A24] rounded-3xl border border-[#EAE4F7] dark:border-slate-800 p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-16 h-16 rounded-2xl overflow-hidden bg-[#0EA5A4] text-white font-display font-bold text-2xl flex items-center justify-center shrink-0">
                  {inspectedUser.photoUrl ? (
                    <img
                      src={inspectedUser.photoUrl}
                      alt={inspectedUser.displayName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    inspectedUser.displayName.charAt(0).toUpperCase()
                  )}
                </div>
                <div className="min-w-0">
                  <h3 className="font-serif-editorial text-lg font-bold text-[#1E2028] dark:text-white truncate">
                    {inspectedUser.displayName}
                  </h3>
                  <p className="text-xs font-semibold text-[#0EA5A4]">
                    {inspectedUser.role === 'autor' ? 'Autor / Criador' : 'Leitor da comunidade'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedUser(null)}
                aria-label="Fechar perfil público"
                className="w-9 h-9 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {loadingUserCard ? (
              <p className="text-xs text-[#6B667A]">Atualizando informações do perfil...</p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] p-3.5 border border-[#EAE4F7] dark:border-slate-800 space-y-2">
                  <p className="flex items-center gap-2 text-[#1E2028] dark:text-slate-200">
                    <Compass className="w-4 h-4 text-[#B11C43] shrink-0" />
                    <span>
                      <strong>De onde é:</strong>{' '}
                      {inspectedUser.originLocation || 'Não informado'}
                    </span>
                  </p>
                  <p className="flex items-center gap-2 text-[#1E2028] dark:text-slate-200">
                    <MapPin className="w-4 h-4 text-[#0EA5A4] shrink-0" />
                    <span>
                      <strong>Onde está agora:</strong>{' '}
                      {inspectedUser.currentLocation || 'Não informado'}
                    </span>
                  </p>
                </div>

                <div className="rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] p-3.5 border border-[#EAE4F7] dark:border-slate-800 space-y-1">
                  <p className="font-bold text-[#575368] dark:text-slate-300">Biografia</p>
                  <p className="text-sm text-[#1E2028] dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                    {inspectedUser.bio || 'Este leitor ainda não escreveu uma biografia.'}
                  </p>
                </div>
              </div>
            )}

            <p className="text-[11px] text-[#6B667A] dark:text-slate-400">
              Para conversar com este membro, utilize as salas públicas do Servidor ou os comentários das obras.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
