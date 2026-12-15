import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, ilike, inArray, lte, or } from 'drizzle-orm';
import { categoryInputSchema, productInputSchema } from '../../shared/index.js';
import { getDb, schema } from '../../db/index.js';
import { authenticate, requirePermissions } from '../../middleware/auth.js';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function catalogRoutes(app: FastifyInstance) {
  // Public Categories
  app.get('/categories', async () => {
    const db = getDb();
    const list = await db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.isActive, true))
      .orderBy(asc(schema.categories.sortOrder), asc(schema.categories.name));
    return { categories: list };
  });

  // Admin Category CRUD
  app.post(
    '/admin/categories',
    { preHandler: [authenticate, requirePermissions('categories:write')] },
    async (request, reply) => {
      const body = categoryInputSchema.parse(request.body);
      const db = getDb();
      const [category] = await db
        .insert(schema.categories)
        .values({
          storeId: request.user.storeId,
          name: body.name,
          slug: body.slug || slugify(body.name),
          imageUrl: body.imageUrl ?? null,
          sortOrder: body.sortOrder,
          isActive: body.isActive,
        })
        .returning();
      return reply.status(201).send({ category });
    }
  );

  app.patch(
    '/admin/categories/:id',
    { preHandler: [authenticate, requirePermissions('categories:write')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = categoryInputSchema.partial().parse(request.body);
      const db = getDb();
      const [updated] = await db
        .update(schema.categories)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        })
        .where(eq(schema.categories.id, id))
        .returning();
      if (!updated) return reply.status(404).send({ error: 'Category not found' });
      return { category: updated };
    }
  );

  app.delete(
    '/admin/categories/:id',
    { preHandler: [authenticate, requirePermissions('categories:write')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const db = getDb();
      await db.delete(schema.categories).where(eq(schema.categories.id, id));
      return reply.status(204).send();
    }
  );

  // Public Products List
  app.get('/products', async (request) => {
    const query = request.query as {
      search?: string;
      categoryId?: string;
      offerOnly?: string;
      lowStockOnly?: string;
      includeInactive?: string;
      limit?: string;
      offset?: string;
    };
    const db = getDb();
    const limit = Math.min(Number(query.limit) || 24, 100);
    const offset = Math.max(Number(query.offset) || 0, 0);

    const conditions = [];
    if (query.includeInactive !== 'true') {
      conditions.push(eq(schema.products.isActive, true));
    }
    if (query.categoryId) {
      conditions.push(eq(schema.products.categoryId, query.categoryId));
    }
    if (query.search) {
      const term = `%${query.search.trim()}%`;
      conditions.push(or(ilike(schema.products.name, term), ilike(schema.products.sku, term)));
    }
    if (query.offerOnly === 'true') {
      conditions.push(ilike(schema.products.offerTag, '%'));
    }
    if (query.lowStockOnly === 'true') {
      conditions.push(lte(schema.products.stock, 10));
    }

    const items = await db
      .select()
      .from(schema.products)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(schema.products.createdAt))
      .limit(limit)
      .offset(offset);

    const productIds = items.map((p) => p.id);
    const variants =
      productIds.length > 0
        ? await db
            .select()
            .from(schema.productVariants)
            .where(inArray(schema.productVariants.productId, productIds))
        : [];

    const variantMap = new Map<string, typeof variants>();
    for (const v of variants) {
      const arr = variantMap.get(v.productId) ?? [];
      arr.push(v);
      variantMap.set(v.productId, arr);
    }

    return {
      products: items.map((p) => ({
        ...p,
        mrpPrice: Number(p.mrpPrice),
        sellingPrice: Number(p.sellingPrice),
        variants: (variantMap.get(p.id) ?? []).map((v) => ({
          ...v,
          mrpPrice: Number(v.mrpPrice),
          sellingPrice: Number(v.sellingPrice),
        })),
      })),
    };
  });

  // Public Product Detail by slug or id
  app.get('/products/:slugOrId', async (request, reply) => {
    const { slugOrId } = request.params as { slugOrId: string };
    const db = getDb();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slugOrId);

    const [product] = await db
      .select()
      .from(schema.products)
      .where(isUuid ? eq(schema.products.id, slugOrId) : eq(schema.products.slug, slugOrId))
      .limit(1);

    if (!product) return reply.status(404).send({ error: 'Product not found' });

    const variants = await db
      .select()
      .from(schema.productVariants)
      .where(eq(schema.productVariants.productId, product.id));

    return {
      product: {
        ...product,
        mrpPrice: Number(product.mrpPrice),
        sellingPrice: Number(product.sellingPrice),
        variants: variants.map((v) => ({
          ...v,
          mrpPrice: Number(v.mrpPrice),
          sellingPrice: Number(v.sellingPrice),
        })),
      },
    };
  });

  // Admin Create Product
  app.post(
    '/admin/products',
    { preHandler: [authenticate, requirePermissions('products:write')] },
    async (request, reply) => {
      const body = productInputSchema.parse(request.body);
      const db = getDb();
      const slug = body.slug || `${slugify(body.name)}-${Date.now().toString().slice(-4)}`;

      const [product] = await db
        .insert(schema.products)
        .values({
          storeId: request.user.storeId,
          categoryId: body.categoryId ?? null,
          sku: body.sku,
          slug,
          name: body.name,
          description: body.description,
          mrpPrice: String(body.mrpPrice),
          sellingPrice: String(body.sellingPrice),
          stock: body.stock,
          todaySoldStock: body.todaySoldStock,
          offerTag: body.offerTag ?? null,
          imagesJson: body.images,
          isActive: body.isActive,
        })
        .returning();

      if (body.variants.length > 0) {
        await db.insert(schema.productVariants).values(
          body.variants.map((v) => ({
            productId: product.id,
            label: v.label,
            sku: v.sku,
            mrpPrice: String(v.mrpPrice),
            sellingPrice: String(v.sellingPrice),
            stock: v.stock,
            isActive: v.isActive,
          }))
        );
      }

      await db.insert(schema.auditLogs).values({
        storeId: request.user.storeId,
        actorId: request.user.sub,
        action: 'PRODUCT_CREATED',
        entityType: 'product',
        entityId: product.id,
        metadataJson: { name: product.name, sku: product.sku },
      });

      return reply.status(201).send({ product });
    }
  );

  // Admin Update Product
  app.patch(
    '/admin/products/:id',
    { preHandler: [authenticate, requirePermissions('products:write')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = productInputSchema.partial().parse(request.body);
      const db = getDb();

      const [existing] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, id))
        .limit(1);
      if (!existing) return reply.status(404).send({ error: 'Product not found' });

      const [updated] = await db
        .update(schema.products)
        .set({
          ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
          ...(body.sku !== undefined ? { sku: body.sku } : {}),
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.mrpPrice !== undefined ? { mrpPrice: String(body.mrpPrice) } : {}),
          ...(body.sellingPrice !== undefined ? { sellingPrice: String(body.sellingPrice) } : {}),
          ...(body.stock !== undefined ? { stock: body.stock } : {}),
          ...(body.todaySoldStock !== undefined ? { todaySoldStock: body.todaySoldStock } : {}),
          ...(body.offerTag !== undefined ? { offerTag: body.offerTag } : {}),
          ...(body.images !== undefined ? { imagesJson: body.images } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.products.id, id))
        .returning();

      if (body.variants !== undefined) {
        await db.delete(schema.productVariants).where(eq(schema.productVariants.productId, id));
        if (body.variants.length > 0) {
          await db.insert(schema.productVariants).values(
            body.variants.map((v) => ({
              productId: id,
              label: v.label,
              sku: v.sku,
              mrpPrice: String(v.mrpPrice),
              sellingPrice: String(v.sellingPrice),
              stock: v.stock,
              isActive: v.isActive,
            }))
          );
        }
      }

      return { product: updated };
    }
  );

  // Admin Delete Product
  app.delete(
    '/admin/products/:id',
    { preHandler: [authenticate, requirePermissions('products:write')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const db = getDb();
      await db.delete(schema.products).where(eq(schema.products.id, id));
      return reply.status(204).send();
    }
  );

  // Admin CSV Export (replaces downloadHTML in easan_eprod.html)
  app.get(
    '/admin/products/export/csv',
    { preHandler: [authenticate, requirePermissions('products:write')] },
    async (_request, reply) => {
      const db = getDb();
      const rows = await db.select().from(schema.products).orderBy(asc(schema.products.name));
      const header = ['SKU', 'Name', 'MRP', 'SellingPrice', 'Stock', 'TodaySold', 'OfferTag', 'Active'].join(',');
      const lines = rows.map((r) =>
        [
          JSON.stringify(r.sku),
          JSON.stringify(r.name),
          r.mrpPrice,
          r.sellingPrice,
          r.stock,
          r.todaySoldStock,
          JSON.stringify(r.offerTag ?? ''),
          r.isActive,
        ].join(',')
      );
      const csv = [header, ...lines].join('\n');
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="products-export.csv"');
      return reply.send(csv);
    }
  );
}
