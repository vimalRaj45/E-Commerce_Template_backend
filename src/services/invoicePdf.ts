import PDFDocument from 'pdfkit';

export interface InvoiceOrderItem {
  productNameSnapshot: string;
  variantLabelSnapshot?: string | null;
  unitPrice: string;
  quantity: number;
  lineTotal: string;
  imageUrl?: string | null;
}

export interface InvoiceAddressSnapshot {
  recipientName?: string;
  phone?: string;
  addressLine?: string;
  landmark?: string;
  city?: string;
  state?: string;
  pincode?: string;
}

export interface InvoiceOrderData {
  orderNumber: string;
  createdAt: Date | string;
  status: string;
  fulfillmentType: string;
  paymentMethod: string;
  paymentStatus: string;
  subtotal: string;
  discount: string;
  deliveryFee: string;
  taxAmount: string;
  total: string;
  addressSnapshotJson?: InvoiceAddressSnapshot | null;
  customerName: string;
  customerEmail: string;
  customerPhone?: string | null;
  items: InvoiceOrderItem[];
}

export interface InvoiceStoreData {
  name: string;
  tagline?: string | null;
  logoUrl?: string | null;
  supportPhone?: string | null;
  supportEmail?: string | null;
  currencySymbol?: string;
  primaryColor?: string | null;
}

async function fetchImageBuffer(url?: string | null): Promise<Buffer | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!/(png|jpe?g)/i.test(contentType)) return null;
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  } catch {
    return null;
  }
}

