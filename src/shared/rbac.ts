export const ROLES = ['customer', 'staff', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'store:read',
  'store:write',
  'products:read',
  'products:write',
  'categories:write',
  'coupons:write',
  'pincodes:write',
  'uploads:write',
  'orders:read_own',
  'orders:create',
  'orders:cancel_own',
  'orders:read_all',
  'orders:update_status',
  'orders:assign_delivery',
  'orders:refund',
  'inventory:update_stock',
  'users:read_all',
  'users:manage_roles',
  'audit:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [
    'store:read',
    'products:read',
    'orders:read_own',
    'orders:create',
    'orders:cancel_own',
  ],
  staff: [
    'store:read',
    'products:read',
    'orders:read_own',
    'orders:create',
    'orders:cancel_own',
    'orders:read_all',
    'orders:update_status',
    'orders:assign_delivery',
    'inventory:update_stock',
  ],
  admin: [...PERMISSIONS],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function hasAnyPermission(role: Role, permissions: readonly Permission[]): boolean {
  return permissions.some((p) => hasPermission(role, p));
}
