import prisma from '../prisma.js';
import { getActiveProviderQuota, isEphemeralCloudHost, isLocalStorageAllowedForUser } from './storageProviders/index.js';

export const STORAGE_LIMIT_BYTES = BigInt(process.env.STORAGE_LIMIT_BYTES || '900000000000'); // 900 GB = 900,000,000,000 bytes

export interface StorageUsageStats {
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  percentageUsed: number;
  memopixLimitBytes: number;
  memopixRemainingBytes: number;
  activeProvider: 'local' | 'google_drive';
  localStorageAllowed: boolean;
  requiresByosConnection: boolean;
  providerLabel: string;
  providerAccountEmail: string | null;
  providerVerified: boolean;
  providerTotalBytes: number | null;
  providerUsedBytes: number | null;
  providerRemainingBytes: number | null;
  hasFull900GB: boolean;
  supportsDirectUpload: boolean;
  quotaNotice: string;
  photosBytes: number;
  videosBytes: number;
  audioBytes: number;
  otherBytes: number;
  totalFiles: number;
  totalPhotos: number;
  totalVideos: number;
  totalAudio: number;
  formattedUsed: string;
  formattedLimit: string;
  formattedRemaining: string;
  formattedMemopixLimit: string;
  formattedProviderTotal: string | null;
  formattedProviderRemaining: string | null;
}

export function formatBytes(bytes: number | bigint): string {
  const num = typeof bytes === 'bigint' ? Number(bytes) : bytes;
  if (num <= 0) return '0 B';
  const k = 1000; // Decimal standard: 900 GB = 900,000,000,000 bytes
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.floor(Math.log(num) / Math.log(k));
  const val = num / Math.pow(k, i);
  return `${val.toFixed(2)} ${sizes[i]}`;
}

export class StorageQuotaService {
  /**
   * Initializes or fetches a user's isolated storage quota record (max 900 GB per user).
   */
  static async getOrCreateStorageRecord(userId: string) {
    let record = await prisma.storageUsage.findUnique({
      where: { userId }
    });

    if (!record) {
      record = await prisma.storageUsage.create({
        data: {
          userId,
          usedBytes: BigInt(0),
          limitBytes: STORAGE_LIMIT_BYTES
        }
      });
    } else if (record.limitBytes > STORAGE_LIMIT_BYTES) {
      // Enforce maximum 900 GB per registered user
      record = await prisma.storageUsage.update({
        where: { userId },
        data: { limitBytes: STORAGE_LIMIT_BYTES }
      });
    }

    return record;
  }

  /**
   * Checks if an incoming upload fits within BOTH the user's 900 GB MEMOPIX quota
   * and their connected storage provider's verified available capacity.
   */
  static async checkUploadAllowed(
    userId: string,
    incomingFileSizeBytes: number | bigint,
    reservedBytes: number | bigint = BigInt(0)
  ): Promise<{
    allowed: boolean;
    reason?: 'byos_required' | 'memopix_quota_exceeded' | 'provider_quota_exceeded';
    message?: string;
    currentUsed: bigint;
    limit: bigint;
    remaining: bigint;
    required: bigint;
  }> {
    const [record, providerQuota, localStorageAllowed] = await Promise.all([
      this.getOrCreateStorageRecord(userId),
      getActiveProviderQuota(userId),
      isLocalStorageAllowedForUser(userId)
    ]);
    const incomingBigInt = BigInt(incomingFileSizeBytes);
    const reservedBigInt = BigInt(reservedBytes);
    const currentUsed = record.usedBytes;

    const requiresByosConnection = !localStorageAllowed && providerQuota.provider === 'local';
    if (requiresByosConnection) {
      const msg = isEphemeralCloudHost()
        ? 'Connect your own Google Drive in the Storage page before uploading. Cloud server storage does not retain local disk files.'
        : 'Connect your own Google Drive in the Storage page before uploading. Local server storage is reserved for the account owner.';
      return {
        allowed: false,
        reason: 'byos_required',
        message: msg,
        currentUsed,
        limit: BigInt(0),
        remaining: BigInt(0),
        required: incomingBigInt
      };
    }

    const memopixLimit = record.limitBytes > STORAGE_LIMIT_BYTES ? STORAGE_LIMIT_BYTES : record.limitBytes;
    const memopixRemaining = memopixLimit > currentUsed + reservedBigInt
      ? memopixLimit - currentUsed - reservedBigInt
      : BigInt(0);

    if (currentUsed + reservedBigInt + incomingBigInt > memopixLimit) {
      return {
        allowed: false,
        reason: 'memopix_quota_exceeded',
        message: `Storage quota exceeded. Your 900 GB account limit only has ${formatBytes(memopixRemaining)} remaining.`,
        currentUsed,
        limit: memopixLimit,
        remaining: memopixRemaining,
        required: incomingBigInt
      };
    }

    // Check connected provider's real available storage if verified
    if (providerQuota.isVerified && providerQuota.providerRemainingBytes !== null) {
      const providerRemaining = BigInt(providerQuota.providerRemainingBytes);
      const effectiveRemaining = memopixRemaining < providerRemaining ? memopixRemaining : providerRemaining;
      const effectiveLimit =
        providerQuota.providerTotalBytes !== null && BigInt(providerQuota.providerTotalBytes) < memopixLimit
          ? BigInt(providerQuota.providerTotalBytes)
          : memopixLimit;

      if (reservedBigInt + incomingBigInt > providerRemaining) {
        return {
          allowed: false,
          reason: 'provider_quota_exceeded',
          message: `${providerQuota.providerLabel} only has ${formatBytes(providerRemaining)} of actual free space remaining, which cannot fit this upload.`,
          currentUsed,
          limit: effectiveLimit,
          remaining: effectiveRemaining,
          required: incomingBigInt
        };
      }

      return {
        allowed: true,
        currentUsed,
        limit: effectiveLimit,
        remaining: effectiveRemaining,
        required: incomingBigInt
      };
    }

    return {
      allowed: true,
      currentUsed,
      limit: memopixLimit,
      remaining: memopixRemaining,
      required: incomingBigInt
    };
  }

