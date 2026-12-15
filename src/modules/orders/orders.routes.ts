import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { createOrderSchema, updateOrderStatusSchema } from '../../shared/index.js';
import { getDb, schema, type AddressSnapshot } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';
import { sendOrderStatusEmail } from '../../services/brevo.js';
import { generateInvoicePdfBuffer, type InvoiceAddressSnapshot } from '../../services/invoicePdf.js';
import { getRazorpayClient } from '../../services/razorpay.js';

export async function ordersRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  // Place Order (idempotent + server-side price/tax/coupon/delivery calculation)
  app.post('/', async (request, reply) => {
    const body = createOrderSchema.parse(request.body);
    const db = getDb();

    // Idempotency check
    const [existingOrder] = await db
      .select()
      .from(schema.orders)
      .where(
        and(
          eq(schema.orders.userId, request.user.sub),
          eq(schema.orders.idempotencyKey, body.idempotencyKey)
        )
      )
      .limit(1);

    if (existingOrder) {
      return { order: existingOrder, deduplicated: true };
    }

    const [store] = await db.select().from(schema.stores).limit(1);
    if (!store) return reply.status(404).send({ error: 'Store not found' });

    const cartRows = await db
      .select({
        cartId: schema.cartItems.id,
        quantity: schema.cartItems.quantity,
        productId: schema.products.id,
        productName: schema.products.name,
        productPrice: schema.products.sellingPrice,
        productStock: schema.products.stock,
        variantId: schema.productVariants.id,
        variantLabel: schema.productVariants.label,
        variantPrice: schema.productVariants.sellingPrice,
        variantStock: schema.productVariants.stock,
      })
      .from(schema.cartItems)
      .innerJoin(schema.products, eq(schema.cartItems.productId, schema.products.id))
      .leftJoin(schema.productVariants, eq(schema.cartItems.variantId, schema.productVariants.id))
      .where(eq(schema.cartItems.userId, request.user.sub));

    if (cartRows.length === 0) {
      return reply.status(400).send({ error: 'Your cart is empty' });
    }

    // Resolve Delivery Address
    let addressSnapshot: AddressSnapshot | null = null;
    let deliveryLat: number | null = null;
    let deliveryLng: number | null = null;
    let pincode: string | null = null;

    if (body.fulfillmentType === 'delivery') {
      if (body.addressId) {
        const [addr] = await db
          .select()
          .from(schema.addresses)
          .where(and(eq(schema.addresses.id, body.addressId), eq(schema.addresses.userId, request.user.sub)))
          .limit(1);
        if (!addr) return reply.status(404).send({ error: 'Selected address not found' });
        addressSnapshot = {
          label: addr.label,
          recipientName: addr.recipientName,
          phone: addr.phone,
          addressLine: addr.addressLine,
          landmark: addr.landmark ?? undefined,
          city: addr.city,
          state: addr.state,
          pincode: addr.pincode,
        };
        deliveryLat = addr.lat;
        deliveryLng = addr.lng;
        pincode = addr.pincode;
      } else if (body.address) {
        addressSnapshot = {
          label: body.address.label,
          recipientName: body.address.recipientName,
          phone: body.address.phone,
          addressLine: body.address.addressLine,
          landmark: body.address.landmark,
          city: body.address.city,
          state: body.address.state,
          pincode: body.address.pincode,
        };
        deliveryLat = body.address.lat ?? null;
        deliveryLng = body.address.lng ?? null;
        pincode = body.address.pincode;
      } else {
        return reply.status(400).send({ error: 'Delivery address is required' });
      }
    }

    // Validate stock & calculate subtotal
    let subtotal = 0;
    for (const row of cartRows) {
      const available = row.variantId ? (row.variantStock ?? 0) : row.productStock;
      if (available < row.quantity) {
        return reply.status(409).send({
          error: `Insufficient stock for ${row.productName}${row.variantLabel ? ` (${row.variantLabel})` : ''}`,
        });
      }
      const unitPrice = Number(row.variantPrice ?? row.productPrice);
      subtotal += unitPrice * row.quantity;
    }

    // Coupon discount
    let discount = 0;
    let appliedCoupon: string | null = null;
    if (body.couponCode) {
      const [coupon] = await db
        .select()
        .from(schema.coupons)
        .where(
          and(
            eq(schema.coupons.storeId, store.id),
            eq(schema.coupons.code, body.couponCode.toUpperCase()),
            eq(schema.coupons.isActive, true)
          )
        )
        .limit(1);

      if (
        coupon &&
        (!coupon.expiresAt || coupon.expiresAt >= new Date()) &&
        (coupon.maxUses === null || coupon.usedCount < coupon.maxUses) &&
        subtotal >= Number(coupon.minOrderAmount)
      ) {
        const val = Number(coupon.discountValue);
        discount =
          coupon.discountType === 'percent' ? Math.min(subtotal, (subtotal * val) / 100) : Math.min(subtotal, val);
        appliedCoupon = coupon.code;
        await db
          .update(schema.coupons)
          .set({ usedCount: sql`${schema.coupons.usedCount} + 1` })
          .where(eq(schema.coupons.id, coupon.id));
      }
    }

    // Delivery Fee
    let deliveryFee = 0;
    if (body.fulfillmentType === 'delivery') {
      deliveryFee = Number(store.defaultDeliveryFee);
      if (pincode) {
        const [pinRow] = await db
          .select()
          .from(schema.serviceablePincodes)
          .where(
            and(
              eq(schema.serviceablePincodes.storeId, store.id),
              eq(schema.serviceablePincodes.pincode, pincode),
              eq(schema.serviceablePincodes.isActive, true)
            )
          )
          .limit(1);
        if (pinRow) deliveryFee = Number(pinRow.deliveryFee);
      }
      if (subtotal - discount >= Number(store.freeDeliveryMinOrder)) {
        deliveryFee = 0;
      }
    }

    const taxableAmount = Math.max(0, subtotal - discount);
    const taxAmount = Number(((taxableAmount * Number(store.taxRatePercent)) / 100).toFixed(2));
    const total = Number((taxableAmount + taxAmount + deliveryFee).toFixed(2));
    const orderNumber = `ORD-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

    const [order] = await db
      .insert(schema.orders)
      .values({
        storeId: store.id,
        orderNumber,
        userId: request.user.sub,
        fulfillmentType: body.fulfillmentType,
        addressSnapshotJson: addressSnapshot,
        pincode,
        deliveryLat,
        deliveryLng,
        deliverySlot: body.deliverySlot ?? null,
        couponCode: appliedCoupon,
        subtotal: subtotal.toFixed(2),
        discount: discount.toFixed(2),
        taxAmount: taxAmount.toFixed(2),
        deliveryFee: deliveryFee.toFixed(2),
        total: total.toFixed(2),
        status: 'processing',
        paymentMethod: body.paymentMethod,
        paymentStatus: 'pending',
        idempotencyKey: body.idempotencyKey,
      })
      .returning();

    for (const row of cartRows) {
      const unitPrice = Number(row.variantPrice ?? row.productPrice);
      await db.insert(schema.orderItems).values({
        orderId: order.id,
        productId: row.productId,
        variantId: row.variantId,
        productNameSnapshot: row.productName,
        variantLabelSnapshot: row.variantLabel,
        unitPrice: unitPrice.toFixed(2),
        quantity: row.quantity,
        lineTotal: (unitPrice * row.quantity).toFixed(2),
      });

      if (row.variantId) {
        await db
          .update(schema.productVariants)
          .set({ stock: sql`${schema.productVariants.stock} - ${row.quantity}` })
          .where(eq(schema.productVariants.id, row.variantId));
      } else {
        await db
          .update(schema.products)
          .set({
            stock: sql`${schema.products.stock} - ${row.quantity}`,
            todaySoldStock: sql`${schema.products.todaySoldStock} + ${row.quantity}`,
          })
          .where(eq(schema.products.id, row.productId));
      }
    }

    await db.delete(schema.cartItems).where(eq(schema.cartItems.userId, request.user.sub));

    if (body.paymentMethod === 'cod') {
      const [user] = await db.select().from(schema.users).where(eq(schema.users.id, request.user.sub)).limit(1);
      if (user) {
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
    }

    return reply.status(201).send({ order });
  });

  // Customer Orders
  app.get('/mine', async (request) => {
    const query = request.query as { status?: string; limit?: string; offset?: string };
    const db = getDb();
    const limit = Math.min(Number(query.limit) || 20, 50);
    const offset = Math.max(Number(query.offset) || 0, 0);

    const conditions = [eq(schema.orders.userId, request.user.sub)];
    if (query.status && query.status !== 'all' && query.status !== 'recent') {
      conditions.push(eq(schema.orders.status, query.status as typeof schema.orders.$inferSelect.status));
    }

    const orderList = await db
      .select()
      .from(schema.orders)
      .where(and(...conditions))
      .orderBy(desc(schema.orders.createdAt))
      .limit(limit)
      .offset(offset);

    const enriched = await Promise.all(
      orderList.map(async (o) => {
        const items = await db
          .select()
          .from(schema.orderItems)
          .where(eq(schema.orderItems.orderId, o.id));
        return { ...o, items };
      })
    );

    return { orders: enriched };
  });

  // Customer Cancel Order (with stock restore + Razorpay refund if paid)
  app.post('/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    const db = getDb();

    const [order] = await db
      .select()
      .from(schema.orders)
      .where(and(eq(schema.orders.id, id), eq(schema.orders.userId, request.user.sub)))
      .limit(1);

    if (!order) return reply.status(404).send({ error: 'Order not found' });
    if (order.status !== 'processing' && order.status !== 'packed') {
      return reply.status(400).send({ error: 'Order can no longer be cancelled' });
    }

    const items = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, order.id));
    for (const item of items) {
      if (item.variantId) {
        await db
          .update(schema.productVariants)
          .set({ stock: sql`${schema.productVariants.stock} + ${item.quantity}` })
          .where(eq(schema.productVariants.id, item.variantId));
      } else if (item.productId) {
        await db
          .update(schema.products)
          .set({ stock: sql`${schema.products.stock} + ${item.quantity}` })
          .where(eq(schema.products.id, item.productId));
      }
    }

    let nextPaymentStatus = order.paymentStatus;
    if (order.paymentMethod === 'razorpay' && order.paymentStatus === 'paid' && order.razorpayPaymentId) {
      try {
        const rzp = getRazorpayClient();
        await rzp.payments.refund(order.razorpayPaymentId, {
          amount: Math.round(Number(order.total) * 100),
        });
        nextPaymentStatus = 'refunded';
      } catch (err) {
        console.error('[Razorpay] Refund failed:', err);
      }
    }

    const [updated] = await db
      .update(schema.orders)
      .set({ status: 'cancelled', paymentStatus: nextPaymentStatus, updatedAt: new Date() })
      .where(eq(schema.orders.id, order.id))
      .returning();

    return { order: updated };
  });

  // Admin & Staff: All Orders with Full Customer, Location, Items & Filters
  app.get(
    '/admin',
    { preHandler: [requirePermissions('orders:read_all')] },
    async (request) => {
      const query = request.query as {
        status?: string;
        search?: string;
        range?: string;
        limit?: string;
        offset?: string;
      };
      const db = getDb();
      const limit = Math.min(Number(query.limit) || 50, 150);
      const offset = Math.max(Number(query.offset) || 0, 0);

      const conditions = [];
      if (query.status && query.status !== 'all') {
        conditions.push(eq(schema.orders.status, query.status as typeof schema.orders.$inferSelect.status));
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
          order: schema.orders,
          customerName: schema.users.name,
          customerEmail: schema.users.email,
          customerPhone: schema.users.phone,
          customerPhoneVerified: schema.users.phoneVerified,
        })
        .from(schema.orders)
        .leftJoin(schema.users, eq(schema.orders.userId, schema.users.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(schema.orders.createdAt))
        .limit(limit)
        .offset(offset);

      const searchTerm = query.search?.trim().toLowerCase() || '';
      const filtered = searchTerm
        ? rows.filter((r) => {
            const addr = r.order.addressSnapshotJson;
            return (
              r.order.orderNumber.toLowerCase().includes(searchTerm) ||
              (r.customerName ?? '').toLowerCase().includes(searchTerm) ||
              (r.customerEmail ?? '').toLowerCase().includes(searchTerm) ||
              (r.customerPhone ?? '').toLowerCase().includes(searchTerm) ||
              (r.order.pincode ?? '').toLowerCase().includes(searchTerm) ||
              (addr?.city ?? '').toLowerCase().includes(searchTerm)
            );
          })
        : rows;

      const enriched = await Promise.all(
        filtered.map(async (r) => {
          const items = await db
            .select()
            .from(schema.orderItems)
            .where(eq(schema.orderItems.orderId, r.order.id));
          return {
            ...r.order,
            customer: {
              name: r.customerName ?? 'Guest',
              email: r.customerEmail ?? '',
              phone: r.customerPhone ?? '',
              phoneVerified: r.customerPhoneVerified ?? false,
            },
            items,
          };
        })
      );

      return { orders: enriched };
    }
  );

  // Admin & Staff: Export Filtered Orders & Customer Report CSV
  app.get(
    '/admin/export/csv',
    { preHandler: [requirePermissions('orders:read_all')] },
    async (request, reply) => {
      const query = request.query as { status?: string; search?: string; range?: string };
      const db = getDb();

      const conditions = [];
      if (query.status && query.status !== 'all') {
        conditions.push(eq(schema.orders.status, query.status as typeof schema.orders.$inferSelect.status));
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

      const rawRows = await db
        .select({
          order: schema.orders,
          customerName: schema.users.name,
          customerEmail: schema.users.email,
          customerPhone: schema.users.phone,
        })
        .from(schema.orders)
        .leftJoin(schema.users, eq(schema.orders.userId, schema.users.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(schema.orders.createdAt));

      const searchTerm = query.search?.trim().toLowerCase() || '';
      const rows = searchTerm
        ? rawRows.filter((r) => {
            const addr = r.order.addressSnapshotJson;
            return (
              r.order.orderNumber.toLowerCase().includes(searchTerm) ||
              (r.customerName ?? '').toLowerCase().includes(searchTerm) ||
              (r.customerEmail ?? '').toLowerCase().includes(searchTerm) ||
              (r.customerPhone ?? '').toLowerCase().includes(searchTerm) ||
              (r.order.pincode ?? '').toLowerCase().includes(searchTerm) ||
              (addr?.city ?? '').toLowerCase().includes(searchTerm)
            );
          })
        : rawRows;

      const header = [
        'OrderNumber',
        'Date',
        'CustomerName',
        'CustomerEmail',
        'CustomerPhone',
        'Fulfillment',
        'Address',
        'City',
        'Pincode',
        'Subtotal',
        'Discount',
        'Tax',
        'DeliveryFee',
        'Total',
        'PaymentMethod',
        'PaymentStatus',
        'OrderStatus',
        'DeliveryPartner',
      ].join(',');

      const lines = rows.map((r) => {
        const o = r.order;
        const addr = o.addressSnapshotJson;
        return [
          JSON.stringify(o.orderNumber),
          JSON.stringify(new Date(o.createdAt).toISOString()),
          JSON.stringify(r.customerName ?? ''),
          JSON.stringify(r.customerEmail ?? ''),
          JSON.stringify(r.customerPhone ?? addr?.phone ?? ''),
          JSON.stringify(o.fulfillmentType),
          JSON.stringify(addr?.addressLine ?? ''),
          JSON.stringify(addr?.city ?? ''),
          JSON.stringify(o.pincode ?? addr?.pincode ?? ''),
          o.subtotal,
          o.discount,
          o.taxAmount,
          o.deliveryFee,
          o.total,
          JSON.stringify(o.paymentMethod),
          JSON.stringify(o.paymentStatus),
          JSON.stringify(o.status),
          JSON.stringify(o.deliveryPartnerName ?? ''),
        ].join(',');
      });

      const csv = [header, ...lines].join('\n');
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="orders-report.csv"');
      return reply.send(csv);
    }
  );

  // Admin & Staff: Update Order Status & Dispatch Details
  app.patch(
    '/admin/:id/status',
    { preHandler: [requirePermissions('orders:update_status')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = updateOrderStatusSchema.parse(request.body);
      const db = getDb();

      const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
      if (!order) return reply.status(404).send({ error: 'Order not found' });

      const [updated] = await db
        .update(schema.orders)
        .set({
          status: body.status,
          ...(body.deliveryPartnerName !== undefined
            ? { deliveryPartnerName: body.deliveryPartnerName }
            : {}),
          ...(body.deliveryPartnerPhone !== undefined
            ? { deliveryPartnerPhone: body.deliveryPartnerPhone }
            : {}),
          ...(body.trackingNote !== undefined ? { trackingNote: body.trackingNote } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.orders.id, id))
        .returning();

      const [customer] = await db.select().from(schema.users).where(eq(schema.users.id, order.userId)).limit(1);
      const [store] = await db.select().from(schema.stores).limit(1);
      if (customer && store) {
        let pdfAttachment: { name: string; content: string } | undefined;
        if (updated.status === 'delivered') {
          try {
            const rows = await db
              .select({
                productNameSnapshot: schema.orderItems.productNameSnapshot,
                variantLabelSnapshot: schema.orderItems.variantLabelSnapshot,
                unitPrice: schema.orderItems.unitPrice,
                quantity: schema.orderItems.quantity,
                lineTotal: schema.orderItems.lineTotal,
                imagesJson: schema.products.imagesJson,
              })
              .from(schema.orderItems)
              .leftJoin(schema.products, eq(schema.orderItems.productId, schema.products.id))
              .where(eq(schema.orderItems.orderId, updated.id));

            const pdfBuffer = await generateInvoicePdfBuffer(
              {
                orderNumber: updated.orderNumber,
                createdAt: updated.createdAt,
                status: updated.status,
                fulfillmentType: updated.fulfillmentType,
                paymentMethod: updated.paymentMethod,
                paymentStatus: updated.paymentStatus,
                subtotal: updated.subtotal,
                discount: updated.discount,
                deliveryFee: updated.deliveryFee,
                taxAmount: updated.taxAmount,
                total: updated.total,
                addressSnapshotJson: updated.addressSnapshotJson as InvoiceAddressSnapshot | null,
                customerName: customer.name,
                customerEmail: customer.email,
                customerPhone: customer.phone,
                items: rows.map((r) => ({
                  productNameSnapshot: r.productNameSnapshot,
                  variantLabelSnapshot: r.variantLabelSnapshot,
                  unitPrice: r.unitPrice,
                  quantity: r.quantity,
                  lineTotal: r.lineTotal,
                  imageUrl: r.imagesJson?.[0] ?? null,
                })),
              },
              {
                name: store.name,
                tagline: store.tagline,
                logoUrl: store.logoUrl,
                supportPhone: store.contactJson?.phone ?? null,
                supportEmail: store.contactJson?.email ?? null,
                currencySymbol: store.currencySymbol,
                primaryColor: store.themeJson?.primaryColor ?? null,
              }
            );
            pdfAttachment = {
              name: `Invoice-${updated.orderNumber}.pdf`,
              content: pdfBuffer.toString('base64'),
            };
          } catch (pdfErr) {
            console.error('[InvoicePDF] Generation failed:', pdfErr);
          }
        }

        void sendOrderStatusEmail({
          toEmail: customer.email,
          toName: customer.name,
          storeName: store.name,
          orderNumber: updated.orderNumber,
          status: updated.status,
          total: updated.total,
          currencySymbol: store.currencySymbol,
          trackingNote: updated.trackingNote,
          pdfAttachment,
        });
      }

      await db.insert(schema.auditLogs).values({
        storeId: request.user.storeId,
        actorId: request.user.sub,
        action: 'ORDER_STATUS_UPDATED',
        entityType: 'order',
        entityId: id,
        metadataJson: { status: body.status },
      });

      return { order: updated };
    }
  );

  // Customer / Staff / Admin: Download PDF Invoice
  app.get(
    '/:id/invoice.pdf',
    { preHandler: [requirePermissions('orders:read_own')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const db = getDb();

      const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
      if (!order) return reply.status(404).send({ error: 'Order not found' });

      const isPrivileged = request.user.role === 'admin' || request.user.role === 'staff';
      if (!isPrivileged && order.userId !== request.user.sub) {
        return reply.status(403).send({ error: 'Forbidden' });
      }

      const [customer] = await db.select().from(schema.users).where(eq(schema.users.id, order.userId)).limit(1);
      const [store] = await db.select().from(schema.stores).limit(1);
      if (!customer || !store) return reply.status(404).send({ error: 'Order metadata missing' });

      const rows = await db
        .select({
          productNameSnapshot: schema.orderItems.productNameSnapshot,
          variantLabelSnapshot: schema.orderItems.variantLabelSnapshot,
          unitPrice: schema.orderItems.unitPrice,
          quantity: schema.orderItems.quantity,
          lineTotal: schema.orderItems.lineTotal,
          imagesJson: schema.products.imagesJson,
        })
        .from(schema.orderItems)
        .leftJoin(schema.products, eq(schema.orderItems.productId, schema.products.id))
        .where(eq(schema.orderItems.orderId, order.id));

      const pdfBuffer = await generateInvoicePdfBuffer(
        {
          orderNumber: order.orderNumber,
          createdAt: order.createdAt,
          status: order.status,
          fulfillmentType: order.fulfillmentType,
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          subtotal: order.subtotal,
          discount: order.discount,
          deliveryFee: order.deliveryFee,
          taxAmount: order.taxAmount,
          total: order.total,
          addressSnapshotJson: order.addressSnapshotJson as InvoiceAddressSnapshot | null,
          customerName: customer.name,
          customerEmail: customer.email,
          customerPhone: customer.phone,
          items: rows.map((r) => ({
            productNameSnapshot: r.productNameSnapshot,
            variantLabelSnapshot: r.variantLabelSnapshot,
            unitPrice: r.unitPrice,
            quantity: r.quantity,
            lineTotal: r.lineTotal,
            imageUrl: r.imagesJson?.[0] ?? null,
          })),
        },
        {
          name: store.name,
          tagline: store.tagline,
          logoUrl: store.logoUrl,
          supportPhone: store.contactJson?.phone ?? null,
          supportEmail: store.contactJson?.email ?? null,
          currencySymbol: store.currencySymbol,
          primaryColor: store.themeJson?.primaryColor ?? null,
        }
      );

      reply.header('Content-Type', 'application/pdf');
      reply.header('Content-Disposition', `attachment; filename="Invoice-${order.orderNumber}.pdf"`);
      return reply.send(pdfBuffer);
    }
  );

  // Admin Analytics KPIs
  app.get(
    '/admin/analytics',
    { preHandler: [requirePermissions('orders:read_all')] },
    async () => {
      const db = getDb();
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);

      const allOrders = await db.select().from(schema.orders);
      const todayOrders = await db
        .select()
        .from(schema.orders)
        .where(gte(schema.orders.createdAt, todayStart));
      const lowStockProducts = await db
        .select()
        .from(schema.products)
        .where(lte(schema.products.stock, 10));

      const totalRevenue = allOrders
        .filter((o) => o.status !== 'cancelled')
        .reduce((acc, o) => acc + Number(o.total), 0);

      const pendingCount = allOrders.filter(
        (o) => o.status === 'processing' || o.status === 'packed' || o.status === 'out_for_delivery'
      ).length;

      return {
        totalRevenue: Number(totalRevenue.toFixed(2)),
        totalOrders: allOrders.length,
        todayOrdersCount: todayOrders.length,
        pendingOrdersCount: pendingCount,
        lowStockCount: lowStockProducts.length,
      };
    }
  );
}
