const express = require('express');
const router = express.Router();
const prisma = require('../db');
const { adminAuth, generateAdminJWT, ADMIN_PASSWORD } = require('../middleware/adminAuth');
const { decrypt, encrypt } = require('../utils/crypto');

// ─── Login ───────────────────────────────────────────────────────────────────
router.post('/login', (req, res) => {
  const { password } = req.body;
  if (!password || password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Неверный пароль' });
  }
  const token = generateAdminJWT();
  res.json({ token });
});

// All routes below require admin auth
router.use(adminAuth);

// ─── Users list ───────────────────────────────────────────────────────────────
router.get('/users', async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { posts: true } } },
    });

    const result = users.map(u => ({
      id: u.id,
      telegramId: u.telegramId.toString(),
      telegramUsername: u.telegramUsername,
      displayName: u.displayName,
      status: u.status,
      postsCount: u._count.posts,
      createdAt: u.createdAt,
      hasPubloraKey: !!u.publoraApiKey,
      publoraUserId: u.publoraUserId,
      tgChannelUsername: u.tgChannelUsername,
      // Credentials (decrypted for admin)
      instagramLogin: u.instagramLogin || null,
      instagramPassword: decrypt(u.instagramPassword),
      youtubeLogin: u.youtubeLogin || null,
      youtubePassword: decrypt(u.youtubePassword),
      tgBotToken: decrypt(u.tgBotToken),
    }));

    res.json({ users: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Get single user ──────────────────────────────────────────────────────────
router.get('/users/:id', async (req, res) => {
  try {
    const u = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: {
        posts: { orderBy: { createdAt: 'desc' }, take: 20 },
        _count: { select: { posts: true } },
      },
    });
    if (!u) return res.status(404).json({ error: 'User not found' });

    res.json({
      id: u.id,
      telegramId: u.telegramId.toString(),
      telegramUsername: u.telegramUsername,
      displayName: u.displayName,
      status: u.status,
      postsCount: u._count.posts,
      createdAt: u.createdAt,
      hasPubloraKey: !!u.publoraApiKey,
      publoraUserId: u.publoraUserId,
      tgChannelUsername: u.tgChannelUsername,
      instagramLogin: u.instagramLogin || null,
      instagramPassword: decrypt(u.instagramPassword),
      youtubeLogin: u.youtubeLogin || null,
      youtubePassword: decrypt(u.youtubePassword),
      tgBotToken: decrypt(u.tgBotToken),
      posts: u.posts,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Set Publora API Key ───────────────────────────────────────────────────────
router.put('/users/:id/key', async (req, res) => {
  try {
    const { publoraApiKey, publoraUserId } = req.body;
    if (!publoraApiKey) return res.status(400).json({ error: 'publoraApiKey required' });

    await prisma.user.update({
      where: { id: req.params.id },
      data: {
        publoraApiKey: encrypt(publoraApiKey),
        publoraUserId: publoraUserId || null,
        status: 'ACTIVE',
      },
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Remove Publora Key ────────────────────────────────────────────────────────
router.delete('/users/:id/key', async (req, res) => {
  try {
    await prisma.user.update({
      where: { id: req.params.id },
      data: { publoraApiKey: null, publoraUserId: null, status: 'PENDING' },
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Update user status ───────────────────────────────────────────────────────
router.patch('/users/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    const valid = ['PENDING', 'ACTIVE', 'SUSPENDED'];
    if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    await prisma.user.update({ where: { id: req.params.id }, data: { status } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Delete user ──────────────────────────────────────────────────────────────
router.delete('/users/:id', async (req, res) => {
  try {
    await prisma.user.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Posts (all) ─────────────────────────────────────────────────────────────
router.get('/posts', async (req, res) => {
  try {
    const posts = await prisma.post.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { displayName: true, telegramUsername: true } } },
    });
    res.json({ posts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Stats ────────────────────────────────────────────────────────────────────
router.get('/stats', async (req, res) => {
  try {
    const [totalUsers, activeUsers, pendingUsers, totalPosts, publishedPosts, failedPosts] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { status: 'ACTIVE' } }),
      prisma.user.count({ where: { status: 'PENDING' } }),
      prisma.post.count(),
      prisma.post.count({ where: { status: 'PUBLISHED' } }),
      prisma.post.count({ where: { status: 'FAILED' } }),
    ]);
    res.json({ totalUsers, activeUsers, pendingUsers, totalPosts, publishedPosts, failedPosts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
