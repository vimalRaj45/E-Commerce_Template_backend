import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { deliveryCheckSchema, pincodeInputSchema } from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isTamilNaduPincode(pincode: string): boolean {
  if (!/^6\d{5}$/.test(pincode)) return false;
  const num = Number(pincode);
  return num >= 600001 && num <= 643253;
}

function isWithinTamilNaduCoords(lat: number, lng: number): boolean {
  return lat >= 8.0 && lat <= 13.6 && lng >= 76.2 && lng <= 80.4;
}

export async function deliveryRoutes(app: FastifyInstance) {
  app.post('/check', async (request, reply) => {
    const body = deliveryCheckSchema.parse(request.body);
    const db = getDb();
    const [store] = await db.select().from(schema.stores).limit(1);
    if (!store) return reply.status(404).send({ error: 'Store not found' });

    if (body.pincode) {
      const [pin] = await db
        .select()
        .from(schema.serviceablePincodes)
        .where(
          and(
            eq(schema.serviceablePincodes.storeId, store.id),
            eq(schema.serviceablePincodes.pincode, body.pincode),
            eq(schema.serviceablePincodes.isActive, true)
          )
        )
        .limit(1);

      if (pin) {
        return {
          serviceable: true,
          pincode: pin.pincode,
          areaName: pin.areaName,
          deliveryFee: Number(pin.deliveryFee),
          freeDeliveryMinOrder: Number(store.freeDeliveryMinOrder),
          estimatedTime: pin.estimatedTime,
        };
      }

      // All-over Tamil Nadu delivery (600001 - 643253)
      if (isTamilNaduPincode(body.pincode)) {
        return {
          serviceable: true,
          pincode: body.pincode,
          areaName: 'Tamil Nadu',
          deliveryFee: Number(store.defaultDeliveryFee),
          freeDeliveryMinOrder: Number(store.freeDeliveryMinOrder),
          estimatedTime: '1-3 business days',
        };
      }

      return {
        serviceable: false,
        pincode: body.pincode,
        message: `Currently we deliver only across Tamil Nadu (pincodes 600001–643253).`,
      };
    }

    if (body.lat !== undefined && body.lng !== undefined) {
      const inTamilNadu = isWithinTamilNaduCoords(body.lat, body.lng);
      if (!inTamilNadu) {
        return {
          serviceable: false,
          message: 'Your GPS location appears to be outside Tamil Nadu.',
        };
      }

      if (store.storeLat !== null && store.storeLng !== null) {
        const distanceKm = haversineKm(store.storeLat, store.storeLng, body.lat, body.lng);
        const isLocalExpress = distanceKm <= 25;
        return {
          serviceable: true,
          areaName: isLocalExpress ? 'Local Express Zone' : 'Tamil Nadu',
          distanceKm: Number(distanceKm.toFixed(1)),
          deliveryFee: Number(store.defaultDeliveryFee),
          freeDeliveryMinOrder: Number(store.freeDeliveryMinOrder),
          estimatedTime: isLocalExpress ? '30-45 mins' : '1-3 business days',
          message: isLocalExpress
            ? `Express delivery available (${distanceKm.toFixed(1)} km away)`
            : 'Delivering across Tamil Nadu (1-3 business days)',
        };
      }

      return {
        serviceable: true,
        areaName: 'Tamil Nadu',
        deliveryFee: Number(store.defaultDeliveryFee),
        freeDeliveryMinOrder: Number(store.freeDeliveryMinOrder),
        estimatedTime: '1-3 business days',
      };
    }

    return reply.status(400).send({ error: 'Provide either pincode or lat/lng coordinates' });
  });

  app.get(
    '/admin/pincodes',
    { preHandler: [authenticate, requirePermissions('pincodes:write')] },
    async () => {
      const db = getDb();
      const pincodes = await db
        .select()
        .from(schema.serviceablePincodes)
        .orderBy(asc(schema.serviceablePincodes.pincode));
      return {
        pincodes: pincodes.map((p) => ({ ...p, deliveryFee: Number(p.deliveryFee) })),
      };
    }
  );

  app.post(
    '/admin/pincodes',
    { preHandler: [authenticate, requirePermissions('pincodes:write')] },
    async (request, reply) => {
      const body = pincodeInputSchema.parse(request.body);
      const db = getDb();
      const [pincode] = await db
        .insert(schema.serviceablePincodes)
        .values({
          storeId: request.user.storeId,
          pincode: body.pincode,
          areaName: body.areaName,
          deliveryFee: String(body.deliveryFee),
          estimatedTime: body.estimatedTime,
          isActive: body.isActive,
        })
        .returning();
      return reply.status(201).send({ pincode });
    }
  );

  app.delete(
    '/admin/pincodes/:id',
    { preHandler: [authenticate, requirePermissions('pincodes:write')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const db = getDb();
      await db.delete(schema.serviceablePincodes).where(eq(schema.serviceablePincodes.id, id));
      return reply.status(204).send();
    }
  );
}
