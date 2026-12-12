import React, { useState, useEffect } from 'react';
import {
  HardDrive,
  Image,
  Video,
  Music,
  RefreshCw,
  ShieldCheck,
  Cloud,
  Link2,
  Unlink,
  AlertCircle,
  CheckCircle2,
  Loader2
} from 'lucide-react';
import { StorageStats } from '../types';
import { storageApi } from '../services/api';
import { formatBytes } from '../utils/formatters';
import { useToast } from '../context/ToastContext';

interface StorageCardProps {
  storage: StorageStats | null;
  onRefresh: () => void;
}

export const StorageCard: React.FC<StorageCardProps> = ({ storage, onRefresh }) => {
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [isConnectingDrive, setIsConnectingDrive] = useState(false);
  const [isDisconnectingDrive, setIsDisconnectingDrive] = useState(false);
  const [googleDriveConfigured, setGoogleDriveConfigured] = useState<boolean>(true);
  const { success, error } = useToast();

  useEffect(() => {
    storageApi.getProviders()
      .then(res => {
        const gdrive = res?.data?.availableProviders?.find((p: any) => p.id === 'google_drive');
        if (gdrive !== undefined) {
          setGoogleDriveConfigured(Boolean(gdrive.configured));
        }
      })
      .catch(() => {});
  }, [storage?.activeProvider]);

  const handleRecalculate = async () => {
    setIsRecalculating(true);
    try {
      await storageApi.recalculate();
      success('Storage quota recalculated directly from database!');
      onRefresh();
    } catch {
      error('Failed to recalculate storage.');
    } finally {
      setIsRecalculating(false);
    }
  };

  const handleConnectGoogleDrive = async () => {
    setIsConnectingDrive(true);
    try {
      const res = await storageApi.connectGoogleDrive(window.location.origin);
      const authUrl = res?.data?.authUrl;
      if (authUrl) {
        window.location.href = authUrl;
      } else {
        error('Google Drive authorization URL could not be created.');
        setIsConnectingDrive(false);
      }
    } catch (err: any) {
      error(err?.response?.data?.message || 'Google Drive OAuth is not configured on this server.');
      setIsConnectingDrive(false);
    }
  };

  const handleDisconnectGoogleDrive = async () => {
    setIsDisconnectingDrive(true);
    try {
      await storageApi.disconnectGoogleDrive();
      success(
        storage?.localStorageAllowed
          ? 'Google Drive disconnected. Active storage set to Local Server Disk.'
          : 'Google Drive disconnected. Connect your own cloud storage before uploading.'
      );
      onRefresh();
    } catch {
      error('Failed to disconnect Google Drive.');
    } finally {
      setIsDisconnectingDrive(false);
    }
  };

  const requiresByosConnection = Boolean(storage?.requiresByosConnection);
  const used = storage?.usedBytes || 0;
  const limit = storage?.limitBytes ?? 0;
  const memopixMaxLabel = storage?.formattedMemopixLimit || '900.00 GB';
  const percent = storage?.percentageUsed || 0;

  const isGoogleDrive = storage?.activeProvider === 'google_drive';
  const providerVerified = Boolean(storage?.providerVerified);
  const hasFull900GB = Boolean(storage?.hasFull900GB);

  const photosBytes = storage?.photosBytes || 0;
  const videosBytes = storage?.videosBytes || 0;
  const audioBytes = storage?.audioBytes || 0;
  const otherBytes = storage?.otherBytes || 0;

  const photosPct = limit > 0 ? (photosBytes / limit) * 100 : 0;
  const videosPct = limit > 0 ? (videosBytes / limit) * 100 : 0;
  const audioPct = limit > 0 ? (audioBytes / limit) * 100 : 0;
  const otherPct = limit > 0 ? (otherBytes / limit) * 100 : 0;

  // Honest headline: never claim 900 GB of real storage unless the connected provider actually supplies >= 900 GB
  const headlineTitle = requiresByosConnection
    ? 'Cloud Storage Not Connected'
    : hasFull900GB
      ? `${storage?.providerLabel || 'Storage'} (900 GB Quota)`
      : isGoogleDrive
        ? `Google Drive (${storage?.formattedProviderTotal || 'Connected'})`
        : providerVerified
          ? `${storage?.providerLabel || 'Local Disk'} (${storage?.formattedLimit || 'Active'})`
          : 'Per-User Storage (Up to 900 GB Cap)';

  const headlineSubtitle = storage?.quotaNotice || (
    requiresByosConnection
      ? `0 B available. Click "Connect Google Drive" below to use your own cloud storage (up to ${memopixMaxLabel} MEMOPIX cap).`
      : `MEMOPIX per-user cap: ${memopixMaxLabel} (actual capacity depends on connected provider)`
  );

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      {/* Storage Overview Banner */}
      <div className="bg-gradient-to-br from-brand-600 via-brand-700 to-brand-900 text-white rounded-3xl p-6 sm:p-8 shadow-2xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-white/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2 pointer-events-none" />

        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6 relative z-10">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-white/10 rounded-2xl backdrop-blur-md">
              {requiresByosConnection
                ? <AlertCircle className="w-7 h-7 text-amber-200" />
                : isGoogleDrive
                  ? <Cloud className="w-7 h-7 text-brand-200" />
                  : <HardDrive className="w-7 h-7 text-brand-200" />}
            </div>
            <div>
              <h2 className="text-xl font-extrabold tracking-tight">
                {headlineTitle}
              </h2>
              <p className="text-xs text-brand-100 font-medium max-w-xl">
                {headlineSubtitle}
              </p>
            </div>
          </div>

          <button
            onClick={handleRecalculate}
            disabled={isRecalculating}
            className="flex items-center gap-2 px-4 py-2 bg-white/15 hover:bg-white/25 active:scale-95 rounded-xl text-xs font-bold backdrop-blur-md transition-all shadow-sm disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRecalculating ? 'animate-spin' : ''}`} />
            <span>Recalculate</span>
          </button>
        </div>

        {/* Big numbers */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6 relative z-10">
          <div className="bg-white/10 backdrop-blur-md p-4 rounded-2xl">
            <p className="text-xs text-brand-100 font-medium mb-1">Your MEMOPIX Usage</p>
            <p className="text-2xl font-black">{storage?.formattedUsed || '0 B'}</p>
            <p className="text-[11px] text-brand-200 mt-0.5">
              {requiresByosConnection
                ? '0 B available — connect Google Drive'
                : `${percent}% of ${storage?.formattedLimit || memopixMaxLabel}`}
            </p>
          </div>

          <div className="bg-white/10 backdrop-blur-md p-4 rounded-2xl">
            <p className="text-xs text-brand-100 font-medium mb-1">Available Now</p>
            <p className="text-2xl font-black">
              {requiresByosConnection
                ? '0 B available'
                : providerVerified
                  ? (storage?.formattedRemaining || '0 B')
                  : 'Host Dependent'}
            </p>
            <p className={`text-[11px] mt-0.5 ${requiresByosConnection ? 'text-amber-200' : 'text-emerald-300'}`}>
              {requiresByosConnection
                ? 'Cloud Storage Not Connected'
                : providerVerified
                  ? `Verified on ${storage?.providerLabel || 'provider'}`
                  : 'Provider capacity unverified'}
            </p>
          </div>

          <div className="bg-white/10 backdrop-blur-md p-4 rounded-2xl">
            <p className="text-xs text-brand-100 font-medium mb-1">MEMOPIX Per-User Cap</p>
            <p className="text-2xl font-black">{memopixMaxLabel}</p>
            <p className="text-[11px] text-brand-200 mt-0.5">
              {requiresByosConnection
                ? 'Cap once you connect Google Drive'
                : hasFull900GB
                  ? 'Full 900 GB backed by provider'
                  : storage?.formattedProviderTotal
                    ? `Provider supplies ${storage.formattedProviderTotal}`
                    : 'Max account limit (900,000,000,000 B)'}
            </p>
          </div>
        </div>

        {/* Multi-Segment Visual Progress Bar */}
        <div className="space-y-2 relative z-10">
          <div className="w-full bg-black/30 h-3.5 rounded-full overflow-hidden flex p-0.5 backdrop-blur-sm">
            <div
              className="bg-sky-400 h-full rounded-l-full transition-all duration-500"
              style={{ width: `${Math.max(photosPct, photosBytes > 0 ? 1 : 0)}%` }}
              title={`Photos: ${formatBytes(photosBytes)}`}
            />
            <div
              className="bg-amber-400 h-full transition-all duration-500"
              style={{ width: `${Math.max(videosPct, videosBytes > 0 ? 1 : 0)}%` }}
              title={`Videos: ${formatBytes(videosBytes)}`}
            />
            <div
              className="bg-purple-400 h-full transition-all duration-500"
              style={{ width: `${Math.max(audioPct, audioBytes > 0 ? 1 : 0)}%` }}
              title={`Music & Audio: ${formatBytes(audioBytes)}`}
            />
            <div
              className="bg-emerald-400 h-full rounded-r-full transition-all duration-500"
              style={{ width: `${Math.max(otherPct, otherBytes > 0 ? 1 : 0)}%` }}
              title={`Other: ${formatBytes(otherBytes)}`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between text-xs text-brand-100 font-medium pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-sky-400" />
                Photos ({formatBytes(photosBytes)})
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                Videos ({formatBytes(videosBytes)})
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-purple-400" />
                Audio ({formatBytes(audioBytes)})
              </span>
            </div>
            <span>
              {requiresByosConnection
                ? '0 B available — connect Google Drive'
                : providerVerified
                  ? `${storage?.formattedRemaining || '0 B'} remaining`
                  : `Cap: ${memopixMaxLabel}`}
            </span>
          </div>
        </div>
      </div>

      {/* Connected Cloud Storage (BYOS) Card */}
      <div className="bg-white dark:bg-[#121824] border border-gray-200 dark:border-[#26334D] p-6 rounded-3xl shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-3 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-500 rounded-2xl">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-gray-900 dark:text-white flex items-center gap-2">
                <span>Bring Your Own Cloud Storage (BYOS)</span>
                {isGoogleDrive && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-3 h-3" />
                    Google Drive Active
                  </span>
                )}
                {requiresByosConnection && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                    <AlertCircle className="w-3 h-3" />
                    Connection Required
                  </span>
                )}
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {requiresByosConnection
                  ? `Click "Connect Google Drive" to connect your own cloud storage (up to ${memopixMaxLabel} MEMOPIX cap) and enable uploads. Local server disk is reserved for the account owner.`
                  : 'Connect your personal Google Drive via official OAuth to upload directly from your device to your own Drive storage (saving backend bandwidth) while keeping metadata in Neon PostgreSQL.'}
              </p>
            </div>
          </div>

          <div className="flex-shrink-0">
            {isGoogleDrive ? (
              <button
                onClick={handleDisconnectGoogleDrive}
                disabled={isDisconnectingDrive}
                className="flex items-center gap-2 px-4 py-2.5 bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-900/50 text-red-600 dark:text-red-400 rounded-xl text-xs font-bold transition-all disabled:opacity-50"
              >
                {isDisconnectingDrive ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlink className="w-4 h-4" />}
                <span>Disconnect Drive</span>
              </button>
            ) : (
              <button
                onClick={handleConnectGoogleDrive}
                disabled={isConnectingDrive || !googleDriveConfigured}
                className="flex items-center gap-2 px-4 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold shadow-md shadow-brand-500/20 transition-all disabled:opacity-50"
              >
                {isConnectingDrive ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                <span>Connect Google Drive</span>
              </button>
            )}
          </div>
        </div>

        {isGoogleDrive && (
          <div className="p-4 rounded-2xl bg-gray-50 dark:bg-[#161D2B] border border-gray-200 dark:border-[#26334D] text-xs space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-gray-500 dark:text-gray-400">Connected Google Account:</span>
              <span className="font-bold text-gray-900 dark:text-white">
                {storage?.providerAccountEmail || 'Google Account'}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-gray-500 dark:text-gray-400">Actual Google Drive Capacity:</span>
              <span className="font-bold text-gray-900 dark:text-white">
                {storage?.formattedProviderTotal || 'Unknown'} ({storage?.formattedProviderRemaining || '0 B'} free)
              </span>
            </div>
          </div>
        )}

        {!isGoogleDrive && !googleDriveConfigured && (
          <div className="flex items-start gap-2 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-300">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>
              To enable Google Drive BYOS, configure <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in the backend environment and authorize the <code>/api/storage/providers/google-drive/callback</code> redirect URI.
            </span>
          </div>
        )}
      </div>

      {/* Breakdown Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#121824] border border-gray-200 dark:border-[#26334D] p-5 rounded-3xl shadow-sm flex items-center gap-4">
          <div className="p-3 bg-sky-50 dark:bg-sky-950/40 text-sky-500 rounded-2xl">
            <Image className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
              Photos
            </p>
            <p className="text-xl font-extrabold text-gray-900 dark:text-white">
              {storage?.totalPhotos || 0}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {formatBytes(photosBytes)}
            </p>
          </div>
        </div>

        <div className="bg-white dark:bg-[#121824] border border-gray-200 dark:border-[#26334D] p-5 rounded-3xl shadow-sm flex items-center gap-4">
          <div className="p-3 bg-amber-50 dark:bg-amber-950/40 text-amber-500 rounded-2xl">
            <Video className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
              Videos
            </p>
            <p className="text-xl font-extrabold text-gray-900 dark:text-white">
              {storage?.totalVideos || 0}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {formatBytes(videosBytes)}
            </p>
          </div>
        </div>

        <div className="bg-white dark:bg-[#121824] border border-gray-200 dark:border-[#26334D] p-5 rounded-3xl shadow-sm flex items-center gap-4">
          <div className="p-3 bg-purple-50 dark:bg-purple-950/40 text-purple-500 rounded-2xl">
            <Music className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
              Music & Audio
            </p>
            <p className="text-xl font-extrabold text-gray-900 dark:text-white">
              {storage?.totalAudio || 0}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {formatBytes(audioBytes)}
            </p>
          </div>
        </div>

        <div className="bg-white dark:bg-[#121824] border border-gray-200 dark:border-[#26334D] p-5 rounded-3xl shadow-sm flex items-center gap-4">
          <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-500 rounded-2xl">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
              Isolation
            </p>
            <p className="text-xl font-extrabold text-gray-900 dark:text-white">
              Per-User
            </p>
            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
              {memopixMaxLabel} Max Cap
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
