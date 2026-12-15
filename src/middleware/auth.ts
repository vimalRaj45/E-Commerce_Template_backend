import type { FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { hasAnyPermission, type Permission, type Role } from '../shared/index.js';
import { getDb, schema } from '../db/index.js';

export interface JwtPayload {
  sub: string;
  storeId: string;
  role: Role;
  email: string;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
    const db = getDb();
    const [user] = await db
      .select({ id: schema.users.id, isActive: schema.users.isActive, role: schema.users.role })
      .from(schema.users)
      .where(eq(schema.users.id, request.user.sub))
      .limit(1);

    if (!user || !user.isActive) {
      return reply.status(401).send({ error: 'Account is inactive or not found' });
    }
    request.user.role = user.role;
  } catch {
    return reply.status(401).send({ error: 'Unauthorized: invalid or expired token' });
  }
}

export function requirePermissions(...permissions: Permission[]) {
  return async function permissionGuard(request: FastifyRequest, reply: FastifyReply) {
    if (!request.user) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    if (!hasAnyPermission(request.user.role, permissions)) {
      return reply.status(403).send({
        error: 'Forbidden: insufficient permissions',
        required: permissions,
      });
    }
  };
}

export function requireRoles(...roles: Role[]) {
  return async function roleGuard(request: FastifyRequest, reply: FastifyReply) {
    if (!request.user) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    if (!roles.includes(request.user.role)) {
      return reply.status(403).send({ error: 'Forbidden: role not permitted' });
    }
  };
}
