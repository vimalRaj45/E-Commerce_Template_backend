import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { couponInputSchema } from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';

export async function couponsRoutes(app: FastifyInstance) {
  app.post('/validate', async (request, reply) => {
    const body = z
      .object({ code: z.string().trim().toUpperCase(), subtotal: z.number().nonnegative() })
      .parse(request.body);
    const db = getDb();
    const [coupon] = await db
      .select()
      .from(schema.coupons)
      .where(and(eq(schema.coupons.code, body.code), eq(schema.coupons.isActive, true)))
      .limit(1);

    if (!coupon) return reply.status(404).send({ error: 'Invalid coupon code' });
    if (coupon.expiresAt && coupon.expiresAt < new Date()) {
      return reply.status(400).send({ error: 'Coupon has expired' });
    }
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      return reply.status(400).send({ error: 'Coupon usage limit reached' });
    }
    const minAmount = Number(coupon.minOrderAmount);
    if (body.subtotal < minAmount) {
      return reply.status(400).send({ error: `Minimum order of ${minAmount} required` });
    }

    const val = Number(coupon.discountValue);
    const discountAmount =
      coupon.discountType === 'percent'
        ? Math.min(body.subtotal, (body.subtotal * val) / 100)
        : Math.min(body.subtotal, val);

    return {
      valid: true,
      code: coupon.code,
      discountAmount: Number(discountAmount.toFixed(2)),
    };
  });

  app.get(
    '/admin',
    { preHandler: [authenticate, requirePermissions('coupons:write')] },
    async () => {
      const db = getDb();
      const coupons = await db.select().from(schema.coupons).orderBy(desc(schema.coupons.createdAt));
      return { coupons };
    }
  );

  app.post(
    '/admin',
    { preHandler: [authenticate, requirePermissions('coupons:write')] },
    async (request, reply) => {
      const body = couponInputSchema.parse(request.body);
      const db = getDb();
      const [coupon] = await db
        .insert(schema.coupons)
        .values({
          storeId: request.user.storeId,
          code: body.code,
          discountType: body.discountType,
          discountValue: String(body.discountValue),
          minOrderAmount: String(body.minOrderAmount),
          maxUses: body.maxUses ?? null,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
          isActive: body.isActive,
        })
        .returning();
      return reply.status(201).send({ coupon });
    }
  );

  app.delete(
    '/admin/:id',
    { preHandler: [authenticate, requirePermissions('coupons:write')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const db = getDb();
      await db.delete(schema.coupons).where(eq(schema.coupons.id, id));
      return reply.status(204).send();
    }
  );
}
