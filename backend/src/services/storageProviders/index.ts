import fs from 'fs';
import prisma from '../../prisma.js';
import { getStorageRoot } from '../storageService.js';
import { googleDriveProvider, isGoogleDriveOAuthConfigured } from './googleDriveProvider.js';
import { CloudStorageProvider, ProviderQuotaInfo, StorageProviderId } from './types.js';

export * from './types.js';
export { googleDriveProvider, GoogleDriveProvider, isGoogleDriveOAuthConfigured } from './googleDriveProvider.js';

const PROVIDERS: Record<string, CloudStorageProvider> = {
  google_drive: googleDriveProvider
};

const DEFAULT_LOCAL_STORAGE_ALLOWED_EMAILS = [
  'suchith@2007.com',
  'suchith@gmail.com',
  'suchith2007kumar@gmail.com'
];

export function getLocalStorageAllowedEmails(): string[] {
  const configured = (process.env.LOCAL_STORAGE_ALLOWED_EMAILS || '')
    .split(',')
    .map(email => email.trim().toLowerCase())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_LOCAL_STORAGE_ALLOWED_EMAILS;
}

export function isEphemeralCloudHost(): boolean {
  return (
    process.env.REQUIRE_BYOS_FOR_ALL === 'true' ||
    Boolean(process.env.SPACE_ID) ||
    Boolean(process.env.HF_SPACE_ID) ||
    Boolean(process.env.RENDER) ||
    Boolean(process.env.KOYEB_SERVICE_NAME) ||
    Boolean(process.env.KOYEB_APP_NAME) ||
    Boolean(process.env.KOYEB_PUBLIC_DOMAIN) ||
    Boolean(process.env.VERCEL)
  );
}

export function isLocalStorageAllowedForEmail(email?: string | null): boolean {
  if (isEphemeralCloudHost()) return false;
  if (!email) return false;
  return getLocalStorageAllowedEmails().includes(email.trim().toLowerCase());
}

export async function isLocalStorageAllowedForUser(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true }
  });
  return isLocalStorageAllowedForEmail(user?.email);
}

export function getCloudProvider(providerId: string): CloudStorageProvider | null {
  return PROVIDERS[providerId] || null;
}

/**
 * Measures real local disk total & available bytes using Node's fs.statfsSync.
 * Returns verified=false if running on an ephemeral container or unsupported OS call.
 */
export function getLocalDiskQuotaInfo(): ProviderQuotaInfo {
  const storageRoot = getStorageRoot();
  const isEphemeralHost = isEphemeralCloudHost();

  try {
    const stats = fs.statfsSync(storageRoot);
    const bsize = Number(stats.bsize);
    const totalBytes = bsize * Number(stats.blocks);
    const remainingBytes = bsize * Number(stats.bavail);
    const usedBytes = Math.max(0, totalBytes - remainingBytes);

    return {
      provider: 'local',
      providerLabel: isEphemeralHost ? 'Ephemeral Host Disk' : 'Local Server Disk',
      accountEmail: null,
      isConnected: true,
      isVerified: !isEphemeralHost && totalBytes > 0,
      providerTotalBytes: isEphemeralHost ? null : totalBytes,
      providerUsedBytes: isEphemeralHost ? null : usedBytes,
      providerRemainingBytes: isEphemeralHost ? null : remainingBytes,
      supportsDirectUpload: false
    };
  } catch {
    return {
      provider: 'local',
      providerLabel: 'Local Server Disk',
      accountEmail: null,
      isConnected: true,
      isVerified: false,
      providerTotalBytes: null,
      providerUsedBytes: null,
      providerRemainingBytes: null,
      supportsDirectUpload: false
    };
  }
}

/**
 * Returns the user's active storage provider & real provider quota snapshot.
 */
export async function getActiveProviderQuota(
  userId: string,
  forceRefresh = false
): Promise<ProviderQuotaInfo> {
  const activeConn = await prisma.cloudStorageConnection.findFirst({
    where: { userId, isActive: true },
    orderBy: { updatedAt: 'desc' }
  });

  if (activeConn) {
    const provider = getCloudProvider(activeConn.provider);
    if (provider) {
      return provider.getQuotaInfo(userId, forceRefresh);
    }
  }

  const localAllowed = await isLocalStorageAllowedForUser(userId);
  if (!localAllowed) {
    return {
      provider: 'local',
      providerLabel: 'No Cloud Connected',
      accountEmail: null,
      isConnected: false,
      isVerified: true,
      providerTotalBytes: null,
      providerUsedBytes: null,
      providerRemainingBytes: null,
      supportsDirectUpload: false
    };
  }

  return getLocalDiskQuotaInfo();
}

export async function getActiveProviderId(userId: string): Promise<StorageProviderId> {
  const activeConn = await prisma.cloudStorageConnection.findFirst({
    where: { userId, isActive: true },
    select: { provider: true }
  });
  if (activeConn && activeConn.provider === 'google_drive') {
    return 'google_drive';
  }
  return 'local';
}
