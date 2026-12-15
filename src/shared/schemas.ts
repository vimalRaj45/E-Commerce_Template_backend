import { z } from 'zod';
import { ROLES } from './rbac.js';

export const ORDER_STATUSES = [
  'processing',
  'packed',
  'out_for_delivery',
  'delivered',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_METHODS = ['razorpay', 'cod'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const FULFILLMENT_TYPES = ['delivery', 'pickup'] as const;
export type FulfillmentType = (typeof FULFILLMENT_TYPES)[number];

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().toLowerCase(),
  phone: z.string().trim().min(7).max(20).optional(),
  password: z.string().min(6).max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});

export const googleAuthSchema = z.object({
  idToken: z.string().min(10),
});

export const phoneEmailVerifySchema = z.object({
  userJsonUrl: z.string().url(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16),
  newPassword: z.string().min(6).max(128),
});

export const addressSchema = z.object({
  label: z.enum(['Home', 'Work', 'Other']).default('Home'),
  recipientName: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(7).max(20),
  addressLine: z.string().trim().min(5).max(300),
  landmark: z.string().trim().max(150).optional(),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  pincode: z.string().trim().regex(/^\d{5,10}$/, 'Invalid pincode'),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  isDefault: z.boolean().optional(),
});

export const deliveryCheckSchema = z.object({
  pincode: z.string().trim().min(4).max(10).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const productVariantInputSchema = z.object({
  id: z.string().uuid().optional(),
  label: z.string().trim().min(1).max(60),
  sku: z.string().trim().min(1).max(60),
  mrpPrice: z.number().nonnegative(),
  sellingPrice: z.number().nonnegative(),
  stock: z.number().int().nonnegative(),
  isActive: z.boolean().default(true),
});

export const productInputSchema = z.object({
  categoryId: z.string().uuid().nullable().optional(),
  sku: z.string().trim().min(1).max(60),
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().min(2).max(180).optional(),
  description: z.string().max(4000).optional().default(''),
  mrpPrice: z.number().nonnegative(),
  sellingPrice: z.number().nonnegative(),
  stock: z.number().int().nonnegative(),
  todaySoldStock: z.number().int().nonnegative().optional().default(0),
  offerTag: z.string().trim().max(60).nullable().optional(),
  images: z.array(z.string().url()).default([]),
  isActive: z.boolean().default(true),
  variants: z.array(productVariantInputSchema).optional().default([]),
});

export const categoryInputSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().min(2).max(100).optional(),
  imageUrl: z.string().url().nullable().optional(),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export const couponInputSchema = z.object({
  code: z.string().trim().min(2).max(40).toUpperCase(),
  discountType: z.enum(['percent', 'flat']),
  discountValue: z.number().positive(),
  minOrderAmount: z.number().nonnegative().default(0),
  maxUses: z.number().int().positive().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  isActive: z.boolean().default(true),
});

export const pincodeInputSchema = z.object({
  pincode: z.string().trim().min(4).max(10),
  areaName: z.string().trim().min(2).max(120),
  deliveryFee: z.number().nonnegative().default(0),
  estimatedTime: z.string().trim().min(2).max(80).default('30-45 mins'),
  isActive: z.boolean().default(true),
});

export const cartItemInputSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  quantity: z.number().int().min(1).max(99),
});

export const createOrderSchema = z.object({
  fulfillmentType: z.enum(FULFILLMENT_TYPES).default('delivery'),
  addressId: z.string().uuid().optional(),
  address: addressSchema.optional(),
  deliverySlot: z.string().trim().max(80).optional(),
  couponCode: z.string().trim().max(40).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  idempotencyKey: z.string().trim().min(8).max(100),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  deliveryPartnerName: z.string().trim().max(100).optional(),
  deliveryPartnerPhone: z.string().trim().max(20).optional(),
  trackingNote: z.string().trim().max(300).optional(),
});

export const updateUserRoleSchema = z.object({
  role: z.enum(ROLES),
  isActive: z.boolean().optional(),
});

export const razorpayVerifySchema = z.object({
  orderId: z.string().uuid(),
  razorpayOrderId: z.string().min(5),
  razorpayPaymentId: z.string().min(5),
  razorpaySignature: z.string().min(10),
});
