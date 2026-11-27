import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookText,
  CalendarClock,
  CheckCircle2,
  Cloud,
  Edit3,
  FilePlus2,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Images,
  MessageSquarePlus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  extractFileIdFromUrl,
  uploadFileResumable,
  type UploadProgressState,
} from '../services/chunkedUploadService';
import {
  uploadCoverWithStorageFallback,
  uploadMultipleImagesWithFallback,
} from '../services/storageCoverService';
import {
  connectGoogleDrive,
  downloadGoogleDrivePdfAsFile,
  hasDriveAccessToken,
  listGoogleDriveFiles,
  publishDriveFilePubliclyForAll,
  uploadFileToGoogleDrivePublic,
  type DriveMediaFile,
} from '../services/googleDriveService';
import { inspectPdfFile } from '../services/pdfInspectionService';
import {
  addChapterToBook,
  addVolumeToBook,
  computeSuggestedScheduleDate,
  createBook,
  deleteBookWithUnits,
  deleteChapterFromBook,
  deleteVolumeFromBook,
  fetchBookUnits,
  fetchServerSchedules,
  markServerSchedulePublished,
  pauseServerBookSchedules,
  registerBookOnServer,
  registerServerSchedule,
  retryServerSchedule,
  updateBookMetadata,
  updateUnitScheduleStatus,
  updateUserProfileFields,
} from '../services/pocketStoryService';
import { fetchServerQuota, type ServerQuotaUsage } from '../services/subscriptionApi';
import {
  WORK_TYPE_LABELS,
  type Book,
  type BookChapter,
  type BookStatus,
  type BookVolume,
  type NovelChatMessage,
  type PublishStatus,
  type ReadingDirection,
  type ReadingMode,
  type ScheduleFrequency,
  type ServerScheduleJob,
  type SubscriptionEntitlement,
  type UserProfile,
  type WorkType,
} from '../types';
import { BookCover } from './CoverArtwork';

type ContentSource = 'imagens' | 'pdf' | 'texto' | 'novelchat';

interface LocalImageItem {
  id: string;
  file?: File;
  fileName: string;
  fileSizeBytes: number;
  previewUrl: string;
  preUploadedPublicUrl?: string;
}

interface PublisherViewProps {
  authUser: User;
  profile: UserProfile;
  entitlement: SubscriptionEntitlement | null;
  isAdmin?: boolean;
  isRootAdmin?: boolean;
  availableGenres: string[];
  myBooks: Book[];
  onBookCreated: (book: Book) => void;
  onBookUpdated: (bookId: string, updates: Partial<Book>) => void;
  onBookDeleted: (bookId: string) => void;
  onQuotaUpdated?: (usage: { monthlyUploadsCount: number; storageUsedBytes: number }) => void;
}

