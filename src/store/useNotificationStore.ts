import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { parseOrderIdFromNotification } from '../services/notificationService';
import { notify } from '../lib/notify';
import { handleAppError, logClientDeveloperError, notifyAppError } from '../lib/errorHandling';

export interface AppNotification {
  id: string;
  user_id: string;
  order_id?: string | null;
  type?: string | null;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

interface NotificationStoreState {
  notifications: AppNotification[];
  unreadCount: number;
  loading: boolean;
  error: string | null;
  currentUserId: string | null;

  fetchNotifications: (userId: string) => Promise<void>;
  markAsRead: (id: string) => Promise<void>;
  markAllAsRead: (userId: string, ids?: string[]) => Promise<void>;
  deleteNotification: (id: string) => Promise<void>;
  addNotification: (notification: AppNotification, showToast?: boolean) => void;
  setupRealtimeSubscription: (userId: string) => () => void;
  reset: () => void;
}

async function getNotificationAuthHeaders(): Promise<Record<string, string> | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return null;
    return {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
  } catch {
    return null;
  }
}

function formatNotificationsRows(rows: any[]): AppNotification[] {
  return (rows || []).map((row: any) => ({
    id: row.id,
    user_id: row.user_id,
    order_id: parseOrderIdFromNotification(row),
    type: row.type,
    title: row.title,
    message: row.message,
    is_read: row.is_read !== undefined ? Boolean(row.is_read) : Boolean(row.read),
    created_at: row.created_at || new Date().toISOString()
  }));
}

