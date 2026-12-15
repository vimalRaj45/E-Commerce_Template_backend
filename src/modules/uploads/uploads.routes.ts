import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermissions } from '../../middleware/auth.js';
import { createPresignedUploadUrl, uploadBufferToS3 } from '../../services/s3.js';

const presignSchema = z.object({
  folder: z.enum(['products', 'categories', 'branding']).default('products'),
  contentType: z.string().regex(/^image\/(jpeg|png|webp|gif|svg\+xml)$/),
  extension: z.string().min(2).max(10),
});

const directUploadSchema = presignSchema.extend({
  base64Data: z.string().min(1),
});

export async function uploadsRoutes(app: FastifyInstance) {
  app.post(
    '/admin/presign',
    { preHandler: [authenticate, requirePermissions('uploads:write')] },
    async (request, reply) => {
      const body = presignSchema.parse(request.body);
      try {
        const result = await createPresignedUploadUrl(body);
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'S3 upload error';
        return reply.status(501).send({ error: message });
      }
    }
  );

  // Server-proxied S3 upload (avoids browser CORS issues on S3 buckets)
  app.post(
    '/admin/direct',
    {
      bodyLimit: 10 * 1024 * 1024,
      preHandler: [authenticate, requirePermissions('uploads:write')],
    },
    async (request, reply) => {
      const body = directUploadSchema.parse(request.body);
      try {
        const cleanBase64 = body.base64Data.replace(/^data:[^;]+;base64,/, '');
        const buffer = Buffer.from(cleanBase64, 'base64');
        request.log.info(
          {
            folder: body.folder,
            contentType: body.contentType,
            extension: body.extension,
            bytes: buffer.byteLength,
          },
          '[Uploads] Starting direct S3 upload'
        );
        if (buffer.byteLength > 5 * 1024 * 1024) {
          request.log.warn({ bytes: buffer.byteLength }, '[Uploads] Rejected image > 5 MB');
          return reply.status(413).send({ error: 'Image size must be 5 MB or less' });
        }
        const result = await uploadBufferToS3({
          folder: body.folder,
          contentType: body.contentType,
          extension: body.extension,
          buffer,
        });
        request.log.info({ key: result.key, publicUrl: result.publicUrl }, '[Uploads] S3 upload succeeded');
        return result;
      } catch (err) {
        request.log.error({ err }, '[Uploads] Direct S3 upload failed');
        const message = err instanceof Error ? err.message : 'S3 upload error';
        return reply.status(501).send({ error: message });
      }
    }
  );
}