  /**
   * Updates the user's storage usage record by delta (+bytes or -bytes)
   */
  static async updateUsage(userId: string, deltaBytes: number | bigint): Promise<void> {
    const record = await this.getOrCreateStorageRecord(userId);
    const delta = BigInt(deltaBytes);
    let newUsed = record.usedBytes + delta;
    if (newUsed < BigInt(0)) newUsed = BigInt(0);

    await prisma.storageUsage.update({
      where: { userId },
      data: { usedBytes: newUsed }
    });
  }

  /**
   * Recalculates storage usage strictly for this userId from their Media rows
   */
  static async recalculateUsage(userId: string): Promise<bigint> {
    const allUserMedia = await prisma.media.findMany({
      where: { ownerId: userId },
      select: { fileSize: true }
    });

    let total = BigInt(0);
    for (const m of allUserMedia) {
      total += m.fileSize;
    }

    await prisma.storageUsage.upsert({
      where: { userId },
      create: {
        userId,
        usedBytes: total,
        limitBytes: STORAGE_LIMIT_BYTES
      },
      update: {
        usedBytes: total,
        limitBytes: STORAGE_LIMIT_BYTES
      }
    });

    return total;
  }

  /**
   * Returns an isolated, provider-truthful storage breakdown for a user
   */
  static async getUsageStats(userId: string, forceRefreshProvider = false): Promise<StorageUsageStats> {
    const record = await this.getOrCreateStorageRecord(userId);

    // Always track strictly per userId
    const media = await prisma.media.findMany({
      where: { ownerId: userId, isDeleted: false },
      select: { mimeType: true, fileSize: true }
    });

    let photosBytes = 0;
    let videosBytes = 0;
    let audioBytes = 0;
    let otherBytes = 0;
    let totalPhotos = 0;
    let totalVideos = 0;
    let totalAudio = 0;

    for (const item of media) {
      const size = Number(item.fileSize);
      if (item.mimeType.startsWith('image/')) {
        photosBytes += size;
        totalPhotos++;
      } else if (item.mimeType.startsWith('video/')) {
        videosBytes += size;
        totalVideos++;
      } else if (item.mimeType.startsWith('audio/') || item.mimeType === 'audio/mpeg' || item.mimeType === 'audio/mp3') {
        audioBytes += size;
        totalAudio++;
      } else {
        otherBytes += size;
      }
    }

    const usedBytes = Number(record.usedBytes);
    const memopixLimitBytes = Number(record.limitBytes > STORAGE_LIMIT_BYTES ? STORAGE_LIMIT_BYTES : record.limitBytes);
    const memopixRemainingBytes = Math.max(0, memopixLimitBytes - usedBytes);

    const [providerQuota, localStorageAllowed] = await Promise.all([
      getActiveProviderQuota(userId, forceRefreshProvider),
      isLocalStorageAllowedForUser(userId)
    ]);

    const requiresByosConnection = !localStorageAllowed && providerQuota.provider === 'local';

    const effectiveLimitBytes = requiresByosConnection
      ? 0
      : providerQuota.isVerified && providerQuota.providerTotalBytes !== null
        ? Math.min(memopixLimitBytes, providerQuota.providerTotalBytes)
        : memopixLimitBytes;

    const effectiveRemainingBytes = requiresByosConnection
      ? 0
      : providerQuota.isVerified && providerQuota.providerRemainingBytes !== null
        ? Math.min(memopixRemainingBytes, providerQuota.providerRemainingBytes)
        : memopixRemainingBytes;

    const hasFull900GB = requiresByosConnection
      ? false
      : Boolean(
          providerQuota.isVerified &&
          providerQuota.providerTotalBytes !== null &&
          providerQuota.providerTotalBytes >= memopixLimitBytes
        );

    const percentageUsed = effectiveLimitBytes > 0
      ? Number(Math.min(100, (usedBytes / effectiveLimitBytes) * 100).toFixed(2))
      : 0;

    let quotaNotice = '';
    if (requiresByosConnection) {
      quotaNotice = isEphemeralCloudHost()
        ? `Connect your own Google Drive in the Storage page before uploading (max ${formatBytes(memopixLimitBytes)} per-user cap; cloud server does not retain local disk files).`
        : `Connect your own Google Drive in the Storage page before uploading (max ${formatBytes(memopixLimitBytes)} per-user cap; local server disk is reserved for the server owner).`;
    } else if (providerQuota.provider === 'google_drive') {
      if (providerQuota.isVerified && providerQuota.providerTotalBytes !== null) {
        quotaNotice = hasFull900GB
          ? `Connected Google Drive provides ${formatBytes(providerQuota.providerTotalBytes)} (MEMOPIX cap: ${formatBytes(memopixLimitBytes)}).`
          : `Connected Google Drive provides ${formatBytes(providerQuota.providerTotalBytes)} (${formatBytes(providerQuota.providerRemainingBytes || 0)} free). Uploads are bounded by your actual Google Drive space and the ${formatBytes(memopixLimitBytes)} MEMOPIX limit.`;
      } else {
        quotaNotice = `Connected Google Drive capacity could not be verified. MEMOPIX account cap is ${formatBytes(memopixLimitBytes)}.`;
      }
    } else if (providerQuota.isVerified && providerQuota.providerTotalBytes !== null) {
      quotaNotice = hasFull900GB
        ? `Host disk supplies ${formatBytes(providerQuota.providerTotalBytes)} total (${formatBytes(providerQuota.providerRemainingBytes || 0)} free); MEMOPIX user cap is ${formatBytes(memopixLimitBytes)}.`
        : `Host disk supplies ${formatBytes(providerQuota.providerTotalBytes)} total (${formatBytes(providerQuota.providerRemainingBytes || 0)} free), which is smaller than the ${formatBytes(memopixLimitBytes)} maximum per-user cap.`;
    } else {
      quotaNotice = `Maximum MEMOPIX quota is ${formatBytes(memopixLimitBytes)}, but actual storage capacity depends on your connected storage provider or host disk.`;
    }

    const providerLabel = requiresByosConnection ? 'No Cloud Connected' : providerQuota.providerLabel;
    const providerVerified = requiresByosConnection ? true : providerQuota.isVerified;

    return {
      usedBytes,
      limitBytes: effectiveLimitBytes,
      remainingBytes: effectiveRemainingBytes,
      percentageUsed,
      memopixLimitBytes,
      memopixRemainingBytes,
      activeProvider: providerQuota.provider,
      localStorageAllowed,
      requiresByosConnection,
      providerLabel,
      providerAccountEmail: requiresByosConnection ? null : providerQuota.accountEmail,
      providerVerified,
      providerTotalBytes: requiresByosConnection ? null : providerQuota.providerTotalBytes,
      providerUsedBytes: requiresByosConnection ? null : providerQuota.providerUsedBytes,
      providerRemainingBytes: requiresByosConnection ? null : providerQuota.providerRemainingBytes,
      hasFull900GB,
      supportsDirectUpload: requiresByosConnection ? false : providerQuota.supportsDirectUpload,
      quotaNotice,
      photosBytes,
      videosBytes,
      audioBytes,
      otherBytes,
      totalFiles: media.length,
      totalPhotos,
      totalVideos,
      totalAudio,
      formattedUsed: formatBytes(usedBytes),
      formattedLimit: requiresByosConnection ? '0 B' : formatBytes(effectiveLimitBytes),
      formattedRemaining: requiresByosConnection ? '0 B' : formatBytes(effectiveRemainingBytes),
      formattedMemopixLimit: formatBytes(memopixLimitBytes),
      formattedProviderTotal: !requiresByosConnection && providerQuota.providerTotalBytes !== null ? formatBytes(providerQuota.providerTotalBytes) : null,
      formattedProviderRemaining: !requiresByosConnection && providerQuota.providerRemainingBytes !== null ? formatBytes(providerQuota.providerRemainingBytes) : null
    };
  }
}
