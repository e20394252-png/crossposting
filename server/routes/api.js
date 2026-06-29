const express = require('express');
const router = express.Router();
const prisma = require('../db');
const { telegramAuth, generateJWT } = require('../middleware/telegramAuth');
const { encrypt, decrypt } = require('../utils/crypto');
const publora = require('../utils/publora');

// ─── Auth ────────────────────────────────────────────────────────────────────
// POST /api/auth  —  exchanges Telegram initData for a JWT
router.post('/auth', async (req, res) => {
  try {
    // telegramAuth middleware will handle the logic; we call it manually here
    // so we can also return the token
    const { validateInitData, generateJWT: genJWT } = require('../middleware/telegramAuth');
    const initData = req.headers['x-init-data'] || req.body.initData;
    if (!initData) return res.status(400).json({ error: 'initData required' });

    const tgUser = validateInitData(initData);
    const telegramId = BigInt(tgUser.id);

    let user = await prisma.user.findUnique({ where: { telegramId } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          telegramId,
          telegramUsername: tgUser.username || null,
          displayName: [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' '),
        },
      });
    }

    const token = genJWT(telegramId);
    res.json({ token, userId: user.id, status: user.status });
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

// All routes below require auth
router.use(telegramAuth);

// ─── Me ──────────────────────────────────────────────────────────────────────
router.get('/me', async (req, res) => {
  const u = req.user;
  res.json({
    id: u.id,
    displayName: u.displayName,
    telegramUsername: u.telegramUsername,
    status: u.status,
    hasPubloraKey: !!u.publoraApiKey,
    // Show whether credentials are saved (not the values themselves)
    credentialsSaved: !!(u.instagramLogin || u.youtubeLogin || u.tgBotToken),
    settings: {
      instagramLogin: u.instagramLogin || null,
      youtubeLogin: u.youtubeLogin || null,
      tgChannelUsername: u.tgChannelUsername || null,
      hasTgBotToken: !!u.tgBotToken,
    },
  });
});

// ─── Settings ─────────────────────────────────────────────────────────────────
// POST /api/settings  —  save/update credentials
router.post('/settings', async (req, res) => {
  try {
    const {
      instagramLogin, instagramPassword,
      youtubeLogin, youtubePassword,
      tgBotToken, tgChannelUsername,
    } = req.body;

    const updateData = {};
    if (instagramLogin !== undefined) updateData.instagramLogin = instagramLogin;
    if (instagramPassword !== undefined) updateData.instagramPassword = encrypt(instagramPassword);
    if (youtubeLogin !== undefined) updateData.youtubeLogin = youtubeLogin;
    if (youtubePassword !== undefined) updateData.youtubePassword = encrypt(youtubePassword);
    if (tgBotToken !== undefined) updateData.tgBotToken = encrypt(tgBotToken);
    if (tgChannelUsername !== undefined) updateData.tgChannelUsername = tgChannelUsername;

    await prisma.user.update({
      where: { id: req.user.id },
      data: updateData,
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Platform connections ────────────────────────────────────────────────────
// GET /api/connections  —  list from Publora (requires publoraApiKey)
router.get('/connections', async (req, res) => {
  try {
    const { publoraApiKey } = req.user;
    if (!publoraApiKey) {
      return res.json({ connections: [], pending: true });
    }
    const key = decrypt(publoraApiKey);
    const connections = await publora.getConnections(key);
    res.json({ connections, pending: false });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Publish ─────────────────────────────────────────────────────────────────
// POST /api/publish  (multipart: video file + JSON fields)
router.post('/publish', async (req, res) => {
  try {
    const { publoraApiKey } = req.user;
    if (!publoraApiKey) {
      return res.status(403).json({ error: 'Аккаунт ожидает подключения администратором' });
    }
    if (req.user.status === 'SUSPENDED') {
      return res.status(403).json({ error: 'Аккаунт заблокирован' });
    }

    if (!req.files || !req.files.video) {
      return res.status(400).json({ error: 'Видео не загружено' });
    }

    const { content, platforms: platformsRaw, youtubeTitle } = req.body;
    if (!content) return res.status(400).json({ error: 'Описание обязательно' });

    const platforms = typeof platformsRaw === 'string'
      ? JSON.parse(platformsRaw)
      : platformsRaw;

    if (!platforms || platforms.length === 0) {
      return res.status(400).json({ error: 'Выберите хотя бы одну платформу' });
    }

    const apiKey = decrypt(publoraApiKey);
    const videoFile = req.files.video;
    const fileName = videoFile.name || `video_${Date.now()}.mp4`;
    const contentType = videoFile.mimetype || 'video/mp4';

    // Build platformSettings
    const platformSettings = {};
    if (platforms.some(p => p.startsWith('instagram'))) {
      platformSettings.instagram = { videoType: 'REELS' };
    }
    if (platforms.some(p => p.startsWith('youtube'))) {
      platformSettings.youtube = {
        privacy: 'public',
        title: youtubeTitle || content.slice(0, 70),
      };
    }

    // Step 1: Create draft post
    const postGroupId = await publora.createPost(apiKey, {
      content,
      platforms,
      platformSettings: Object.keys(platformSettings).length ? platformSettings : undefined,
    });

    // Step 2: Get S3 upload URL
    const uploadUrl = await publora.getUploadUrl(apiKey, {
      fileName,
      contentType,
      mediaType: 'video',
      postGroupId,
    });

    // Step 3: Upload to S3
    await publora.uploadToS3(uploadUrl, videoFile.data, contentType);

    // Step 4: Publish
    await publora.publishPost(apiKey, postGroupId);

    // Save to DB
    const post = await prisma.post.create({
      data: {
        userId: req.user.id,
        postGroupId,
        content,
        platforms,
        videoName: fileName,
        status: 'PUBLISHING',
      },
    });

    res.json({ success: true, postId: post.id, postGroupId });
  } catch (err) {
    console.error('[publish error]', err.message);
    res.status(500).json({ error: err.response?.data?.error || err.message });
  }
});

// ─── Posts history ────────────────────────────────────────────────────────────
router.get('/posts', async (req, res) => {
  try {
    const posts = await prisma.post.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ posts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
