const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../db');

const BOT_TOKEN = process.env.BOT_TOKEN || '';
const JWT_SECRET = process.env.JWT_SECRET || 'change_me';

/**
 * Validate Telegram WebApp initData string.
 * Returns parsed user object or throws.
 */
function validateInitData(initDataRaw) {
  const params = new URLSearchParams(initDataRaw);
  const hash = params.get('hash');
  if (!hash) throw new Error('Missing hash');

  // Build check string: all params except hash, sorted alphabetically
  params.delete('hash');
  const checkArr = [];
  params.sort();
  params.forEach((val, key) => checkArr.push(`${key}=${val}`));
  const checkString = checkArr.join('\n');

  // HMAC key = HMAC-SHA256("WebAppData", BOT_TOKEN)
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  if (computedHash !== hash) throw new Error('Invalid hash');

  // Check expiry (1 hour)
  const authDate = Number(params.get('auth_date'));
  if (Date.now() / 1000 - authDate > 3600) throw new Error('initData expired');

  const userStr = params.get('user');
  if (!userStr) throw new Error('No user in initData');
  return JSON.parse(userStr);
}

/**
 * Express middleware: validates Authorization header (Bearer JWT) or
 * x-init-data header (Telegram initData).
 * Attaches req.user = DB user record.
 */
async function telegramAuth(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    const initDataHeader = req.headers['x-init-data'];

    let telegramId;
    let telegramUser;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      // Verify existing JWT
      const token = authHeader.slice(7);
      const payload = jwt.verify(token, JWT_SECRET);
      telegramId = BigInt(payload.telegramId);
    } else if (initDataHeader) {
      // First-time auth via Telegram initData
      telegramUser = validateInitData(initDataHeader);
      telegramId = BigInt(telegramUser.id);
    } else {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    // Find or create user in DB
    let user = await prisma.user.findUnique({ where: { telegramId } });
    if (!user && telegramUser) {
      user = await prisma.user.create({
        data: {
          telegramId,
          telegramUsername: telegramUser.username || null,
          displayName: [telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(' '),
        },
      });
    }
    if (!user) return res.status(401).json({ error: 'User not found' });

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: `Auth error: ${err.message}` });
  }
}

/**
 * Generate a JWT for a user (used after initData auth).
 */
function generateJWT(telegramId) {
  return jwt.sign({ telegramId: telegramId.toString() }, JWT_SECRET, { expiresIn: '30d' });
}

module.exports = { telegramAuth, generateJWT, validateInitData };
