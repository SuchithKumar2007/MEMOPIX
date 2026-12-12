import React, { useState, useEffect, useRef } from 'react';
import { useDropzone } from 'react-dropzone';
import {
  UploadCloud,
  X,
  FileImage,
  FileVideo,
  FileAudio,
  FileText,
  File,
  FolderUp,
  Camera,
  Video,
  Music,
  CheckCircle2,
  AlertCircle,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Clock,
  Zap,
  Layers,
  Pencil,
  CheckCheck
} from 'lucide-react';
import { resumableUploader } from '../services/resumableUploader';
import { useAuth } from '../context/AuthContext';
import { UploadQueueItem } from '../types';
import { formatBytes } from '../utils/formatters';

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUploadComplete: () => void;
  folderId?: string | null;
  onGoToStorage?: () => void;
}

export const UploadModal: React.FC<UploadModalProps> = ({
  isOpen,
  onClose,
  onUploadComplete,
  folderId,
  onGoToStorage
}) => {
  const { storage } = useAuth();
  const requiresByos = Boolean(storage?.requiresByosConnection);
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const photoLibraryInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const documentsInputRef = useRef<HTMLInputElement>(null);
  const reselectInputRef = useRef<HTMLInputElement>(null);
  const [reselectTargetId, setReselectTargetId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const completedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const unsubscribe = resumableUploader.subscribe((items) => {
      setQueue(items);

      // Clean up deleted items from completed set
      const currentIds = new Set(items.map(i => i.id));
      for (const id of Array.from(completedIdsRef.current)) {
        if (!currentIds.has(id)) {
          completedIdsRef.current.delete(id);
        }
      }

      // Only trigger onUploadComplete once per completed item (prevents infinite loop)
      const newlyCompleted = items.filter(
        i => i.status === 'completed' && !completedIdsRef.current.has(i.id)
      );

      if (newlyCompleted.length > 0) {
        newlyCompleted.forEach(i => completedIdsRef.current.add(i.id));
        onUploadComplete();
      }
    });
    return unsubscribe;
  }, [onUploadComplete]);

  // Handle files selection
  const handleFilesAdded = (files: FileList | File[]) => {
    if (requiresByos) return;
    const fileArray = Array.from(files);
    if (fileArray.length > 0) {
      resumableUploader.addFiles(fileArray, folderId);
    }
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    disabled: requiresByos,
    onDrop: (acceptedFiles) => {
      if (requiresByos) return;
      if (acceptedFiles.length > 0) {
        resumableUploader.addFiles(acceptedFiles, folderId);
      }
    },
    noClick: requiresByos
  });

  const handleGoToStorage = () => {
    onClose();
    if (onGoToStorage) {
      onGoToStorage();
    } else {
      window.location.assign('/storage');
    }
  };

  // Re-select file handler when browser session lost file handle
  const handleReselectClick = (id: string) => {
    setReselectTargetId(id);
    reselectInputRef.current?.click();
  };

  const handleReselectChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0] && reselectTargetId) {
      resumableUploader.reselectFile(reselectTargetId, e.target.files[0]);
      setReselectTargetId(null);
      e.target.value = '';
    }
  };

  const handleRenameStart = (id: string, currentName: string) => {
    setRenamingId(id);
    setRenameValue(currentName);
  };

  const handleRenameCommit = () => {
    if (renamingId && renameValue.trim()) {
      resumableUploader.renameQueueItem(renamingId, renameValue.trim());
    }
    setRenamingId(null);
    setRenameValue('');
  };

  const handleRenameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleRenameCommit();
    if (e.key === 'Escape') { setRenamingId(null); setRenameValue(''); }
  };

  if (!isOpen) return null;

  const activeCount = queue.filter(q => q.status === 'uploading' || q.status === 'pending').length;
  const completedCount = queue.filter(q => q.status === 'completed').length;

  const getFileIcon = (mimeType: string, fileName: string) => {
    const lower = fileName.toLowerCase();
    if (mimeType.startsWith('image/')) return <FileImage className="w-5 h-5 text-emerald-500" />;
    if (mimeType.startsWith('video/') || lower.endsWith('.mp4') || lower.endsWith('.mov')) return <FileVideo className="w-5 h-5 text-blue-500" />;
    if (mimeType.startsWith('audio/') || lower.endsWith('.mp3') || lower.endsWith('.wav')) return <FileAudio className="w-5 h-5 text-purple-500" />;
    if (mimeType.includes('pdf') || lower.endsWith('.pdf') || lower.endsWith('.docx')) return <FileText className="w-5 h-5 text-amber-500" />;
    return <File className="w-5 h-5 text-gray-400" />;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      {/* Hidden File Inputs for Native Mobile & Desktop Pickers */}
      <input
        type="file"
        ref={folderInputRef}
        onChange={(e) => e.target.files && handleFilesAdded(e.target.files)}
        multiple
        // @ts-ignore
        webkitdirectory=""
        directory=""
        className="hidden"
      />
      <input
        type="file"
        ref={cameraInputRef}
        onChange={(e) => e.target.files && handleFilesAdded(e.target.files)}
        accept="image/*"
        capture="environment"
        className="hidden"
      />
      <input
        type="file"
        ref={videoInputRef}
        onChange={(e) => e.target.files && handleFilesAdded(e.target.files)}
        accept="video/*"
        multiple
        className="hidden"
      />
      <input
        type="file"
        ref={photoLibraryInputRef}
        onChange={(e) => e.target.files && handleFilesAdded(e.target.files)}
        accept="image/*,video/*"
        multiple
        className="hidden"
      />
      <input
        type="file"
        ref={audioInputRef}
        onChange={(e) => e.target.files && handleFilesAdded(e.target.files)}
        accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
        multiple
        className="hidden"
      />
      <input
        type="file"
        ref={documentsInputRef}
        onChange={(e) => e.target.files && handleFilesAdded(e.target.files)}
        multiple
        className="hidden"
      />
      <input
        type="file"
        ref={reselectInputRef}
        onChange={handleReselectChange}
        className="hidden"
      />

      <div className="bg-white dark:bg-[#121824] border border-gray-200 dark:border-[#26334D] rounded-3xl max-w-2xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-slide-up">
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-100 dark:border-[#26334D] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-purple-50 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400">
              <UploadCloud className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base text-gray-900 dark:text-white flex items-center gap-2">
                Resumable Cloud Upload
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  requiresByos
                    ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300'
                    : 'bg-purple-100 dark:bg-purple-900/60 text-purple-700 dark:text-purple-300'
                }`}>
                  {requiresByos
                    ? 'Connect Cloud Required'
                    : storage?.hasFull900GB
                      ? '900 GB Quota'
                      : 'Up to 900 GB Cap'}
                </span>
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Chunked multipart transfer • Large video support • Auto-retry
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {requiresByos && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-600 dark:text-amber-400 flex-shrink-0">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-amber-900 dark:text-amber-200">
                    Cloud Storage Not Connected (0 B available)
                  </h4>
                  <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
                    You must connect your own Google Drive on the Storage page before uploading. Local server storage is reserved for the account owner.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleGoToStorage}
                className="flex-shrink-0 px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold rounded-xl shadow-sm transition-all"
              >
                Go to Storage
              </button>
            </div>
          )}

          {/* 1. Drag & Drop Zone (Desktop & General) */}
          <div
            {...getRootProps()}
            aria-disabled={requiresByos}
            className={`border-2 border-dashed rounded-2xl p-6 text-center transition-all ${
              requiresByos
                ? 'border-gray-200 dark:border-gray-800 bg-gray-100/60 dark:bg-[#161D2B]/30 opacity-50 cursor-not-allowed'
                : isDragActive
                  ? 'border-purple-500 bg-purple-50/50 dark:bg-purple-950/20 scale-[0.99] cursor-pointer'
                  : 'border-gray-200 dark:border-gray-700/80 hover:border-purple-400 dark:hover:border-purple-600 bg-gray-50/50 dark:bg-[#161D2B]/40 cursor-pointer'
            }`}
          >
            <input {...getInputProps()} disabled={requiresByos} />
            <div className="flex flex-col items-center gap-2">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-purple-500/20 to-indigo-500/20 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                <UploadCloud className={`w-6 h-6 ${requiresByos ? '' : 'animate-bounce'}`} />
              </div>
              <p className="font-bold text-sm text-gray-800 dark:text-gray-200">
                {requiresByos ? (
                  'Uploads disabled until Google Drive is connected'
                ) : (
                  <>
                    Drag &amp; drop files or videos here, or <span className="text-purple-600 dark:text-purple-400 underline">browse</span>
                  </>
                )}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {requiresByos
                  ? 'Connect your own Google Drive on the Storage page to enable uploads'
                  : 'Supports unlimited video size, photos, MP3 audio and documents'}
              </p>
            </div>
          </div>

          {/* 2. Fast Picker Buttons (Native Mobile & Desktop Quick Actions) */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-gray-500 px-1">
              Select Upload Source
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                disabled={requiresByos}
                onClick={() => !requiresByos && photoLibraryInputRef.current?.click()}
                className="flex items-center gap-2 p-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#161D2B] hover:border-purple-500 hover:bg-purple-50/30 dark:hover:bg-purple-950/20 transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-gray-200 disabled:hover:bg-white dark:disabled:hover:border-gray-800 dark:disabled:hover:bg-[#161D2B]"
              >
                <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <FileImage className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-gray-800 dark:text-gray-200">Photo Library</p>
                  <p className="text-[10px] text-gray-400">Images &amp; Photos</p>
                </div>
              </button>

              <button
                type="button"
                disabled={requiresByos}
                onClick={() => !requiresByos && videoInputRef.current?.click()}
                className="flex items-center gap-2 p-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#161D2B] hover:border-purple-500 hover:bg-purple-50/30 dark:hover:bg-purple-950/20 transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-gray-200 disabled:hover:bg-white dark:disabled:hover:border-gray-800 dark:disabled:hover:bg-[#161D2B]"
              >
                <div className="p-1.5 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
                  <Video className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-gray-800 dark:text-gray-200">Videos &amp; Movies</p>
                  <p className="text-[10px] text-gray-400">MP4 / Large Video</p>
                </div>
              </button>

              <button
                type="button"
                disabled={requiresByos}
                onClick={() => !requiresByos && audioInputRef.current?.click()}
                className="flex items-center gap-2 p-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#161D2B] hover:border-purple-500 hover:bg-purple-50/30 dark:hover:bg-purple-950/20 transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-gray-200 disabled:hover:bg-white dark:disabled:hover:border-gray-800 dark:disabled:hover:bg-[#161D2B]"
              >
                <div className="p-1.5 rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400">
                  <Music className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-gray-800 dark:text-gray-200">Music &amp; Audio</p>
                  <p className="text-[10px] text-gray-400">MP3 / WAV Songs</p>
                </div>
              </button>

              <button
                type="button"
                disabled={requiresByos}
                onClick={() => !requiresByos && folderInputRef.current?.click()}
                className="flex items-center gap-2 p-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#161D2B] hover:border-purple-500 hover:bg-purple-50/30 dark:hover:bg-purple-950/20 transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-gray-200 disabled:hover:bg-white dark:disabled:hover:border-gray-800 dark:disabled:hover:bg-[#161D2B]"
              >
                <div className="p-1.5 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                  <FolderUp className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-gray-800 dark:text-gray-200">Upload Folder</p>
                  <p className="text-[10px] text-gray-400">All Files Inside</p>
                </div>
              </button>
            </div>
          </div>

          {/* 3. Upload Queue & Resumable Transfer Dashboard */}
          {queue.length > 0 && (
            <div className="space-y-2 pt-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-bold text-gray-700 dark:text-gray-300 flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5 text-purple-500" />
                  Transfer Queue ({queue.length})
                </span>
                {(completedCount > 0 || queue.some(q => q.status === 'error' || q.status === 'needs_reselect')) && (
                  <button
                    type="button"
                    onClick={() => resumableUploader.clearCompleted()}
                    className="text-[11px] text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1"
                  >
                    <CheckCheck className="w-3 h-3" />
                    Clear Completed ({queue.filter(q => q.status === 'completed' || q.status === 'error' || q.status === 'needs_reselect' || q.status === 'duplicate').length})
                  </button>
                )}
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {queue.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-gray-50/80 dark:bg-[#161D2B]/80 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {getFileIcon(item.mimeType, item.fileName)}
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-gray-900 dark:text-white truncate">
                            {item.fileName}
                          </p>
                          <div className="flex items-center gap-2 text-[10px] text-gray-500 dark:text-gray-400 font-mono">
                            <span>{formatBytes(item.fileSize)}</span>
                            {item.speed ? (
                              <span className="text-purple-500 font-semibold flex items-center gap-0.5">
                                <Zap className="w-3 h-3" />
                                {formatBytes(item.speed)}/s
                              </span>
                            ) : null}
                            {item.eta ? (
                              <span className="flex items-center gap-0.5">
                                <Clock className="w-3 h-3" />
                                {item.eta}s remaining
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {/* Status & Actions */}
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {item.status === 'completed' && (
                          <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                            <CheckCircle2 className="w-4 h-4" />
                            Done
                          </span>
                        )}

                        {item.status === 'uploading' && (
                          <button
                            type="button"
                            onClick={() => resumableUploader.pauseUpload(item.id)}
                            className="p-1.5 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200"
                            title="Pause"
                          >
                            <Pause className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {item.status === 'paused' && (
                          <button
                            type="button"
                            onClick={() => resumableUploader.resumeUpload(item.id)}
                            className="p-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white"
                            title="Resume"
                          >
                            <Play className="w-3.5 h-3.5 ml-0.5" />
                          </button>
                        )}

                        {item.status === 'needs_reselect' && (
                          <button
                            type="button"
                            onClick={() => handleReselectClick(item.id)}
                            className="px-2 py-1 bg-amber-500 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 hover:bg-amber-600"
                            title="Select file again to resume"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Resume File
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => resumableUploader.cancelUpload(item.id)}
                          className="p-1.5 text-gray-400 hover:text-red-500"
                          title="Remove"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          item.status === 'completed'
                            ? 'bg-emerald-500'
                            : item.status === 'error'
                            ? 'bg-red-500'
                            : item.status === 'paused'
                            ? 'bg-amber-500'
                            : 'bg-gradient-to-r from-purple-500 to-indigo-600'
                        }`}
                        style={{ width: `${item.progress}%` }}
                      />
                    </div>

                    {item.error && (
                      <p className="text-[10px] text-red-500 font-medium">
                        {item.error}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-gray-100 dark:border-[#26334D] bg-gray-50/50 dark:bg-[#161D2B]/50 flex items-center justify-between">
          <div className="text-xs text-gray-500 dark:text-gray-400">
            {requiresByos ? (
              <span className="font-semibold text-amber-600 dark:text-amber-400">
                Connect Google Drive on the Storage page to enable uploads
              </span>
            ) : activeCount > 0 ? (
              <span className="font-semibold text-purple-600 dark:text-purple-400">
                {activeCount} upload{activeCount > 1 ? 's' : ''} in progress...
              </span>
            ) : (
              <span>
                {storage?.activeProvider === 'google_drive'
                  ? 'Ready for uploads • Direct Google Drive Storage'
                  : 'Ready for uploads • Direct Cloud & Local Storage'}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-gray-200 dark:bg-gray-800 hover:bg-gray-300 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 text-xs font-bold rounded-xl transition-all"
          >
            {activeCount > 0 ? 'Minimize' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
};