export const useNotificationStore = create<NotificationStoreState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  loading: false,
  error: null,
  currentUserId: null,

  fetchNotifications: async (userId: string) => {
    if (!userId) {
      set({ notifications: [], unreadCount: 0, loading: false, error: null, currentUserId: null });
      return;
    }

    set({ loading: true, error: null, currentUserId: userId });

    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(50);

      let rows: any[] | null = !error ? data || [] : null;
      let unresolvedError: any = error;

      if (error) {
        try {
          const headers = await getNotificationAuthHeaders();
          if (headers) {
            const fallbackRes = await fetch('/api/notifications/mine', { headers });
            if (fallbackRes.ok) {
              const fallbackJson = await fallbackRes.json().catch(() => null);
              if (fallbackJson?.success && Array.isArray(fallbackJson.notifications)) {
                rows = fallbackJson.notifications;
                unresolvedError = null;
              }
            }
          }
        } catch {
          // Keep original error if fallback fails
        }
      }

      if (unresolvedError || !rows) {
        const normalized = handleAppError(unresolvedError || new Error('Failed to load notifications'), {
          operation: 'notification',
          fallbackMessage: 'Unable to load notifications. Please try again.',
        });
        set({ error: normalized.customerMessage, loading: false });
        return;
      }

      const formatted = formatNotificationsRows(rows);
      const unreadCount = formatted.filter((n: AppNotification) => !n.is_read).length;

      set({
        notifications: formatted,
        unreadCount,
        loading: false,
        error: null
      });
    } catch (err: any) {
      try {
        const headers = await getNotificationAuthHeaders();
        if (headers) {
          const fallbackRes = await fetch('/api/notifications/mine', { headers });
          if (fallbackRes.ok) {
            const fallbackJson = await fallbackRes.json().catch(() => null);
            if (fallbackJson?.success && Array.isArray(fallbackJson.notifications)) {
              const formatted = formatNotificationsRows(fallbackJson.notifications);
              set({
                notifications: formatted,
                unreadCount: formatted.filter((n) => !n.is_read).length,
                loading: false,
                error: null
              });
              return;
            }
          }
        }
      } catch {
        // Fall through to normal error handling
      }

      const normalized = handleAppError(err, {
        operation: 'notification',
        fallbackMessage: 'Unable to load notifications. Please try again.',
      });
      set({ error: normalized.customerMessage, loading: false });
    }
  },

  markAsRead: async (id: string) => {
    const { notifications } = get();
    const target = notifications.find((n) => n.id === id);
    if (!target || target.is_read) return;

    // Optimistic local update
    const updated = notifications.map((n) => (n.id === id ? { ...n, is_read: true } : n));
    const unreadCount = updated.filter((n) => !n.is_read).length;
    set({ notifications: updated, unreadCount });

    try {
      const { error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', id);

      if (error) {
        const headers = await getNotificationAuthHeaders();
        if (headers) {
          const fallbackRes = await fetch('/api/notifications/mark-read', {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ id }),
          });
          if (fallbackRes.ok) return;
        }
        logClientDeveloperError(error, { operation: 'notification', extra: { notificationId: id } });
      }
    } catch (err) {
      logClientDeveloperError(err, { operation: 'notification', extra: { notificationId: id } });
    }
  },

  markAllAsRead: async (userId: string, ids?: string[]) => {
    if (!userId) return;
    const { notifications } = get();
    const idSet = ids && ids.length > 0 ? new Set(ids) : null;

    if (ids && ids.length === 0) return;

    // Optimistic local update
    const updated = notifications.map((n) =>
      !idSet || idSet.has(n.id) ? { ...n, is_read: true } : n
    );
    const unreadCount = updated.filter((n) => !n.is_read).length;
    set({ notifications: updated, unreadCount });

    try {
      let query = supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('user_id', userId)
        .eq('is_read', false);

      if (idSet) {
        query = query.in('id', Array.from(idSet));
      }

      const { error } = await query;

      if (error) {
        const headers = await getNotificationAuthHeaders();
        if (headers) {
          const fallbackRes = await fetch('/api/notifications/mark-read', {
            method: 'PATCH',
            headers,
            body: JSON.stringify(idSet ? { ids: Array.from(idSet) } : { all: true }),
          });
          if (fallbackRes.ok) {
            notify.success('All order notifications marked as read');
            return;
          }
        }
        notifyAppError(error, {
          operation: 'notification',
          fallbackMessage: 'Unable to update notifications right now.',
        });
      } else {
        notify.success('All order notifications marked as read');
      }
    } catch (err) {
      notifyAppError(err, {
        operation: 'notification',
        fallbackMessage: 'Unable to update notifications right now.',
      });
    }
  },

  deleteNotification: async (id: string) => {
    const { notifications } = get();
    const updated = notifications.filter((n) => n.id !== id);
    const unreadCount = updated.filter((n) => !n.is_read).length;
    set({ notifications: updated, unreadCount });

    try {
      const { error } = await supabase.from('notifications').delete().eq('id', id);
      if (error) {
        const headers = await getNotificationAuthHeaders();
        if (headers) {
          const fallbackRes = await fetch(`/api/notifications/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers,
          });
          if (fallbackRes.ok) return;
        }
        logClientDeveloperError(error, { operation: 'notification', extra: { notificationId: id } });
      }
    } catch (err) {
      logClientDeveloperError(err, { operation: 'notification', extra: { notificationId: id } });
    }
  },

  addNotification: (notification: AppNotification, showToast = true) => {
    const { notifications } = get();
    if (
      notifications.some(
        (n) =>
          n.id === notification.id ||
          (Boolean(notification.type) && n.type === notification.type && n.user_id === notification.user_id)
      )
    ) {
      return;
    }

    const order_id = notification.order_id || parseOrderIdFromNotification(notification);
    const fullNotification: AppNotification = {
      ...notification,
      order_id
    };

    const newNotifications = [fullNotification, ...notifications];
    const unreadCount = newNotifications.filter((n) => !n.is_read).length;

    set({ notifications: newNotifications, unreadCount });

    if (showToast) {
      notify.info(fullNotification.title, {
        description: fullNotification.message,
        duration: 5000
      });
    }
  },

  setupRealtimeSubscription: (userId: string) => {
    if (!userId) return () => {};

    // Generate unique channel names to avoid collisions
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const subChannelId = `user-notif-${userId}-${uniqueSuffix}`;
    const broadcastChannelId = `user-notifications:${userId}`;
    const ordersChannelId = `orders-watcher-${userId}-${uniqueSuffix}`;

    let hasSubscribedOnce = false;
    let needsResyncOnReconnect = false;

    // 1. Listen for Supabase Postgres changes on notifications table
    const postgresChannel = supabase
      .channel(subChannelId)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`
        },
        (payload: any) => {
          if (payload?.new) {
            const raw = payload.new;
            const newNotif: AppNotification = {
              id: raw.id,
              user_id: raw.user_id,
              order_id: parseOrderIdFromNotification(raw),
              type: raw.type,
              title: raw.title,
              message: raw.message,
              is_read: raw.is_read !== undefined ? Boolean(raw.is_read) : Boolean(raw.read),
              created_at: raw.created_at || new Date().toISOString()
            };
            get().addNotification(newNotif, true);
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`
        },
        (payload: any) => {
          if (payload?.new) {
            const raw = payload.new;
            set((state) => {
              const updatedList = state.notifications.map((item) =>
                item.id === raw.id
                  ? {
                      ...item,
                      is_read: raw.is_read !== undefined ? Boolean(raw.is_read) : Boolean(raw.read),
                      title: raw.title,
                      message: raw.message
                    }
                  : item
              );
              return {
                notifications: updatedList,
                unreadCount: updatedList.filter((n) => !n.is_read).length
              };
            });
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`
        },
        (payload: any) => {
          const deletedId = payload?.old?.id;
          if (deletedId) {
            set((state) => {
              const updatedList = state.notifications.filter((item) => item.id !== deletedId);
              return {
                notifications: updatedList,
                unreadCount: updatedList.filter((n) => !n.is_read).length
              };
            });
          }
        }
      )
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnce && needsResyncOnReconnect) {
            needsResyncOnReconnect = false;
            void get().fetchNotifications(userId);
          }
          hasSubscribedOnce = true;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          if (hasSubscribedOnce) {
            needsResyncOnReconnect = true;
          }
        }
      });

    // 2. Realtime Broadcast Channel for direct pushes
    const broadcastChannel = supabase
      .channel(broadcastChannelId)
      .on('broadcast', { event: 'new_notification' }, (eventPayload: any) => {
        if (eventPayload?.payload) {
          const raw = eventPayload.payload;
          if (raw.user_id === userId) {
            const newNotif: AppNotification = {
              id: raw.id || `live-${Date.now()}`,
              user_id: raw.user_id,
              order_id: raw.order_id || parseOrderIdFromNotification(raw),
              type: raw.type,
              title: raw.title,
              message: raw.message,
              is_read: Boolean(raw.is_read),
              created_at: raw.created_at || new Date().toISOString()
            };
            get().addNotification(newNotif, true);
          }
        }
      })
      .subscribe();

    // 3. Fallback listener on orders table updates for this user
    const orderChangesChannel = supabase
      .channel(ordersChannelId)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders',
          filter: `user_id=eq.${userId}`
        },
        (payload: any) => {
          if (payload?.new && payload?.old && payload.new.status !== payload.old.status) {
            // Order status changed, refetch notifications to ensure sync
            get().fetchNotifications(userId);
          }
        }
      )
      .subscribe();

    // 4. Resync state when returning to an idle browser tab
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void get().fetchNotifications(userId);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    // Return cleanup function to unsubscribe cleanly
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      supabase.removeChannel(postgresChannel);
      supabase.removeChannel(broadcastChannel);
      supabase.removeChannel(orderChangesChannel);
    };
  },

  reset: () => {
    set({
      notifications: [],
      unreadCount: 0,
      loading: false,
      error: null,
      currentUserId: null
    });
  }
}));
