import {
  pgTable,
  uuid,
  text,
  varchar,
  boolean,
  integer,
  numeric,
  timestamp,
  jsonb,
  doublePrecision,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import type { Role, OrderStatus, PaymentMethod, PaymentStatus, FulfillmentType } from '../shared/index.js';

export interface StoreTheme {
  primaryColor: string;
  primaryDark: string;
  secondaryColor: string;
  accentColor: string;
  fontFamily: string;
}

export interface StoreContact {
  email: string;
  phone: string;
  whatsapp?: string;
  address: string;
}

export interface StoreFeatures {
  enableChatbot: boolean;
  enableGoogleAuth: boolean;
  enablePhoneOtp: boolean;
  enablePincodeCheck: boolean;
  enablePickup: boolean;
  enableFavorites: boolean;
  enableCod: boolean;
  enableRazorpay: boolean;
  enableDarkMode: boolean;
  enableI18n: boolean;
}

export interface StoreLegal {
  privacyPolicy: string;
  termsAndConditions: string;
  refundPolicy: string;
  shippingPolicy: string;
}

export interface StoreFaq {
  q: string;
  a: string;
}

export interface StoreHomeSlide {
  badge: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  ctaLabel: string;
  ctaLink: string;
}

export interface StoreMiniPromo {
  tag: string;
  title: string;
  ctaLabel: string;
  link: string;
  imageUrl: string;
}

export interface StoreFeatureBanner {
  tag: string;
  title: string;
  icon: string;
  link: string;
}

export interface StoreHomeContent {
  showAnnouncementBar?: boolean;
  announcementBarText?: string;
  heroSlides?: StoreHomeSlide[];
  miniPromos?: StoreMiniPromo[];
  tallOffer?: {
    tag: string;
    title: string;
    subtitle: string;
    ctaLabel: string;
    link: string;
    imageUrl: string;
  };
  weeklyDealsTitle?: string;
  weeklyDealsSubtitle?: string;
  featureBanners?: StoreFeatureBanner[];
}

export interface StoreAnnouncementPopup {
  enabled: boolean;
  badge: string;
  title: string;
  message: string;
  imageUrl: string;
  ctaLabel: string;
  ctaLink: string;
  showOncePerSession: boolean;
}

export const stores = pgTable('stores', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: varchar('slug', { length: 80 }).notNull().unique(),
  name: varchar('name', { length: 160 }).notNull(),
  tagline: varchar('tagline', { length: 240 }).notNull().default(''),
  currencySymbol: varchar('currency_symbol', { length: 10 }).notNull().default('₹'),
  currencyCode: varchar('currency_code', { length: 10 }).notNull().default('INR'),
  logoUrl: text('logo_url'),
  secondaryLogoUrl: text('secondary_logo_url'),
  themeJson: jsonb('theme_json').$type<StoreTheme>().notNull(),
  contactJson: jsonb('contact_json').$type<StoreContact>().notNull(),
  legalJson: jsonb('legal_json').$type<StoreLegal>().notNull(),
  faqsJson: jsonb('faqs_json').$type<StoreFaq[]>().notNull().default([]),
  homeContentJson: jsonb('home_content_json').$type<StoreHomeContent>().notNull().default({}),
  announcementPopupJson: jsonb('announcement_popup_json')
    .$type<StoreAnnouncementPopup>()
    .notNull()
    .default({
      enabled: false,
      badge: 'Special Announcement',
      title: 'Welcome to Our Store!',
      message: 'Check out our latest offers and statewide delivery across Tamil Nadu.',
      imageUrl: '',
      ctaLabel: 'Shop Now',
      ctaLink: '/shop',
      showOncePerSession: true,
    }),
  featuresJson: jsonb('features_json').$type<StoreFeatures>().notNull(),
  deliverySlotsJson: jsonb('delivery_slots_json').$type<string[]>().notNull().default([]),
  storeLat: doublePrecision('store_lat'),
  storeLng: doublePrecision('store_lng'),
  freeDeliveryMinOrder: numeric('free_delivery_min_order', { precision: 10, scale: 2 }).notNull().default('499'),
  defaultDeliveryFee: numeric('default_delivery_fee', { precision: 10, scale: 2 }).notNull().default('30'),
  taxRatePercent: numeric('tax_rate_percent', { precision: 5, scale: 2 }).notNull().default('0'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    email: varchar('email', { length: 180 }).notNull(),
    phone: varchar('phone', { length: 24 }),
    phoneVerified: boolean('phone_verified').notNull().default(false),
    passwordHash: text('password_hash'),
    googleId: varchar('google_id', { length: 120 }),
    avatarUrl: text('avatar_url'),
    role: varchar('role', { length: 24 }).$type<Role>().notNull().default('customer'),
    isActive: boolean('is_active').notNull().default(true),
    resetTokenHash: text('reset_token_hash'),
    resetTokenExpiresAt: timestamp('reset_token_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('users_store_email_idx').on(t.storeId, t.email),
    index('users_phone_idx').on(t.phone),
  ]
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    userAgent: text('user_agent'),
    ipAddress: varchar('ip_address', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('refresh_tokens_user_idx').on(t.userId)]
);

export const addresses = pgTable(
  'addresses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    label: varchar('label', { length: 30 }).notNull().default('Home'),
    recipientName: varchar('recipient_name', { length: 120 }).notNull(),
    phone: varchar('phone', { length: 24 }).notNull(),
    addressLine: text('address_line').notNull(),
    landmark: varchar('landmark', { length: 160 }),
    city: varchar('city', { length: 100 }).notNull(),
    state: varchar('state', { length: 100 }).notNull(),
    pincode: varchar('pincode', { length: 16 }).notNull(),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('addresses_user_idx').on(t.userId)]
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    slug: varchar('slug', { length: 120 }).notNull(),
    imageUrl: text('image_url'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [uniqueIndex('categories_store_slug_idx').on(t.storeId, t.slug)]
);

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    sku: varchar('sku', { length: 64 }).notNull(),
    slug: varchar('slug', { length: 200 }).notNull(),
    name: varchar('name', { length: 180 }).notNull(),
    description: text('description').notNull().default(''),
    mrpPrice: numeric('mrp_price', { precision: 10, scale: 2 }).notNull(),
    sellingPrice: numeric('selling_price', { precision: 10, scale: 2 }).notNull(),
    stock: integer('stock').notNull().default(0),
    todaySoldStock: integer('today_sold_stock').notNull().default(0),
    offerTag: varchar('offer_tag', { length: 64 }),
    imagesJson: jsonb('images_json').$type<string[]>().notNull().default([]),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('products_store_slug_idx').on(t.storeId, t.slug),
    uniqueIndex('products_store_sku_idx').on(t.storeId, t.sku),
    index('products_category_idx').on(t.categoryId),
  ]
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    label: varchar('label', { length: 64 }).notNull(),
    sku: varchar('sku', { length: 64 }).notNull(),
    mrpPrice: numeric('mrp_price', { precision: 10, scale: 2 }).notNull(),
    sellingPrice: numeric('selling_price', { precision: 10, scale: 2 }).notNull(),
    stock: integer('stock').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [index('variants_product_idx').on(t.productId)]
);

