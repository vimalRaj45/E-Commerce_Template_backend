import type { FastifyInstance } from 'fastify';
import { and, eq, ilike, or } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, schema } from '../../db/index.js';
import { runCloudflareLlm, runCloudflareStt } from '../../services/cloudflareAi.js';

export async function aiRoutes(app: FastifyInstance) {
  // Autocomplete & AI Smart Search Suggestions
  app.get('/suggest', async (request) => {
    const { q = '', ai = 'false' } = request.query as { q?: string; ai?: string };
    const query = q.trim();
    if (!query) {
      return { products: [], categories: [], aiSuggestions: [] };
    }

    const db = getDb();
    const term = `%${query}%`;

    const [matchedProducts, matchedCategories] = await Promise.all([
      db
        .select({
          id: schema.products.id,
          name: schema.products.name,
          slug: schema.products.slug,
          sellingPrice: schema.products.sellingPrice,
          imagesJson: schema.products.imagesJson,
        })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.isActive, true),
            or(ilike(schema.products.name, term), ilike(schema.products.description, term))
          )
        )
        .limit(6),
      db
        .select({
          id: schema.categories.id,
          name: schema.categories.name,
          slug: schema.categories.slug,
        })
        .from(schema.categories)
        .where(and(eq(schema.categories.isActive, true), ilike(schema.categories.name, term)))
        .limit(4),
    ]);

    let aiSuggestions: string[] = [];
    if (ai === 'true' || matchedProducts.length === 0) {
      const allCats = await db
        .select({ name: schema.categories.name })
        .from(schema.categories)
        .where(eq(schema.categories.isActive, true));
      const catNames = allCats.map((c) => c.name).join(', ');

      const llmText = await runCloudflareLlm({
        systemPrompt: `You are an e-commerce search assistant. Store categories: ${catNames}. Given a user's partial search query, return ONLY a JSON array of up to 4 short, relevant grocery/shopping search terms (e.g. ["Basmati Rice", "Ponni Rice"]). No prose.`,
        userPrompt: `Query: "${query}"`,
        maxTokens: 80,
      });

      if (llmText) {
        const match = llmText.match(/\[[\s\S]*\]/);
        if (match) {
          try {
            const parsed = JSON.parse(match[0]);
            if (Array.isArray(parsed)) {
              aiSuggestions = parsed.filter((x): x is string => typeof x === 'string').slice(0, 4);
            }
          } catch {
            // ignore malformed JSON
          }
        }
      }
    }

    return {
      products: matchedProducts.map((p) => ({
        ...p,
        sellingPrice: Number(p.sellingPrice),
      })),
      categories: matchedCategories,
      aiSuggestions,
    };
  });

  // Cloudflare AI Store Assistant Chat
  app.post('/chat', async (request) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(500) }).parse(request.body);
    const db = getDb();
    const [store] = await db.select().from(schema.stores).limit(1);

    const storeName = store?.name ?? 'our store';
    const freeMin = store?.freeDeliveryMinOrder ?? '499';
    const currency = store?.currencySymbol ?? '₹';

    const reply = await runCloudflareLlm({
      systemPrompt: `You are a helpful customer support assistant for ${storeName}. We deliver across all of Tamil Nadu (pincode 600001-643253), with free delivery above ${currency}${freeMin}. We accept Razorpay (UPI, Cards, NetBanking) and Cash on Delivery (COD). Answer concisely in 1-2 sentences.`,
      userPrompt: message,
      maxTokens: 150,
    });

    return {
      reply:
        reply ||
        `Thanks for reaching out to ${storeName}! We deliver all across Tamil Nadu with free delivery above ${currency}${freeMin}. You can pay via Razorpay or COD.`,
      poweredByAi: Boolean(reply),
    };
  });

  // Cloudflare Whisper Speech-to-Text for Voice Search
  app.post('/transcribe', async (request, reply) => {
    const { audioBase64 } = z.object({ audioBase64: z.string().min(10) }).parse(request.body);
    const buffer = Buffer.from(audioBase64, 'base64');
    const text = await runCloudflareStt(
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    );
    if (!text) {
      return reply.status(502).send({ error: 'Voice transcription unavailable' });
    }
    return { text };
  });
}
