import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { cartItemInputSchema } from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { authenticate } from '../../middleware/auth.js';

export async function cartRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/', async (request) => {
    const db = getDb();
    const rows = await db
      .select({
        id: schema.cartItems.id,
        quantity: schema.cartItems.quantity,
        productId: schema.products.id,
        productName: schema.products.name,
        productSlug: schema.products.slug,
        productPrice: schema.products.sellingPrice,
        productMrp: schema.products.mrpPrice,
        productStock: schema.products.stock,
        images: schema.products.imagesJson,
        variantId: schema.productVariants.id,
        variantLabel: schema.productVariants.label,
        variantPrice: schema.productVariants.sellingPrice,
        variantMrp: schema.productVariants.mrpPrice,
        variantStock: schema.productVariants.stock,
      })
      .from(schema.cartItems)
      .innerJoin(schema.products, eq(schema.cartItems.productId, schema.products.id))
      .leftJoin(schema.productVariants, eq(schema.cartItems.variantId, schema.productVariants.id))
      .where(eq(schema.cartItems.userId, request.user.sub));

    return {
      items: rows.map((r) => ({
        id: r.id,
        productId: r.productId,
        variantId: r.variantId,
        name: r.productName,
        slug: r.productSlug,
        variantLabel: r.variantLabel,
        price: Number(r.variantPrice ?? r.productPrice),
        mrpPrice: Number(r.variantMrp ?? r.productMrp),
        stock: r.variantStock ?? r.productStock,
        image: r.images?.[0] ?? null,
        quantity: r.quantity,
      })),
    };
  });

  app.post('/items', async (request, reply) => {
    const body = cartItemInputSchema.parse(request.body);
    const db = getDb();

    const variantCond = body.variantId
      ? eq(schema.cartItems.variantId, body.variantId)
      : isNull(schema.cartItems.variantId);

    const [existing] = await db
      .select()
      .from(schema.cartItems)
      .where(
        and(
          eq(schema.cartItems.userId, request.user.sub),
          eq(schema.cartItems.productId, body.productId),
          variantCond
        )
      )
      .limit(1);

    if (existing) {
      const [updated] = await db
        .update(schema.cartItems)
        .set({ quantity: body.quantity, updatedAt: new Date() })
        .where(eq(schema.cartItems.id, existing.id))
        .returning();
      return { item: updated };
    }

    const [created] = await db
      .insert(schema.cartItems)
      .values({
        userId: request.user.sub,
        productId: body.productId,
        variantId: body.variantId ?? null,
        quantity: body.quantity,
      })
      .returning();

    return reply.status(201).send({ item: created });
  });

  app.delete('/items/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const db = getDb();
    await db
      .delete(schema.cartItems)
      .where(and(eq(schema.cartItems.id, id), eq(schema.cartItems.userId, request.user.sub)));
    return reply.status(204).send();
  });

  app.delete('/', async (request, reply) => {
    const db = getDb();
    await db.delete(schema.cartItems).where(eq(schema.cartItems.userId, request.user.sub));
    return reply.status(204).send();
  });

  // Favorites
  app.get('/favorites', async (request) => {
    const db = getDb();
    const favs = await db
      .select({
        productId: schema.products.id,
        name: schema.products.name,
        slug: schema.products.slug,
        sellingPrice: schema.products.sellingPrice,
        mrpPrice: schema.products.mrpPrice,
        images: schema.products.imagesJson,
        stock: schema.products.stock,
      })
      .from(schema.favorites)
      .innerJoin(schema.products, eq(schema.favorites.productId, schema.products.id))
      .where(eq(schema.favorites.userId, request.user.sub));

    return {
      favorites: favs.map((f) => ({
        ...f,
        sellingPrice: Number(f.sellingPrice),
        mrpPrice: Number(f.mrpPrice),
      })),
    };
  });

  app.post('/favorites/toggle', async (request) => {
    const { productId } = z.object({ productId: z.string().uuid() }).parse(request.body);
    const db = getDb();

    const [existing] = await db
      .select()
      .from(schema.favorites)
      .where(
        and(eq(schema.favorites.userId, request.user.sub), eq(schema.favorites.productId, productId))
      )
      .limit(1);

    if (existing) {
      await db
        .delete(schema.favorites)
        .where(
          and(eq(schema.favorites.userId, request.user.sub), eq(schema.favorites.productId, productId))
        );
      return { favorited: false };
    }

    await db.insert(schema.favorites).values({ userId: request.user.sub, productId });
    return { favorited: true };
  });
}
