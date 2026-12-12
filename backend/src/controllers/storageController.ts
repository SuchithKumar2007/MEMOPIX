import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { StorageQuotaService } from '../services/storageQuotaService.js';
import {
  getActiveProviderQuota,
  GoogleDriveProvider,
  isGoogleDriveOAuthConfigured,
  isLocalStorageAllowedForUser
} from '../services/storageProviders/index.js';
import { getJwtSecret } from '../utils/token.js';

function resolveBackendCallbackUrl(req: Request): string {
  if (process.env.GOOGLE_DRIVE_REDIRECT_URI) {
    return process.env.GOOGLE_DRIVE_REDIRECT_URI;
  }
  const configuredBackend = (process.env.BACKEND_URL || '').trim().replace(/\/$/, '');
  if (configuredBackend && !configuredBackend.includes('onrender.com')) {
    return `${configuredBackend}/api/storage/providers/google-drive/callback`;
  }
  const host = req.get('host');
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  if (host) {
    return `${proto}://${host}/api/storage/providers/google-drive/callback`;
  }
  return 'http://localhost:5000/api/storage/providers/google-drive/callback';
}

function resolveFrontendRedirectBase(req: Request): string {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\//i.test(String(origin))) {
    return String(origin).replace(/\/$/, '');
  }
  return (process.env.FRONTEND_URL || 'http://localhost:5000').replace(/\/$/, '');
}

export class StorageController {
  static async getUsage(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const stats = await StorageQuotaService.getUsageStats(req.user.id, forceRefresh);
      res.status(200).json({
        success: true,
        data: stats
      });
    } catch (error) {
      next(error);
    }
  }

  static async recalculate(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      await StorageQuotaService.recalculateUsage(req.user.id);
      const stats = await StorageQuotaService.getUsageStats(req.user.id, true);

      res.status(200).json({
        success: true,
        message: 'Storage quota usage recalculated successfully.',
        data: stats
      });
    } catch (error) {
      next(error);
    }
  }

  static async getProviders(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const [activeQuota, localStorageAllowed] = await Promise.all([
        getActiveProviderQuota(req.user.id, forceRefresh),
        isLocalStorageAllowedForUser(req.user.id)
      ]);
      const requiresByosConnection = !localStorageAllowed && activeQuota.provider === 'local';

      res.status(200).json({
        success: true,
        data: {
          activeProvider: activeQuota.provider,
          localStorageAllowed,
          requiresByosConnection,
          activeQuota,
          availableProviders: [
            {
              id: 'local',
              label: 'Local Server Disk',
              supportsDirectUpload: false,
              configured: true,
              allowed: localStorageAllowed
            },
            {
              id: 'google_drive',
              label: 'Google Drive (BYOS)',
              supportsDirectUpload: true,
              configured: isGoogleDriveOAuthConfigured()
            }
          ]
        }
      });
    } catch (error) {
      next(error);
    }
  }

  static async connectGoogleDrive(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      const redirectUri = resolveBackendCallbackUrl(req);
      const frontendUrl =
        typeof req.body?.returnUrl === 'string' && /^https?:\/\//i.test(req.body.returnUrl)
          ? req.body.returnUrl.replace(/\/$/, '')
          : resolveFrontendRedirectBase(req);

      const state = jwt.sign(
        {
          purpose: 'byos_google_drive',
          userId: req.user.id,
          frontendUrl,
          redirectUri
        },
        getJwtSecret(),
        { expiresIn: '15m' }
      );

      const authUrl = GoogleDriveProvider.buildAuthUrl(state, redirectUri);

      res.status(200).json({
        success: true,
        data: { authUrl, redirectUri }
      });
    } catch (error) {
      next(error);
    }
  }

  static async googleDriveCallback(req: Request, res: Response) {
    const fallbackFrontend = (process.env.FRONTEND_URL || 'http://localhost:5000').replace(/\/$/, '');
    try {
      const { code, state, error: oauthError } = req.query;

      if (!state || typeof state !== 'string') {
        res.redirect(`${fallbackFrontend}/storage?byos=error&message=${encodeURIComponent('Missing OAuth state.')}`);
        return;
      }

      const decoded = jwt.verify(state, getJwtSecret()) as {
        purpose: string;
        userId: string;
        frontendUrl: string;
        redirectUri: string;
      };

      const targetFrontend = decoded.frontendUrl || fallbackFrontend;

      if (decoded.purpose !== 'byos_google_drive' || !decoded.userId) {
        res.redirect(`${targetFrontend}/storage?byos=error&message=${encodeURIComponent('Invalid OAuth state.')}`);
        return;
      }

      if (oauthError) {
        res.redirect(`${targetFrontend}/storage?byos=error&message=${encodeURIComponent(String(oauthError))}`);
        return;
      }

      if (!code || typeof code !== 'string') {
        res.redirect(`${targetFrontend}/storage?byos=error&message=${encodeURIComponent('Authorization code not returned by Google.')}`);
        return;
      }

      await GoogleDriveProvider.handleOAuthCallback(decoded.userId, code, decoded.redirectUri);

      res.redirect(`${targetFrontend}/storage?byos=connected&provider=google_drive`);
    } catch (err: any) {
      const msg = err?.message || 'Failed to connect Google Drive.';
      res.redirect(`${fallbackFrontend}/storage?byos=error&message=${encodeURIComponent(msg)}`);
    }
  }

  static async disconnectGoogleDrive(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      await GoogleDriveProvider.disconnect(req.user.id);
      const stats = await StorageQuotaService.getUsageStats(req.user.id, true);

      res.status(200).json({
        success: true,
        message: stats.requiresByosConnection
          ? 'Google Drive disconnected. Connect your own cloud storage before uploading.'
          : 'Google Drive disconnected. Active storage reverted to local disk.',
        data: stats
      });
    } catch (error) {
      next(error);
    }
  }
}
