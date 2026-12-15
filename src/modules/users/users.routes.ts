import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { addressSchema, updateUserRoleSchema } from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';

export async function usersRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.patch('/profile', async (request, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        phone: z.string().trim().min(7).max(20).optional(),
      })
      .parse(request.body);
    const db = getDb();

    const [updated] = await db
      .update(schema.users)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.phone !== undefined ? { phone: body.phone, phoneVerified: false } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.users.id, request.user.sub))
      .returning();

    if (!updated) return reply.status(404).send({ error: 'User not found' });
    return {
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        phone: updated.phone,
        phoneVerified: updated.phoneVerified,
        role: updated.role,
      },
    };
  });

  // Saved Delivery Addresses
  app.get('/addresses', async (request) => {
    const db = getDb();
    const addresses = await db
      .select()
      .from(schema.addresses)
      .where(eq(schema.addresses.userId, request.user.sub))
      .orderBy(desc(schema.addresses.isDefault), desc(schema.addresses.createdAt));
    return { addresses };
  });

  app.post('/addresses', async (request, reply) => {
    const body = addressSchema.parse(request.body);
    const db = getDb();

    if (body.isDefault) {
      await db
        .update(schema.addresses)
        .set({ isDefault: false })
        .where(eq(schema.addresses.userId, request.user.sub));
    }

    const [address] = await db
      .insert(schema.addresses)
      .values({
        userId: request.user.sub,
        label: body.label,
        recipientName: body.recipientName,
        phone: body.phone,
        addressLine: body.addressLine,
        landmark: body.landmark ?? null,
        city: body.city,
        state: body.state,
        pincode: body.pincode,
        lat: body.lat ?? null,
        lng: body.lng ?? null,
        isDefault: body.isDefault ?? false,
      })
      .returning();

    return reply.status(201).send({ address });
  });

  app.delete('/addresses/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const db = getDb();
    await db
      .delete(schema.addresses)
      .where(and(eq(schema.addresses.id, id), eq(schema.addresses.userId, request.user.sub)));
    return reply.status(204).send();
  });

  // Admin: List users & manage roles
  app.get(
    '/admin',
    { preHandler: [requirePermissions('users:read_all')] },
    async () => {
      const db = getDb();
      const users = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          phone: schema.users.phone,
          phoneVerified: schema.users.phoneVerified,
          role: schema.users.role,
          isActive: schema.users.isActive,
          createdAt: schema.users.createdAt,
        })
        .from(schema.users)
        .orderBy(desc(schema.users.createdAt));
      return { users };
    }
  );

  app.patch(
    '/admin/:id/role',
    { preHandler: [requirePermissions('users:manage_roles')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = updateUserRoleSchema.parse(request.body);
      const db = getDb();

      const [updated] = await db
        .update(schema.users)
        .set({
          role: body.role,
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.users.id, id))
        .returning();

      if (!updated) return reply.status(404).send({ error: 'User not found' });

      await db.insert(schema.auditLogs).values({
        storeId: request.user.storeId,
        actorId: request.user.sub,
        action: 'USER_ROLE_UPDATED',
        entityType: 'user',
        entityId: id,
        metadataJson: { role: body.role, isActive: body.isActive },
      });

      return { user: { id: updated.id, role: updated.role, isActive: updated.isActive } };
    }
  );
}
