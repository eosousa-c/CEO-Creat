import React, { useEffect, useMemo, useState } from 'react';
import {
  CornerDownRight,
  Heart,
  MapPin,
  MessageCircle,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import {
  addBookComment,
  deleteBookComment,
  subscribeBookComments,
  toggleBookCommentLike,
} from '../services/pocketStoryService';
import type { BookComment, UserProfile } from '../types';

interface BookCommentsPanelProps {
  bookId: string;
  userId: string;
  profile: UserProfile;
  isRootAdmin?: boolean;
  activeUnitId?: string;
  activeUnitTitle?: string;
  externalComments?: BookComment[];
  compact?: boolean;
}

function formatCommentTime(value: unknown): string {
  if (!value) return 'agora';
  let date: Date | null = null;
  if (typeof value === 'number') date = new Date(value);
  else if (typeof value === 'object') {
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

function toCommentSeconds(value: unknown): number {
  if (typeof value === 'number') return Math.floor(value / 1000);
  if (value && typeof value === 'object') {
    const rec = value as { seconds?: number };
    if (typeof rec.seconds === 'number') return rec.seconds;
  }
  return 0;
}

export function BookCommentsPanel({
  bookId,
  userId,
  profile,
  isRootAdmin = false,
  activeUnitId,
  activeUnitTitle,
  externalComments,
  compact = false,
}: BookCommentsPanelProps) {
  const [internalComments, setInternalComments] = useState<BookComment[]>([]);
  const [scope, setScope] = useState<'unit' | 'all'>(activeUnitId ? 'unit' : 'all');
  const [commentDraft, setCommentDraft] = useState('');
  const [sendingComment, setSendingComment] = useState(false);
  const [commentErr, setCommentErr] = useState<string | null>(null);

  const [replyTarget, setReplyTarget] = useState<{
    parentCommentId: string;
    replyToAuthorName: string;
  } | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [sendingReply, setSendingReply] = useState(false);

  useEffect(() => {
    if (externalComments) return;
    const unsub = subscribeBookComments(bookId, setInternalComments);
    return () => unsub();
  }, [bookId, externalComments]);

  useEffect(() => {
    setScope(activeUnitId ? 'unit' : 'all');
    setReplyTarget(null);
    setReplyDraft('');
  }, [activeUnitId]);

  const allComments = externalComments ?? internalComments;

  const unitCommentsCount = useMemo(() => {
    if (!activeUnitId) return allComments.length;
    return allComments.filter((c) => c.unitId === activeUnitId).length;
  }, [allComments, activeUnitId]);

  const visibleComments = useMemo(() => {
    if (!activeUnitId || scope === 'all') return allComments;
    const directUnitIds = new Set(
      allComments.filter((c) => c.unitId === activeUnitId).map((c) => c.commentId)
    );
    return allComments.filter(
      (c) =>
        c.unitId === activeUnitId ||
        (c.parentCommentId ? directUnitIds.has(c.parentCommentId) : false)
    );
  }, [allComments, activeUnitId, scope]);

  const { rootComments, repliesByParent } = useMemo(() => {
    const idSet = new Set(visibleComments.map((c) => c.commentId));
    const roots: BookComment[] = [];
    const replies = new Map<string, BookComment[]>();

    for (const cmt of visibleComments) {
      if (cmt.parentCommentId && idSet.has(cmt.parentCommentId)) {
        const list = replies.get(cmt.parentCommentId) || [];
        list.push(cmt);
        replies.set(cmt.parentCommentId, list);
      } else {
        roots.push(cmt);
      }
    }

    // Top-level newest first; replies oldest first for natural reading flow
    roots.sort((a, b) => toCommentSeconds(b.createdAt) - toCommentSeconds(a.createdAt));
    replies.forEach((list, key) => {
      replies.set(
        key,
        [...list].sort((a, b) => toCommentSeconds(a.createdAt) - toCommentSeconds(b.createdAt))
      );
    });

    return { rootComments: roots, repliesByParent: replies };
  }, [visibleComments]);

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentDraft.trim() || sendingComment) return;
    setCommentErr(null);
    setSendingComment(true);
    try {
      await addBookComment(bookId, profile, commentDraft, {
        ...(activeUnitId ? { unitId: activeUnitId } : {}),
        ...(activeUnitTitle ? { unitTitle: activeUnitTitle } : {}),
      });
      setCommentDraft('');
    } catch (err) {
      setCommentErr(err instanceof Error ? err.message : 'Erro ao enviar comentário.');
    } finally {
      setSendingComment(false);
    }
  };

  const handlePostReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyTarget || !replyDraft.trim() || sendingReply) return;
    setCommentErr(null);
    setSendingReply(true);
    try {
      await addBookComment(bookId, profile, replyDraft, {
        parentCommentId: replyTarget.parentCommentId,
        replyToAuthorName: replyTarget.replyToAuthorName,
        ...(activeUnitId ? { unitId: activeUnitId } : {}),
        ...(activeUnitTitle ? { unitTitle: activeUnitTitle } : {}),
      });
      setReplyDraft('');
      setReplyTarget(null);
    } catch (err) {
      setCommentErr(err instanceof Error ? err.message : 'Erro ao enviar resposta.');
    } finally {
      setSendingReply(false);
    }
  };

  const renderCommentCard = (
    cmt: BookComment,
    rootParentId: string,
    isReply = false
  ) => {
    const liked = Boolean(cmt.likedBy?.includes(userId));
    const canDelete = cmt.userId === userId || isRootAdmin;

    return (
      <article
        key={cmt.commentId}
        className={`rounded-2xl ${
          isReply
            ? 'p-3 bg-white/90 dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800'
            : compact
              ? 'p-3.5 bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800'
              : 'p-4 bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800'
        } flex items-start gap-3`}
      >
        <div
          className={`${
            isReply ? 'w-7 h-7 text-[11px]' : 'w-9 h-9 text-xs'
          } rounded-xl overflow-hidden bg-[#0EA5A4] text-white font-display font-bold flex items-center justify-center shrink-0`}
        >
          {cmt.authorPhotoUrl ? (
            <img
              src={cmt.authorPhotoUrl}
              alt={cmt.authorName}
              className="w-full h-full object-cover"
            />
          ) : (
            cmt.authorName.charAt(0).toUpperCase()
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-xs font-bold text-[#1E2028] dark:text-white truncate">
                {cmt.authorName}
              </span>
              {cmt.replyToAuthorName && (
                <span className="text-[11px] font-semibold text-[#0EA5A4] inline-flex items-center gap-0.5">
                  <CornerDownRight className="w-3 h-3" />
                  <span>@{cmt.replyToAuthorName}</span>
                </span>
              )}
              {(cmt.authorOrigin || cmt.authorLocation) && (
                <span className="text-[11px] text-[#6B667A] dark:text-slate-400 inline-flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-[#0EA5A4]" />
                  {cmt.authorOrigin ? `De ${cmt.authorOrigin}` : ''}
                  {cmt.authorOrigin && cmt.authorLocation ? ' · ' : ''}
                  {cmt.authorLocation ? `Em ${cmt.authorLocation}` : ''}
                </span>
              )}
              {!isReply && cmt.unitTitle && (!activeUnitId || scope === 'all') && (
                <span className="px-2 py-0.5 rounded-md bg-[#F3EFFB] dark:bg-slate-800 text-[10px] font-semibold text-[#575368] dark:text-slate-300 truncate max-w-[180px]">
                  {cmt.unitTitle}
                </span>
              )}
            </div>
            <span className="text-[10px] font-mono-nums text-[#847E96]">
              {formatCommentTime(cmt.createdAt)}
            </span>
          </div>

          <p className="text-sm text-[#393646] dark:text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
            {cmt.text}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-0.5">
            <button
              type="button"
              onClick={() => toggleBookCommentLike(bookId, cmt, userId)}
              aria-label={`Curtir comentário de ${cmt.authorName}`}
              className={`text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                liked
                  ? 'text-[#B11C43] dark:text-[#FF5C82]'
                  : 'text-[#6B667A] dark:text-slate-400 hover:text-[#B11C43]'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${liked ? 'fill-current' : ''}`} />
              <span className="font-mono-nums">{cmt.likesCount || 0}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setReplyTarget({
                  parentCommentId: rootParentId,
                  replyToAuthorName: cmt.authorName,
                });
                setReplyDraft('');
              }}
              className="text-xs font-semibold text-[#6B667A] dark:text-slate-400 hover:text-[#0EA5A4] inline-flex items-center gap-1 cursor-pointer"
            >
              <CornerDownRight className="w-3.5 h-3.5" />
              <span>Responder</span>
            </button>

            {canDelete && (
              <button
                type="button"
                onClick={() => deleteBookComment(bookId, cmt.commentId)}
                className="text-xs text-[#847E96] hover:text-[#B11C43] inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Excluir</span>
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-bold text-[#1E2028] dark:text-white flex items-center gap-2">
          <MessageCircle className="w-4 h-4 text-[#B11C43]" />
          <span>Comentários dos Leitores ({visibleComments.length})</span>
        </h3>

        {activeUnitId ? (
          <div className="inline-flex items-center p-0.5 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setScope('unit')}
              className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                scope === 'unit'
                  ? 'bg-[#B11C43] text-white'
                  : 'text-[#575368] dark:text-slate-300'
              }`}
            >
              Neste capítulo/vol. ({unitCommentsCount})
            </button>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                scope === 'all'
                  ? 'bg-[#B11C43] text-white'
                  : 'text-[#575368] dark:text-slate-300'
              }`}
            >
              Toda a obra ({allComments.length})
            </button>
          </div>
        ) : (
          <span className="text-[11px] text-[#6B667A] dark:text-slate-400">
            Feedback e respostas públicas
          </span>
        )}
      </div>

      <form onSubmit={handlePostComment} className="space-y-2">
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            maxLength={1000}
            value={commentDraft}
            onChange={(e) => setCommentDraft(e.target.value)}
            placeholder={
              activeUnitTitle
                ? `Comentar sobre "${activeUnitTitle}"...`
                : 'Deixe seu feedback, teoria ou elogio sobre esta obra...'
            }
            className="flex-1 min-h-[42px] px-4 rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-sm text-[#1E2028] dark:text-slate-100 placeholder:text-[#847E96] focus:outline-none focus:ring-2 focus:ring-[#B11C43]/30"
          />
          <button
            type="submit"
            disabled={sendingComment || !commentDraft.trim()}
            className="min-h-[42px] px-5 rounded-2xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>{sendingComment ? 'Enviando...' : 'Comentar'}</span>
          </button>
        </div>
        {commentErr && (
          <p className="text-xs text-[#B11C43] dark:text-[#FF5C82]">{commentErr}</p>
        )}
      </form>

      {rootComments.length === 0 ? (
        <p className="text-xs text-[#6B667A] dark:text-slate-400 py-5 text-center rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-dashed border-[#EAE4F7] dark:border-slate-800">
          {activeUnitId && scope === 'unit'
            ? 'Nenhum comentário neste capítulo/volume ainda. Seja o primeiro a opinar!'
            : 'Nenhum comentário ainda. Seja o primeiro a comentar o que achou desta obra!'}
        </p>
      ) : (
        <div className="space-y-3">
          {rootComments.map((rootCmt) => {
            const replies = repliesByParent.get(rootCmt.commentId) || [];
            const isReplyingHere = replyTarget?.parentCommentId === rootCmt.commentId;

            return (
              <div key={rootCmt.commentId} className="space-y-2">
                {renderCommentCard(rootCmt, rootCmt.commentId, false)}

                {(replies.length > 0 || isReplyingHere) && (
                  <div className="ml-5 sm:ml-8 pl-3 border-l-2 border-[#EAE4F7] dark:border-slate-800 space-y-2">
                    {replies.map((reply) =>
                      renderCommentCard(reply, rootCmt.commentId, true)
                    )}

                    {isReplyingHere && (
                      <form
                        onSubmit={handlePostReply}
                        className="rounded-2xl p-3 bg-white dark:bg-[#141A24] border border-[#0EA5A4]/50 space-y-2"
                      >
                        <div className="flex items-center justify-between text-[11px] text-[#0EA5A4] font-semibold">
                          <span>Respondendo a {replyTarget.replyToAuthorName}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTarget(null);
                              setReplyDraft('');
                            }}
                            aria-label="Cancelar resposta"
                            className="text-[#847E96] hover:text-[#B11C43] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            autoFocus
                            maxLength={1000}
                            value={replyDraft}
                            onChange={(e) => setReplyDraft(e.target.value)}
                            placeholder={`Escreva sua resposta para ${replyTarget.replyToAuthorName}...`}
                            className="flex-1 min-h-[38px] px-3 rounded-xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-[#EAE4F7] dark:border-slate-800 text-xs text-[#1E2028] dark:text-slate-100"
                          />
                          <button
                            type="submit"
                            disabled={sendingReply || !replyDraft.trim()}
                            className="min-h-[38px] px-3.5 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer shrink-0"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{sendingReply ? '...' : 'Responder'}</span>
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
