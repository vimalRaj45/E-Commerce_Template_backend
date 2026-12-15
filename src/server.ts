import Fastify from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { getEnv } from './config/env.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { storeRoutes } from './modules/store/store.routes.js';
import { catalogRoutes } from './modules/catalog/catalog.routes.js';
import { deliveryRoutes } from './modules/delivery/delivery.routes.js';
import { couponsRoutes } from './modules/coupons/coupons.routes.js';
import { uploadsRoutes } from './modules/uploads/uploads.routes.js';
import { cartRoutes } from './modules/cart/cart.routes.js';
import { usersRoutes } from './modules/users/users.routes.js';
import { ordersRoutes } from './modules/orders/orders.routes.js';
import { paymentsRoutes } from './modules/payments/payments.routes.js';
import { aiRoutes } from './modules/ai/ai.routes.js';

export async function buildApp() {
  const env = getEnv();
  const app = Fastify({ logger: env.NODE_ENV !== 'test', trustProxy: true });

  // Security headers on all API responses
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('X-XSS-Protection', '0');
    reply.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(self)');
    return payload;
  });

  await app.register(cors, {
    origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
    credentials: true,
  });

  await app.register(cookie);

  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
  });

  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: 'Validation error',
        details: err.flatten().fieldErrors,
      });
    }
    const statusCode = (err as { statusCode?: number }).statusCode ?? 500;
    if (statusCode >= 500) {
      app.log.error(err);
    }
    return reply.status(statusCode).send({
      error: (err as Error).message || 'Internal server error',
    });
  });

  app.get('/health', async () => ({ ok: true, timestamp: new Date().toISOString() }));

  await app.register(authRoutes, { prefix: '/api/v1/auth' });
  await app.register(storeRoutes, { prefix: '/api/v1/store' });
  await app.register(catalogRoutes, { prefix: '/api/v1' });
  await app.register(deliveryRoutes, { prefix: '/api/v1/delivery' });
  await app.register(couponsRoutes, { prefix: '/api/v1/coupons' });
  await app.register(uploadsRoutes, { prefix: '/api/v1/uploads' });
  await app.register(cartRoutes, { prefix: '/api/v1/cart' });
  await app.register(usersRoutes, { prefix: '/api/v1/users' });
  await app.register(ordersRoutes, { prefix: '/api/v1/orders' });
  await app.register(paymentsRoutes, { prefix: '/api/v1/payments' });
  await app.register(aiRoutes, { prefix: '/api/v1/ai' });

  return app;
}

if (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) {
  const env = getEnv();
  const app = await buildApp();
  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    console.log(`Fastify API listening on http://${env.HOST}:${env.PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}
