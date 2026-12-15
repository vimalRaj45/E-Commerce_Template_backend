import { getEnv } from '../config/env.js';

interface SendEmailParams {
  toEmail: string;
  toName?: string;
  subject: string;
  htmlContent: string;
  attachments?: Array<{ name: string; content: string }>;
}

export async function sendBrevoEmail(params: SendEmailParams): Promise<boolean> {
  const env = getEnv();
  if (!env.BREVO_API_KEY || !env.BREVO_SENDER) {
    console.warn('[Brevo] Skipping email (BREVO_API_KEY or BREVO_SENDER not configured):', params.subject);
    return false;
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': env.BREVO_API_KEY,
    },
    body: JSON.stringify({
      sender: {
        name: env.BREVO_SENDER_NAME,
        email: env.BREVO_SENDER,
      },
      to: [
        {
          email: params.toEmail,
          name: params.toName || params.toEmail,
        },
      ],
      subject: params.subject,
      htmlContent: params.htmlContent,
      ...(params.attachments && params.attachments.length > 0
        ? { attachment: params.attachments }
        : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error('[Brevo] Failed to send email:', res.status, errText);
    return false;
  }
  return true;
}

export async function sendOrderStatusEmail(opts: {
  toEmail: string;
  toName: string;
  storeName: string;
  orderNumber: string;
  status: string;
  total: string;
  currencySymbol: string;
  trackingNote?: string | null;
  pdfAttachment?: { name: string; content: string };
}) {
  const statusLabels: Record<string, string> = {
    processing: 'Order Confirmed & Processing',
    packed: 'Your Order is Packed & Ready',
    out_for_delivery: 'Your Order is Out for Delivery',
    delivered: 'Your Order Has Been Delivered',
    cancelled: 'Your Order Has Been Cancelled',
  };

  const heading = statusLabels[opts.status] ?? `Order Update: ${opts.status}`;
  return sendBrevoEmail({
    toEmail: opts.toEmail,
    toName: opts.toName,
    subject: `${opts.storeName} - ${heading} (#${opts.orderNumber})`,
    attachments: opts.pdfAttachment ? [opts.pdfAttachment] : undefined,
    htmlContent: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
        <h2 style="color:#111827;margin-bottom:8px;">${heading}</h2>
        <p style="color:#4b5563;">Hi ${opts.toName},</p>
        <p style="color:#4b5563;">Your order <strong>#${opts.orderNumber}</strong> (${opts.currencySymbol}${opts.total}) is now <strong>${opts.status.replace(/_/g, ' ')}</strong>.</p>
        ${opts.pdfAttachment ? `<p style="color:#166534;background:#f0fdf4;padding:10px 12px;border-radius:8px;font-size:13px;"><strong>Invoice Attached:</strong> Please find your official PDF invoice attached to this email.</p>` : ''}
        ${opts.trackingNote ? `<p style="color:#374151;background:#f3f4f6;padding:12px;border-radius:8px;"><strong>Delivery Note:</strong> ${opts.trackingNote}</p>` : ''}
        <p style="color:#6b7280;font-size:13px;margin-top:24px;">Thank you for shopping with ${opts.storeName}.</p>
      </div>
    `,
  });
}
