import { Request, Response } from 'express';
import { Readable } from 'stream';
import prisma from '../../prisma.js';
import { decryptSecret, encryptSecret } from '../../utils/crypto.js';
import {
  CloudStorageProvider,
  DirectUploadInitParams,
  DirectUploadInitResult,
  ProviderQuotaInfo,
  VerifiedDirectUpload
} from './types.js';

const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_OAUTH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3';
const GOOGLE_DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

// 5 MiB = 20 * 256 KiB (Google Drive resumable upload requires multiples of 256 KiB)
export const GOOGLE_DRIVE_CHUNK_SIZE = 5 * 1024 * 1024;
const QUOTA_CACHE_TTL_MS = 5 * 60 * 1000;

function getOAuthCredentials() {
  const clientId = (process.env.GOOGLE_DRIVE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_DRIVE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret };
}

export function isGoogleDriveOAuthConfigured(): boolean {
  const { clientId, clientSecret } = getOAuthCredentials();
  return Boolean(clientId && clientSecret);
}

export class GoogleDriveProvider implements CloudStorageProvider {
  readonly id = 'google_drive' as const;
  readonly label = 'Google Drive';
  readonly supportsDirectUpload = true;

  /**
   * Builds official Google OAuth2 authorization URL using least-privilege drive.file scope.
   */
  static buildAuthUrl(stateToken: string, redirectUri: string): string {
    const { clientId, clientSecret } = getOAuthCredentials();
    if (!clientId || !clientSecret) {
      const err: any = new Error(
        'Google OAuth credentials are not configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).'
      );
      err.statusCode = 503;
      throw err;
    }

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: stateToken
    });

    return `${GOOGLE_OAUTH_AUTH_URL}?${params.toString()}`;
  }

  /**
   * Exchanges OAuth authorization code for tokens and saves encrypted connection for the user.
   */
  static async handleOAuthCallback(userId: string, code: string, redirectUri: string) {
    const { clientId, clientSecret } = getOAuthCredentials();
    if (!clientId || !clientSecret) {
      throw new Error('Google OAuth credentials missing.');
    }

    const tokenRes = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      })
    });

    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Failed to exchange Google OAuth code.');
    }

    const accessToken: string = tokenData.access_token;
    const refreshToken: string | undefined = tokenData.refresh_token;
    const expiresInSec = Number(tokenData.expires_in || 3600);
    const tokenExpiresAt = new Date(Date.now() + expiresInSec * 1000);

    // Fetch Google account profile & real Drive storage quota
    const [userInfo, driveAbout] = await Promise.all([
      this.fetchUserInfo(accessToken),
      this.fetchDriveAbout(accessToken)
    ]);

    const providerEmail = userInfo?.email || driveAbout?.user?.emailAddress || null;
    const providerAccountId = userInfo?.id || driveAbout?.user?.permissionId || null;
    const quota = this.parseDriveStorageQuota(driveAbout?.storageQuota);

    // Deactivate other active connections for this user if switching providers
    await prisma.cloudStorageConnection.updateMany({
      where: { userId, provider: { not: 'google_drive' } },
      data: { isActive: false }
    });

    const existing = await prisma.cloudStorageConnection.findUnique({
      where: { userId_provider: { userId, provider: 'google_drive' } }
    });

    const connection = await prisma.cloudStorageConnection.upsert({
      where: { userId_provider: { userId, provider: 'google_drive' } },
      create: {
        userId,
        provider: 'google_drive',
        providerAccountId,
        providerEmail,
        accessTokenEnc: encryptSecret(accessToken),
        refreshTokenEnc: refreshToken ? encryptSecret(refreshToken) : null,
        tokenExpiresAt,
        scope: tokenData.scope || null,
        providerTotalBytes: quota.totalBytes !== null ? BigInt(quota.totalBytes) : null,
        providerUsedBytes: quota.usedBytes !== null ? BigInt(quota.usedBytes) : null,
        providerRemainingBytes: quota.remainingBytes !== null ? BigInt(quota.remainingBytes) : null,
        quotaSyncedAt: new Date(),
        isActive: true
      },
      update: {
        providerAccountId,
        providerEmail,
        accessTokenEnc: encryptSecret(accessToken),
        refreshTokenEnc: refreshToken ? encryptSecret(refreshToken) : existing?.refreshTokenEnc || null,
        tokenExpiresAt,
        scope: tokenData.scope || existing?.scope || null,
        providerTotalBytes: quota.totalBytes !== null ? BigInt(quota.totalBytes) : null,
        providerUsedBytes: quota.usedBytes !== null ? BigInt(quota.usedBytes) : null,
        providerRemainingBytes: quota.remainingBytes !== null ? BigInt(quota.remainingBytes) : null,
        quotaSyncedAt: new Date(),
        isActive: true
      }
    });

    // Ensure dedicated MEMOPIX folder exists in user's Drive
    await this.ensureAppFolder(connection.id, accessToken).catch(() => null);

    return connection;
  }

  private static async fetchUserInfo(accessToken: string): Promise<any> {
    try {
      const res = await fetch(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  private static async fetchDriveAbout(accessToken: string): Promise<any> {
    const res = await fetch(`${GOOGLE_DRIVE_API}/about?fields=storageQuota,user`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google Drive about failed (${res.status}): ${text}`);
    }
    return await res.json();
  }

  private static parseDriveStorageQuota(storageQuota: any): {
    totalBytes: number | null;
    usedBytes: number | null;
    remainingBytes: number | null;
  } {
    if (!storageQuota) {
      return { totalBytes: null, usedBytes: null, remainingBytes: null };
    }
    const totalBytes = storageQuota.limit ? Number(storageQuota.limit) : null;
    const usedBytes = storageQuota.usage ? Number(storageQuota.usage) : 0;
    const remainingBytes = totalBytes !== null ? Math.max(0, totalBytes - usedBytes) : null;
    return { totalBytes, usedBytes, remainingBytes };
  }

  private static async getValidAccessToken(userId: string): Promise<{
    connection: any;
    accessToken: string;
  }> {
    const connection = await prisma.cloudStorageConnection.findUnique({
      where: { userId_provider: { userId, provider: 'google_drive' } }
    });

    if (!connection || !connection.isActive) {
      const err: any = new Error('Google Drive is not connected for this account.');
      err.statusCode = 400;
      throw err;
    }

    const expiresAtMs = connection.tokenExpiresAt ? connection.tokenExpiresAt.getTime() : 0;
    const isNearExpiry = !expiresAtMs || Date.now() >= expiresAtMs - 60_000;

    if (!isNearExpiry) {
      return { connection, accessToken: decryptSecret(connection.accessTokenEnc) };
    }

    if (!connection.refreshTokenEnc) {
      throw new Error('Google Drive session expired. Please reconnect your Google Drive account.');
    }

    const refreshToken = decryptSecret(connection.refreshTokenEnc);
    const { clientId, clientSecret } = getOAuthCredentials();
    if (!clientId || !clientSecret) {
      throw new Error('Google OAuth credentials are not configured on the server.');
    }

    const res = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      })
    });

    const data: any = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || 'Failed to refresh Google Drive token. Please reconnect Google Drive.');
    }

    const newExpiresAt = new Date(Date.now() + Number(data.expires_in || 3600) * 1000);
    const updated = await prisma.cloudStorageConnection.update({
      where: { id: connection.id },
      data: {
        accessTokenEnc: encryptSecret(data.access_token),
        tokenExpiresAt: newExpiresAt
      }
    });

    return { connection: updated, accessToken: data.access_token };
  }

  private static async ensureAppFolder(connectionId: string, accessToken: string): Promise<string> {
    const conn = await prisma.cloudStorageConnection.findUnique({ where: { id: connectionId } });
    if (conn?.appFolderId) {
      // Verify folder still exists and is not trashed
      const checkRes = await fetch(
        `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(conn.appFolderId)}?fields=id,trashed`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (checkRes.ok) {
        const meta: any = await checkRes.json();
        if (meta.id && !meta.trashed) {
          return meta.id;
        }
      }
    }

    // Search for an existing MEMOPIX folder created by this app
    const query = encodeURIComponent("name='MEMOPIX' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    const listRes = await fetch(`${GOOGLE_DRIVE_API}/files?q=${query}&fields=files(id,name)`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (listRes.ok) {
      const listData: any = await listRes.json();
      if (Array.isArray(listData.files) && listData.files.length > 0) {
        const folderId = listData.files[0].id;
        await prisma.cloudStorageConnection.update({
          where: { id: connectionId },
          data: { appFolderId: folderId }
        });
        return folderId;
      }
    }

    // Create new MEMOPIX folder
    const createRes = await fetch(`${GOOGLE_DRIVE_API}/files?fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: 'MEMOPIX',
        mimeType: 'application/vnd.google-apps.folder'
      })
    });

    const created: any = await createRes.json();
    if (!createRes.ok || !created.id) {
      throw new Error('Could not create MEMOPIX folder in Google Drive.');
    }

    await prisma.cloudStorageConnection.update({
      where: { id: connectionId },
      data: { appFolderId: created.id }
    });

    return created.id;
  }

  async getQuotaInfo(userId: string, forceRefresh = false): Promise<ProviderQuotaInfo> {
    const connection = await prisma.cloudStorageConnection.findUnique({
      where: { userId_provider: { userId, provider: 'google_drive' } }
    });

    if (!connection || !connection.isActive) {
      return {
        provider: 'google_drive',
        providerLabel: this.label,
        accountEmail: null,
        isConnected: false,
        isVerified: false,
        providerTotalBytes: null,
        providerUsedBytes: null,
        providerRemainingBytes: null,
        supportsDirectUpload: true
      };
    }

    const isStale =
      forceRefresh ||
      !connection.quotaSyncedAt ||
      Date.now() - connection.quotaSyncedAt.getTime() > QUOTA_CACHE_TTL_MS;

    if (isStale) {
      try {
        const { accessToken } = await GoogleDriveProvider.getValidAccessToken(userId);
        const about = await GoogleDriveProvider.fetchDriveAbout(accessToken);
        const quota = GoogleDriveProvider.parseDriveStorageQuota(about?.storageQuota);

        await prisma.cloudStorageConnection.update({
          where: { id: connection.id },
          data: {
            providerTotalBytes: quota.totalBytes !== null ? BigInt(quota.totalBytes) : null,
            providerUsedBytes: quota.usedBytes !== null ? BigInt(quota.usedBytes) : null,
            providerRemainingBytes: quota.remainingBytes !== null ? BigInt(quota.remainingBytes) : null,
            quotaSyncedAt: new Date()
          }
        });

        return {
          provider: 'google_drive',
          providerLabel: this.label,
          accountEmail: connection.providerEmail,
          isConnected: true,
          isVerified: quota.totalBytes !== null,
          providerTotalBytes: quota.totalBytes,
          providerUsedBytes: quota.usedBytes,
          providerRemainingBytes: quota.remainingBytes,
          supportsDirectUpload: true
        };
      } catch (err) {
        console.warn('[GoogleDriveProvider] Failed to refresh quota, using cached snapshot:', err);
      }
    }

    const total = connection.providerTotalBytes !== null ? Number(connection.providerTotalBytes) : null;
    const used = connection.providerUsedBytes !== null ? Number(connection.providerUsedBytes) : null;
    const remaining = connection.providerRemainingBytes !== null ? Number(connection.providerRemainingBytes) : null;

    return {
      provider: 'google_drive',
      providerLabel: this.label,
      accountEmail: connection.providerEmail,
      isConnected: true,
      isVerified: total !== null,
      providerTotalBytes: total,
      providerUsedBytes: used,
      providerRemainingBytes: remaining,
      supportsDirectUpload: true
    };
  }

  async initiateDirectUpload(params: DirectUploadInitParams): Promise<DirectUploadInitResult> {
    const { connection, accessToken } = await GoogleDriveProvider.getValidAccessToken(params.userId);
    const folderId = await GoogleDriveProvider.ensureAppFolder(connection.id, accessToken);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': params.mimeType || 'application/octet-stream',
      'X-Upload-Content-Length': String(params.fileSize)
    };

    if (params.origin) {
      headers['Origin'] = params.origin;
    }

    const res = await fetch(
      `${GOOGLE_DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id,name,size,mimeType,md5Checksum,parents`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: params.fileName,
          parents: [folderId]
        })
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to initiate Google Drive resumable upload (${res.status}): ${errText}`);
    }

    const uploadUrl = res.headers.get('location');
    if (!uploadUrl) {
      throw new Error('Google Drive did not return a resumable upload session URL.');
    }

    return {
      provider: 'google_drive',
      uploadUrl,
      method: 'PUT',
      chunkSize: GOOGLE_DRIVE_CHUNK_SIZE,
      cloudFolderId: folderId
    };
  }

  async verifyCompletedUpload(userId: string, cloudFileId: string): Promise<VerifiedDirectUpload> {
    const { accessToken } = await GoogleDriveProvider.getValidAccessToken(userId);

    const res = await fetch(
      `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(cloudFileId)}?fields=id,name,size,mimeType,md5Checksum,parents,trashed`,
      {
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Failed to verify uploaded file on Google Drive (${res.status}): ${text}`);
    }

    const meta: any = await res.json();
    if (!meta.id || meta.trashed) {
      throw new Error('Uploaded file was not found or is trashed in Google Drive.');
    }

    return {
      cloudFileId: meta.id,
      fileName: meta.name,
      fileSize: Number(meta.size || 0),
      mimeType: meta.mimeType || 'application/octet-stream',
      fileHash: meta.md5Checksum || null,
      cloudFolderId: Array.isArray(meta.parents) && meta.parents.length > 0 ? meta.parents[0] : null
    };
  }

  async streamFile(
    userId: string,
    cloudFileId: string,
    req: Request,
    res: Response,
    options?: { mimeType?: string; originalName?: string; download?: boolean }
  ): Promise<void> {
    const { accessToken } = await GoogleDriveProvider.getValidAccessToken(userId);
    const upstreamHeaders: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`
    };

    if (req.headers.range) {
      upstreamHeaders['Range'] = String(req.headers.range);
    }

    const driveRes = await fetch(
      `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(cloudFileId)}?alt=media`,
      {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: upstreamHeaders
      }
    );

    if (!driveRes.ok && driveRes.status !== 206) {
      res.status(driveRes.status === 404 ? 404 : 502).send('Failed to stream media from Google Drive.');
      return;
    }

    const contentType = options?.mimeType || driveRes.headers.get('content-type') || 'application/octet-stream';
    const contentLength = driveRes.headers.get('content-length');
    const contentRange = driveRes.headers.get('content-range');

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Authorization, Content-Type, Origin, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Type');

    if (options?.download && options?.originalName) {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(options.originalName)}"`);
    }

    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);

    res.status(driveRes.status);

    if (req.method === 'HEAD' || !driveRes.body) {
      res.end();
      return;
    }

    const readable = Readable.fromWeb(driveRes.body as any);
    readable.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    readable.pipe(res);
  }

  async streamThumbnail(userId: string, cloudFileId: string, res: Response): Promise<boolean> {
    try {
      const { accessToken } = await GoogleDriveProvider.getValidAccessToken(userId);
      const metaRes = await fetch(
        `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(cloudFileId)}?fields=thumbnailLink`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!metaRes.ok) return false;
      const meta: any = await metaRes.json();
      if (!meta?.thumbnailLink) return false;

      let thumbRes = await fetch(meta.thumbnailLink);
      if (!thumbRes.ok) {
        thumbRes = await fetch(meta.thumbnailLink, {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
      }
      if (!thumbRes.ok || !thumbRes.body) return false;

      res.setHeader('Content-Type', thumbRes.headers.get('content-type') || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Access-Control-Allow-Origin', '*');
      const readable = Readable.fromWeb(thumbRes.body as any);
      readable.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      readable.pipe(res);
      return true;
    } catch {
      return false;
    }
  }

  async getFileBuffer(userId: string, cloudFileId: string): Promise<Buffer> {
    const { accessToken } = await GoogleDriveProvider.getValidAccessToken(userId);
    const driveRes = await fetch(
      `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(cloudFileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!driveRes.ok) {
      throw new Error(`Failed to fetch Google Drive file (${driveRes.status})`);
    }
    const ab = await driveRes.arrayBuffer();
    return Buffer.from(ab);
  }

  async deleteFile(userId: string, cloudFileId: string): Promise<void> {
    try {
      const { accessToken } = await GoogleDriveProvider.getValidAccessToken(userId);
      const res = await fetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(cloudFileId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (!res.ok && res.status !== 404) {
        console.warn(`[GoogleDriveProvider] Failed to delete file ${cloudFileId}: ${res.status}`);
      }
    } catch (err) {
      console.warn(`[GoogleDriveProvider] Delete warning for ${cloudFileId}:`, err);
    }
  }

  static async disconnect(userId: string): Promise<void> {
    const conn = await prisma.cloudStorageConnection.findUnique({
      where: { userId_provider: { userId, provider: 'google_drive' } }
    });

    if (conn) {
      try {
        const tokenToRevoke = conn.refreshTokenEnc
          ? decryptSecret(conn.refreshTokenEnc)
          : decryptSecret(conn.accessTokenEnc);
        await fetch(`${GOOGLE_OAUTH_REVOKE_URL}?token=${encodeURIComponent(tokenToRevoke)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }).catch(() => {});
      } catch {}

      await prisma.cloudStorageConnection.delete({ where: { id: conn.id } });
    }
  }
}

export const googleDriveProvider = new GoogleDriveProvider();
