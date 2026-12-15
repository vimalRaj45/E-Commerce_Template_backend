import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, schema } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';

const updateStoreSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  tagline: z.string().max(240).optional(),
  currencySymbol: z.string().min(1).max(10).optional(),
  logoUrl: z.string().url().nullable().optional(),
  secondaryLogoUrl: z.string().url().nullable().optional(),
  themeJson: z.record(z.any()).optional(),
  contactJson: z.record(z.any()).optional(),
  legalJson: z.record(z.any()).optional(),
  faqsJson: z.array(z.object({ q: z.string(), a: z.string() })).optional(),
  homeContentJson: z.record(z.any()).optional(),
  announcementPopupJson: z.record(z.any()).optional(),
  featuresJson: z.record(z.boolean()).optional(),
  deliverySlotsJson: z.array(z.string()).optional(),
  storeLat: z.number().min(-90).max(90).nullable().optional(),
  storeLng: z.number().min(-180).max(180).nullable().optional(),
  freeDeliveryMinOrder: z.number().nonnegative().optional(),
  defaultDeliveryFee: z.number().nonnegative().optional(),
  taxRatePercent: z.number().min(0).max(100).optional(),
});

export async function storeRoutes(app: FastifyInstance) {
  app.get('/config', async (_request, reply) => {
    const db = getDb();
    const [store] = await db.select().from(schema.stores).limit(1);
    if (!store) return reply.status(404).send({ error: 'Store not configured' });

    return {
      store: {
        id: store.id,
        slug: store.slug,
        name: store.name,
        tagline: store.tagline,
        currencySymbol: store.currencySymbol,
        currencyCode: store.currencyCode,
        logoUrl: store.logoUrl,
        secondaryLogoUrl: store.secondaryLogoUrl,
        theme: store.themeJson,
        contact: store.contactJson,
        legal: store.legalJson,
        faqs: store.faqsJson,
        homeContent: store.homeContentJson,
        announcementPopup: store.announcementPopupJson,
        features: store.featuresJson,
        deliverySlots: store.deliverySlotsJson,
        freeDeliveryMinOrder: Number(store.freeDeliveryMinOrder),
        defaultDeliveryFee: Number(store.defaultDeliveryFee),
        taxRatePercent: Number(store.taxRatePercent),
      },
    };
  });

  app.patch(
    '/admin/config',
    { preHandler: [authenticate, requirePermissions('store:write')] },
    async (request, reply) => {
      const body = updateStoreSchema.parse(request.body);
      const db = getDb();
      const [store] = await db.select().from(schema.stores).limit(1);
      if (!store) return reply.status(404).send({ error: 'Store not found' });

      const [updated] = await db
        .update(schema.stores)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.tagline !== undefined ? { tagline: body.tagline } : {}),
          ...(body.currencySymbol !== undefined ? { currencySymbol: body.currencySymbol } : {}),
          ...(body.logoUrl !== undefined ? { logoUrl: body.logoUrl } : {}),
          ...(body.secondaryLogoUrl !== undefined ? { secondaryLogoUrl: body.secondaryLogoUrl } : {}),
          ...(body.themeJson !== undefined ? { themeJson: { ...store.themeJson, ...body.themeJson } } : {}),
          ...(body.contactJson !== undefined ? { contactJson: { ...store.contactJson, ...body.contactJson } } : {}),
          ...(body.legalJson !== undefined ? { legalJson: { ...store.legalJson, ...body.legalJson } } : {}),
          ...(body.faqsJson !== undefined ? { faqsJson: body.faqsJson } : {}),
          ...(body.homeContentJson !== undefined
            ? { homeContentJson: { ...store.homeContentJson, ...body.homeContentJson } }
            : {}),
          ...(body.announcementPopupJson !== undefined
            ? {
                announcementPopupJson: {
                  ...store.announcementPopupJson,
                  ...body.announcementPopupJson,
                },
              }
            : {}),
          ...(body.featuresJson !== undefined ? { featuresJson: { ...store.featuresJson, ...body.featuresJson } } : {}),
          ...(body.deliverySlotsJson !== undefined ? { deliverySlotsJson: body.deliverySlotsJson } : {}),
          ...(body.storeLat !== undefined ? { storeLat: body.storeLat } : {}),
          ...(body.storeLng !== undefined ? { storeLng: body.storeLng } : {}),
          ...(body.freeDeliveryMinOrder !== undefined
            ? { freeDeliveryMinOrder: String(body.freeDeliveryMinOrder) }
            : {}),
          ...(body.defaultDeliveryFee !== undefined
            ? { defaultDeliveryFee: String(body.defaultDeliveryFee) }
            : {}),
          ...(body.taxRatePercent !== undefined ? { taxRatePercent: String(body.taxRatePercent) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.stores.id, store.id))
        .returning();

      return { store: updated };
    }
  );
}
