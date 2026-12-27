import { SupabaseClient } from '@supabase/supabase-js';

export const ADMIN_STAFF_ROLES = [
  'super_admin',
  'admin',
  'manager',
  'cashier',
  'warehouse_staff',
  'support_agent',
  'moderator',
  'content_manager'
] as const;

export type StaffRoleKey = (typeof ADMIN_STAFF_ROLES)[number];

export const RBAC_MODULES = [
  'dashboard',
  'orders',
  'products',
  'inventory',
  'customers',
  'marketing',
  'flash_sales',
  'finance',
  'staff',
  'delivery',
  'support',
  'settings',
  'audit',
  'security'
] as const;

export type RbacModule = (typeof RBAC_MODULES)[number];

export type PermissionAction =
  | 'view'
  | 'create'
  | 'edit'
  | 'delete'
  | 'export'
  | 'manage_sensitive';

export interface ModulePermissionSet {
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
  export: boolean;
  manage_sensitive: boolean;
}

export type PermissionMatrix = Record<string, ModulePermissionSet>;

export interface StaffRoleDefinition {
  role_key: string;
  display_name: string;
  description: string;
  hierarchy_level: number;
  is_system: boolean;
}

export const ROLE_HIERARCHY: Record<string, number> = {
  super_admin: 100,
  admin: 90,
  manager: 70,
  cashier: 50,
  warehouse_staff: 50,
  support_agent: 40,
  moderator: 40,
  content_manager: 40,
  delivery_personnel: 20,
  seller: 10,
  buyer: 5,
  customer: 5
};

export const DEFAULT_ROLE_DEFINITIONS: StaffRoleDefinition[] = [
  { role_key: 'super_admin', display_name: 'Super Administrator', description: 'Full unrestricted control across all modules, security, and staff roles.', hierarchy_level: 100, is_system: true },
  { role_key: 'admin', display_name: 'Administrator', description: 'Full operational access across commerce, finance, marketing, and staff management.', hierarchy_level: 90, is_system: true },
  { role_key: 'manager', display_name: 'Operations Manager', description: 'Manages orders, inventory, deliveries, marketing campaigns, and daily operations.', hierarchy_level: 70, is_system: true },
  { role_key: 'cashier', display_name: 'Cashier / Payments', description: 'Handles orders, payment verification, refunds, and financial summaries.', hierarchy_level: 50, is_system: true },
  { role_key: 'warehouse_staff', display_name: 'Warehouse & Inventory', description: 'Manages stock counts, inventory adjustments, warehouses, and dispatch.', hierarchy_level: 50, is_system: true },
  { role_key: 'support_agent', display_name: 'Customer Support Agent', description: 'Handles support tickets, order status tracking, and customer inquiries.', hierarchy_level: 40, is_system: true },
  { role_key: 'moderator', display_name: 'Catalog Moderator', description: 'Reviews products, categories, customer reviews, and moderation queues.', hierarchy_level: 40, is_system: true },
  { role_key: 'content_manager', display_name: 'Content & Storefront Manager', description: 'Manages homepage banners, featured sections, and promotional campaigns.', hierarchy_level: 40, is_system: true }
];

const EMPTY_PERM: ModulePermissionSet = {
  view: false,
  create: false,
  edit: false,
  delete: false,
  export: false,
  manage_sensitive: false
};

const FULL_PERM: ModulePermissionSet = {
  view: true,
  create: true,
  edit: true,
  delete: true,
  export: true,
  manage_sensitive: true
};

export function getDefaultPermissionsForRole(roleKey: string): PermissionMatrix {
  const matrix: PermissionMatrix = {};
  for (const mod of RBAC_MODULES) {
    if (roleKey === 'super_admin') {
      matrix[mod] = { ...FULL_PERM };
    } else if (roleKey === 'admin') {
      matrix[mod] = {
        view: true,
        create: true,
        edit: true,
        delete: mod !== 'audit' && mod !== 'security',
        export: true,
        manage_sensitive: mod !== 'security'
      };
    } else if (roleKey === 'manager') {
      matrix[mod] = {
        view: mod !== 'security',
        create: !['staff', 'audit', 'security', 'settings'].includes(mod),
        edit: !['staff', 'audit', 'security'].includes(mod),
        delete: ['marketing', 'flash_sales', 'products'].includes(mod),
        export: true,
        manage_sensitive: false
      };
    } else if (roleKey === 'cashier') {
      matrix[mod] = {
        ...EMPTY_PERM,
        view: ['dashboard', 'orders', 'finance', 'delivery'].includes(mod),
        create: ['orders', 'finance'].includes(mod),
        edit: ['orders', 'finance'].includes(mod),
        export: ['orders', 'finance'].includes(mod)
      };
    } else if (roleKey === 'warehouse_staff') {
      matrix[mod] = {
        ...EMPTY_PERM,
        view: ['dashboard', 'inventory', 'products', 'orders', 'delivery'].includes(mod),
        create: ['inventory', 'products'].includes(mod),
        edit: ['inventory', 'products', 'orders'].includes(mod)
      };
    } else if (roleKey === 'support_agent') {
      matrix[mod] = {
        ...EMPTY_PERM,
        view: ['dashboard', 'support', 'orders', 'customers', 'delivery'].includes(mod),
        create: mod === 'support',
        edit: ['support', 'orders'].includes(mod)
      };
    } else if (roleKey === 'moderator') {
      matrix[mod] = {
        ...EMPTY_PERM,
        view: ['dashboard', 'products', 'customers', 'support'].includes(mod),
        edit: ['products', 'customers'].includes(mod)
      };
    } else if (roleKey === 'content_manager') {
      matrix[mod] = {
        ...EMPTY_PERM,
        view: ['dashboard', 'marketing', 'flash_sales', 'products'].includes(mod),
        create: ['marketing', 'flash_sales'].includes(mod),
        edit: ['marketing', 'flash_sales', 'products'].includes(mod)
      };
    } else {
      matrix[mod] = { ...EMPTY_PERM };
    }
  }
  return matrix;
}

