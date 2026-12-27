import { useEffect, useCallback } from 'react';
import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { adminApi } from '../lib/adminApi';
import { useAuthStore } from '../store/useAuthStore';

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'export';
export type PermissionMatrix = Record<string, Record<PermissionAction, boolean>>;

interface AdminPermissionState {
  userId: string | null;
  role: string;
  roleDisplayName: string;
  permissions: PermissionMatrix;
  loading: boolean;
  initialized: boolean;
  fetchPermissions: (force?: boolean) => Promise<void>;
  reset: () => void;
}

const usePermissionStore = create<AdminPermissionState>((set, get) => ({
  userId: null,
  role: 'customer',
  roleDisplayName: 'Customer',
  permissions: {},
  loading: false,
  initialized: false,
  fetchPermissions: async (force = false) => {
    const authUser = useAuthStore.getState().user;
    if (!authUser) return;
    if (!force && get().initialized && get().userId === authUser.id) return;

    set({ loading: true });
    try {
      const res = await adminApi.get('/staff/me');
      if (res?.success) {
        set({
          userId: authUser.id,
          role: res.role || useAuthStore.getState().profile?.role || 'customer',
          roleDisplayName: res.roleDisplayName || res.role || 'Staff',
          permissions: res.permissions || {},
          loading: false,
          initialized: true,
        });
      } else {
        set({ loading: false, initialized: true });
      }
    } catch {
      set({
        userId: authUser.id,
        role: useAuthStore.getState().profile?.role || 'customer',
        loading: false,
        initialized: true,
      });
    }
  },
  reset: () =>
    set({
      userId: null,
      role: 'customer',
      roleDisplayName: 'Customer',
      permissions: {},
      loading: false,
      initialized: false,
    }),
}));

let activePermissionChannel: ReturnType<typeof supabase.channel> | null = null;
let subscriberCount = 0;

export function useAdminPermissions() {
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const { role, roleDisplayName, permissions, loading, initialized, fetchPermissions, reset } =
    usePermissionStore();

  useEffect(() => {
    if (!user) {
      reset();
      return;
    }

    void fetchPermissions();
    subscriberCount += 1;

    if (!activePermissionChannel) {
      activePermissionChannel = supabase
        .channel('oda_admin_rbac_sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_role_permissions' }, () => {
          void fetchPermissions(true);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_user_permissions' }, () => {
          void fetchPermissions(true);
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${user.id}` }, () => {
          void fetchPermissions(true);
        })
        .subscribe();
    }

    return () => {
      subscriberCount = Math.max(0, subscriberCount - 1);
      if (subscriberCount === 0 && activePermissionChannel) {
        supabase.removeChannel(activePermissionChannel);
        activePermissionChannel = null;
      }
    };
  }, [user?.id, fetchPermissions, reset]);

  const effectiveRole = role && role !== 'customer' ? role : profile?.role || 'customer';

  const can = useCallback(
    (moduleKey: string, action: PermissionAction = 'view'): boolean => {
      if (effectiveRole === 'super_admin' || effectiveRole === 'admin') {
        return true;
      }
      const mod = permissions?.[moduleKey];
      if (!mod) {
        // Basic navigation compatibility prior to full fetch hydration
        return false;
      }
      return Boolean(mod[action]);
    },
    [effectiveRole, permissions]
  );

  const refresh = useCallback(() => fetchPermissions(true), [fetchPermissions]);

  return {
    role: effectiveRole,
    roleDisplayName,
    permissions,
    loading,
    initialized,
    can,
    refresh,
  };
}
