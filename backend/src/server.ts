import 'dotenv/config';
import express from 'express';
import os from 'os';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import https from 'https';

const frontendDist = path.resolve(__dirname, '../../frontend/dist');

dotenv.config();

import authRoutes from './routes/authRoutes.js';
import mediaRoutes from './routes/mediaRoutes.js';
import fileRoutes from './routes/fileRoutes.js';
import albumRoutes from './routes/albumRoutes.js';
import shareRoutes from './routes/shareRoutes.js';
import storageRoutes from './routes/storageRoutes.js';
import userRoutes from './routes/userRoutes.js';
import resumableUploadRoutes from './routes/resumableUploadRoutes.js';
import folderRoutes from './routes/folderRoutes.js';
import playlistRoutes from './routes/playlistRoutes.js';
import { errorHandler } from './middleware/errorHandler.js';
import { MediaService } from './services/mediaService.js';
import { STORAGE_LIMIT_BYTES } from './services/storageQuotaService.js';
import prisma from './prisma.js';
import passport from 'passport';
import { setupGoogleStrategy } from './config/googleStrategy.js';

// Initialize Google OAuth strategy
setupGoogleStrategy();

const app = express();
const PORT = process.env.PORT || 5000;

// Trust Cloudflare / reverse proxy headers (fixes X-Forwarded-For rate-limit error)
app.set('trust proxy', 1);

// Security Middleware
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'https://memopix-tau.vercel.app',
  'https://memopix-backend.onrender.com',
  process.env.FRONTEND_URL || ''
].filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === 'development') {
      callback(null, true);
    } else {
      callback(null, true); // Dev-friendly fallback
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Range', 'Accept', 'Origin', 'X-Requested-With'],
  exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Type']
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(compression());
app.use(passport.initialize());

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Rate Limiting for Auth
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests from this IP, please try again later.' }
});

// Health check endpoint with Neon PostgreSQL status check
app.get('/api/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ok',
      db: 'connected (Neon PostgreSQL)',
      app: 'MEMOPIX Private Cloud',
      version: '1.0.0',
      quota: '900 GB max per user (900,000,000,000 bytes; depends on connected provider)',
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    res.json({
      status: 'ok',
      db: 'waking_up',
      app: 'MEMOPIX Private Cloud',
      version: '1.0.0',
      quota: '900 GB max per user (900,000,000,000 bytes; depends on connected provider)',
      timestamp: new Date().toISOString()
    });
  }
});

// Mount Routes
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/uploads', resumableUploadRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/playlists', playlistRoutes);
app.use('/api/albums', albumRoutes);
app.use('/api/share', shareRoutes);
app.use('/api/storage', storageRoutes);
app.use('/api/user', userRoutes);

// Serve static frontend files from dist
app.use(express.static(frontendDist));

// SPA Fallback: All non-API routes return index.html if present, else JSON status
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) {
    return next();
  }
  const indexPath = path.join(frontendDist, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.json({
    status: 'ok',
    message: 'MEMOPIX Backend API is running.',
    frontend: process.env.FRONTEND_URL || 'https://memopix-tau.vercel.app'
  });
});

// Global Error Handler
app.use(errorHandler);

// Background job: Purge trash items older than 30 days every 24 hours
const TRASH_PURGE_INTERVAL = 24 * 60 * 60 * 1000;
setInterval(() => {
  MediaService.autoPurgeExpiredTrash().catch(err => {
    console.error('[TRASH PURGE ERROR]', err);
  });
}, TRASH_PURGE_INTERVAL);

// Initial trash purge on boot
MediaService.autoPurgeExpiredTrash().catch(() => {});

// Active Neon PostgreSQL Keep-Alive:
// Pings database every 60s to ensure Neon serverless compute NEVER goes cold/sleeps
const NEON_KEEPALIVE_INTERVAL = 60 * 1000;
setInterval(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (err: any) {
    console.warn('[NEON KEEPALIVE] Reconnecting to Neon PostgreSQL:', err?.message);
    try {
      await prisma.$disconnect().catch(() => {});
      await prisma.$connect().catch(() => {});
    } catch {}
  }
}, NEON_KEEPALIVE_INTERVAL);

// Current public tunnel URL (set at startup by start script)
let currentTunnelUrl: string = process.env.TUNNEL_URL || '';

function getLocalNetworkIp(): string {
  try {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          return iface.address;
        }
      }
    }
  } catch {}
  return '127.0.0.1';
}

