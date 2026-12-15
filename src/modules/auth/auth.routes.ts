import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { and, eq, isNull } from 'drizzle-orm';
import { OAuth2Client } from 'google-auth-library';
import {
  forgotPasswordSchema,
  googleAuthSchema,
  loginSchema,
  phoneEmailVerifySchema,
  registerSchema,
  resetPasswordSchema,
} from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { getEnv } from '../../config/env.js';
import { authenticate } from '../../middleware/auth.js';
import { sendBrevoEmail } from '../../services/brevo.js';
import { verifyPhoneEmailUrl } from '../../services/phoneEmail.js';

const REFRESH_COOKIE_NAME = 'refresh_token';

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function getDefaultStoreId() {
  const db = getDb();
  const [store] = await db.select().from(schema.stores).limit(1);
  if (!store) throw new Error('Store not initialized. Run db:seed first.');
  return store;
}

export async function authRoutes(app: FastifyInstance) {
  const env = getEnv();
  const googleClient = env.GOOGLE_CLIENT_ID ? new OAuth2Client(env.GOOGLE_CLIENT_ID) : null;

  async function issueSessionTokens(
    user: typeof schema.users.$inferSelect,
    userAgent?: string,
    ipAddress?: string
  ) {
    const db = getDb();
    const accessToken = app.jwt.sign(
      {
        sub: user.id,
        storeId: user.storeId,
        role: user.role,
        email: user.email,
      },
      { expiresIn: env.JWT_ACCESS_EXPIRES_IN }
    );

    const rawRefreshToken = crypto.randomBytes(48).toString('hex');
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 86400_000);

    await db.insert(schema.refreshTokens).values({
      userId: user.id,
      tokenHash: hashToken(rawRefreshToken),
      expiresAt,
      userAgent: userAgent?.slice(0, 300),
      ipAddress: ipAddress?.slice(0, 64),
    });

    return { accessToken, rawRefreshToken, expiresAt };
  }

  function getRefreshCookieOptions(expires?: Date) {
    const isProd = env.NODE_ENV === 'production';
    return {
      httpOnly: true,
      secure: isProd,
      sameSite: (isProd ? 'none' : 'lax') as 'none' | 'lax',
      path: '/api/v1/auth',
      ...(expires ? { expires } : {}),
    };
  }

  function sanitizeUser(user: typeof schema.users.$inferSelect) {
    return {
      id: user.id,
      storeId: user.storeId,
      name: user.name,
      email: user.email,
      phone: user.phone,
      phoneVerified: user.phoneVerified,
      avatarUrl: user.avatarUrl,
      role: user.role,
    };
  }

  app.post(
    '/register',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
    const body = registerSchema.parse(request.body);
    const db = getDb();
    const store = await getDefaultStoreId();

    const [existing] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.storeId, store.id), eq(schema.users.email, body.email)))
      .limit(1);

    if (existing) {
      return reply.status(409).send({ error: 'Email already registered' });
    }

    const passwordHash = await bcrypt.hash(body.password, 10);
    const [user] = await db
      .insert(schema.users)
      .values({
        storeId: store.id,
        name: body.name,
        email: body.email,
        phone: body.phone ?? null,
        passwordHash,
        role: 'customer',
      })
      .returning();

    const { accessToken, rawRefreshToken, expiresAt } = await issueSessionTokens(
      user,
      request.headers['user-agent'],
      request.ip
    );

    reply.setCookie(REFRESH_COOKIE_NAME, rawRefreshToken, getRefreshCookieOptions(expiresAt));

    void sendBrevoEmail({
      toEmail: user.email,
      toName: user.name,
      subject: `Welcome to ${store.name}!`,
      htmlContent: `<p>Hi ${user.name}, welcome to <strong>${store.name}</strong>. Your account is ready.</p>`,
    });

    return reply.status(201).send({ accessToken, user: sanitizeUser(user) });
  });

  app.post(
    '/login',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
    const body = loginSchema.parse(request.body);
    const db = getDb();
    const store = await getDefaultStoreId();

    const [user] = await db
      .select()
      .from(schema.users)
      .where(and(eq(schema.users.storeId, store.id), eq(schema.users.email, body.email)))
      .limit(1);

    if (!user || !user.passwordHash || !(await bcrypt.compare(body.password, user.passwordHash))) {
      return reply.status(401).send({ error: 'Invalid email or password' });
    }
    if (!user.isActive) {
      return reply.status(403).send({ error: 'Account is disabled' });
    }

    const { accessToken, rawRefreshToken, expiresAt } = await issueSessionTokens(
      user,
      request.headers['user-agent'],
      request.ip
    );

    reply.setCookie(REFRESH_COOKIE_NAME, rawRefreshToken, getRefreshCookieOptions(expiresAt));

    return { accessToken, user: sanitizeUser(user) };
  });

  app.post('/google', async (request, reply) => {
    if (!googleClient || !env.GOOGLE_CLIENT_ID) {
      return reply.status(501).send({ error: 'Google OAuth is not configured' });
    }
    const { idToken } = googleAuthSchema.parse(request.body);
    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload?.email) {
      return reply.status(400).send({ error: 'Invalid Google token payload' });
    }

    const db = getDb();
    const store = await getDefaultStoreId();
    const email = payload.email.toLowerCase();

    let [user] = await db
      .select()
      .from(schema.users)
      .where(and(eq(schema.users.storeId, store.id), eq(schema.users.email, email)))
      .limit(1);

    if (!user) {
      [user] = await db
        .insert(schema.users)
        .values({
          storeId: store.id,
          name: payload.name || email.split('@')[0],
          email,
          googleId: payload.sub,
          avatarUrl: payload.picture ?? null,
          role: 'customer',
        })
        .returning();
    } else if (!user.googleId) {
      [user] = await db
        .update(schema.users)
        .set({ googleId: payload.sub, avatarUrl: user.avatarUrl || payload.picture || null })
        .where(eq(schema.users.id, user.id))
        .returning();
    }

    if (!user.isActive) {
      return reply.status(403).send({ error: 'Account is disabled' });
    }

    const { accessToken, rawRefreshToken, expiresAt } = await issueSessionTokens(
      user,
      request.headers['user-agent'],
      request.ip
    );

    reply.setCookie(REFRESH_COOKIE_NAME, rawRefreshToken, getRefreshCookieOptions(expiresAt));

    return { accessToken, user: sanitizeUser(user) };
  });

  app.post(
    '/phone-email/verify',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
    const { userJsonUrl } = phoneEmailVerifySchema.parse(request.body);
    const verified = await verifyPhoneEmailUrl(userJsonUrl);
    const db = getDb();
    const store = await getDefaultStoreId();

    // If user is already logged in (optional Bearer token), just verify & attach phone
    try {
      await request.jwtVerify();
      if (request.user?.sub) {
        const [updated] = await db
          .update(schema.users)
          .set({ phone: verified.fullPhone, phoneVerified: true, updatedAt: new Date() })
          .where(eq(schema.users.id, request.user.sub))
          .returning();
        if (updated) {
          return { verified: true, phone: verified.fullPhone, user: sanitizeUser(updated) };
        }
      }
    } catch {
      // Proceed as phone login / registration
    }

    let [user] = await db
      .select()
      .from(schema.users)
      .where(and(eq(schema.users.storeId, store.id), eq(schema.users.phone, verified.fullPhone)))
      .limit(1);

    if (!user) {
      const placeholderEmail = `${verified.phoneNumber}@phone.local`;
      [user] = await db
        .insert(schema.users)
        .values({
          storeId: store.id,
          name: `Customer ${verified.phoneNumber.slice(-4)}`,
          email: placeholderEmail,
          phone: verified.fullPhone,
          phoneVerified: true,
          role: 'customer',
        })
        .returning();
    } else if (!user.phoneVerified) {
      [user] = await db
        .update(schema.users)
        .set({ phoneVerified: true, updatedAt: new Date() })
        .where(eq(schema.users.id, user.id))
        .returning();
    }

    const { accessToken, rawRefreshToken, expiresAt } = await issueSessionTokens(
      user,
      request.headers['user-agent'],
      request.ip
    );

    reply.setCookie(REFRESH_COOKIE_NAME, rawRefreshToken, getRefreshCookieOptions(expiresAt));

    return { verified: true, accessToken, user: sanitizeUser(user) };
  });

  app.post('/refresh', async (request, reply) => {
    const rawRefresh = request.cookies?.[REFRESH_COOKIE_NAME];
    if (!rawRefresh) {
      return reply.status(401).send({ error: 'Missing refresh token' });
    }

    const db = getDb();
    const tokenHash = hashToken(rawRefresh);
    const [existing] = await db
      .select()
      .from(schema.refreshTokens)
      .where(eq(schema.refreshTokens.tokenHash, tokenHash))
      .limit(1);

    if (!existing || existing.revokedAt || existing.expiresAt < new Date()) {
      // If token was already revoked, revoke all active tokens for user as reuse defense
      if (existing?.revokedAt) {
        await db
          .update(schema.refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(schema.refreshTokens.userId, existing.userId), isNull(schema.refreshTokens.revokedAt)));
      }
      reply.clearCookie(REFRESH_COOKIE_NAME, getRefreshCookieOptions());
      return reply.status(401).send({ error: 'Invalid or expired refresh token' });
    }

    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, existing.userId))
      .limit(1);

    if (!user || !user.isActive) {
      return reply.status(401).send({ error: 'Account inactive' });
    }

    await db
      .update(schema.refreshTokens)
      .set({ revokedAt: new Date() })
      .where(eq(schema.refreshTokens.id, existing.id));

    const { accessToken, rawRefreshToken, expiresAt } = await issueSessionTokens(
      user,
      request.headers['user-agent'],
      request.ip
    );

    reply.setCookie(REFRESH_COOKIE_NAME, rawRefreshToken, getRefreshCookieOptions(expiresAt));

    return { accessToken, user: sanitizeUser(user) };
  });

  app.post('/logout', async (request, reply) => {
    const rawRefresh = request.cookies?.[REFRESH_COOKIE_NAME];
    if (rawRefresh) {
      const db = getDb();
      await db
        .update(schema.refreshTokens)
        .set({ revokedAt: new Date() })
        .where(eq(schema.refreshTokens.tokenHash, hashToken(rawRefresh)));
    }
    reply.clearCookie(REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
    return { ok: true };
  });

  app.post(
    '/forgot-password',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
    const { email } = forgotPasswordSchema.parse(request.body);
    const db = getDb();
    const store = await getDefaultStoreId();

    const [user] = await db
      .select()
      .from(schema.users)
      .where(and(eq(schema.users.storeId, store.id), eq(schema.users.email, email)))
      .limit(1);

    if (user) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 30 * 60_000);
      await db
        .update(schema.users)
        .set({
          resetTokenHash: hashToken(rawToken),
          resetTokenExpiresAt: expiresAt,
        })
        .where(eq(schema.users.id, user.id));

      const resetUrl = `${env.CORS_ORIGIN}/reset-password?token=${rawToken}`;
      await sendBrevoEmail({
        toEmail: user.email,
        toName: user.name,
        subject: `${store.name} - Password Reset`,
        htmlContent: `<p>Hi ${user.name}, click <a href="${resetUrl}">here</a> to reset your password (valid for 30 minutes).</p>`,
      });
    }

    return { ok: true, message: 'If the email exists, a reset link has been sent.' };
  });

  app.post(
    '/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
    const { token, newPassword } = resetPasswordSchema.parse(request.body);
    const db = getDb();
    const tokenHash = hashToken(token);

    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.resetTokenHash, tokenHash))
      .limit(1);

    if (!user || !user.resetTokenExpiresAt || user.resetTokenExpiresAt < new Date()) {
      return reply.status(400).send({ error: 'Invalid or expired reset token' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await db
      .update(schema.users)
      .set({
        passwordHash,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.users.id, user.id));

    return { ok: true };
  });

  app.get('/me', { preHandler: [authenticate] }, async (request, reply) => {
    const db = getDb();
    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, request.user.sub))
      .limit(1);

    if (!user) return reply.status(404).send({ error: 'User not found' });
    return { user: sanitizeUser(user) };
  });
}