export interface StaffUserContext {
  userId: string;
  email: string;
  name: string;
  role: string;
  status: string;
  isDeleted: boolean;
  permissions: PermissionMatrix;
  hasUserOverrides: boolean;
}

export function isStaffRole(role: string | null | undefined): boolean {
  return Boolean(role && (ADMIN_STAFF_ROLES as readonly string[]).includes(String(role).toLowerCase()));
}

export async function resolveStaffUserContext(
  supabase: SupabaseClient,
  userId: string,
  fallbackEmail?: string
): Promise<StaffUserContext | null> {
  const { data: profile, error: profErr } = await supabase
    .from('profiles')
    .select('id, email, first_name, last_name, role, status, is_deleted')
    .eq('id', userId)
    .maybeSingle();

  let cleanProfile = profile;
  if (profErr && /status|is_deleted/i.test(profErr.message || '')) {
    const fallbackRes = await supabase
      .from('profiles')
      .select('id, email, first_name, last_name, role')
      .eq('id', userId)
      .maybeSingle();
    cleanProfile = fallbackRes.data as any;
  }

  if (!cleanProfile) return null;

  const role = String(cleanProfile.role || 'customer').toLowerCase();
  const status = String((cleanProfile as any).status || 'active').toLowerCase();
  const isDeleted = Boolean((cleanProfile as any).is_deleted);
  const name =
    [cleanProfile.first_name, cleanProfile.last_name].filter(Boolean).join(' ').trim() ||
    cleanProfile.email ||
    fallbackEmail ||
    'Staff Member';

  const matrix = getDefaultPermissionsForRole(role);

  // Merge DB role permissions (except super_admin stays full access)
  if (role !== 'super_admin' && isStaffRole(role)) {
    try {
      const { data: rolePerms, error: rpErr } = await supabase
        .from('staff_role_permissions')
        .select('module, can_view, can_create, can_edit, can_delete, can_export, can_manage_sensitive')
        .eq('role_key', role);

      if (!rpErr && Array.isArray(rolePerms)) {
        for (const row of rolePerms) {
          matrix[row.module] = {
            view: Boolean(row.can_view),
            create: Boolean(row.can_create),
            edit: Boolean(row.can_edit),
            delete: Boolean(row.can_delete),
            export: Boolean(row.can_export),
            manage_sensitive: Boolean(row.can_manage_sensitive)
          };
        }
      }
    } catch {
      // Fallback safely to defaults if table hasn't been migrated yet
    }
  }

  // Merge per-user overrides
  let hasUserOverrides = false;
  if (role !== 'super_admin' && isStaffRole(role)) {
    try {
      const { data: userPerms, error: upErr } = await supabase
        .from('staff_user_permissions')
        .select('module, can_view, can_create, can_edit, can_delete, can_export, can_manage_sensitive')
        .eq('user_id', userId);

      if (!upErr && Array.isArray(userPerms) && userPerms.length > 0) {
        hasUserOverrides = true;
        for (const row of userPerms) {
          matrix[row.module] = {
            view: Boolean(row.can_view),
            create: Boolean(row.can_create),
            edit: Boolean(row.can_edit),
            delete: Boolean(row.can_delete),
            export: Boolean(row.can_export),
            manage_sensitive: Boolean(row.can_manage_sensitive)
          };
        }
      }
    } catch {
      // Ignore if table not yet migrated
    }
  }

  return {
    userId,
    email: cleanProfile.email || fallbackEmail || '',
    name,
    role,
    status,
    isDeleted,
    permissions: matrix,
    hasUserOverrides
  };
}

export function hasModulePermission(
  ctx: StaffUserContext | null,
  module: RbacModule | string,
  action: PermissionAction
): boolean {
  if (!ctx) return false;
  if (ctx.isDeleted || ctx.status !== 'active') return false;
  if (!isStaffRole(ctx.role)) return false;
  if (ctx.role === 'super_admin') return true;
  const modPerms = ctx.permissions[module];
  if (!modPerms) return false;
  return Boolean(modPerms[action]);
}

export function assertCanModifyStaffTarget(
  actor: StaffUserContext,
  targetRole: string,
  targetUserId?: string,
  proposedRole?: string
): { allowed: boolean; reason?: string } {
  if (actor.role === 'super_admin') {
    if (targetUserId && targetUserId === actor.userId && proposedRole && proposedRole !== 'super_admin') {
      return { allowed: false, reason: 'You cannot demote your own Super Admin role.' };
    }
    return { allowed: true };
  }

  if (targetRole === 'super_admin') {
    return { allowed: false, reason: 'Only a Super Administrator can modify a Super Administrator account.' };
  }

  if (proposedRole === 'super_admin') {
    return { allowed: false, reason: 'Privilege escalation denied: only a Super Administrator can assign the Super Admin role.' };
  }

  const actorLevel = ROLE_HIERARCHY[actor.role] || 0;
  const targetLevel = ROLE_HIERARCHY[targetRole] || 0;
  const proposedLevel = proposedRole ? ROLE_HIERARCHY[proposedRole] || 0 : 0;

  if (targetLevel >= actorLevel && targetUserId !== actor.userId) {
    return { allowed: false, reason: 'You cannot modify a staff account with equal or higher privilege.' };
  }

  if (proposedLevel > actorLevel) {
    return { allowed: false, reason: 'You cannot assign a role higher than your own.' };
  }

  return { allowed: true };
}