export const coupons = pgTable(
  'coupons',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    code: varchar('code', { length: 40 }).notNull(),
    discountType: varchar('discount_type', { length: 16 }).$type<'percent' | 'flat'>().notNull(),
    discountValue: numeric('discount_value', { precision: 10, scale: 2 }).notNull(),
    minOrderAmount: numeric('min_order_amount', { precision: 10, scale: 2 }).notNull().default('0'),
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('coupons_store_code_idx').on(t.storeId, t.code)]
);

export const serviceablePincodes = pgTable(
  'serviceable_pincodes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    pincode: varchar('pincode', { length: 16 }).notNull(),
    areaName: varchar('area_name', { length: 120 }).notNull(),
    deliveryFee: numeric('delivery_fee', { precision: 10, scale: 2 }).notNull().default('0'),
    estimatedTime: varchar('estimated_time', { length: 80 }).notNull().default('30-45 mins'),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [uniqueIndex('pincodes_store_code_idx').on(t.storeId, t.pincode)]
);

export const favorites = pgTable(
  'favorites',
  {
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    productId: uuid('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })]
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    productId: uuid('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('cart_items_user_idx').on(t.userId)]
);

export interface AddressSnapshot {
  label?: string;
  recipientName: string;
  phone: string;
  addressLine: string;
  landmark?: string;
  city: string;
  state: string;
  pincode: string;
}

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    orderNumber: varchar('order_number', { length: 32 }).notNull().unique(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    fulfillmentType: varchar('fulfillment_type', { length: 16 })
      .$type<FulfillmentType>()
      .notNull()
      .default('delivery'),
    addressSnapshotJson: jsonb('address_snapshot_json').$type<AddressSnapshot | null>(),
    pincode: varchar('pincode', { length: 16 }),
    deliveryLat: doublePrecision('delivery_lat'),
    deliveryLng: doublePrecision('delivery_lng'),
    deliverySlot: varchar('delivery_slot', { length: 80 }),
    deliveryPartnerName: varchar('delivery_partner_name', { length: 100 }),
    deliveryPartnerPhone: varchar('delivery_partner_phone', { length: 24 }),
    trackingNote: text('tracking_note'),
    couponCode: varchar('coupon_code', { length: 40 }),
    subtotal: numeric('subtotal', { precision: 10, scale: 2 }).notNull(),
    discount: numeric('discount', { precision: 10, scale: 2 }).notNull().default('0'),
    taxAmount: numeric('tax_amount', { precision: 10, scale: 2 }).notNull().default('0'),
    deliveryFee: numeric('delivery_fee', { precision: 10, scale: 2 }).notNull().default('0'),
    total: numeric('total', { precision: 10, scale: 2 }).notNull(),
    status: varchar('status', { length: 24 }).$type<OrderStatus>().notNull().default('processing'),
    paymentMethod: varchar('payment_method', { length: 16 }).$type<PaymentMethod>().notNull(),
    paymentStatus: varchar('payment_status', { length: 16 })
      .$type<PaymentStatus>()
      .notNull()
      .default('pending'),
    razorpayOrderId: varchar('razorpay_order_id', { length: 80 }),
    razorpayPaymentId: varchar('razorpay_payment_id', { length: 80 }),
    idempotencyKey: varchar('idempotency_key', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('orders_user_idempotency_idx').on(t.userId, t.idempotencyKey),
    index('orders_store_status_idx').on(t.storeId, t.status),
    index('orders_user_idx').on(t.userId),
  ]
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .references(() => orders.id, { onDelete: 'cascade' })
      .notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
    productNameSnapshot: varchar('product_name_snapshot', { length: 180 }).notNull(),
    variantLabelSnapshot: varchar('variant_label_snapshot', { length: 64 }),
    unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
    quantity: integer('quantity').notNull(),
    lineTotal: numeric('line_total', { precision: 10, scale: 2 }).notNull(),
  },
  (t) => [index('order_items_order_idx').on(t.orderId)]
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .references(() => orders.id, { onDelete: 'cascade' })
      .notNull(),
    provider: varchar('provider', { length: 16 }).notNull(),
    providerOrderId: varchar('provider_order_id', { length: 80 }),
    providerPaymentId: varchar('provider_payment_id', { length: 80 }),
    providerSignature: text('provider_signature'),
    amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 10 }).notNull().default('INR'),
    status: varchar('status', { length: 24 }).notNull().default('created'),
    rawPayloadJson: jsonb('raw_payload_json'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('payments_order_idx').on(t.orderId)]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'cascade' })
      .notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 80 }).notNull(),
    entityType: varchar('entity_type', { length: 60 }).notNull(),
    entityId: varchar('entity_id', { length: 80 }),
    metadataJson: jsonb('metadata_json'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('audit_logs_store_idx').on(t.storeId)]
);
