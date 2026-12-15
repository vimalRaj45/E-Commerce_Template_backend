import type { FastifyInstance } from 'fastify';
import { and, desc, eq, ilike, or } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, schema } from '../../db/index.js';
import { runCloudflareLlm, runCloudflareStt } from '../../services/cloudflareAi.js';

type AiToolName = 'search_products' | 'get_my_orders' | 'check_delivery' | 'get_store_info';

interface AiQuickLink {
  label: string;
  to: string;
}

function fallbackRouteTool(message: string): { tool: AiToolName; arg: string } {
  const lower = message.toLowerCase();
  const orderMatch = message.match(/#?(ES\d{4,})/i);
  if (
    orderMatch ||
    /\b(my order|orders|order status|track|tracking|dispatched|delivered|shipped)\b/i.test(lower)
  ) {
    return { tool: 'get_my_orders', arg: orderMatch?.[1] ?? '' };
  }

  const pinMatch = message.match(/\b(\d{6})\b/);
  if (pinMatch || /\b(pincode|deliver to|delivery fee|shipping|serviceable|cod|razorpay)\b/i.test(lower)) {
    return { tool: 'check_delivery', arg: pinMatch?.[1] ?? '' };
  }

  if (
    /\b(product|products|price|cost|stock|available|availability|buy|offer|milk|rice|fresh|item|have)\b/i.test(
      lower
    )
  ) {
    const cleaned = message
      .replace(/\b(is|are|do|you|have|any|in|stock|available|availability|price|of|check|the|for|me|please)\b/gi, ' ')
      .replace(/[?!.]/g, '')
      .trim();
    return { tool: 'search_products', arg: cleaned };
  }

  return { tool: 'get_store_info', arg: '' };
}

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

  // Cloudflare AI Store Assistant Chat with Real Tool-Calling
  app.post('/chat', async (request) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(500) }).parse(request.body);
    const db = getDb();
    const [store] = await db.select().from(schema.stores).limit(1);

    const storeName = store?.name ?? 'our store';
    const freeMin = store?.freeDeliveryMinOrder ?? '499';
    const currency = store?.currencySymbol ?? '₹';

    // Optional authentication so signed-in users can query their own orders
    let authUserId: string | null = null;
    try {
      if (request.headers.authorization?.startsWith('Bearer ')) {
        await request.jwtVerify();
        authUserId = request.user?.sub ?? null;
      }
    } catch {
      authUserId = null;
    }

    // 1. Route to the right backend tool (LLM JSON router + deterministic fallback)
    let chosen = fallbackRouteTool(message);
    const routerRaw = await runCloudflareLlm({
      systemPrompt:
        'Classify the user request into ONE JSON object: {"tool":"search_products"|"get_my_orders"|"check_delivery"|"get_store_info","arg":"short keyword or pincode or orderNumber or empty"}. Output JSON only.',
      userPrompt: message,
      maxTokens: 70,
    });
    if (routerRaw) {
      try {
        const jsonMatch = routerRaw.match(/\{[\s\S]*?\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as { tool?: string; arg?: string };
          if (
            parsed.tool === 'search_products' ||
            parsed.tool === 'get_my_orders' ||
            parsed.tool === 'check_delivery' ||
            parsed.tool === 'get_store_info'
          ) {
            chosen = { tool: parsed.tool, arg: String(parsed.arg ?? '').trim() };
          }
        }
      } catch {
        // Keep deterministic fallback
      }
    }

    // 2. Execute the selected backend tool against Neon Postgres
    let toolData: Record<string, unknown> = {};
    let links: AiQuickLink[] = [];
    let deterministicReply = '';

    if (chosen.tool === 'search_products') {
      const kw = chosen.arg.trim();
      const term = kw ? `%${kw}%` : '%';
      const rows = await db
        .select({
          name: schema.products.name,
          slug: schema.products.slug,
          sellingPrice: schema.products.sellingPrice,
          mrpPrice: schema.products.mrpPrice,
          stock: schema.products.stock,
          offerTag: schema.products.offerTag,
        })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.isActive, true),
            ...(kw ? [or(ilike(schema.products.name, term), ilike(schema.products.description, term))] : [])
          )
        )
        .limit(5);

      const items = rows.map((p) => ({
        name: p.name,
        price: `${currency}${p.sellingPrice}`,
        mrp: `${currency}${p.mrpPrice}`,
        inStock: p.stock > 0,
        stockLeft: p.stock,
        offerTag: p.offerTag,
      }));
      toolData = { query: kw || 'all', matchCount: items.length, products: items };
      links = rows.slice(0, 3).map((p) => ({ label: p.name, to: `/product/${p.slug}` }));
      deterministicReply =
        items.length > 0
          ? `Found ${items.length} product(s): ${items
              .map((i) => `${i.name} (${i.price}, ${i.inStock ? `${i.stockLeft} in stock` : 'Out of stock'})`)
              .join('; ')}.`
          : `No matching products found for "${kw}". Try browsing our full catalog in the Shop.`;
      if (items.length === 0) links = [{ label: 'Browse Shop', to: '/shop' }];
    } else if (chosen.tool === 'get_my_orders') {
      if (!authUserId) {
        toolData = { authenticated: false };
        links = [{ label: 'Sign In', to: '/login' }];
        deterministicReply = 'Please sign in to your account so I can check your live order status and tracking details.';
      } else {
        const orderRows = await db
          .select({
            id: schema.orders.id,
            orderNumber: schema.orders.orderNumber,
            status: schema.orders.status,
            paymentMethod: schema.orders.paymentMethod,
            paymentStatus: schema.orders.paymentStatus,
            total: schema.orders.total,
            deliverySlot: schema.orders.deliverySlot,
            deliveryPartnerName: schema.orders.deliveryPartnerName,
            trackingNote: schema.orders.trackingNote,
            createdAt: schema.orders.createdAt,
          })
          .from(schema.orders)
          .where(
            and(
              eq(schema.orders.userId, authUserId),
              ...(chosen.arg ? [ilike(schema.orders.orderNumber, `%${chosen.arg}%`)] : [])
            )
          )
          .orderBy(desc(schema.orders.createdAt))
          .limit(3);

        toolData = { authenticated: true, orderCount: orderRows.length, orders: orderRows };
        links = orderRows.map((o) => ({ label: `Track #${o.orderNumber}`, to: `/orders/${o.id}` }));
        deterministicReply =
          orderRows.length > 0
            ? `Your latest order #${orderRows[0].orderNumber} (${currency}${orderRows[0].total}) is currently "${orderRows[0].status.replace(/_/g, ' ')}" (${orderRows[0].paymentStatus}).`
            : 'You have not placed any orders yet.';
      }
    } else if (chosen.tool === 'check_delivery') {
      const pin = chosen.arg.replace(/\D/g, '');
      let pinOverride = null;
      if (pin) {
        const [found] = await db
          .select()
          .from(schema.serviceablePincodes)
          .where(eq(schema.serviceablePincodes.pincode, pin))
          .limit(1);
        pinOverride = found ?? null;
      }
      const inTn = pin ? Number(pin) >= 600001 && Number(pin) <= 643253 : true;
      toolData = {
        pincode: pin || 'Tamil Nadu',
        serviceable: pinOverride ? pinOverride.isActive : inTn,
        deliveryFee: `${currency}${pinOverride?.deliveryFee ?? store?.defaultDeliveryFee ?? '30'}`,
        freeDeliveryAbove: `${currency}${freeMin}`,
        estimatedTime: pinOverride?.estimatedTime ?? 'Same-day / Next-day across Tamil Nadu',
      };
      deterministicReply =
        toolData.serviceable
          ? `Yes! We deliver to ${toolData.pincode} (${toolData.estimatedTime}). Delivery is ${toolData.deliveryFee} or FREE above ${currency}${freeMin}.`
          : `Sorry, pincode ${pin} is outside our Tamil Nadu delivery zone (600001–643253).`;
    } else {
      toolData = {
        storeName,
        tagline: store?.tagline ?? '',
        freeDeliveryAbove: `${currency}${freeMin}`,
        defaultDeliveryFee: `${currency}${store?.defaultDeliveryFee ?? '30'}`,
        supportPhone: store?.contactJson?.phone ?? '',
        supportEmail: store?.contactJson?.email ?? '',
        paymentsAccepted: ['Razorpay (UPI, Cards, NetBanking)', 'Cash on Delivery (COD)'],
      };
      deterministicReply = `Welcome to ${storeName}! We deliver across Tamil Nadu with free delivery above ${currency}${freeMin}, accepting Razorpay & Cash on Delivery.`;
    }

    // 3. Summarize real tool output into a human-readable response via LLM
    const llmReply = await runCloudflareLlm({
      systemPrompt: `You are a friendly, concise customer support assistant for ${storeName}. Answer the customer's question in 1-3 natural sentences using ONLY the verified TOOL_DATA JSON below. Do not invent any prices, stock counts, or order statuses.`,
      userPrompt: `Customer question: "${message}"\nTool used: ${chosen.tool}\nTOOL_DATA: ${JSON.stringify(toolData)}`,
      maxTokens: 160,
    });

    return {
      reply: llmReply || deterministicReply,
      toolUsed: chosen.tool,
      links,
      poweredByAi: Boolean(llmReply),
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
