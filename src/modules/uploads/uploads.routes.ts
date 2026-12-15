import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermissions } from '../../middleware/auth.js';
import { createPresignedUploadUrl } from '../../services/s3.js';

const presignSchema = z.object({
  folder: z.enum(['products', 'categories', 'branding']).default('products'),
  contentType: z.string().regex(/^image\/(jpeg|png|webp|gif|svg\+xml)$/),
  extension: z.string().min(2).max(10),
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
}