// Endpoint so mobile APK can discover current tunnel URL and LAN IP
app.get('/api/tunnel-url', (_req, res) => {
  const lanIp = getLocalNetworkIp();
  res.json({
    tunnelUrl: currentTunnelUrl || null,
    lanIp: lanIp,
    lanUrl: `http://${lanIp}:5000`
  });
});

// Allow the start script to update tunnel URL at runtime
app.post('/api/tunnel-url', express.json(), (req, res) => {
  const { tunnelUrl, secret } = req.body || {};
  if (secret !== (process.env.TUNNEL_SECRET || 'memopix-tunnel-secret-2024')) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (tunnelUrl) {
    currentTunnelUrl = tunnelUrl;
    console.log(`[TUNNEL] Public URL updated: ${tunnelUrl}`);
  }
  res.json({ ok: true, tunnelUrl: currentTunnelUrl });
});

// Sync and ensure default user accounts and clear any unauthorized avatars
async function syncDatabaseUsers() {
  const usersToSeed = [
    {
      id: '2899f01c-bfe0-4114-9850-7782ab86a6af',
      email: 'suchith@2007.com',
      name: 'Suchith',
      passwordHash: '$2a$12$.hXZkESVAf9A6wYF/hsF.uApsm0K/vzxqErtyPd94EC3I7zko9kYm'
    },
    {
      id: '3b0e7cf6-9a50-4dfe-ae3e-f8ff6ecd7e78',
      email: 'suchith@gmail.com',
      name: 'Suchith',
      passwordHash: '$2a$12$.hXZkESVAf9A6wYF/hsF.uApsm0K/vzxqErtyPd94EC3I7zko9kYm'
    },
    {
      id: '7e43e689-641d-4514-adec-372cc9f83ed3',
      email: 'suchith2007kumar@gmail.com',
      name: 'Suchith Kumar',
      passwordHash: '$2a$12$.hXZkESVAf9A6wYF/hsF.uApsm0K/vzxqErtyPd94EC3I7zko9kYm'
    }
  ];

  for (const u of usersToSeed) {
    try {
      const existing = await prisma.user.findUnique({ where: { email: u.email } });
      if (!existing) {
        await prisma.user.create({
          data: {
            id: u.id,
            email: u.email,
            name: u.name,
            passwordHash: u.passwordHash,
            avatarUrl: null,
            termsAccepted: true,
            storageUsage: {
              create: {
                usedBytes: BigInt(0),
                limitBytes: STORAGE_LIMIT_BYTES
              }
            }
          }
        });
        console.log(`[SYNC] Created user account: ${u.email}`);
      } else {
        await prisma.user.update({
          where: { email: u.email },
          data: {
            passwordHash: u.passwordHash,
            avatarUrl: null
          }
        });
        console.log(`[SYNC] Synchronized user account: ${u.email}`);
      }
    } catch (e: any) {
      console.warn(`[SYNC WARNING] Failed syncing user ${u.email}:`, e?.message);
    }
  }

  // Ensure existing user quotas never exceed the 900 GB per-user cap
  try {
    await prisma.storageUsage.updateMany({
      where: { limitBytes: { gt: STORAGE_LIMIT_BYTES } },
      data: { limitBytes: STORAGE_LIMIT_BYTES }
    });
  } catch {}

  // Remove Alex Morgan if present
  try {
    const deleted = await prisma.user.deleteMany({
      where: {
        OR: [
          { email: 'alex.morgan@gmail.com' },
          { name: 'Alex Morgan' }
        ]
      }
    });
    if (deleted.count > 0) {
      console.log(`[SYNC] Removed ${deleted.count} Alex Morgan account(s).`);
    }
  } catch {}

  // Clean any unsplash avatars across all user accounts
  try {
    const updated = await prisma.user.updateMany({
      where: {
        avatarUrl: { contains: 'unsplash' }
      },
      data: {
        avatarUrl: null
      }
    });
    if (updated.count > 0) {
      console.log(`[SYNC] Cleared unsplash avatars for ${updated.count} account(s).`);
    }
  } catch {}
}

syncDatabaseUsers().catch(err => {
  console.warn('[SYNC ERROR]', err?.message);
});


// Start server
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`====================================================`);
    console.log(` MEMOPIX BACKEND RUNNING ON http://localhost:${PORT}`);
    console.log(` Storage Quota Cap: 900 GB per user (900,000,000,000 bytes)`);
    console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`====================================================`);
  });
}

export default app;