export async function generateInvoicePdfBuffer(
  order: InvoiceOrderData,
  store: InvoiceStoreData
): Promise<Buffer> {
  const logoBuf = await fetchImageBuffer(store.logoUrl);
  const itemImages = await Promise.all(order.items.map((it) => fetchImageBuffer(it.imageUrl)));

  // Standard Helvetica does not support the Unicode ₹ glyph cleanly across Linux/Render
  const rawSym = store.currencySymbol || '₹';
  const cur = rawSym === '₹' ? 'Rs. ' : `${rawSym} `;
  const dark = '#111827';
  const muted = '#4B5563';
  const green = '#16A34A';
  const border = '#E5E7EB';

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width;
    const left = 40;
    const right = pageW - 40;
    const contentW = right - left;

    // ─── HEADER: Logo + Store Name (Left) | Invoice Pill & Meta (Right) ───
    let headerTextX = left;
    if (logoBuf) {
      try {
        doc.image(logoBuf, left, 38, { fit: [64, 64] });
        headerTextX = left + 74;
      } catch {
        headerTextX = left;
      }
    }

    doc
      .fillColor(dark)
      .font('Helvetica-Bold')
      .fontSize(20)
      .text(store.name.toUpperCase(), headerTextX, 44, { width: 220 });

    if (store.tagline) {
      doc
        .fillColor(muted)
        .font('Helvetica-Oblique')
        .fontSize(9.5)
        .text(store.tagline, headerTextX, 72, { width: 220 });
    }

    // Vertical divider in header
    doc.moveTo(325, 40).lineTo(325, 108).lineWidth(1).strokeColor(border).stroke();

    // "Order Invoice" pill badge
    doc.roundedRect(355, 40, 175, 28, 14).fill(dark);
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(12)
      .text('Order Invoice', 355, 47, { width: 175, align: 'center' });

    const orderDate = new Date(order.createdAt).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

    doc.fillColor(muted).font('Helvetica-Bold').fontSize(9.5).text('Invoice No :', 355, 76);
    doc.fillColor(dark).font('Helvetica-Bold').fontSize(9.5).text(order.orderNumber, 422, 76);

    doc.fillColor(muted).font('Helvetica').fontSize(9.5).text('Order Date :', 355, 92);
    doc.fillColor(dark).font('Helvetica').fontSize(9.5).text(orderDate, 422, 92);

    const statusLabel = order.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    doc.fillColor(muted).font('Helvetica').fontSize(9.5).text('Order Status :', 355, 108);
    doc.roundedRect(425, 105, 86, 16, 8).fill(order.status === 'delivered' ? green : '#2563EB');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(statusLabel, 425, 109, { width: 86, align: 'center' });

    // Horizontal divider
    doc.moveTo(left, 132).lineTo(right, 132).lineWidth(1).strokeColor(border).stroke();

    // ─── CUSTOMER DETAILS & DELIVERY ADDRESS ───
    let y = 148;
    doc.fillColor(dark).font('Helvetica-Bold').fontSize(12).text('Customer Details', left, y);
    doc.fillColor(dark).font('Helvetica-Bold').fontSize(12).text('Delivery Address', 330, y);

    y += 22;
    const addr = order.addressSnapshotJson;
    const custPhone = order.customerPhone || addr?.phone || '-';

    doc.font('Helvetica').fontSize(10).fillColor(muted).text('Name', left, y);
    doc.font('Helvetica-Bold').fillColor(dark).text(`:  ${order.customerName}`, left + 45, y);

    doc.font('Helvetica').fillColor(muted).text('Email', left, y + 16);
    doc.font('Helvetica').fillColor(dark).text(`:  ${order.customerEmail}`, left + 45, y + 16);

    doc.font('Helvetica').fillColor(muted).text('Phone', left, y + 32);
    doc.font('Helvetica').fillColor(dark).text(`:  ${custPhone}`, left + 45, y + 32);

    // Vertical divider
    doc.moveTo(310, 146).lineTo(310, y + 50).lineWidth(1).strokeColor(border).stroke();

    if (order.fulfillmentType === 'pickup' || !addr) {
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor(dark)
        .text('Store Pickup (In-store collection)', 330, y, { width: 210 });
    } else {
      const addressStr = [
        addr.addressLine,
        addr.landmark,
        `${addr.city || ''}${addr.pincode ? ` - ${addr.pincode}` : ''}`,
        addr.state ? `${addr.state}, India` : '',
      ]
        .filter(Boolean)
        .join(',\n');
      doc.font('Helvetica').fontSize(10).fillColor(dark).text(addressStr, 330, y, { width: 215 });
    }

    // ─── ITEMS TABLE ───
    y = 228;
    doc.roundedRect(left, y, contentW, 28, 6).fill(dark);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10);
    doc.text('#', left + 12, y + 9, { width: 24 });
    doc.text('Product', left + 48, y + 9, { width: 220 });
    doc.text('Qty', left + 290, y + 9, { width: 45, align: 'center' });
    doc.text('Unit Price', left + 345, y + 9, { width: 80, align: 'right' });
    doc.text('Total', left + 435, y + 9, { width: 70, align: 'right' });

    y += 30;
    order.items.forEach((item, idx) => {
      if (y > 660) {
        doc.addPage();
        y = 48;
      }
      const rowH = 44;
      doc.roundedRect(left, y, contentW, rowH, 4).lineWidth(0.7).strokeColor(border).stroke();

      doc
        .fillColor(dark)
        .font('Helvetica')
        .fontSize(10)
        .text(String(idx + 1), left + 12, y + 16, { width: 24 });

      const thumb = itemImages[idx];
      if (thumb) {
        try {
          doc.image(thumb, left + 42, y + 6, { fit: [32, 32] });
        } catch {
          // ignore invalid image
        }
      }

      const nameX = thumb ? left + 82 : left + 48;
      doc
        .fillColor(dark)
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(item.productNameSnapshot, nameX, y + 10, { width: 195, ellipsis: true });

      if (item.variantLabelSnapshot) {
        doc
          .fillColor(muted)
          .font('Helvetica')
          .fontSize(8.5)
          .text(`(${item.variantLabelSnapshot})`, nameX, y + 24, { width: 195, ellipsis: true });
      }

      doc
        .fillColor(dark)
        .font('Helvetica')
        .fontSize(10)
        .text(String(item.quantity), left + 290, y + 16, { width: 45, align: 'center' });
      doc.text(`${cur}${Number(item.unitPrice).toFixed(2)}`, left + 345, y + 16, {
        width: 80,
        align: 'right',
      });
      doc.text(`${cur}${Number(item.lineTotal).toFixed(2)}`, left + 435, y + 16, {
        width: 70,
        align: 'right',
      });

      y += rowH + 6;
    });

    // ─── TOTALS BLOCK ───
    y += 8;
    const labelX = 340;
    const valX = 445;

    doc.fillColor(muted).font('Helvetica').fontSize(10).text('Subtotal', labelX, y);
    doc.fillColor(dark).text(`:  ${cur}${Number(order.subtotal).toFixed(2)}`, valX, y, {
      width: 100,
      align: 'right',
    });
    y += 17;

    if (Number(order.discount) > 0) {
      doc.fillColor(muted).text('Discount', labelX, y);
      doc.fillColor(green).font('Helvetica-Bold').text(`:  -${cur}${Number(order.discount).toFixed(2)}`, valX, y, {
        width: 100,
        align: 'right',
      });
      y += 17;
    }

    doc.fillColor(muted).font('Helvetica').text('Delivery Charges', labelX, y);
    doc.fillColor(dark).text(`:  ${cur}${Number(order.deliveryFee).toFixed(2)}`, valX, y, {
      width: 100,
      align: 'right',
    });
    y += 17;

    if (Number(order.taxAmount) > 0) {
      doc.fillColor(muted).text('Tax', labelX, y);
      doc.fillColor(dark).text(`:  ${cur}${Number(order.taxAmount).toFixed(2)}`, valX, y, {
        width: 100,
        align: 'right',
      });
      y += 17;
    }

    y += 4;
    doc.roundedRect(330, y, 225, 28, 14).fill(dark);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(12);
    doc.text('Grand Total :', 346, y + 8);
    doc.text(`${cur}${Number(order.total).toFixed(2)}`, 430, y + 8, { width: 110, align: 'right' });

    // ─── THANK YOU & SUPPORT FOOTER ───
    const footerY = Math.max(y + 56, 620);
    doc
      .fillColor(dark)
      .font('Helvetica-BoldOblique')
      .fontSize(24)
      .text('Thank You!', left, footerY, { width: contentW, align: 'center' });
    doc
      .font('Helvetica-Oblique')
      .fontSize(12)
      .text(`for shopping with ${store.name}`, left, footerY + 30, {
        width: contentW,
        align: 'center',
      });

    doc
      .fillColor(muted)
      .font('Helvetica')
      .fontSize(9.5)
      .text('We hope you love your purchase! Come back again for more goodness.', left, footerY + 54, {
        width: contentW,
        align: 'center',
      });

    // Support bar
    const barY = footerY + 80;
    doc.roundedRect(left, barY, contentW, 34, 8).fill('#F3F4F6');
    doc.fillColor(dark).font('Helvetica-Bold').fontSize(8.5);
    doc.text(`Need Help? ${store.supportPhone || '+91 98765 43210'}`, left + 12, barY + 12, {
      width: 165,
    });
    doc.font('Helvetica').text(store.supportEmail || 'support@store.com', left + 190, barY + 12, {
      width: 175,
    });
    doc.text(`${store.name}`, left + 380, barY + 12, {
      width: 120,
      align: 'right',
    });

    // Bottom dark brand strip
    doc.rect(0, doc.page.height - 46, pageW, 46).fill(dark);
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(store.name.toUpperCase(), 0, doc.page.height - 34, {
        width: pageW,
        align: 'center',
      });
    doc
      .fillColor('#D1D5DB')
      .font('Helvetica-Oblique')
      .fontSize(8.5)
      .text(store.tagline || 'Your Trusted Online Store', 0, doc.page.height - 19, {
        width: pageW,
        align: 'center',
      });

    doc.end();
  });
}
