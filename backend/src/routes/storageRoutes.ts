import { Router } from 'express';
import { StorageController } from '../controllers/storageController.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

// Public OAuth callback (authenticated via signed JWT state parameter)
router.get('/providers/google-drive/callback', StorageController.googleDriveCallback);

router.use(authenticate);

router.get('/usage', StorageController.getUsage);
router.post('/recalculate', StorageController.recalculate);
router.get('/providers', StorageController.getProviders);
router.post('/providers/google-drive/connect', StorageController.connectGoogleDrive);
router.delete('/providers/google-drive', StorageController.disconnectGoogleDrive);

export default router;
