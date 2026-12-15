import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, hasAnyPermission, createOrderSchema } from '../src/shared/index.js';

describe('RBAC permissions', () => {
  it('allows customer to create and read own orders, but not write products', () => {
    assert.equal(hasPermission('customer', 'orders:create'), true);
    assert.equal(hasPermission('customer', 'orders:read_own'), true);
    assert.equal(hasPermission('customer', 'products:write'), false);
    assert.equal(hasPermission('customer', 'orders:refund'), false);
  });

  it('allows staff to update order status & assign delivery, but not manage store settings', () => {
    assert.equal(hasPermission('staff', 'orders:update_status'), true);
    assert.equal(hasPermission('staff', 'orders:assign_delivery'), true);
    assert.equal(hasPermission('staff', 'store:write'), false);
    assert.equal(hasPermission('staff', 'users:manage_roles'), false);
  });

  it('allows admin all permissions', () => {
    assert.equal(hasAnyPermission('admin', ['store:write', 'orders:refund', 'products:write']), true);
    assert.equal(hasPermission('admin', 'users:manage_roles'), true);
  });
});

describe('Order validation schema', () => {
  it('validates delivery order payload', () => {
    const parsed = createOrderSchema.safeParse({
      fulfillmentType: 'delivery',
      paymentMethod: 'razorpay',
      idempotencyKey: 'order-key-123456',
      address: {
        label: 'Home',
        recipientName: 'Vimal',
        phone: '8807099288',
        addressLine: '12 Main Road',
        city: 'Attur',
        state: 'Tamil Nadu',
        pincode: '636102',
      },
    });
    assert.equal(parsed.success, true);
  });
});
