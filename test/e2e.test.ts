import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server.js';
import { getDb, schema } from '../src/db/index.js';

describe('End-to-End API, Security & User Scenario', () => {
  let app: FastifyInstance;
  let storeId: string;
  let adminToken: string;
  let staffToken: string;
  let customerToken: string;
  let customerId: string;
  let createdOrderId: string;
  let createdProductId: string;

  const testCustomerEmail = `e2e-customer-${Date.now()}@example.com`;
  const testStaffEmail = `e2e-staff-${Date.now()}@example.com`;
  const testAdminEmail = `e2e-admin-${Date.now()}@example.com`;
  const testPassword = 'TestPassword@123';

  before(async () => {
    process.env.NODE_ENV = 'test';
    app = await buildApp();
    await app.ready();

    const db = getDb();
    const [store] = await db.select().from(schema.stores).limit(1);
    assert.ok(store, 'Store row must exist');
    storeId = store.id;

    const hash = await bcrypt.hash(testPassword, 10);
    await db.insert(schema.users).values([
      {
        storeId,
        name: 'E2E Admin',
        email: testAdminEmail,
        passwordHash: hash,
        role: 'admin',
        isActive: true,
      },
      {
        storeId,
        name: 'E2E Staff',
        email: testStaffEmail,
        passwordHash: hash,
        role: 'staff',
        isActive: true,
      },
    ]);
  });

  after(async () => {
    const db = getDb();
    try {
      if (createdOrderId) {
        await db.delete(schema.orders).where(eq(schema.orders.id, createdOrderId));
      }
      if (customerId) {
        await db.delete(schema.cartItems).where(eq(schema.cartItems.userId, customerId));
        await db.delete(schema.users).where(eq(schema.users.id, customerId));
      }
      await db.delete(schema.users).where(eq(schema.users.email, testStaffEmail));
      await db.delete(schema.users).where(eq(schema.users.email, testAdminEmail));
    } catch {
      // Ignore cleanup errors on transient network disconnect
    }
    await app.close();
  });

  it('serves /health and /api/v1/store/config with security headers', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().ok, true);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.headers['x-frame-options'], 'DENY');

    const cfg = await app.inject({ method: 'GET', url: '/api/v1/store/config' });
    assert.equal(cfg.statusCode, 200);
    assert.ok(cfg.json().store.name);
  });

  it('registers customer, logs in admin/staff/customer, and enforces RBAC', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        name: 'E2E Customer',
        email: testCustomerEmail,
        phone: '+919876543210',
        password: testPassword,
      },
    });
    assert.equal(reg.statusCode, 201);
    customerToken = reg.json().accessToken;
    customerId = reg.json().user.id;
    assert.ok(customerToken);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: testAdminEmail, password: testPassword },
    });
    assert.equal(adminLogin.statusCode, 200);
    adminToken = adminLogin.json().accessToken;

    const staffLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: testStaffEmail, password: testPassword },
    });
    assert.equal(staffLogin.statusCode, 200);
    staffToken = staffLogin.json().accessToken;

    // Bad password rejected
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: testAdminEmail, password: 'WrongPassword1' },
    });
    assert.equal(bad.statusCode, 401);

    // Customer blocked from admin product creation
    const custBlocked = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/products',
      headers: { authorization: `Bearer ${customerToken}` },
      payload: { sku: 'X', name: 'X', mrpPrice: 10, sellingPrice: 10, stock: 1 },
    });
    assert.equal(custBlocked.statusCode, 403);

    // Staff blocked from store settings write
    const staffBlocked = await app.inject({
      method: 'PATCH',
      url: '/api/v1/store/admin/config',
      headers: { authorization: `Bearer ${staffToken}` },
      payload: { name: 'Hacked' },
    });
    assert.equal(staffBlocked.statusCode, 403);
  });

  it('seeds category & products via admin endpoints and tests catalog, AI & delivery', async () => {
    const catRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/categories',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        name: 'Dairy & Fresh',
        slug: `dairy-fresh-${Date.now().toString().slice(-4)}`,
        imageUrl: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?w=400',
        sortOrder: 1,
        isActive: true,
      },
    });
    assert.equal(catRes.statusCode, 201);
    const categoryId = catRes.json().category.id;

    const prodSamples = [
      {
        sku: `MILK-${Date.now().toString().slice(-4)}`,
        name: 'Fresh Full Cream Milk (1L)',
        description: 'Farm fresh pasteurized full cream milk.',
        mrpPrice: 36,
        sellingPrice: 32,
        stock: 50,
        offerTag: 'Best Seller',
        imagesJson: ['https://images.unsplash.com/photo-1563636619-e9143da7973b?w=600'],
      },
      {
        sku: `RICE-${Date.now().toString().slice(-4)}`,
        name: 'Premium Ponni Rice (5kg)',
        description: 'Aged Tamil Nadu Ponni boiled rice.',
        mrpPrice: 380,
        sellingPrice: 340,
        stock: 30,
        offerTag: 'Save ₹40',
        imagesJson: ['https://images.unsplash.com/photo-1586201375761-83865001e31c?w=600'],
      },
    ];

    for (const p of prodSamples) {
      const pRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { ...p, categoryId, isActive: true },
      });
      assert.equal(pRes.statusCode, 201);
      if (!createdProductId) createdProductId = pRes.json().product.id;
    }

    const listRes = await app.inject({ method: 'GET', url: '/api/v1/products' });
    assert.equal(listRes.statusCode, 200);
    assert.ok(listRes.json().products.length >= 2);

    const aiRes = await app.inject({ method: 'GET', url: '/api/v1/ai/suggest?q=milk' });
    assert.equal(aiRes.statusCode, 200);

    const delivRes = await app.inject({
      method: 'POST',
      url: '/api/v1/delivery/check',
      payload: { pincode: '636005' },
    });
    assert.equal(delivRes.statusCode, 200);
    assert.equal(delivRes.json().serviceable, true);
  });

  it('completes customer cart -> COD order -> staff delivery -> PDF invoice & payments report', async () => {
    const addCart = await app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      headers: { authorization: `Bearer ${customerToken}` },
      payload: { productId: createdProductId, quantity: 2 },
    });
    assert.equal(addCart.statusCode, 201);

    const getCart = await app.inject({
      method: 'GET',
      url: '/api/v1/cart',
      headers: { authorization: `Bearer ${customerToken}` },
    });
    assert.equal(getCart.statusCode, 200);
    assert.equal(getCart.json().items.length, 1);

    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      headers: { authorization: `Bearer ${customerToken}` },
      payload: {
        fulfillmentType: 'delivery',
        address: {
          label: 'Home',
          recipientName: 'E2E Customer',
          phone: '+919876543210',
          addressLine: '12 Sona College Road',
          city: 'Salem',
          state: 'Tamil Nadu',
          pincode: '636005',
        },
        deliverySlot: 'Express (30-45 mins)',
        paymentMethod: 'cod',
        idempotencyKey: `e2e-${Date.now()}`,
      },
    });
    assert.equal(orderRes.statusCode, 201);
    createdOrderId = orderRes.json().order.id;

    // Staff updates status -> delivered (triggers PDF invoice email)
    const statusRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/orders/admin/${createdOrderId}/status`,
      headers: { authorization: `Bearer ${staffToken}` },
      payload: {
        status: 'delivered',
        deliveryPartnerName: 'Karthik',
        deliveryPartnerPhone: '+919876500001',
        trackingNote: 'Delivered at doorstep',
      },
    });
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.json().order.status, 'delivered');

    // Admin payments report endpoint works
    const payRes = await app.inject({
      method: 'GET',
      url: '/api/v1/payments/admin?provider=all&status=all&range=all',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(payRes.statusCode, 200);
    assert.ok(Array.isArray(payRes.json().payments));

    // Customer downloads PDF invoice
    const pdfRes = await app.inject({
      method: 'GET',
      url: `/api/v1/orders/${createdOrderId}/invoice.pdf`,
      headers: { authorization: `Bearer ${customerToken}` },
    });
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.ok(pdfRes.rawPayload.subarray(0, 5).toString('utf8').startsWith('%PDF-'));

    // AI Assistant tool-calling: product availability & authenticated order lookup
    const aiProd = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      payload: { message: 'Is Fresh Full Cream Milk available in stock?' },
    });
    assert.equal(aiProd.statusCode, 200);
    assert.equal(aiProd.json().toolUsed, 'search_products');
    assert.ok(Array.isArray(aiProd.json().links) && aiProd.json().links.length > 0);

    const aiOrder = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: { authorization: `Bearer ${customerToken}` },
      payload: { message: 'Where is my latest order?' },
    });
    assert.equal(aiOrder.statusCode, 200);
    assert.equal(aiOrder.json().toolUsed, 'get_my_orders');
    assert.ok(Array.isArray(aiOrder.json().links) && aiOrder.json().links.length > 0);
  });

  it('enforces rate limiting on /api/v1/auth/login', async () => {
    let hit429 = false;
    for (let i = 0; i < 18; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.77' },
        payload: { email: 'nobody@example.com', password: 'WrongPassword1' },
      });
      if (res.statusCode === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, 'Expected rate limiter to return 429 Too Many Requests');
  });
});
