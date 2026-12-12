import { Request, Response } from 'express';

export type StorageProviderId = 'local' | 'google_drive';

export interface ProviderQuotaInfo {
  provider: StorageProviderId;
  providerLabel: string;
  accountEmail: string | null;
  isConnected: boolean;
  isVerified: boolean;
  providerTotalBytes: number | null;
  providerUsedBytes: number | null;
  providerRemainingBytes: number | null;
  supportsDirectUpload: boolean;
}

export interface DirectUploadInitParams {
  userId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  origin?: string;
}

export interface DirectUploadInitResult {
  provider: StorageProviderId;
  uploadUrl: string;
  method: 'PUT';
  chunkSize: number;
  cloudFolderId?: string | null;
}

export interface VerifiedDirectUpload {
  cloudFileId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  fileHash: string | null;
  cloudFolderId: string | null;
}

export interface CloudStorageProvider {
  readonly id: StorageProviderId;
  readonly label: string;
  readonly supportsDirectUpload: boolean;

  getQuotaInfo(userId: string, forceRefresh?: boolean): Promise<ProviderQuotaInfo>;
  initiateDirectUpload(params: DirectUploadInitParams): Promise<DirectUploadInitResult>;
  verifyCompletedUpload(userId: string, cloudFileId: string): Promise<VerifiedDirectUpload>;
  streamFile(userId: string, cloudFileId: string, req: Request, res: Response, options?: {
    mimeType?: string;
    originalName?: string;
    download?: boolean;
  }): Promise<void>;
  streamThumbnail?(userId: string, cloudFileId: string, res: Response): Promise<boolean>;
  getFileBuffer?(userId: string, cloudFileId: string): Promise<Buffer>;
  deleteFile(userId: string, cloudFileId: string): Promise<void>;
}
