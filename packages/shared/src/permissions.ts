export const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'workspace:read',
  'workspace:update',
  'workspace:delete',
  'members:manage',
  'records:read',
  'records:write',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const viewer: Permission[] = ['workspace:read', 'records:read'];
const editor: Permission[] = [...viewer, 'records:write'];
const admin: Permission[] = [...editor, 'workspace:update', 'members:manage'];
const matrix: Record<Role, ReadonlySet<Permission>> = {
  viewer: new Set(viewer),
  editor: new Set(editor),
  admin: new Set(admin),
  owner: new Set(PERMISSIONS),
};

/** The one place that decides what a workspace role may do. The API enforces it; the UI only mirrors it. */
export const can = (role: Role, permission: Permission) => matrix[role].has(permission);
