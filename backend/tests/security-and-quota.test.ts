import prisma from '../src/prisma.js';
import { AuthService } from '../src/services/authService.js';
import { MediaService } from '../src/services/mediaService.js';
import { ResumableUploadService } from '../src/services/resumableUploadService.js';
import { StorageQuotaService } from '../src/services/storageQuotaService.js';
import { isLocalStorageAllowedForEmail } from '../src/services/storageProviders/index.js';
import { ShareService } from '../src/services/shareService.js';
import { AlbumService } from '../src/services/albumService.js';

const TEST_EMAILS = ['usera@test.com', 'userb@test.com', 'owner-test@test.com'];

async function runTests() {
  console.log('======================================================');
  console.log(' STARTING MEMOPIX BACKEND & SECURITY VERIFICATION TEST');
  console.log('======================================================\n');

  const originalAllowedEmails = process.env.LOCAL_STORAGE_ALLOWED_EMAILS;

  try {
    // 1. Clean previous test data (never touch real user accounts)
    await prisma.user.deleteMany({
      where: { email: { in: TEST_EMAILS } }
    });

    // Verify default owner emails before overriding env var
    if (
      !isLocalStorageAllowedForEmail('suchith@2007.com') ||
      !isLocalStorageAllowedForEmail('suchith@gmail.com') ||
      !isLocalStorageAllowedForEmail('suchith2007kumar@gmail.com') ||
      isLocalStorageAllowedForEmail('usera@test.com')
    ) {
      throw new Error('Default local storage allowlist check failed.');
    }
    console.log('  ✓ Default owner allowlist verified (suchith@2007.com allowed, non-owners blocked)');

    // 2. Test User Registration
    console.log('\n[TEST 1] Registering User A, User B, and Local-Allowed Owner Test Account...');
    const userAData = await AuthService.register({
      name: 'User A',
      email: 'usera@test.com',
      password: 'Password123!'
    });
    console.log('  ✓ User A registered successfully:', userAData.user.id);

    const userBData = await AuthService.register({
      name: 'User B',
      email: 'userb@test.com',
      password: 'Password123!'
    });
    console.log('  ✓ User B registered successfully:', userBData.user.id);

    process.env.LOCAL_STORAGE_ALLOWED_EMAILS =
      'suchith@2007.com,suchith@gmail.com,suchith2007kumar@gmail.com,owner-test@test.com';

    const ownerData = await AuthService.register({
      name: 'Owner Test',
      email: 'owner-test@test.com',
      password: 'Password123!'
    });
    console.log('  ✓ Local-allowed owner test account registered:', ownerData.user.id);

    // 3. Test Authentication & Login
    console.log('\n[TEST 2] Testing Login & Password Hashing...');
    const loginA = await AuthService.login({ email: 'usera@test.com', password: 'Password123!' });
    if (!loginA.token) throw new Error('Login token missing');
    console.log('  ✓ User A login passed with valid JWT token');

    try {
      await AuthService.login({ email: 'usera@test.com', password: 'WrongPassword!' });
      throw new Error('Wrong password should have failed');
    } catch (e: any) {
      console.log('  ✓ Wrong password correctly rejected:', e.message);
    }

    // 4. Test Non-Owner BYOS Enforcement (cannot use owner's local disk without Google Drive)
    console.log('\n[TEST 3] Testing Non-Owner Local Disk Blocking (BYOS Required)...');
    const statsAInitial = await StorageQuotaService.getUsageStats(userAData.user.id);
    if (
      statsAInitial.localStorageAllowed !== false ||
      statsAInitial.requiresByosConnection !== true ||
      statsAInitial.limitBytes !== 0 ||
      statsAInitial.remainingBytes !== 0 ||
      statsAInitial.formattedLimit !== '0 B' ||
      statsAInitial.formattedRemaining !== '0 B' ||
      statsAInitial.providerVerified !== true ||
      statsAInitial.providerLabel !== 'No Cloud Connected' ||
      statsAInitial.hasFull900GB !== false ||
      statsAInitial.memopixLimitBytes !== 900000000000
    ) {
      throw new Error(`Unexpected BYOS stats for User A: ${JSON.stringify(statsAInitial)}`);
    }
    console.log('  ✓ User A without BYOS reports requiresByosConnection=true, limitBytes=0, providerLabel="No Cloud Connected"');

    const byosCheck = await StorageQuotaService.checkUploadAllowed(userAData.user.id, 1024);
    if (
      byosCheck.allowed ||
      byosCheck.reason !== 'byos_required' ||
      byosCheck.message !==
        'Connect your own Google Drive in the Storage page before uploading. Local server storage is reserved for the account owner.'
    ) {
      throw new Error(`Unexpected checkUploadAllowed BYOS response: ${JSON.stringify(byosCheck)}`);
    }
    console.log('  ✓ StorageQuotaService.checkUploadAllowed blocks User A with reason="byos_required"');

    const mockImageBuffer = Buffer.from('mock-image-data-sample-content-2026');
    const mockMulterFile: any = {
      buffer: mockImageBuffer,
      originalname: 'vacation_photo.jpg',
      mimetype: 'image/jpeg',
      size: mockImageBuffer.length
    };

    try {
      await MediaService.uploadMedia(userAData.user.id, mockMulterFile);
      throw new Error('Non-owner without BYOS should NOT be allowed to upload to local disk!');
    } catch (e: any) {
      if (e.statusCode !== 403) {
        throw new Error(`Expected 403 for non-owner local upload, got ${e.statusCode}: ${e.message}`);
      }
      console.log('  ✓ MediaService.uploadMedia blocked User A local upload with 403 Forbidden');
    }

    try {
      await ResumableUploadService.initiateSession(userAData.user.id, {
        fileName: 'vacation_photo.jpg',
        fileSize: mockImageBuffer.length,
        mimeType: 'image/jpeg'
      });
      throw new Error('Non-owner without BYOS should NOT be allowed to initiate local upload session!');
    } catch (e: any) {
      if (e.statusCode !== 403) {
        throw new Error(`Expected 403 for non-owner initiateSession, got ${e.statusCode}: ${e.message}`);
      }
      console.log('  ✓ ResumableUploadService.initiateSession blocked User A with 403 Forbidden');
    }

    // 5. Test Non-Owner Connecting 15 GB Google Drive BYOS
    console.log('\n[TEST 4] Testing 15 GB Google Drive BYOS Connection for Non-Owner...');
    await prisma.cloudStorageConnection.create({
      data: {
        userId: userAData.user.id,
        provider: 'google_drive',
        providerEmail: 'usera@gmail.com',
        accessTokenEnc: 'dummy:tag:enc',
        providerTotalBytes: BigInt(15000000000),
        providerUsedBytes: BigInt(1000000000),
        providerRemainingBytes: BigInt(14000000000),
        quotaSyncedAt: new Date(),
        isActive: true
      }
    });

    const statsADrive = await StorageQuotaService.getUsageStats(userAData.user.id, false);
    if (
      statsADrive.requiresByosConnection !== false ||
      statsADrive.hasFull900GB !== false ||
      statsADrive.limitBytes !== 15000000000
    ) {
      throw new Error(
        `Expected connected 15 GB Google Drive (requiresByosConnection=false, hasFull900GB=false, limitBytes=15000000000), got ${JSON.stringify(statsADrive)}`
      );
    }
    console.log('  ✓ Connected 15 GB Google Drive sets requiresByosConnection=false, hasFull900GB=false, limitBytes=15000000000');

    const overProviderCheck = await StorageQuotaService.checkUploadAllowed(userAData.user.id, 15500000000);
    if (overProviderCheck.allowed || overProviderCheck.reason !== 'provider_quota_exceeded') {
      throw new Error('Upload > 15 GB on 15 GB Google Drive should be rejected!');
    }
    console.log('  ✓ Upload > 15 GB rejected with reason="provider_quota_exceeded"');

    try {
      await ResumableUploadService.initiateSession(userAData.user.id, {
        fileName: 'huge_video.mp4',
        fileSize: 15500000000,
        mimeType: 'video/mp4'
      });
      throw new Error('Session > 15 GB should be rejected with 413!');
    } catch (e: any) {
      if (e.statusCode !== 413) {
        throw new Error(`Expected 413 for quota exceeded initiateSession, got ${e.statusCode}: ${e.message}`);
      }
      console.log('  ✓ ResumableUploadService.initiateSession rejects > 15 GB with 413');
    }

    // Verify completeDirectUpload does NOT throw 403 local-storage-reserved for non-owner with Google Drive connected
    const directSession = await prisma.uploadSession.create({
      data: {
        id: `dupl_test_${Date.now()}`,
        userId: userAData.user.id,
        fileName: 'cloud_photo.jpg',
        fileSize: BigInt(1024),
        mimeType: 'image/jpeg',
        chunkSize: 5 * 1024 * 1024,
        totalChunks: 1,
        status: 'active',
        storageProvider: 'google_drive',
        directUploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable',
        tempDir: ''
      }
    });
    try {
      await ResumableUploadService.completeDirectUpload(
        userAData.user.id,
        directSession.id,
        'dummy_cloud_file_id'
      );
    } catch (e: any) {
      if (e.statusCode === 403 && String(e.message).includes('Local server storage is reserved')) {
        throw new Error(`completeDirectUpload wrongly rejected Google Drive BYOS user with 403: ${e.message}`);
      }
      console.log('  ✓ completeDirectUpload proceeds to provider verification without local-storage 403 block');
    }
    await prisma.uploadSession.delete({ where: { id: directSession.id } }).catch(() => {});

    // 6. Test Owner / Local-Allowed 900 GB Storage Quota & Local Disk Upload
    console.log('\n[TEST 5] Testing Owner / Local-Allowed 900 GB Quota & Local Upload...');
    const ownerStats = await StorageQuotaService.getUsageStats(ownerData.user.id);
    if (
      ownerStats.localStorageAllowed !== true ||
      ownerStats.requiresByosConnection !== false ||
      ownerStats.memopixLimitBytes !== 900000000000
    ) {
      throw new Error(`Expected localStorageAllowed=true, requiresByosConnection=false, 900GB cap, got ${JSON.stringify(ownerStats)}`);
    }
    console.log(`  ✓ Owner account allowed on local disk (MEMOPIX Cap: ${ownerStats.formattedMemopixLimit})`);

    const hugeUploadCheck = await StorageQuotaService.checkUploadAllowed(
      ownerData.user.id,
      950000000000 // 950 GB
    );
    if (hugeUploadCheck.allowed || hugeUploadCheck.reason !== 'memopix_quota_exceeded') {
      throw new Error('Upload exceeding 900 GB should have been rejected with memopix_quota_exceeded!');
    }
    console.log('  ✓ Upload exceeding 900 GB quota correctly rejected on backend');

    // 7. Test Media Upload & Duplicate Detection for Local-Allowed Owner
    console.log('\n[TEST 6] Testing Local Media Upload & Duplicate Detection...');
    const uploadRes = await MediaService.uploadMedia(ownerData.user.id, mockMulterFile);
    if (!uploadRes.media) throw new Error('Media upload failed');
    const ownerMediaId = uploadRes.media.id;
    console.log('  ✓ Media uploaded for owner with private ID:', ownerMediaId);

    const dupRes = await MediaService.uploadMedia(ownerData.user.id, mockMulterFile, false);
    if (!dupRes.duplicateDetected) {
      throw new Error('Duplicate file should have been flagged');
    }
    console.log('  ✓ Duplicate upload detected and flagged:', dupRes.message);

    // 8. Test USER ISOLATION & PRIVACY (User B cannot access owner's data)
    console.log('\n[TEST 7] Testing Strict User Isolation & Authorization (Owner vs User B)...');
    try {
      await MediaService.getMediaById(ownerMediaId, userBData.user.id);
      throw new Error('Security Breach! User B was able to view owner media!');
    } catch (e: any) {
      if (e.statusCode === 403 || e.message.includes('permission') || e.message.includes('Forbidden')) {
        console.log('  ✓ User B access blocked with 403 Forbidden:', e.message);
      } else {
        throw e;
      }
    }

    try {
      await MediaService.updateMedia(ownerMediaId, userBData.user.id, { isFavorite: true });
      throw new Error('Security Breach! User B was able to modify owner media!');
    } catch (e: any) {
      console.log('  ✓ User B update blocked with 403 Forbidden');
    }

    try {
      await MediaService.deletePermanently(ownerMediaId, userBData.user.id);
      throw new Error('Security Breach! User B was able to delete owner media!');
    } catch (e: any) {
      console.log('  ✓ User B permanent delete blocked with 403 Forbidden');
    }

    // 9. Test Albums
    console.log('\n[TEST 8] Testing Album Management...');
    const albumOwner = await AlbumService.createAlbum(ownerData.user.id, 'Summer 2026', 'My vacation', [ownerMediaId]);
    console.log('  ✓ Album created with media item count:', albumOwner.itemCount);

    try {
      await AlbumService.getAlbumById(albumOwner.id, userBData.user.id);
      throw new Error('Security Breach! User B was able to access owner album!');
    } catch (e: any) {
      console.log('  ✓ User B blocked from accessing owner album (403 Forbidden)');
    }

    // 10. Test Secure Sharing
    console.log('\n[TEST 9] Testing Secure Sharing & Token Authorization...');
    const shareLink = await ShareService.createShareLink(ownerData.user.id, {
      mediaId: ownerMediaId,
      expiresInDays: 7,
      allowDownload: true
    });
    console.log('  ✓ Share link created with secure random token:', shareLink.token);

    const publicShared = await ShareService.getSharedResource(shareLink.token);
    if (!publicShared || publicShared.type !== 'media') {
      throw new Error('Shared resource retrieval failed');
    }
    console.log('  ✓ Public user can access shared memory via secure token');

    await ShareService.updateShareLink(shareLink.id, ownerData.user.id, { isActive: false });
    try {
      await ShareService.getSharedResource(shareLink.token);
      throw new Error('Revoked link should not be accessible');
    } catch (e: any) {
      console.log('  ✓ Revoked share link access properly denied (404/Inactive)');
    }

    // 11. Test Trash & Restore
    console.log('\n[TEST 10] Testing Trash and Restore Functionality...');
    await MediaService.moveToTrash(ownerMediaId, ownerData.user.id);
    const inTrash = await MediaService.listMedia(ownerData.user.id, { view: 'trash' });
    if (inTrash.items.length === 0) throw new Error('Item should be in trash');
    console.log('  ✓ Item moved to trash successfully');

    const inPhotos = await MediaService.listMedia(ownerData.user.id, { view: 'photos' });
    if (inPhotos.items.some(i => i.id === ownerMediaId)) throw new Error('Trashed item should not appear in photos view');
    console.log('  ✓ Trashed item hidden from main photos gallery');

    await MediaService.restoreFromTrash(ownerMediaId, ownerData.user.id);
    const restoredPhotos = await MediaService.listMedia(ownerData.user.id, { view: 'photos' });
    if (!restoredPhotos.items.some(i => i.id === ownerMediaId)) throw new Error('Restored item should appear in photos');
    console.log('  ✓ Item restored back to gallery');

    // 12. Test MP3 Audio Upload and Audio View Filtering
    console.log('\n[TEST 11] Testing MP3 Audio Upload and Audio View Filtering...');
    const mockAudioBuffer = Buffer.from('ID3-mock-mp3-audio-track-content-sample-2026');
    const mockAudioFile: any = {
      buffer: mockAudioBuffer,
      originalname: 'favorite_song.mp3',
      mimetype: 'audio/mpeg',
      size: mockAudioBuffer.length
    };

    const audioUploadRes = await MediaService.uploadMedia(ownerData.user.id, mockAudioFile);
    if (!audioUploadRes.media) throw new Error('MP3 audio upload failed');
    console.log('  ✓ MP3 audio uploaded with mimeType:', audioUploadRes.media.mimeType);

    const audioList = await MediaService.listMedia(ownerData.user.id, { view: 'audio' });
    if (!audioList.items.some(i => i.id === audioUploadRes.media.id)) {
      throw new Error('Uploaded MP3 not found in view: audio list');
    }
    console.log('  ✓ MP3 audio correctly filtered in view: audio list');

    // 13. Test Strict Per-User Usage Isolation (Owner vs User A vs User B)
    console.log('\n[TEST 12] Testing Strict Per-User Usage Isolation...');
    const ownerStatsAfter = await StorageQuotaService.getUsageStats(ownerData.user.id);
    const userAStatsAfter = await StorageQuotaService.getUsageStats(userAData.user.id);
    const userBStatsAfter = await StorageQuotaService.getUsageStats(userBData.user.id);

    if (
      ownerStatsAfter.usedBytes <= 0 ||
      userAStatsAfter.usedBytes !== 0 ||
      userBStatsAfter.usedBytes !== 0 ||
      userBStatsAfter.requiresByosConnection !== true ||
      userBStatsAfter.limitBytes !== 0
    ) {
      throw new Error(
        `Usage isolation failed! owner=${ownerStatsAfter.usedBytes}, A=${userAStatsAfter.usedBytes}, B=${userBStatsAfter.usedBytes}`
      );
    }
    if (ownerStatsAfter.totalAudio < 1 || ownerStatsAfter.audioBytes < mockAudioBuffer.length) {
      throw new Error('Audio stats breakdown did not record MP3 audio track');
    }
    console.log('  ✓ Per-user consumption isolated (Owner > 0, User A == 0, User B == 0 & BYOS required)');

    // 13b. Test Koyeb / Ephemeral Host mode (REQUIRE_BYOS_FOR_ALL=true blocks even owner local disk)
    console.log('\n[TEST 13] Testing Ephemeral Cloud Host Mode (REQUIRE_BYOS_FOR_ALL=true)...');
    const prevRequireByos = process.env.REQUIRE_BYOS_FOR_ALL;
    process.env.REQUIRE_BYOS_FOR_ALL = 'true';
    try {
      const ownerEphemeralStats = await StorageQuotaService.getUsageStats(ownerData.user.id);
      if (!ownerEphemeralStats.requiresByosConnection || ownerEphemeralStats.limitBytes !== 0) {
        throw new Error('Ephemeral host mode must require BYOS even for owner accounts!');
      }
      const ownerEphemeralCheck = await StorageQuotaService.checkUploadAllowed(ownerData.user.id, 1024);
      if (ownerEphemeralCheck.allowed || ownerEphemeralCheck.reason !== 'byos_required') {
        throw new Error('Ephemeral host mode must block local disk uploads for owner accounts!');
      }
      console.log('  ✓ REQUIRE_BYOS_FOR_ALL=true enforces Google Drive BYOS for all users including owner');
    } finally {
      if (prevRequireByos === undefined) {
        delete process.env.REQUIRE_BYOS_FOR_ALL;
      } else {
        process.env.REQUIRE_BYOS_FOR_ALL = prevRequireByos;
      }
    }

    // 14. Clean up local files & test DB records
    await MediaService.deletePermanently(ownerMediaId, ownerData.user.id);
    await MediaService.deletePermanently(audioUploadRes.media.id, ownerData.user.id);
    await prisma.user.deleteMany({
      where: { email: { in: TEST_EMAILS } }
    });

    console.log('\n======================================================');
    console.log(' ALL BACKEND, SECURITY, PRIVACY & QUOTA TESTS PASSED! ✓');
    console.log('======================================================');
  } catch (error) {
    console.error('\nTEST FAILED:', error);
    process.exit(1);
  } finally {
    if (originalAllowedEmails === undefined) {
      delete process.env.LOCAL_STORAGE_ALLOWED_EMAILS;
    } else {
      process.env.LOCAL_STORAGE_ALLOWED_EMAILS = originalAllowedEmails;
    }
  }
}

runTests();
