import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { getDb, schema } from './index.js';

async function seed() {
  const db = getDb();
  const configPath = path.resolve(process.cwd(), '../client.config.example.json');
  const rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

  let [store] = await db
    .select()
    .from(schema.stores)
    .where(eq(schema.stores.slug, rawConfig.slug))
    .limit(1);

  if (!store) {
    [store] = await db
      .insert(schema.stores)
      .values({
        slug: rawConfig.slug,
        name: rawConfig.name,
        tagline: rawConfig.tagline,
        currencySymbol: rawConfig.currencySymbol,
        currencyCode: rawConfig.currencyCode,
        logoUrl: rawConfig.logoUrl,
        secondaryLogoUrl: rawConfig.secondaryLogoUrl,
        themeJson: rawConfig.theme,
        contactJson: rawConfig.contact,
        legalJson: rawConfig.legal,
        faqsJson: rawConfig.faqs,
        featuresJson: rawConfig.features,
        deliverySlotsJson: rawConfig.delivery.slots,
        storeLat: rawConfig.delivery.storeLat,
        storeLng: rawConfig.delivery.storeLng,
        freeDeliveryMinOrder: String(rawConfig.delivery.freeDeliveryMinOrder),
        defaultDeliveryFee: String(rawConfig.delivery.defaultDeliveryFee),
        taxRatePercent: String(rawConfig.delivery.taxRatePercent),
      })
      .returning();
    console.log('Seeded store:', store.name);
  }

  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@easanmart.com';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@12345';

  const [existingAdmin] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, adminEmail))
    .limit(1);

  if (!existingAdmin) {
    const passwordHash = await bcrypt.hash(adminPassword, 10);
    await db.insert(schema.users).values({
      storeId: store.id,
      name: 'Store Admin',
      email: adminEmail,
      phone: '8807099288',
      phoneVerified: true,
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    console.log(`Seeded admin user: ${adminEmail}`);
  }

  const staffEmail = process.env.SEED_STAFF_EMAIL || 'staff@easanmart.com';
  const staffPassword = process.env.SEED_STAFF_PASSWORD || 'Staff@12345';

  const [existingStaff] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, staffEmail))
    .limit(1);

  if (!existingStaff) {
    const staffPasswordHash = await bcrypt.hash(staffPassword, 10);
    await db.insert(schema.users).values({
      storeId: store.id,
      name: 'Dispatch Staff',
      email: staffEmail,
      phone: '9876543210',
      phoneVerified: true,
      passwordHash: staffPasswordHash,
      role: 'staff',
      isActive: true,
    });
    console.log(`Seeded staff user: ${staffEmail}`);
  }

  const defaultCategories = [
    {
      name: 'Fresh Vegetables & Fruits',
      slug: 'vegetables-fruits',
      imageUrl: 'https://images.unsplash.com/photo-1610832958506-aa56368176cf?w=300&auto=format&fit=crop',
      sortOrder: 1,
    },
    {
      name: 'Rice, Grains & Pulses',
      slug: 'rice-grains-pulses',
      imageUrl: 'https://images.unsplash.com/photo-1586201375761-83865001e31c?w=300&auto=format&fit=crop',
      sortOrder: 2,
    },
    {
      name: 'Dairy & Bakery',
      slug: 'dairy-bakery',
      imageUrl: 'https://images.unsplash.com/photo-1563636619-e9143da7973b?w=300&auto=format&fit=crop',
      sortOrder: 3,
    },
    {
      name: 'Snacks & Beverages',
      slug: 'snacks-beverages',
      imageUrl: 'https://images.unsplash.com/photo-1599490659213-e2b9527bd087?w=300&auto=format&fit=crop',
      sortOrder: 4,
    },
  ];

  const categoryMap = new Map<string, string>();
  for (const cat of defaultCategories) {
    const [existing] = await db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.slug, cat.slug))
      .limit(1);
    if (existing) {
      categoryMap.set(cat.slug, existing.id);
    } else {
      const [inserted] = await db
        .insert(schema.categories)
        .values({ ...cat, storeId: store.id })
        .returning();
      categoryMap.set(cat.slug, inserted.id);
    }
  }

  const sampleProducts = [
    {
      sku: 'GRO-101',
      slug: 'ponni-boiled-rice',
      name: 'Ponni Boiled Rice',
      categoryId: categoryMap.get('rice-grains-pulses') ?? null,
      description: 'Premium aged Ponni boiled rice ideal for everyday meals.',
      mrpPrice: '1500.00',
      sellingPrice: '1320.00',
      stock: 40,
      offerTag: '12% OFF',
      imagesJson: ['https://images.unsplash.com/photo-1586201375761-83865001e31c?w=600'],
      variants: [
        { label: '5 kg', sku: 'GRO-101-5KG', mrpPrice: '320.00', sellingPrice: '285.00', stock: 25 },
        { label: '25 kg', sku: 'GRO-101-25KG', mrpPrice: '1500.00', sellingPrice: '1320.00', stock: 15 },
      ],
    },
    {
      sku: 'VEG-201',
      slug: 'farm-fresh-tomatoes',
      name: 'Farm Fresh Tomatoes',
      categoryId: categoryMap.get('vegetables-fruits') ?? null,
      description: 'Locally sourced ripe red tomatoes.',
      mrpPrice: '45.00',
      sellingPrice: '34.00',
      stock: 100,
      offerTag: 'FRESH PICK',
      imagesJson: ['https://images.unsplash.com/photo-1546094096-0df4bcaaa337?w=600'],
      variants: [
        { label: '500 g', sku: 'VEG-201-500G', mrpPrice: '24.00', sellingPrice: '18.00', stock: 50 },
        { label: '1 kg', sku: 'VEG-201-1KG', mrpPrice: '45.00', sellingPrice: '34.00', stock: 50 },
      ],
    },
    {
      sku: 'DAI-301',
      slug: 'aavin-full-cream-milk',
      name: 'Fresh Full Cream Milk',
      categoryId: categoryMap.get('dairy-bakery') ?? null,
      description: 'Chilled farm-fresh full cream milk.',
      mrpPrice: '32.00',
      sellingPrice: '30.00',
      stock: 60,
      offerTag: null,
      imagesJson: ['https://images.unsplash.com/photo-1563636619-e9143da7973b?w=600'],
      variants: [],
    },
  ];

  for (const prod of sampleProducts) {
    const [existing] = await db
      .select()
      .from(schema.products)
      .where(eq(schema.products.slug, prod.slug))
      .limit(1);
    if (!existing) {
      const { variants, ...prodData } = prod;
      const [inserted] = await db
        .insert(schema.products)
        .values({ ...prodData, storeId: store.id })
        .returning();
      if (variants.length > 0) {
        await db.insert(schema.productVariants).values(
          variants.map((v) => ({
            ...v,
            productId: inserted.id,
          }))
        );
      }
    }
  }

  const defaultPincodes = [
    { pincode: '636102', areaName: 'Attur Town', deliveryFee: '20.00', estimatedTime: '30-45 mins' },
    { pincode: '636108', areaName: 'Thalaivasal', deliveryFee: '35.00', estimatedTime: '45-60 mins' },
    { pincode: '638001', areaName: 'Erode Central', deliveryFee: '30.00', estimatedTime: '45-60 mins' },
  ];

  for (const pin of defaultPincodes) {
    const [existing] = await db
      .select()
      .from(schema.serviceablePincodes)
      .where(eq(schema.serviceablePincodes.pincode, pin.pincode))
      .limit(1);
    if (!existing) {
      await db.insert(schema.serviceablePincodes).values({ ...pin, storeId: store.id });
    }
  }

  const [existingCoupon] = await db
    .select()
    .from(schema.coupons)
    .where(eq(schema.coupons.code, 'WELCOME10'))
    .limit(1);
  if (!existingCoupon) {
    await db.insert(schema.coupons).values({
      storeId: store.id,
      code: 'WELCOME10',
      discountType: 'percent',
      discountValue: '10.00',
      minOrderAmount: '200.00',
      isActive: true,
    });
  }

  console.log('Database seed complete.');
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
