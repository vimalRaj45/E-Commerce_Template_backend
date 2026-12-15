import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { razorpayVerifySchema } from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';
import {
  getRazorpayClient,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../../services/razorpay.js';
import { sendOrderStatusEmail } from '../../services/brevo.js';

export async function paymentsRoutes(app: FastifyInstance) {
  app.post(
    '/razorpay/create-order',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { orderId } = z.object({ orderId: z.string().uuid() }).parse(request.body);
      const db = getDb();

      const [order] = await db
        .select()
        .from(schema.orders)
        .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, request.user.sub)))
        .limit(1);

      if (!order) return reply.status(404).send({ error: 'Order not found' });
      if (order.paymentStatus === 'paid') {
        return reply.status(400).send({ error: 'Order is already paid' });
      }

      const rzp = getRazorpayClient();
      const amountPaise = Math.round(Number(order.total) * 100);
      const rzpOrder = await rzp.orders.create({
        amount: amountPaise,
        currency: 'INR',
        receipt: order.orderNumber,
      });

      await db
        .update(schema.orders)
        .set({ razorpayOrderId: rzpOrder.id, updatedAt: new Date() })
        .where(eq(schema.orders.id, order.id));

      await db.insert(schema.payments).values({
        orderId: order.id,
        provider: 'razorpay',
        providerOrderId: rzpOrder.id,
        amount: order.total,
        currency: 'INR',
        status: 'created',
      });

      return {
        razorpayOrderId: rzpOrder.id,
        amount: amountPaise,
        currency: 'INR',
      };
    }
  );

  app.post(
    '/razorpay/verify',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const body = razorpayVerifySchema.parse(request.body);
      const valid = verifyRazorpayPaymentSignature({
        razorpayOrderId: body.razorpayOrderId,
        razorpayPaymentId: body.razorpayPaymentId,
        razorpaySignature: body.razorpaySignature,
      });

      if (!valid) {
        return reply.status(400).send({ error: 'Invalid Razorpay payment signature' });
      }

      const db = getDb();
      const [order] = await db
        .update(schema.orders)
        .set({
          paymentStatus: 'paid',
          razorpayPaymentId: body.razorpayPaymentId,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.orders.id, body.orderId), eq(schema.orders.userId, request.user.sub)))
        .returning();

      if (!order) return reply.status(404).send({ error: 'Order not found' });

      await db
        .update(schema.payments)
        .set({
          providerPaymentId: body.razorpayPaymentId,
          providerSignature: body.razorpaySignature,
          status: 'captured',
        })
        .where(eq(schema.payments.providerOrderId, body.razorpayOrderId));

      const [user] = await db.select().from(schema.users).where(eq(schema.users.id, order.userId)).limit(1);
      const [store] = await db.select().from(schema.stores).limit(1);
      if (user && store) {
        void sendOrderStatusEmail({
          toEmail: user.email,
          toName: user.name,
          storeName: store.name,
          orderNumber: order.orderNumber,
          status: order.status,
          total: order.total,
          currencySymbol: store.currencySymbol,
        });
      }

      return { verified: true, order };
    }
  );

  // Admin & Staff: Full Payment Transactions & COD Management
  app.get(
    '/admin',
    { preHandler: [authenticate, requirePermissions('orders:read_all')] },
    async (request) => {
      const query = request.query as {
        provider?: string;
        status?: string;
        range?: string;
        search?: string;
      };
      const db = getDb();

      const conditions = [];
      if (query.provider && query.provider !== 'all') {
        conditions.push(eq(schema.orders.paymentMethod, query.provider as 'razorpay' | 'cod'));
      }
      if (query.status && query.status !== 'all') {
        conditions.push(
          eq(schema.orders.paymentStatus, query.status as 'pending' | 'paid' | 'failed' | 'refunded')
        );
      }
      if (query.range === 'today') {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        conditions.push(gte(schema.orders.createdAt, start));
      } else if (query.range === '7d') {
        conditions.push(gte(schema.orders.createdAt, new Date(Date.now() - 7 * 86400_000)));
      } else if (query.range === '30d') {
        conditions.push(gte(schema.orders.createdAt, new Date(Date.now() - 30 * 86400_000)));
      }

      const rows = await db
        .select({
          orderId: schema.orders.id,
          orderNumber: schema.orders.orderNumber,
          total: schema.orders.total,
          paymentMethod: schema.orders.paymentMethod,
          paymentStatus: schema.orders.paymentStatus,
          orderStatus: schema.orders.status,
          razorpayOrderId: schema.orders.razorpayOrderId,
          razorpayPaymentId: schema.orders.razorpayPaymentId,
          createdAt: schema.orders.createdAt,
          customerName: schema.users.name,
          customerEmail: schema.users.email,
          customerPhone: schema.users.phone,
        })
        .from(schema.orders)
        .leftJoin(schema.users, eq(schema.orders.userId, schema.users.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(schema.orders.createdAt))
        .limit(150);

      const term = query.search?.trim().toLowerCase() || '';
      const filtered = term
        ? rows.filter(
            (r) =>
              r.orderNumber.toLowerCase().includes(term) ||
              (r.razorpayPaymentId ?? '').toLowerCase().includes(term) ||
              (r.razorpayOrderId ?? '').toLowerCase().includes(term) ||
              (r.customerName ?? '').toLowerCase().includes(term) ||
              (r.customerEmail ?? '').toLowerCase().includes(term)
          )
        : rows;

      return { payments: filtered };
    }
  );

  // Admin & Staff: Mark COD order payment as collected/paid
  app.patch(
    '/admin/:orderId/mark-paid',
    { preHandler: [authenticate, requirePermissions('orders:update_status')] },
    async (request, reply) => {
      const { orderId } = request.params as { orderId: string };
      const db = getDb();
      const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
      if (!order) return reply.status(404).send({ error: 'Order not found' });

      const [updated] = await db
        .update(schema.orders)
        .set({ paymentStatus: 'paid', updatedAt: new Date() })
        .where(eq(schema.orders.id, orderId))
        .returning();

      await db.insert(schema.payments).values({
        orderId: order.id,
        provider: order.paymentMethod,
        providerOrderId: order.orderNumber,
        amount: order.total,
        currency: 'INR',
        status: 'captured',
      });

      return { order: updated };
    }
  );

  app.post(
    '/admin/:orderId/refund',
    { preHandler: [authenticate, requirePermissions('orders:refund')] },
    async (request, reply) => {
      const { orderId } = request.params as { orderId: string };
      const db = getDb();
      const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);

      if (!order) return reply.status(404).send({ error: 'Order not found' });
      if (!order.razorpayPaymentId || order.paymentStatus !== 'paid') {
        return reply.status(400).send({ error: 'Order is not eligible for Razorpay refund' });
      }

      const rzp = getRazorpayClient();
      const refund = await rzp.payments.refund(order.razorpayPaymentId, {
        amount: Math.round(Number(order.total) * 100),
      });

      const [updated] = await db
        .update(schema.orders)
        .set({ paymentStatus: 'refunded', status: 'cancelled', updatedAt: new Date() })
        .where(eq(schema.orders.id, order.id))
        .returning();

      return { refund, order: updated };
    }
  );

  app.post('/razorpay/webhook', async (request, reply) => {
    const signature = (request.headers['x-razorpay-signature'] as string) || '';
    const rawBody = JSON.stringify(request.body);
    if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
      return reply.status(400).send({ error: 'Invalid webhook signature' });
    }

    const event = request.body as {
      event?: string;
      payload?: { payment?: { entity?: { id?: string; order_id?: string } } };
    };
    const paymentEntity = event.payload?.payment?.entity;
    const db = getDb();

    if (event.event === 'payment.captured' && paymentEntity?.order_id) {
      await db
        .update(schema.orders)
        .set({
          paymentStatus: 'paid',
          razorpayPaymentId: paymentEntity.id ?? null,
          updatedAt: new Date(),
        })
        .where(eq(schema.orders.razorpayOrderId, paymentEntity.order_id));
    } else if (event.event === 'payment.failed' && paymentEntity?.order_id) {
      await db
        .update(schema.orders)
        .set({ paymentStatus: 'failed', updatedAt: new Date() })
        .where(eq(schema.orders.razorpayOrderId, paymentEntity.order_id));
    }

    return { received: true };
  });
}