function formatBytesLabel(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function normalizeGenreText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function paginatePlainText(raw: string): { formatted: string; pageCount: number } {
  const trimmed = raw.trim();
  if (!trimmed) return { formatted: '', pageCount: 1 };
  if (trimmed.includes('---PAGE---')) {
    const parts = trimmed.split('\n\n---PAGE---\n\n').filter((p) => p.trim().length > 0);
    return { formatted: trimmed, pageCount: Math.max(1, parts.length) };
  }
  // Auto-paginate ~1800 characters at paragraph boundaries for smooth book reading
  const paragraphs = trimmed.split(/\n{2,}/);
  const pages: string[] = [];
  let buffer = '';
  for (const para of paragraphs) {
    if (buffer.length > 0 && buffer.length + para.length > 1800) {
      pages.push(buffer.trim());
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }
  if (buffer.trim()) pages.push(buffer.trim());
  const finalPages = pages.length > 0 ? pages : [trimmed];
  return {
    formatted: finalPages.join('\n\n---PAGE---\n\n'),
    pageCount: finalPages.length,
  };
}

function suggestContentSourceForBook(workType?: WorkType): ContentSource {
  if (
    workType === 'manga' ||
    workType === 'manhwa' ||
    workType === 'webtoon' ||
    workType === 'hq'
  ) {
    return 'imagens';
  }
  if (workType === 'novelchat') return 'novelchat';
  if (workType === 'novel') return 'texto';
  return 'pdf';
}

function suggestDirectionForBook(workType?: WorkType): ReadingDirection {
  if (workType === 'webtoon' || workType === 'manhwa') return 'vertical';
  if (workType === 'manga') return 'rtl';
  return 'ltr';
}

const CHAT_COLOR_SWATCHES = ['#B11C43', '#0EA5A4', '#7C3AED', '#EA580C', '#2563EB'];

export function PublisherView({
  authUser,
  profile,
  entitlement,
  isAdmin = false,
  isRootAdmin = false,
  availableGenres,
  myBooks,
  onBookCreated,
  onBookUpdated,
  onBookDeleted,
  onQuotaUpdated,
}: PublisherViewProps) {
  // Form 1: New Work
  const [title, setTitle] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [translatorName, setTranslatorName] = useState('');
  const [synopsis, setSynopsis] = useState('');
  const [workType, setWorkType] = useState<WorkType>('manga');
  const [genreSearch, setGenreSearch] = useState('');
  const [selectedGenres, setSelectedGenres] = useState<string[]>([
    availableGenres[0] || 'Ação',
  ]);
  const [customTagInput, setCustomTagInput] = useState('');
  const [customTags, setCustomTags] = useState<string[]>([]);
  const [bookStatus, setBookStatus] = useState<BookStatus>('em_andamento');
  const [scheduleFreq, setScheduleFreq] = useState<ScheduleFrequency>('semanal');
  const [coverUrl, setCoverUrl] = useState<string | undefined>(undefined);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [bookMsg, setBookMsg] = useState<string | null>(null);
  const [bookErr, setBookErr] = useState<string | null>(null);
  const [creatingBook, setCreatingBook] = useState(false);

  // Form 2: Selected Work & Content Source
  const [selectedBookId, setSelectedBookId] = useState<string>(myBooks[0]?.bookId || '');
  const [unitType, setUnitType] = useState<'chapter' | 'volume'>('chapter');
  const [contentSource, setContentSource] = useState<ContentSource>(() =>
    suggestContentSourceForBook(myBooks[0]?.workType)
  );
  const [readingDirection, setReadingDirection] = useState<ReadingDirection>(() =>
    suggestDirectionForBook(myBooks[0]?.workType)
  );
  const [unitNumber, setUnitNumber] = useState<number>(1);
  const [unitTitle, setUnitTitle] = useState('');
  const [includedChapters, setIncludedChapters] = useState('');
  const [readingMode, setReadingMode] = useState<ReadingMode>('pagina');
  const [scheduleMode, setScheduleMode] = useState<'agora' | 'agendar'>('agora');
  const [scheduledDateTime, setScheduledDateTime] = useState('');
  const [notifyFollowers, setNotifyFollowers] = useState(true);
  const [volCoverUrl, setVolCoverUrl] = useState<string | undefined>(undefined);

  // PDF state
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [inspectingPdf, setInspectingPdf] = useState(false);
  const [detectedPageCount, setDetectedPageCount] = useState<number | null>(null);
  const [detectedSampleText, setDetectedSampleText] = useState<string>('');
  const [detectedPreviewUrl, setDetectedPreviewUrl] = useState<string | undefined>(undefined);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);

  // Multiple Images state (Mangá / Manhwa / Webtoon / HQ)
  const [imagePages, setImagePages] = useState<LocalImageItem[]>([]);
  const [imageUploadStatus, setImageUploadStatus] = useState<string | null>(null);

  // Text Book / Light Novel state
  const [bookTextBody, setBookTextBody] = useState('');

  // NovelChat Builder state
  const [chatEntries, setChatEntries] = useState<NovelChatMessage[]>([]);
  const [chatSender, setChatSender] = useState('Personagem 1');
  const [chatSide, setChatSide] = useState<'left' | 'right' | 'narrator'>('left');
  const [chatColor, setChatColor] = useState(CHAT_COLOR_SWATCHES[0]);
  const [chatLine, setChatLine] = useState('');

  const [unitMsg, setUnitMsg] = useState<string | null>(null);
  const [unitErr, setUnitErr] = useState<string | null>(null);
  const [publishingUnit, setPublishingUnit] = useState(false);

  // Google Drive Importer & Public Hosting Target
  const [storageTarget, setStorageTarget] = useState<'server' | 'drive'>('server');
  const [driveConnected, setDriveConnected] = useState<boolean>(() => hasDriveAccessToken());
  const [driveFiles, setDriveFiles] = useState<DriveMediaFile[]>([]);
  const [driveFilter, setDriveFilter] = useState<'all' | 'pdf' | 'image'>('all');
  const [driveSourcePdfFile, setDriveSourcePdfFile] = useState<DriveMediaFile | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);

  // Server Quota & Schedules
  const [serverUsage, setServerUsage] = useState<ServerQuotaUsage | null>(null);
  const [serverSchedules, setServerSchedules] = useState<ServerScheduleJob[]>([]);

  // Loaded chapters & volumes for selected book
  const [bookChapters, setBookChapters] = useState<BookChapter[]>([]);
  const [bookVolumes, setBookVolumes] = useState<BookVolume[]>([]);

  // Edit / Delete Book UI state
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthorName, setEditAuthorName] = useState('');
  const [editTranslatorName, setEditTranslatorName] = useState('');
  const [editSynopsis, setEditSynopsis] = useState('');
  const [editWorkType, setEditWorkType] = useState<WorkType>('manga');
  const [editGenres, setEditGenres] = useState<string[]>(['Ação']);
  const [editGenreSearch, setEditGenreSearch] = useState('');
  const [editScheduleFreq, setEditScheduleFreq] = useState<ScheduleFrequency>('semanal');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [confirmDeleteBookId, setConfirmDeleteBookId] = useState<string | null>(null);

  const selectedBook = myBooks.find((b) => b.bookId === selectedBookId) || null;

  const refreshServerState = useCallback(async () => {
    try {
      const [quotaRes, jobs] = await Promise.all([
        fetchServerQuota().catch(() => null),
        fetchServerSchedules().catch(() => [] as ServerScheduleJob[]),
      ]);
      if (quotaRes) {
        setServerUsage(quotaRes.usage);
        onQuotaUpdated?.({
          monthlyUploadsCount: quotaRes.usage.monthlyUploadsCount,
          storageUsedBytes: quotaRes.usage.storageUsedBytes,
        });
      }
      setServerSchedules(jobs);
    } catch {
      // Non-fatal fallback
    }
  }, [onQuotaUpdated]);

  useEffect(() => {
    refreshServerState();
  }, [refreshServerState]);

  useEffect(() => {
    if (!selectedBookId && myBooks.length > 0) {
      setSelectedBookId(myBooks[0].bookId);
    }
  }, [myBooks, selectedBookId]);

  useEffect(() => {
    if (!selectedBookId) return;
    fetchBookUnits(selectedBookId).then((res) => {
      setBookChapters(res.chapters);
      setBookVolumes(res.volumes);
    });
    const book = myBooks.find((b) => b.bookId === selectedBookId);
    if (book) {
      const nextSource = suggestContentSourceForBook(book.workType);
      const nextDir = suggestDirectionForBook(book.workType);
      setContentSource(nextSource);
      setReadingDirection(nextDir);
      setReadingMode(nextDir === 'vertical' ? 'rolagem' : 'pagina');
    }
  }, [selectedBookId, myBooks]);

  // Revoke preview blob URLs on unmount
  useEffect(() => {
    return () => {
      imagePages.forEach((item) => {
        if (item.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
    };
  }, [imagePages]);

  const liveMonthlyUploads =
    serverUsage?.monthlyUploadsCount ?? profile.monthlyUploadsCount ?? 0;
  const liveStorageBytes =
    serverUsage?.storageUsedBytes ?? profile.storageUsedBytes ?? 0;

  const filteredGenres = useMemo(() => {
    const q = normalizeGenreText(genreSearch);
    if (!q) return availableGenres;
    return availableGenres.filter((g) => normalizeGenreText(g).includes(q));
  }, [availableGenres, genreSearch]);

  const filteredEditGenres = useMemo(() => {
    const q = normalizeGenreText(editGenreSearch);
    if (!q) return availableGenres;
    return availableGenres.filter((g) => normalizeGenreText(g).includes(q));
  }, [availableGenres, editGenreSearch]);

  const inspectSelectedPdf = async (file: File) => {
    setPdfFile(file);
    setInspectingPdf(true);
    setDetectedPageCount(null);
    setDetectedSampleText('');
    setDetectedPreviewUrl(undefined);
    setUnitErr(null);

    try {
      const inspected = await inspectPdfFile(file);
      setDetectedPageCount(inspected.pageCount);
      setDetectedSampleText(inspected.sampleText);
      setDetectedPreviewUrl(inspected.previewDataUrl);
    } catch {
      setUnitErr('Não foi possível ler os metadados deste PDF. Verifique se o arquivo não está corrompido.');
      setDetectedPageCount(1);
    } finally {
      setInspectingPdf(false);
    }
  };

  const handleConnectGoogleDrive = async (switchTarget = true) => {
    setDriveError(null);
    setDriveLoading(true);
    try {
      await connectGoogleDrive();
      setDriveConnected(true);
      if (switchTarget) setStorageTarget('drive');
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Falha ao conectar ao Google Drive.');
    } finally {
      setDriveLoading(false);
    }
  };

  const handleLocalCoverPick = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'book' | 'volume'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      setBookErr('Selecione uma imagem de capa no formato JPG, PNG, WebP ou GIF.');
      return;
    }

    setUploadingCover(true);
    setBookErr(null);
    try {
      const targetBookId = target === 'volume' ? selectedBookId || undefined : undefined;
      let resolvedUrl: string;
      if (storageTarget === 'drive') {
        const uploadedDrive = await uploadFileToGoogleDrivePublic(file, {
          labelPrefix: target === 'volume' ? 'capa_volume' : 'capa_obra',
        });
        setDriveConnected(true);
        resolvedUrl = uploadedDrive.publicUrl;
      } else {
        const uploaded = await uploadCoverWithStorageFallback(file, targetBookId);
        resolvedUrl = uploaded.url;
      }
      if (target === 'book') setCoverUrl(resolvedUrl);
      else setVolCoverUrl(resolvedUrl);
      await refreshServerState();
    } catch (err) {
      setBookErr(
        err instanceof Error ? err.message : 'Erro ao enviar imagem de capa do dispositivo.'
      );
    } finally {
      setUploadingCover(false);
    }
  };

  const handlePickComicImages = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    const valid = files.filter((f) =>
      ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(f.type)
    );
    if (valid.length === 0) {
      setUnitErr('Selecione imagens JPG, PNG, WebP ou GIF do seu dispositivo.');
      return;
    }
    setUnitErr(null);
    const sorted = [...valid].sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR', { numeric: true })
    );
    const items: LocalImageItem[] = sorted.map((file, idx) => ({
      id: `img_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      file,
      fileName: file.name,
      fileSizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
    }));
    setImagePages((prev) => [...prev, ...items].slice(0, 150));
    e.target.value = '';
  };

  const moveImagePage = (index: number, delta: -1 | 1) => {
    setImagePages((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const removeImagePage = (id: string) => {
    setImagePages((prev) => {
      const found = prev.find((i) => i.id === id);
      if (found && found.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(found.previewUrl);
      }
      return prev.filter((i) => i.id !== id);
    });
  };

  const handlePickTxtFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setBookTextBody(text.slice(0, 120000));
      if (!unitTitle.trim()) {
        setUnitTitle(file.name.replace(/\.(txt|md)$/i, ''));
      }
      setUnitErr(null);
    } catch {
      setUnitErr('Não foi possível ler este arquivo de texto.');
    }
    e.target.value = '';
  };

  const handleAddChatEntry = () => {
    const cleanText = chatLine.trim();
    if (!cleanText) return;
    const entry: NovelChatMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      sender: chatSide === 'narrator' ? 'Narrador' : chatSender.trim() || 'Personagem',
      side: chatSide,
      text: cleanText.slice(0, 600),
      ...(chatSide !== 'narrator' ? { avatarColor: chatColor } : {}),
    };
    setChatEntries((prev) => [...prev, entry].slice(0, 250));
    setChatLine('');
  };

  const moveChatEntry = (index: number, delta: -1 | 1) => {
    setChatEntries((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handleToggleGenre = (g: string) => {
    setSelectedGenres((prev) => {
      if (prev.includes(g)) {
        return prev.length > 1 ? prev.filter((item) => item !== g) : prev;
      }
      return prev.length < 15 ? [...prev, g] : prev;
    });
  };

  const handleSelectPrimaryGenre = (primary: string) => {
    if (!primary) return;
    setSelectedGenres((prev) => {
      const rest = prev.filter((item) => item !== primary);
      return [primary, ...rest].slice(0, 15);
    });
  };

  const handleToggleEditGenre = (g: string) => {
    setEditGenres((prev) => {
      if (prev.includes(g)) {
        return prev.length > 1 ? prev.filter((item) => item !== g) : prev;
      }
      return prev.length < 15 ? [...prev, g] : prev;
    });
  };

  const handleSelectEditPrimaryGenre = (primary: string) => {
    if (!primary) return;
    setEditGenres((prev) => {
      const rest = prev.filter((item) => item !== primary);
      return [primary, ...rest].slice(0, 15);
    });
  };

  const handleAddCustomTag = () => {
    const clean = customTagInput.trim();
    if (!clean) return;
    if (!customTags.includes(clean) && customTags.length < 15) {
      setCustomTags((prev) => [...prev, clean]);
    }
    setCustomTagInput('');
  };

  const handleCreateBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setBookErr(null);
    setBookMsg(null);

    if (!title.trim()) {
      setBookErr('Informe o título da obra.');
      return;
    }
    if (authorName.trim().length < 2) {
      setBookErr('Informe o nome do autor.');
      return;
    }
    if (synopsis.trim().length < 10) {
      setBookErr('Preencha a sinopse (mínimo 10 caracteres).');
      return;
    }
    if (selectedGenres.length === 0) {
      setBookErr('Selecione pelo menos um gênero para categorizar sua obra.');
      return;
    }

    setCreatingBook(true);
    try {
      const created = await createBook(authUser, {
        title: title.trim(),
        authorName: authorName.trim(),
        translatorName: translatorName.trim() || undefined,
        synopsis: synopsis.trim(),
        coverUrl,
        workType,
        genres: selectedGenres,
        customTags,
        bookStatus,
        scheduleFrequency: scheduleFreq,
        earlyAccess: false,
        isAdminAuthor: isAdmin || Boolean(entitlement?.isAdmin),
      });

      await updateUserProfileFields(authUser.uid, { role: 'autor' });
      onBookCreated(created);
      setSelectedBookId(created.bookId);
      setTitle('');
      setAuthorName('');
      setTranslatorName('');
      setSynopsis('');
      setCustomTags([]);
      setCoverUrl(undefined);
      setBookMsg(
        `Obra "${created.title}" (${WORK_TYPE_LABELS[workType]}) publicada gratuitamente! Agora envie os capítulos, páginas, NovelChat ou volumes ao lado.`
      );
    } catch (err) {
      setBookErr(err instanceof Error ? err.message : 'Erro ao cadastrar a obra.');
    } finally {
      setCreatingBook(false);
    }
  };

  const handleDriveList = async (overrideFilter?: 'all' | 'pdf' | 'image') => {
    const activeFilter = overrideFilter || driveFilter;
    if (overrideFilter) setDriveFilter(overrideFilter);
    setDriveError(null);
    setDriveLoading(true);
    try {
      if (!hasDriveAccessToken()) {
        await connectGoogleDrive();
        setDriveConnected(true);
      }
      const files = await listGoogleDriveFiles(activeFilter);
      setDriveFiles(files);
      if (files.length === 0) {
        setDriveError('Nenhum arquivo PDF ou imagem encontrado no seu Google Drive.');
      }
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Falha ao acessar Google Drive.');
    } finally {
      setDriveLoading(false);
    }
  };

  const handleImportDrivePdf = async (file: DriveMediaFile) => {
    setDriveLoading(true);
    setDriveError(null);
    try {
      const imported = await downloadGoogleDrivePdfAsFile(file);
      setDriveSourcePdfFile(file);
      if (!unitTitle.trim()) {
        setUnitTitle(imported.name.replace(/\.pdf$/i, ''));
      }
      await inspectSelectedPdf(imported);
      setUnitMsg(
        storageTarget === 'drive'
          ? `PDF "${imported.name}" vinculado do Google Drive e pronto para ficar visível para todos!`
          : `PDF "${imported.name}" importado do Google Drive e pronto para publicação.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Erro ao importar PDF do Google Drive.');
    } finally {
      setDriveLoading(false);
    }
  };

  const handleUseDriveImage = async (
    file: DriveMediaFile,
    destination: 'page' | 'bookCover'
  ) => {
    setDriveLoading(true);
    setDriveError(null);
    try {
      const published = await publishDriveFilePubliclyForAll(file);
      setDriveConnected(true);
      if (destination === 'bookCover') {
        setCoverUrl(published.publicUrl);
        setBookMsg(`Capa "${file.name}" vinculada do Google Drive e visível para todos!`);
      } else {
        setImagePages((prev) =>
          [
            ...prev,
            {
              id: `drv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              fileName: published.fileName,
              fileSizeBytes: published.fileSizeBytes,
              previewUrl: published.publicUrl,
              preUploadedPublicUrl: published.publicUrl,
            },
          ].slice(0, 150)
        );
        setUnitMsg(`Página "${file.name}" adicionada do Google Drive (pública para todos).`);
      }
    } catch (err) {
      setDriveError(
        err instanceof Error ? err.message : 'Não foi possível compartilhar a imagem do Google Drive.'
      );
    } finally {
      setDriveLoading(false);
    }
  };

  const handlePublishUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBook) return;
    setUnitErr(null);
    setUnitMsg(null);
    setImageUploadStatus(null);

    if (!unitTitle.trim()) {
      setUnitErr('Informe o título do capítulo, episódio ou volume.');
      return;
    }

    if (scheduleMode === 'agendar' && !scheduledDateTime) {
      setUnitErr('Escolha a data e hora do agendamento.');
      return;
    }

    if (contentSource === 'pdf') {
      if (!pdfFile) {
        setUnitErr('Selecione um arquivo em PDF do dispositivo ou importe do Google Drive.');
        return;
      }
      if (pdfFile.type !== 'application/pdf' && !pdfFile.name.toLowerCase().endsWith('.pdf')) {
        setUnitErr('Formato inválido. Selecione um arquivo PDF válido.');
        return;
      }
    } else if (contentSource === 'imagens') {
      if (imagePages.length === 0) {
        setUnitErr('Selecione pelo menos 1 imagem de página do seu dispositivo.');
        return;
      }
    } else if (contentSource === 'texto') {
      if (bookTextBody.trim().length < 20) {
        setUnitErr('Digite ou carregue um arquivo .txt com o texto do capítulo (mínimo 20 caracteres).');
        return;
      }
    } else if (contentSource === 'novelchat') {
      if (chatEntries.length === 0) {
        setUnitErr('Adicione pelo menos 1 fala ou narração ao episódio NovelChat.');
        return;
      }
    }

    setPublishingUnit(true);
    try {
      let finalPdfUrl: string | undefined;
      let finalImageUrls: string[] | undefined;
      let finalSampleText: string | undefined;
      let finalChatMessages: NovelChatMessage[] | undefined;
      let finalFileName = `${unitType}_${unitNumber}`;
      let finalFileSizeBytes = 0;
      let exactPages = 1;
      let primaryFileId: string | undefined;
      const linkedFileIds: string[] = [];

      const volCoverId = extractFileIdFromUrl(volCoverUrl);
      if (volCoverId) linkedFileIds.push(volCoverId);

      if (contentSource === 'pdf' && pdfFile) {
        if (storageTarget === 'drive') {
          setUploadProgress({
            totalBytes: pdfFile.size,
            uploadedBytes: Math.round(pdfFile.size * 0.25),
            percent: 25,
            speedMbps: 0,
            statusText: 'Publicando PDF no seu Google Drive para todos...',
          });
          const uploadedDrive = driveSourcePdfFile
            ? await publishDriveFilePubliclyForAll(driveSourcePdfFile)
            : await uploadFileToGoogleDrivePublic(pdfFile, {
                labelPrefix: `${selectedBook.bookId}_${unitType}${unitNumber}`,
                onProgress: (pct) =>
                  setUploadProgress({
                    totalBytes: pdfFile.size,
                    uploadedBytes: Math.round((pdfFile.size * pct) / 100),
                    percent: pct,
                    speedMbps: 0,
                    statusText:
                      pct >= 85
                        ? 'Liberando leitura pública no Google Drive...'
                        : 'Enviando PDF para o Google Drive...',
                  }),
              });
          setDriveConnected(true);
          finalPdfUrl = uploadedDrive.publicUrl;
          finalFileName = uploadedDrive.fileName || pdfFile.name;
          finalFileSizeBytes = uploadedDrive.fileSizeBytes || pdfFile.size;
          exactPages = Math.max(1, detectedPageCount || 1);
          finalSampleText = detectedSampleText || undefined;
        } else {
          const uploaded = await uploadFileResumable(pdfFile, {
            kind: 'pdf',
            bookId: selectedBook.bookId,
            onProgress: setUploadProgress,
          });
          finalPdfUrl = uploaded.signedUrl;
          finalFileName = uploaded.fileName;
          finalFileSizeBytes = uploaded.fileSizeBytes;
          exactPages = Math.max(1, detectedPageCount || 1);
          finalSampleText = detectedSampleText || undefined;
          primaryFileId = uploaded.fileId;
          linkedFileIds.push(uploaded.fileId);
        }
      } else if (contentSource === 'imagens') {
        finalFileSizeBytes = imagePages.reduce((acc, item) => acc + item.fileSizeBytes, 0);
        finalFileName = `${imagePages.length}_imagens_${imagePages[0]?.fileName || 'pagina.jpg'}`;
        if (storageTarget === 'drive') {
          const urls: string[] = [];
          for (let i = 0; i < imagePages.length; i++) {
            const item = imagePages[i];
            setImageUploadStatus(
              `Publicando página ${i + 1} de ${imagePages.length} no seu Google Drive...`
            );
            if (item.preUploadedPublicUrl) {
              urls.push(item.preUploadedPublicUrl);
            } else if (item.file) {
              const uploadedDrive = await uploadFileToGoogleDrivePublic(item.file, {
                labelPrefix: `${selectedBook.bookId}_${unitType}${unitNumber}_p${i + 1}`,
              });
              urls.push(uploadedDrive.publicUrl);
            }
          }
          setDriveConnected(true);
          finalImageUrls = urls;
          exactPages = urls.length;
        } else {
          const localFiles = imagePages
            .map((item) => item.file)
            .filter((f): f is File => Boolean(f));
          setImageUploadStatus(`Enviando 0 de ${imagePages.length} páginas...`);
          const uploadedLocalUrls =
            localFiles.length > 0
              ? await uploadMultipleImagesWithFallback(
                  localFiles,
                  selectedBook.bookId,
                  (done, total) => {
                    setImageUploadStatus(`Enviando página ${done} de ${total}...`);
                  }
                )
              : [];
          let localCursor = 0;
          const mergedUrls: string[] = [];
          for (const item of imagePages) {
            if (item.preUploadedPublicUrl) {
              mergedUrls.push(item.preUploadedPublicUrl);
            } else if (item.file && localCursor < uploadedLocalUrls.length) {
              const u = uploadedLocalUrls[localCursor++];
              mergedUrls.push(u);
              const id = extractFileIdFromUrl(u);
              if (id) linkedFileIds.push(id);
            }
          }
          finalImageUrls = mergedUrls;
          exactPages = mergedUrls.length;
        }
      } else if (contentSource === 'texto') {
        const paginated = paginatePlainText(bookTextBody);
        finalSampleText = paginated.formatted;
        exactPages = paginated.pageCount;
        finalFileName = 'texto_livro.txt';
        finalFileSizeBytes = new Blob([paginated.formatted]).size;
      } else if (contentSource === 'novelchat') {
        finalChatMessages = chatEntries;
        exactPages = Math.max(1, chatEntries.length);
        finalFileName = 'episodio_novelchat.json';
        finalFileSizeBytes = new Blob([JSON.stringify(chatEntries)]).size;
      }

      if (linkedFileIds.length > 0) {
        await registerBookOnServer({
          bookId: selectedBook.bookId,
          earlyAccess: false,
          linkedFileIds,
        });
      }

      const publishStatus: PublishStatus =
        scheduleMode === 'agendar' ? 'agendado' : 'publicado';
      const resolvedReadingMode: ReadingMode =
        contentSource === 'imagens' && readingDirection === 'vertical'
          ? 'rolagem'
          : readingMode;

      if (unitType === 'chapter') {
        const ch = await addChapterToBook(authUser, selectedBook, {
          chapterNumber: unitNumber,
          title: unitTitle.trim(),
          pdfUrl: finalPdfUrl,
          imageUrls: finalImageUrls,
          fileName: finalFileName,
          fileSizeBytes: finalFileSizeBytes,
          pageCount: exactPages,
          readingMode: resolvedReadingMode,
          readingDirection,
          publishStatus,
          scheduledAt: scheduleMode === 'agendar' ? scheduledDateTime : undefined,
          notifyFollowers,
          sampleText: finalSampleText,
          chatMessages: finalChatMessages,
        });

        if (scheduleMode === 'agendar') {
          await registerServerSchedule({
            bookId: selectedBook.bookId,
            unitType: 'chapter',
            unitId: ch.chapterId,
            bookTitle: selectedBook.title,
            unitTitle: ch.title,
            fileId: primaryFileId,
            scheduledAt: scheduledDateTime,
            notifyFollowers,
          });
        }

        setBookChapters((prev) =>
          [...prev, ch].sort((a, b) => a.chapterNumber - b.chapterNumber)
        );
        onBookUpdated(selectedBook.bookId, {
          totalChapters: (selectedBook.totalChapters || 0) + 1,
        });
      } else {
        const vol = await addVolumeToBook(authUser, selectedBook, {
          volumeNumber: unitNumber,
          title: unitTitle.trim(),
          coverUrl: volCoverUrl,
          pdfUrl: finalPdfUrl,
          imageUrls: finalImageUrls,
          fileName: finalFileName,
          fileSizeBytes: finalFileSizeBytes,
          pageCount: exactPages,
          includedChapters: includedChapters.trim() || undefined,
          readingMode: resolvedReadingMode,
          readingDirection,
          publishStatus,
          scheduledAt: scheduleMode === 'agendar' ? scheduledDateTime : undefined,
          notifyFollowers,
          sampleText: finalSampleText,
          chatMessages: finalChatMessages,
        });

        if (scheduleMode === 'agendar') {
          await registerServerSchedule({
            bookId: selectedBook.bookId,
            unitType: 'volume',
            unitId: vol.volumeId,
            bookTitle: selectedBook.title,
            unitTitle: vol.title,
            fileId: primaryFileId,
            scheduledAt: scheduledDateTime,
            notifyFollowers,
          });
        }

        setBookVolumes((prev) =>
          [...prev, vol].sort((a, b) => a.volumeNumber - b.volumeNumber)
        );
        onBookUpdated(selectedBook.bookId, {
          totalVolumes: (selectedBook.totalVolumes || 0) + 1,
        });
      }

      await updateUserProfileFields(authUser.uid, {
        monthlyUploadsCount: liveMonthlyUploads + 1,
        storageUsedBytes: liveStorageBytes + finalFileSizeBytes,
      });
      await refreshServerState();

      setUnitTitle('');
      setIncludedChapters('');
      setPdfFile(null);
      setDriveSourcePdfFile(null);
      setDetectedPageCount(null);
      setDetectedSampleText('');
      setDetectedPreviewUrl(undefined);
      setVolCoverUrl(undefined);
      imagePages.forEach((item) => {
        if (item.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
      setImagePages([]);
      setImageUploadStatus(null);
      setBookTextBody('');
      setChatEntries([]);
      setUploadProgress(null);
      setUnitNumber((n) => n + 1);
      setUnitMsg(
        scheduleMode === 'agendar'
          ? `Publicação gratuita (${exactPages} ${contentSource === 'novelchat' ? 'mensagens' : 'páginas'}) agendada no servidor!`
          : `Publicado gratuitamente (${exactPages} ${contentSource === 'novelchat' ? 'mensagens' : 'páginas'}) e disponível para todos os leitores!`
      );
    } catch (err) {
      setUnitErr(err instanceof Error ? err.message : 'Falha ao publicar conteúdo.');
    } finally {
      setPublishingUnit(false);
    }
  };

  const handleToggleBookStatus = async (book: Book) => {
    const next: BookStatus = book.bookStatus === 'completa' ? 'em_andamento' : 'completa';
    await updateBookMetadata(book.bookId, { bookStatus: next });
    onBookUpdated(book.bookId, { bookStatus: next });
  };

  const handleToggleSchedulePause = async (book: Book) => {
    const next = !book.schedulePaused;
    await updateBookMetadata(book.bookId, { schedulePaused: next });
    await pauseServerBookSchedules(book.bookId, next);
    onBookUpdated(book.bookId, { schedulePaused: next });
    await refreshServerState();
  };

  const handleStartEditBook = (book: Book) => {
    setEditingBookId(book.bookId);
    setEditTitle(book.title);
    setEditAuthorName(book.authorName);
    setEditTranslatorName(book.translatorName || '');
    setEditSynopsis(book.synopsis);
    setEditWorkType(book.workType || 'manga');
    setEditGenres(
      book.genres && book.genres.length > 0
        ? book.genres
        : [availableGenres[0] || 'Ação']
    );
    setEditGenreSearch('');
    setEditScheduleFreq(book.scheduleFrequency);
    setEditErr(null);
  };

  const handleSaveBookEdit = async (book: Book) => {
    setEditErr(null);
    if (!editTitle.trim()) {
      setEditErr('Informe o título da obra.');
      return;
    }
    if (editAuthorName.trim().length < 2) {
      setEditErr('Informe o nome do autor (mínimo 2 caracteres).');
      return;
    }
    if (editSynopsis.trim().length < 10) {
      setEditErr('A sinopse precisa ter pelo menos 10 caracteres.');
      return;
    }
    if (editGenres.length === 0) {
      setEditErr('Selecione pelo menos 1 gênero para a obra.');
      return;
    }
    setSavingEdit(true);
    try {
      const updates: Partial<Book> = {
        title: editTitle.trim(),
        authorName: editAuthorName.trim(),
        translatorName: editTranslatorName.trim(),
        synopsis: editSynopsis.trim(),
        workType: editWorkType,
        genres: editGenres,
        scheduleFrequency: editScheduleFreq,
      };
      await updateBookMetadata(book.bookId, updates);
      onBookUpdated(book.bookId, updates);
      setEditingBookId(null);
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : 'Erro ao atualizar dados da obra.');
    } finally {
      setSavingEdit(false);
    }
  };

  const selectedBookJobs = serverSchedules.filter(
    (j) => j.bookId === selectedBook?.bookId
  );

  const previewTextPages = paginatePlainText(bookTextBody);

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
            Estúdio de Publicação Gratuita
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Publique Livros, Mangás, Manhwas, Webtoons, HQs, Light Novels e NovelChat carregando capa e arquivos direto do seu dispositivo — 100% grátis e sem taxas.
          </p>
        </div>

        {/* Free Publishing Summary */}
        <div className="rounded-2xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 px-4 py-3 flex items-center gap-3 shrink-0">
          <Sparkles className="w-4 h-4 text-[#0EA5A4] shrink-0" />
          <div className="text-xs">
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              {isRootAdmin
                ? 'Admin Principal · Publicação Livre'
                : isAdmin || entitlement?.isAdmin
                  ? 'Publicador Autorizado · Grátis'
                  : 'Publicação 100% Gratuita (sem taxas)'}
            </p>
            <p className="text-[11px] font-mono-nums text-slate-500 flex items-center gap-1.5">
              <HardDrive className="w-3 h-3" />
              <span>
                Envios: {liveMonthlyUploads} · Uso: {formatBytesLabel(liveStorageBytes)}
              </span>
            </p>
          </div>
        </div>
      </div>

      {/* Google Drive Public Storage Selector */}
      <section className="rounded-3xl bg-white dark:bg-[#141A24] border border-[#EAE4F7] dark:border-slate-800 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#0EA5A4]" />
            <span>Onde guardar seus mangás, capas e livros publicados</span>
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            Escolha enviar para o servidor do KomaFolio ou hospedar diretamente na pasta pública do seu <strong>Google Drive</strong> (visível para todos os leitores do app).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setStorageTarget('server')}
            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
              storageTarget === 'server'
                ? 'bg-[#B11C43] border-[#B11C43] text-white'
                : 'bg-[#F3EFFB] dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            Servidor KomaFolio
          </button>
          <button
            type="button"
            disabled={driveLoading}
            onClick={() => {
              if (!driveConnected && !hasDriveAccessToken()) {
                handleConnectGoogleDrive(true);
              } else {
                setDriveConnected(true);
                setStorageTarget('drive');
              }
            }}
            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              storageTarget === 'drive'
                ? 'bg-[#0EA5A4] border-[#0EA5A4] text-white'
                : 'bg-[#F3EFFB] dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <Cloud className="w-3.5 h-3.5" />
            <span>
              {driveConnected
                ? 'Meu Google Drive (Público)'
                : 'Conectar meu Google Drive (Público)'}
            </span>
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Form 1: Create Book / Manga / Webtoon / NovelChat */}
        <form
          onSubmit={handleCreateBook}
          className="lg:col-span-6 bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-5"
        >
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            1. Cadastrar Nova Obra
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="sm:col-span-2 block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Título da obra *
              </span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={140}
                placeholder="Ex: Crônicas da Lua Carmesim"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Formato *
              </span>
              <select
                value={workType}
                onChange={(e) => setWorkType(e.target.value as WorkType)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm font-semibold"
              >
                {(Object.keys(WORK_TYPE_LABELS) as WorkType[]).map((key) => (
                  <option key={key} value={key}>
                    {WORK_TYPE_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Autor da obra *
              </span>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                maxLength={100}
                placeholder="Nome do autor ou estúdio"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Tradução por (opcional)
              </span>
              <input
                type="text"
                value={translatorName}
                onChange={(e) => setTranslatorName(e.target.value)}
                maxLength={100}
                placeholder="Ex: Scan ou tradutor"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Sinopse *
            </span>
            <textarea
              rows={3}
              value={synopsis}
              onChange={(e) => setSynopsis(e.target.value)}
              maxLength={2000}
              placeholder="Conte o resumo da história para os leitores..."
              className="w-full p-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
            />
          </label>

          {/* Genre & Category Selector (Ação, Romance, Fantasia, Terror, Comédia, LGBT+, etc.) */}
          <div className="space-y-3 p-3.5 rounded-2xl bg-[#FAF8FF] dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-[#B11C43]" />
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Seletor de Gêneros * ({selectedGenres.length}/15)
                </span>
              </div>
              <div className="relative w-full sm:w-48">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={genreSearch}
                  onChange={(e) => setGenreSearch(e.target.value)}
                  placeholder="Buscar gênero (ex: LGBT, Terror)..."
                  aria-label="Filtrar gêneros da obra"
                  className="w-full min-h-[34px] pl-8 pr-2.5 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-[11px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Gênero principal
                </span>
                <select
                  aria-label="Gênero principal da obra"
                  value={selectedGenres[0] || availableGenres[0] || 'Ação'}
                  onChange={(e) => handleSelectPrimaryGenre(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100"
                >
                  {availableGenres.map((genre) => (
                    <option key={genre} value={genre}>
                      {genre}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Selecionados (clique para remover)
                </span>
                <div className="flex flex-wrap gap-1.5 min-h-[38px] items-center">
                  {selectedGenres.map((g, index) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => handleToggleGenre(g)}
                      title={
                        selectedGenres.length <= 1
                          ? 'Pelo menos 1 gênero é obrigatório'
                          : `Remover ${g}`
                      }
                      className="min-h-[28px] px-2.5 rounded-lg bg-[#B11C43] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>
                        {index === 0 ? `${g} (Principal)` : g}
                      </span>
                      {selectedGenres.length > 1 && <X className="w-3 h-3" />}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Toque para adicionar ou remover gêneros secundários:
              </span>
              {filteredGenres.length === 0 ? (
                <p className="text-xs text-slate-500 py-2">
                  Nenhum gênero encontrado para "{genreSearch}".
                </p>
              ) : (
                <div className="max-h-44 overflow-y-auto flex flex-wrap gap-1.5 p-1">
                  {filteredGenres.map((g) => {
                    const active = selectedGenres.includes(g);
                    return (
                      <button
                        key={g}
                        type="button"
                        onClick={() => handleToggleGenre(g)}
                        aria-pressed={active}
                        className={`min-h-[32px] px-2.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#B11C43] text-white'
                            : 'bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-[#B11C43]/50'
                        }`}
                      >
                        {g}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Custom Tags */}
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Tags personalizadas (opcional)
            </span>
            <div className="flex gap-2">
              <input
                type="text"
                value={customTagInput}
                onChange={(e) => setCustomTagInput(e.target.value)}
                placeholder="Ex: Protagonista Forte, Colorido..."
                className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs"
              />
              <button
                type="button"
                onClick={handleAddCustomTag}
                className="min-h-[40px] px-4 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
              >
                Adicionar
              </button>
            </div>
            {customTags.length > 0 && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Tags adicionadas: {customTags.join(' · ')}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Status da obra
              </span>
              <select
                value={bookStatus}
                onChange={(e) => setBookStatus(e.target.value as BookStatus)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              >
                <option value="em_andamento">Em andamento</option>
                <option value="completa">Completa</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Ritmo de postagem
              </span>
              <select
                value={scheduleFreq}
                onChange={(e) => setScheduleFreq(e.target.value as ScheduleFrequency)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
              >
                <option value="manual">Manual</option>
                <option value="diaria">Diária</option>
                <option value="dia_sim_dia_nao">Dia sim, dia não</option>
                <option value="semanal">Semanal</option>
                <option value="quinzenal">Quinzenal</option>
              </select>
            </label>
          </div>

          {/* Native Local Cover Picker */}
          <div className="flex items-center justify-between gap-4 p-3 rounded-2xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <BookCover
                title={title || 'Nova Capa'}
                authorName={authorName || 'Autor'}
                coverUrl={coverUrl}
                className="w-12 h-16 rounded-lg"
              />
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Capa do dispositivo (armazenamento)
                </p>
                <p className="text-[11px] text-slate-500">
                  {uploadingCover
                    ? 'Enviando capa...'
                    : coverUrl
                      ? 'Capa salva com sucesso'
                      : 'JPG, PNG, WebP ou GIF'}
                </p>
              </div>
            </div>
            <label className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0">
              <ImageIcon className="w-3.5 h-3.5 text-[#B11C43]" />
              <span>{uploadingCover ? 'Enviando...' : 'Carregar do dispositivo'}</span>
              <input
                type="file"
                disabled={uploadingCover}
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={(e) => handleLocalCoverPick(e, 'book')}
                className="sr-only"
              />
            </label>
          </div>

          {bookErr && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-4 py-3 text-xs text-rose-700 dark:text-rose-200">
              {bookErr}
            </div>
          )}
          {bookMsg && (
            <div className="rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 px-4 py-3 text-xs text-teal-800 dark:text-teal-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{bookMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={creatingBook || uploadingCover}
            className="w-full min-h-[46px] rounded-2xl bg-[#B11C43] hover:bg-[#941536] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {creatingBook ? 'Publicando obra...' : 'Cadastrar Obra Grátis'}
          </button>
        </form>

        {/* Form 2: Publish Chapter, Volume, Image Strip, PDF, Book Text or NovelChat */}
        <form
          onSubmit={handlePublishUnit}
          className="lg:col-span-6 bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-5"
        >
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            2. Publicar Capítulo, Episódio ou Volume
          </h2>

          {myBooks.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Cadastre primeiro uma obra ao lado para enviar páginas em imagens, PDFs, textos de livros ou diálogos NovelChat direto do seu dispositivo.
            </p>
          ) : (
            <>
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Selecionar obra
                </span>
                <select
                  value={selectedBookId}
                  onChange={(e) => setSelectedBookId(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
                >
                  {myBooks.map((b) => (
                    <option key={b.bookId} value={b.bookId}>
                      {b.title} ({b.workType ? WORK_TYPE_LABELS[b.workType] : 'Obra'})
                    </option>
                  ))}
                </select>
              </label>

              {/* Chapter vs Volume Switch */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[#F3EFFB] dark:bg-[#0B0F17]">
                <button
                  type="button"
                  onClick={() => setUnitType('chapter')}
                  className={`min-h-[40px] rounded-xl text-xs font-semibold cursor-pointer ${
                    unitType === 'chapter'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  Por Capítulo / Episódio
                </button>
                <button
                  type="button"
                  onClick={() => setUnitType('volume')}
                  className={`min-h-[40px] rounded-xl text-xs font-semibold cursor-pointer ${
                    unitType === 'volume'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  Por Volume Agrupado
                </button>
              </div>

              {/* 4 Content Source Tabs */}
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Tipo de arquivo / conteúdo do dispositivo
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'imagens', label: 'Imagens (Mangá)', icon: <Images className="w-3.5 h-3.5" /> },
                      { id: 'pdf', label: 'Arquivo PDF', icon: <FileText className="w-3.5 h-3.5" /> },
                      { id: 'texto', label: 'Texto / .TXT', icon: <BookText className="w-3.5 h-3.5" /> },
                      { id: 'novelchat', label: 'NovelChat', icon: <MessageSquarePlus className="w-3.5 h-3.5" /> },
                    ] as Array<{ id: ContentSource; label: string; icon: React.ReactNode }>
                  ).map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      onClick={() => setContentSource(src.id)}
                      className={`min-h-[40px] px-2.5 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 border cursor-pointer ${
                        contentSource === src.id
                          ? 'bg-[#B11C43] border-[#B11C43] text-white'
                          : 'bg-[#F3EFFB] dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {src.icon}
                      <span>{src.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Número
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={unitNumber}
                    onChange={(e) => setUnitNumber(Number(e.target.value) || 1)}
                    className="w-full min-h-[44px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm font-mono-nums"
                  />
                </label>

                <label className="col-span-2 block space-y-1.5">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Título do {unitType === 'chapter' ? 'capítulo' : 'volume'} *
                  </span>
                  <input
                    type="text"
                    value={unitTitle}
                    onChange={(e) => setUnitTitle(e.target.value)}
                    placeholder={
                      unitType === 'chapter'
                        ? 'Ex: Capítulo 1 — O Despertar'
                        : 'Ex: Volume 1 — Edição Completa'
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm"
                  />
                </label>
              </div>

              {unitType === 'volume' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Capítulos incluídos
                    </span>
                    <input
                      type="text"
                      value={includedChapters}
                      onChange={(e) => setIncludedChapters(e.target.value)}
                      placeholder="Ex: Capítulos 1 a 10"
                      className="w-full min-h-[40px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs"
                    />
                  </label>

                  <label className="flex items-center justify-center min-h-[40px] mt-auto px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-semibold cursor-pointer gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-[#0EA5A4]" />
                    <span>{volCoverUrl ? 'Capa enviada' : 'Capa do volume (opcional)'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={(e) => handleLocalCoverPick(e, 'volume')}
                      className="sr-only"
                    />
                  </label>
                </div>
              )}

              {/* SOURCE 1: MULTI-IMAGE UPLOAD (Mangá, Manhwa, Webtoon, HQ) */}
              {contentSource === 'imagens' && (
                <div className="rounded-2xl p-4 bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Páginas de Mangá, Manhwa, Webtoon ou HQ ({imagePages.length})
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {storageTarget === 'drive'
                          ? 'As páginas carregadas serão enviadas para seu Google Drive e liberadas para todos.'
                          : 'Selecione várias imagens do dispositivo e ajuste a ordem abaixo.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="min-h-[38px] px-3.5 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Carregar do dispositivo</span>
                        <input
                          type="file"
                          multiple
                          accept="image/jpeg,image/png,image/webp,image/gif"
                          onChange={handlePickComicImages}
                          className="sr-only"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => handleDriveList('image')}
                        disabled={driveLoading}
                        className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Cloud className="w-3.5 h-3.5 text-[#0EA5A4]" />
                        <span>{driveLoading ? 'Conectando...' : 'Google Drive'}</span>
                      </button>
                    </div>
                  </div>

                  {driveError && (
                    <p className="text-xs text-rose-600 dark:text-rose-300">{driveError}</p>
                  )}

                  {driveFiles.length > 0 && (
                    <div className="max-h-40 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#141A24] rounded-xl p-2 space-y-1">
                      <div className="flex items-center justify-between px-2 py-1 text-[11px] text-slate-500">
                        <span>Arquivos no seu Google Drive</span>
                        <div className="flex gap-1.5">
                          {(['image', 'pdf', 'all'] as const).map((f) => (
                            <button
                              key={f}
                              type="button"
                              onClick={() => handleDriveList(f)}
                              className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                                driveFilter === f
                                  ? 'bg-[#0EA5A4] text-white'
                                  : 'bg-[#F3EFFB] dark:bg-slate-800'
                              }`}
                            >
                              {f === 'image' ? 'Imagens' : f === 'pdf' ? 'PDFs' : 'Todos'}
                            </button>
                          ))}
                        </div>
                      </div>
                      {driveFiles.map((df) => {
                        const isImg = df.mimeType.startsWith('image/');
                        return (
                          <div
                            key={df.id}
                            className="px-2 py-2 text-xs flex items-center justify-between gap-2"
                          >
                            <span className="truncate font-medium">{df.name}</span>
                            {isImg ? (
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleUseDriveImage(df, 'bookCover')}
                                  className="text-[11px] font-semibold text-[#B11C43] hover:underline cursor-pointer"
                                >
                                  Capa
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleUseDriveImage(df, 'page')}
                                  className="text-[11px] font-semibold text-[#0EA5A4] hover:underline cursor-pointer"
                                >
                                  + Página
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setContentSource('pdf');
                                  handleImportDrivePdf(df);
                                }}
                                className="text-[11px] font-semibold text-[#0EA5A4] shrink-0 cursor-pointer"
                              >
                                Importar PDF
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {imagePages.length > 0 && (
                    <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                      {imagePages.map((img, idx) => (
                        <div
                          key={img.id}
                          className="flex items-center justify-between gap-2 p-2 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="font-mono-nums text-[11px] font-bold text-[#0EA5A4] w-6 text-center">
                              #{idx + 1}
                            </span>
                            <img
                              src={img.previewUrl}
                              alt={`Página ${idx + 1}`}
                              className="w-9 h-12 object-cover rounded-lg shrink-0"
                            />
                            <span className="text-xs truncate text-slate-700 dark:text-slate-200">
                              {img.fileName}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => moveImagePage(idx, -1)}
                              disabled={idx === 0}
                              aria-label="Mover página para cima"
                              className="p-1.5 rounded-lg bg-[#F3EFFB] dark:bg-slate-800 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveImagePage(idx, 1)}
                              disabled={idx === imagePages.length - 1}
                              aria-label="Mover página para baixo"
                              className="p-1.5 rounded-lg bg-[#F3EFFB] dark:bg-slate-800 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeImagePage(img.id)}
                              aria-label="Remover página"
                              className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {imageUploadStatus && (
                    <p className="text-xs font-semibold text-[#0EA5A4]">{imageUploadStatus}</p>
                  )}
                </div>
              )}

              {/* SOURCE 2: PDF PICKER + GOOGLE DRIVE */}
              {contentSource === 'pdf' && (
                <div className="rounded-2xl p-4 bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      {detectedPreviewUrl ? (
                        <img
                          src={detectedPreviewUrl}
                          alt="Prévia da página 1 do PDF"
                          className="w-10 h-14 object-cover rounded-lg border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-14 rounded-lg bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 flex items-center justify-center shrink-0">
                          <FileText className="w-4 h-4 text-slate-400" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                          {pdfFile
                            ? `${pdfFile.name} (${formatBytesLabel(pdfFile.size)})`
                            : 'Selecione um arquivo PDF do dispositivo'}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {inspectingPdf
                            ? 'Calculando páginas reais do PDF...'
                            : detectedPageCount !== null
                              ? `${detectedPageCount} página${detectedPageCount > 1 ? 's' : ''} detectada${detectedPageCount > 1 ? 's' : ''}`
                              : 'Envio binário em partes com retomada automática.'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <label className="min-h-[38px] px-3 rounded-xl bg-[#B11C43] hover:bg-[#941536] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Carregar PDF do dispositivo</span>
                        <input
                          type="file"
                          accept="application/pdf,.pdf"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            setDriveSourcePdfFile(null);
                            if (f) inspectSelectedPdf(f);
                          }}
                          className="sr-only"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={() => handleDriveList('pdf')}
                        disabled={driveLoading}
                        className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Cloud className="w-3.5 h-3.5 text-[#0EA5A4]" />
                        <span>{driveLoading ? 'Conectando...' : 'Google Drive'}</span>
                      </button>
                    </div>
                  </div>

                  {driveError && (
                    <p className="text-xs text-rose-600 dark:text-rose-300">{driveError}</p>
                  )}

                  {driveFiles.length > 0 && (
                    <div className="max-h-36 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#141A24] rounded-xl p-2">
                      {driveFiles
                        .filter((df) => df.mimeType === 'application/pdf' || df.name.toLowerCase().endsWith('.pdf'))
                        .map((df) => (
                          <button
                            key={df.id}
                            type="button"
                            onClick={() => handleImportDrivePdf(df)}
                            className="w-full text-left px-2 py-2 text-xs hover:bg-[#F3EFFB] dark:hover:bg-slate-800 rounded-lg flex items-center justify-between gap-2"
                          >
                            <span className="truncate font-medium">{df.name}</span>
                            <span className="text-[#0EA5A4] font-semibold shrink-0">Importar</span>
                          </button>
                        ))}
                    </div>
                  )}

                  {uploadProgress && (
                    <div className="space-y-1 pt-1">
                      <div className="flex justify-between text-[11px] font-mono-nums text-slate-600 dark:text-slate-300">
                        <span>{uploadProgress.statusText}</span>
                        <span>
                          {uploadProgress.percent}% · {uploadProgress.speedMbps} MB/s
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          style={{ width: `${uploadProgress.percent}%` }}
                          className="h-full bg-[#0EA5A4] transition-all"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* SOURCE 3: BOOK TEXT / .TXT UPLOAD */}
              {contentSource === 'texto' && (
                <div className="rounded-2xl p-4 bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Texto do Livro ou Light Novel ({previewTextPages.pageCount} pág. estimadas)
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Escreva abaixo ou carregue um arquivo .txt do seu dispositivo.
                      </p>
                    </div>
                    <label className="min-h-[36px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer">
                      <Upload className="w-3.5 h-3.5 text-[#0EA5A4]" />
                      <span>Carregar .TXT</span>
                      <input
                        type="file"
                        accept=".txt,text/plain,.md"
                        onChange={handlePickTxtFile}
                        className="sr-only"
                      />
                    </label>
                  </div>
                  <textarea
                    rows={6}
                    value={bookTextBody}
                    onChange={(e) => setBookTextBody(e.target.value)}
                    placeholder="Cole ou escreva o texto completo do capítulo aqui... (opcional: use ---PAGE--- para quebra manual de página)"
                    className="w-full p-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs leading-relaxed"
                  />
                </div>
              )}

              {/* SOURCE 4: NOVELCHAT INTERACTIVE BUILDER */}
              {contentSource === 'novelchat' && (
                <div className="rounded-2xl p-4 bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-3">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Criador de Episódio NovelChat ({chatEntries.length} mensagens)
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={chatSender}
                      disabled={chatSide === 'narrator'}
                      onChange={(e) => setChatSender(e.target.value)}
                      placeholder="Nome do personagem"
                      className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs disabled:opacity-50"
                    />
                    <select
                      value={chatSide}
                      onChange={(e) =>
                        setChatSide(e.target.value as 'left' | 'right' | 'narrator')
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                    >
                      <option value="left">Balão à Esquerda</option>
                      <option value="right">Balão à Direita</option>
                      <option value="narrator">Texto de Narrador (Centro)</option>
                    </select>
                  </div>

                  {chatSide !== 'narrator' && (
                    <div className="flex items-center gap-2 text-[11px] text-slate-500">
                      <span>Cor do personagem:</span>
                      {CHAT_COLOR_SWATCHES.map((swatch) => (
                        <button
                          key={swatch}
                          type="button"
                          onClick={() => setChatColor(swatch)}
                          style={{ backgroundColor: swatch }}
                          aria-label={`Cor ${swatch}`}
                          className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                            chatColor === swatch ? 'border-slate-900 dark:border-white scale-110' : 'border-transparent'
                          }`}
                        />
                      ))}
                    </div>
                  )}

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={chatLine}
                      onChange={(e) => setChatLine(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddChatEntry();
                        }
                      }}
                      placeholder="Digite a fala ou narração e clique em Adicionar..."
                      className="flex-1 min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleAddChatEntry}
                      className="min-h-[40px] px-3.5 rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar</span>
                    </button>
                  </div>

                  {chatEntries.length > 0 && (
                    <div className="max-h-48 overflow-y-auto space-y-1.5 pt-1">
                      {chatEntries.map((entry, idx) => (
                        <div
                          key={entry.id}
                          className="p-2 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <span
                              className="font-bold mr-1.5"
                              style={{
                                color:
                                  entry.side === 'narrator'
                                    ? '#6B667A'
                                    : entry.avatarColor || '#B11C43',
                              }}
                            >
                              [{entry.side === 'narrator' ? 'Narrador' : entry.sender}]
                            </span>
                            <span className="text-slate-700 dark:text-slate-200 break-words">
                              {entry.text}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => moveChatEntry(idx, -1)}
                              disabled={idx === 0}
                              className="p-1 rounded bg-[#F3EFFB] dark:bg-slate-800 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveChatEntry(idx, 1)}
                              disabled={idx === chatEntries.length - 1}
                              className="p-1 rounded bg-[#F3EFFB] dark:bg-slate-800 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setChatEntries((prev) => prev.filter((c) => c.id !== entry.id))
                              }
                              className="p-1 text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Direction + Mode + Schedule */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {contentSource === 'imagens' || contentSource === 'pdf' ? (
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Direção de leitura (Mangá / Webtoon / HQ)
                    </span>
                    <select
                      value={readingDirection}
                      onChange={(e) => {
                        const next = e.target.value as ReadingDirection;
                        setReadingDirection(next);
                        if (next === 'vertical') setReadingMode('rolagem');
                        else setReadingMode('pagina');
                      }}
                      className="w-full min-h-[42px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                    >
                      <option value="vertical">Webtoon (Rolagem Vertical Contínua)</option>
                      <option value="rtl">Mangá (Direita → Esquerda)</option>
                      <option value="ltr">HQ / Livro (Esquerda → Direita)</option>
                    </select>
                  </label>
                ) : (
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Modo padrão de leitura
                    </span>
                    <select
                      value={readingMode}
                      onChange={(e) => setReadingMode(e.target.value as ReadingMode)}
                      className="w-full min-h-[42px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                    >
                      <option value="pagina">Modo página (transição)</option>
                      <option value="rolagem">Rolagem vertical contínua</option>
                    </select>
                  </label>
                )}

                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Momento da publicação
                  </span>
                  <select
                    value={scheduleMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as 'agora' | 'agendar';
                      setScheduleMode(nextMode);
                      if (nextMode === 'agendar' && !scheduledDateTime) {
                        setScheduledDateTime(
                          computeSuggestedScheduleDate(
                            selectedBook?.scheduleFrequency || 'semanal'
                          )
                        );
                      }
                    }}
                    className="w-full min-h-[42px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                  >
                    <option value="agora">Publicar imediatamente</option>
                    <option value="agendar">Agendar data e hora</option>
                  </select>
                </label>
              </div>

              {scheduleMode === 'agendar' && (
                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-[#0EA5A4]" />
                    <span>Data e hora da publicação automática</span>
                  </span>
                  <input
                    type="datetime-local"
                    value={scheduledDateTime}
                    onChange={(e) => setScheduledDateTime(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs"
                  />
                </label>
              )}

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyFollowers}
                  onChange={(e) => setNotifyFollowers(e.target.checked)}
                  className="rounded accent-[#0EA5A4] w-4 h-4"
                />
                <span>Notificar seguidores quando publicado</span>
              </label>

              {unitErr && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-4 py-3 text-xs text-rose-700 dark:text-rose-200">
                  {unitErr}
                </div>
              )}
              {unitMsg && (
                <div className="rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 px-4 py-3 text-xs text-teal-800 dark:text-teal-200">
                  {unitMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={publishingUnit || inspectingPdf || uploadingCover}
                className="w-full min-h-[46px] rounded-2xl bg-[#0EA5A4] hover:bg-[#0D9488] text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <FilePlus2 className="w-4 h-4" />
                <span>
                  {publishingUnit
                    ? imageUploadStatus || 'Publicando gratuitamente...'
                    : inspectingPdf
                      ? 'Lendo páginas do PDF...'
                      : scheduleMode === 'agendar'
                        ? 'Agendar Publicação Grátis'
                        : 'Publicar Agora (Grátis)'}
                </span>
              </button>
            </>
          )}
        </form>
      </div>

      {/* Author Books, Metadata Editor & Server Schedule Execution Log */}
      {myBooks.length > 0 && (
        <section className="bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Gerenciar Obras e Fila de Publicação
            </h2>
            <button
              type="button"
              onClick={refreshServerState}
              className="min-h-[34px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#0EA5A4]" />
              <span>Atualizar fila</span>
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {myBooks.map((book) => {
              const isEditing = editingBookId === book.bookId;
              const isConfirmingDel = confirmDeleteBookId === book.bookId;
              return (
                <div key={book.bookId} className="py-4 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                          {book.title}
                        </p>
                        {book.workType && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-[#FFF0F3] dark:bg-rose-950/40 text-[#B11C43] dark:text-[#FF5C82]">
                            {WORK_TYPE_LABELS[book.workType]}
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-lg ${
                            book.moderationStatus === 'aprovado'
                              ? 'bg-teal-50 dark:bg-teal-950/40 text-[#0EA5A4]'
                              : book.moderationStatus === 'pendente'
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-300'
                                : 'bg-rose-50 dark:bg-rose-950/40 text-[#B11C43]'
                          }`}
                        >
                          {book.moderationStatus === 'aprovado'
                            ? 'Publicada'
                            : book.moderationStatus === 'pendente'
                              ? 'Em análise'
                              : 'Suspensa'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {book.authorName}
                        {book.translatorName ? ` · Tradução: ${book.translatorName}` : ''} ·{' '}
                        {book.genres.slice(0, 4).join(' · ')} ·{' '}
                        <span className="font-semibold text-[#0EA5A4]">
                          {book.bookStatus === 'completa' ? 'Completa' : 'Em andamento'}
                        </span>{' '}
                        · {book.totalChapters} capítulos · {book.totalVolumes} volumes ·{' '}
                        <span className="font-mono-nums">{book.readsCount || 0} leituras</span>
                      </p>
                      {book.moderationStatus === 'suspenso' && book.suspensionReason && (
                        <p className="text-xs text-[#B11C43]">
                          Motivo: {book.suspensionReason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          isEditing ? setEditingBookId(null) : handleStartEditBook(book)
                        }
                        className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-[#0EA5A4]" />
                        <span>{isEditing ? 'Cancelar edição' : 'Editar'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleBookStatus(book)}
                        className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold hover:text-[#B11C43] cursor-pointer"
                      >
                        {book.bookStatus === 'completa'
                          ? 'Marcar Em andamento'
                          : 'Marcar Completa'}
                      </button>

                      {book.bookStatus === 'em_andamento' && (
                        <button
                          type="button"
                          onClick={() => handleToggleSchedulePause(book)}
                          className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          {book.schedulePaused ? (
                            <>
                              <Play className="w-3.5 h-3.5 text-[#0EA5A4]" />
                              <span>Retomar</span>
                            </>
                          ) : (
                            <>
                              <Pause className="w-3.5 h-3.5 text-[#B11C43]" />
                              <span>Pausar</span>
                            </>
                          )}
                        </button>
                      )}

                      {isConfirmingDel ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteBookWithUnits(book);
                            setConfirmDeleteBookId(null);
                            onBookDeleted(book.bookId);
                            await refreshServerState();
                          }}
                          className="min-h-[36px] px-3 rounded-xl bg-[#B11C43] text-white text-xs font-semibold cursor-pointer"
                        >
                          Confirmar exclusão
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteBookId(book.bookId)}
                          aria-label={`Excluir obra ${book.title}`}
                          className="min-h-[36px] px-3 rounded-xl bg-[#F3EFFB] dark:bg-slate-800 text-slate-500 hover:text-[#B11C43] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Excluir</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing && (
                    <div className="p-4 rounded-2xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder="Título"
                          className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                        />
                        <select
                          value={editWorkType}
                          onChange={(e) => setEditWorkType(e.target.value as WorkType)}
                          className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                        >
                          {(Object.keys(WORK_TYPE_LABELS) as WorkType[]).map((key) => (
                            <option key={key} value={key}>
                              {WORK_TYPE_LABELS[key]}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={editAuthorName}
                          onChange={(e) => setEditAuthorName(e.target.value)}
                          placeholder="Autor da obra"
                          className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                        />
                        <input
                          type="text"
                          value={editTranslatorName}
                          onChange={(e) => setEditTranslatorName(e.target.value)}
                          placeholder="Tradutor (opcional)"
                          className="min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={editSynopsis}
                        onChange={(e) => setEditSynopsis(e.target.value)}
                        className="w-full p-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                      />

                      {/* Edit Genres Selector */}
                      <div className="p-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                            <Tag className="w-3.5 h-3.5 text-[#B11C43]" />
                            <span>Gêneros da obra ({editGenres.length}/15)</span>
                          </span>
                          <div className="flex items-center gap-2">
                            <select
                              aria-label="Gênero principal ao editar"
                              value={editGenres[0] || availableGenres[0] || 'Ação'}
                              onChange={(e) => handleSelectEditPrimaryGenre(e.target.value)}
                              className="min-h-[32px] px-2.5 rounded-lg bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-[11px] font-semibold"
                            >
                              {availableGenres.map((genre) => (
                                <option key={genre} value={genre}>
                                  Principal: {genre}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={editGenreSearch}
                              onChange={(e) => setEditGenreSearch(e.target.value)}
                              placeholder="Filtrar gênero..."
                              className="w-36 min-h-[32px] px-2.5 rounded-lg bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-[11px]"
                            />
                          </div>
                        </div>

                        <div className="max-h-32 overflow-y-auto flex flex-wrap gap-1.5">
                          {filteredEditGenres.map((g) => {
                            const active = editGenres.includes(g);
                            return (
                              <button
                                key={g}
                                type="button"
                                onClick={() => handleToggleEditGenre(g)}
                                aria-pressed={active}
                                className={`min-h-[28px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[#B11C43] text-white'
                                    : 'bg-[#F3EFFB] dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {g}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {editErr && (
                        <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
                          {editErr}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <select
                          value={editScheduleFreq}
                          onChange={(e) =>
                            setEditScheduleFreq(e.target.value as ScheduleFrequency)
                          }
                          className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#141A24] border border-slate-200 dark:border-slate-800 text-xs"
                        >
                          <option value="manual">Manual</option>
                          <option value="diaria">Diária</option>
                          <option value="dia_sim_dia_nao">Dia sim, dia não</option>
                          <option value="semanal">Semanal</option>
                          <option value="quinzenal">Quinzenal</option>
                        </select>

                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => handleSaveBookEdit(book)}
                          className="min-h-[38px] px-4 rounded-xl bg-[#0EA5A4] text-white text-xs font-semibold cursor-pointer"
                        >
                          {savingEdit ? 'Salvando...' : 'Salvar alterações'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {selectedBook && (bookChapters.length > 0 || bookVolumes.length > 0) && (
            <div className="pt-4 border-t border-[#EAE4F7] dark:border-slate-800 space-y-3">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Fila de publicação e registros de execução — {selectedBook.title}
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  ...bookVolumes.map((v) => ({
                    type: 'volume' as const,
                    id: v.volumeId,
                    title: v.title,
                    status: v.publishStatus,
                    scheduledAt: v.scheduledAt,
                    pageCount: v.pageCount,
                    raw: v,
                  })),
                  ...bookChapters.map((c) => ({
                    type: 'chapter' as const,
                    id: c.chapterId,
                    title: c.title,
                    status: c.publishStatus,
                    scheduledAt: c.scheduledAt,
                    pageCount: c.pageCount,
                    raw: c,
                  })),
                ].map((unit) => {
                  const job = selectedBookJobs.find(
                    (j) => j.unitType === unit.type && j.unitId === unit.id
                  );
                  const latestHistory = job?.history?.[job.history.length - 1];
                  return (
                    <div
                      key={unit.id}
                      className="p-3.5 rounded-xl bg-[#F3EFFB] dark:bg-[#0B0F17] border border-slate-200/60 dark:border-slate-800 space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{unit.title}</p>
                          <p className="text-[11px] text-slate-500">
                            {unit.pageCount} págs/itens · Status:{' '}
                            {unit.status === 'publicado'
                              ? 'Publicado'
                              : unit.status === 'agendado'
                                ? 'Agendado'
                                : unit.status === 'pausado'
                                  ? 'Pausado'
                                  : 'Falhou'}
                            {unit.scheduledAt
                              ? ` · ${new Date(unit.scheduledAt).toLocaleString('pt-BR')}`
                              : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {unit.status === 'agendado' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await updateUnitScheduleStatus({
                                  bookId: selectedBook.bookId,
                                  unitType: unit.type,
                                  unitId: unit.id,
                                  publishStatus: 'publicado',
                                });
                                await markServerSchedulePublished({
                                  bookId: selectedBook.bookId,
                                  unitType: unit.type,
                                  unitId: unit.id,
                                });
                                const res = await fetchBookUnits(selectedBook.bookId);
                                setBookChapters(res.chapters);
                                setBookVolumes(res.volumes);
                                await refreshServerState();
                              }}
                              className="px-2.5 py-1 rounded-lg bg-[#0EA5A4] text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Publicar agora
                            </button>
                          )}

                          {job?.status === 'falhou' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await retryServerSchedule(job.scheduleId);
                                await refreshServerState();
                              }}
                              className="px-2.5 py-1 rounded-lg bg-[#B11C43] text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Tentar novamente
                            </button>
                          )}

                          <button
                            type="button"
                            aria-label={`Remover ${unit.title}`}
                            onClick={async () => {
                              if (unit.type === 'chapter') {
                                await deleteChapterFromBook(
                                  selectedBook,
                                  unit.raw as BookChapter
                                );
                                onBookUpdated(selectedBook.bookId, {
                                  totalChapters: Math.max(
                                    0,
                                    (selectedBook.totalChapters || 1) - 1
                                  ),
                                });
                              } else {
                                await deleteVolumeFromBook(
                                  selectedBook,
                                  unit.raw as BookVolume
                                );
                                onBookUpdated(selectedBook.bookId, {
                                  totalVolumes: Math.max(
                                    0,
                                    (selectedBook.totalVolumes || 1) - 1
                                  ),
                                });
                              }
                              const res = await fetchBookUnits(selectedBook.bookId);
                              setBookChapters(res.chapters);
                              setBookVolumes(res.volumes);
                              await refreshServerState();
                            }}
                            className="p-1.5 rounded-lg bg-white dark:bg-[#141A24] text-slate-400 hover:text-[#B11C43] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {job && (
                        <div className="pt-1.5 border-t border-slate-200/70 dark:border-slate-800 text-[11px] space-y-0.5">
                          <p className="text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                            {job.lastError ? (
                              <AlertTriangle className="w-3.5 h-3.5 text-[#B11C43] shrink-0" />
                            ) : (
                              <CalendarClock className="w-3.5 h-3.5 text-[#0EA5A4] shrink-0" />
                            )}
                            <span>
                              Tentativas: {job.attempts}/{job.maxAttempts}
                              {job.nextRetryAt
                                ? ` · Próxima tentativa: ${new Date(job.nextRetryAt).toLocaleTimeString('pt-BR')}`
                                : ''}
                            </span>
                          </p>
                          {latestHistory && (
                            <p className="text-slate-500 truncate">
                              [{latestHistory.outcome}] {latestHistory.message}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
