import React, { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { resolveCoverDownloadUrl } from '../services/storageCoverService';
import type { BookStatus } from '../types';

interface BookCoverProps {
  title: string;
  authorName: string;
  coverUrl?: string;
  bookStatus?: BookStatus;
  className?: string;
  imageClassName?: string;
  showStatusBadge?: boolean;
}

export function BookCover({
  title,
  authorName,
  coverUrl,
  bookStatus,
  className = '',
  imageClassName = '',
  showStatusBadge = false,
}: BookCoverProps) {
  const [resolvedUrl, setResolvedUrl] = useState<string | undefined>(() =>
    coverUrl && !coverUrl.startsWith('gs://') && coverUrl.includes('://')
      ? coverUrl
      : coverUrl?.startsWith('/') || coverUrl?.startsWith('data:') || coverUrl?.startsWith('blob:')
        ? coverUrl
        : undefined
  );
  const [resolving, setResolving] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setImgFailed(false);
    setImgLoaded(false);

    if (!coverUrl) {
      setResolvedUrl(undefined);
      setResolving(false);
      return;
    }

    setResolving(true);
    resolveCoverDownloadUrl(coverUrl)
      .then((url) => {
        if (!active) return;
        setResolvedUrl(url);
      })
      .catch(() => {
        if (!active) return;
        setResolvedUrl(undefined);
      })
      .finally(() => {
        if (active) setResolving(false);
      });

    return () => {
      active = false;
    };
  }, [coverUrl]);

  const showImage = Boolean(resolvedUrl) && !imgFailed;

  return (
    <div
      className={`relative overflow-hidden bg-slate-900 text-white select-none shrink-0 ${className}`}
    >
      {showImage ? (
        <>
          {(!imgLoaded || resolving) && (
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-slate-800 animate-pulse"
            />
          )}
          <img
            src={resolvedUrl}
            alt={`Capa do livro ${title}`}
            referrerPolicy="no-referrer"
            loading="lazy"
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgFailed(true)}
            className={`h-full w-full object-cover transition-opacity duration-300 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            } ${imageClassName}`}
          />
        </>
      ) : resolving ? (
        <div className="h-full w-full bg-slate-800 animate-pulse" />
      ) : (
        <div className="h-full w-full bg-[#1C1929] p-3 flex flex-col justify-between border border-slate-800/80">
          <div className="flex items-center justify-between text-[9px] font-semibold tracking-wider uppercase text-slate-400">
            <span>Volume</span>
            <BookOpen className="w-3 h-3 text-[#0EA5A4]" />
          </div>
          <div className="my-auto">
            <p className="font-serif-editorial text-xs font-bold leading-snug text-white line-clamp-3">
              {title}
            </p>
            <p className="mt-1 text-[10px] text-slate-400 truncate">{authorName}</p>
          </div>
          <div className="h-0.5 w-6 bg-[#B11C43] rounded-full" />
        </div>
      )}

      {showStatusBadge && bookStatus && (
        <div
          className={`absolute bottom-1.5 left-1.5 right-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold text-center truncate ${
            bookStatus === 'completa'
              ? 'bg-[#0EA5A4]/95 text-white'
              : 'bg-slate-950/85 text-slate-100'
          }`}
        >
          {bookStatus === 'completa' ? 'Completa' : 'Em andamento'}
        </div>
      )}
    </div>
  );
}
