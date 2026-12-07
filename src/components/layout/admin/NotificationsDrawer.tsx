import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Bell,
  X,
  ShoppingCart,
  CheckCheck,
  RefreshCw,
  Trash2,
  ExternalLink,
  AlertCircle,
  Volume2,
  VolumeX
} from 'lucide-react';
import { cn } from '../../../lib/utils';
import { format, formatDistanceToNow } from 'date-fns';
import { useAuthStore } from '../../../store/useAuthStore';
import { useNotificationStore, AppNotification } from '../../../store/useNotificationStore';
import { isAdminOrderReceivedNotification } from '../../../services/notificationService';
import { supabase } from '../../../lib/supabase';
import {
  isOrderAlertSoundEnabled,
  setOrderAlertSoundEnabled,
  unlockOrderAlertAudio,
  playOrderAlertSound,
  isOrderAudioUnlocked
} from '../../../lib/orderAlertSound';

function getAdminOrderTargetPath(notif: AppNotification): string {
  if (notif.order_id) {
    return `/admin/dashboard/orders/${encodeURIComponent(notif.order_id)}`;
  }
  return '/admin/dashboard/orders';
}

function formatAdminTime(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return 'Just now';
    const diffMs = Date.now() - d.getTime();
    if (diffMs < 24 * 60 * 60 * 1000) {
      return formatDistanceToNow(d, { addSuffix: true });
    }
    return format(d, 'MMM d, h:mm a');
  } catch {
    return 'Recently';
  }
}

export default function NotificationsDrawer() {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'all' | 'unread'>('all');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isOrderAlertSoundEnabled());
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialLoadedRef = useRef(false);
  const seenOrderKeysRef = useRef<Set<string>>(new Set());

  const {
    notifications,
    loading,
    error,
    fetchNotifications,
    markAsRead,
    markAllAsRead,
    deleteNotification,
    addNotification,
    setupRealtimeSubscription
  } = useNotificationStore();

  // Only show notifications for orders received from users
  const orderNotifications = useMemo(
    () => notifications.filter(isAdminOrderReceivedNotification),
    [notifications]
  );

  const unreadCount = useMemo(
    () => orderNotifications.filter((n) => !n.is_read).length,
    [orderNotifications]
  );

  // Unlock Web Audio on first user interaction anywhere in the Admin Panel
  useEffect(() => {
    if (typeof window === 'undefined' || isOrderAudioUnlocked()) return;
    const handleUnlock = () => {
      void unlockOrderAlertAudio().then((unlocked) => {
        if (unlocked) {
          window.removeEventListener('pointerdown', handleUnlock, true);
          window.removeEventListener('keydown', handleUnlock, true);
          window.removeEventListener('touchstart', handleUnlock, true);
          window.removeEventListener('click', handleUnlock, true);
        }
      });
    };
    window.addEventListener('pointerdown', handleUnlock, { capture: true, passive: true });
    window.addEventListener('keydown', handleUnlock, { capture: true, passive: true });
    window.addEventListener('touchstart', handleUnlock, { capture: true, passive: true });
    window.addEventListener('click', handleUnlock, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock, true);
      window.removeEventListener('keydown', handleUnlock, true);
      window.removeEventListener('touchstart', handleUnlock, true);
      window.removeEventListener('click', handleUnlock, true);
    };
  }, []);

  // Play order alert sound automatically whenever any new unread order notification arrives
  useEffect(() => {
    if (!user?.id) {
      initialLoadedRef.current = false;
      seenOrderKeysRef.current.clear();
      return;
    }

    if (!initialLoadedRef.current) {
      for (const n of orderNotifications) {
        seenOrderKeysRef.current.add(n.type || n.id);
      }
      return;
    }

    let hasNewOrderArrival = false;
    for (const n of orderNotifications) {
      const key = n.type || n.id;
      if (!seenOrderKeysRef.current.has(key)) {
        seenOrderKeysRef.current.add(key);
        if (!n.is_read) {
          hasNewOrderArrival = true;
        }
      }
    }

    if (hasNewOrderArrival) {
      void playOrderAlertSound();
    }
  }, [orderNotifications, user?.id]);

  // Initial sync + persistent SSE + Supabase Realtime subscriptions for zero-refresh order bell
  useEffect(() => {
    if (!user?.id) return;

    let isDisposed = false;
    let sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let sseAbortController: AbortController | null = null;
    let sseAttempt = 0;
    let syncInFlight = false;
    let cleanupRealtimeSubscriptions: (() => void) | null = null;

    const pushRawOrderNotification = (raw: any) => {
      if (!raw || raw.user_id !== user.id || !isAdminOrderReceivedNotification(raw)) return;
      addNotification(
        {
          id: raw.id || `live-order-${Date.now()}`,
          user_id: raw.user_id,
          order_id: raw.order_id || null,
          type: raw.type,
          title: raw.title,
          message: raw.message,
          is_read: Boolean(raw.is_read),
          created_at: raw.created_at || new Date().toISOString()
        },
        true
      );
    };

    const syncAndFetchOrders = async () => {
      if (isDisposed || syncInFlight) return;
      syncInFlight = true;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.access_token && !isDisposed) {
          const res = await fetch('/api/notifications/sync-admin-orders', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`
            }
          });
          const data = await res.json().catch(() => null);
          if (Array.isArray(data?.notifications) && data.notifications.length > 0 && !isDisposed) {
            for (const notif of data.notifications) {
              pushRawOrderNotification(notif);
            }
          }
        }
      } catch {
        // Non-fatal
      } finally {
        syncInFlight = false;
      }
      if (!isDisposed) {
        await fetchNotifications(user.id);
      }
    };

    // 2. Authenticated SSE stream to /api/notifications/admin-stream for instant zero-refresh order pushes
    const connectAdminSse = async () => {
      if (isDisposed) return;
      if (sseAbortController) {
        sseAbortController.abort();
      }
      const controller = new AbortController();
      sseAbortController = controller;

      const scheduleReconnect = (minDelayMs?: number) => {
        if (isDisposed) return;
        if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
        const expDelay = Math.min(3000 * Math.pow(2, sseAttempt), 15000);
        const delay = Math.max(minDelayMs ?? expDelay, 3000) + Math.floor(Math.random() * 500);
        sseAttempt = Math.min(sseAttempt + 1, 4);
        sseReconnectTimer = setTimeout(() => {
          void connectAdminSse();
        }, delay);
      };

      try {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token || isDisposed) {
          scheduleReconnect(6000);
          return;
        }

        const response = await fetch('/api/notifications/admin-stream', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream'
          },
          cache: 'no-store',
          signal: controller.signal
        });

        if (!response.ok || !response.body) {
          scheduleReconnect(response.status === 401 || response.status === 403 ? 15000 : undefined);
          return;
        }

        sseAttempt = 0;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!isDisposed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

          let boundaryIndex = buffer.indexOf('\n\n');
          while (boundaryIndex !== -1) {
            const rawFrame = buffer.slice(0, boundaryIndex);
            buffer = buffer.slice(boundaryIndex + 2);
            boundaryIndex = buffer.indexOf('\n\n');

            const lines = rawFrame.split('\n');
            let eventName = 'message';
            const dataLines: string[] = [];

            for (const line of lines) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }

            if (eventName === 'new_order_notification' && dataLines.length > 0) {
              try {
                const parsed = JSON.parse(dataLines.join('\n'));
                pushRawOrderNotification(parsed);
              } catch {
                // Ignore malformed SSE payload
              }
            }
          }
        }

        if (!isDisposed && !controller.signal.aborted) {
          scheduleReconnect();
        }
      } catch (err: any) {
        if (!isDisposed && err?.name !== 'AbortError') {
          scheduleReconnect();
        }
      }
    };

    const handleVisibilitySync = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !isDisposed) {
        void syncAndFetchOrders();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilitySync);
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && !isDisposed && initialLoadedRef.current) {
        sseAttempt = 0;
        void connectAdminSse();
      }
    });

    // 1. Seed baseline existing notifications first so old alerts don't chime, then start SSE + Realtime streams
    void (async () => {
      await fetchNotifications(user.id);
      if (isDisposed) return;
      const baseline = useNotificationStore.getState().notifications.filter(isAdminOrderReceivedNotification);
      for (const n of baseline) {
        seenOrderKeysRef.current.add(n.type || n.id);
      }
      initialLoadedRef.current = true;

      const unsubscribeUserFeed = setupRealtimeSubscription(user.id);

      const adminBroadcastChannel = supabase
        .channel('admin-order-notifications')
        .on('broadcast', { event: 'new_order_notification' }, (eventPayload: any) => {
          pushRawOrderNotification(eventPayload?.payload);
        })
        .subscribe();

      const scheduleSyncAndFetch = () => {
        if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
        syncTimerRef.current = setTimeout(() => {
          if (!isDisposed) void syncAndFetchOrders();
        }, 250);
      };

      const adminOrderBellChannel = supabase
        .channel(`admin-order-bell-${user.id}-${Date.now()}`)
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'orders' },
          (payload: any) => {
            const nextPay = String(payload?.new?.payment_status || '').toLowerCase();
            const prevPay = String(payload?.old?.payment_status || '').toLowerCase();
            if (nextPay !== prevPay && (nextPay === 'success' || nextPay === 'paid')) {
              scheduleSyncAndFetch();
            }
          }
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'orders' },
          (payload: any) => {
            const nextPay = String(payload?.new?.payment_status || '').toLowerCase();
            if (nextPay === 'success' || nextPay === 'paid') {
              scheduleSyncAndFetch();
            }
          }
        )
        .subscribe();

      cleanupRealtimeSubscriptions = () => {
        unsubscribeUserFeed();
        supabase.removeChannel(adminBroadcastChannel);
        supabase.removeChannel(adminOrderBellChannel);
      };

      await syncAndFetchOrders();
      if (!isDisposed) {
        void connectAdminSse();
      }
    })();

    return () => {
      isDisposed = true;
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (sseReconnectTimer) {
        clearTimeout(sseReconnectTimer);
        sseReconnectTimer = null;
      }
      if (sseAbortController) {
        sseAbortController.abort();
        sseAbortController = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilitySync);
      }
      authListener?.subscription?.unsubscribe();
      cleanupRealtimeSubscriptions?.();
    };
  }, [user?.id, fetchNotifications, addNotification, setupRealtimeSubscription]);

  // Close drawer on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const filteredNotifications =
    activeTab === 'all' ? orderNotifications : orderNotifications.filter((n) => !n.is_read);

  const handleNotificationClick = async (notif: AppNotification) => {
    if (!notif.is_read) {
      await markAsRead(notif.id);
    }
    setIsOpen(false);
    navigate(getAdminOrderTargetPath(notif));
  };

  const handleMarkAllOrdersRead = async () => {
    if (!user?.id) return;
    const unreadIds = orderNotifications.filter((n) => !n.is_read).map((n) => n.id);
    await markAllAsRead(user.id, unreadIds);
  };

  const handleToggleSound = async () => {
    await unlockOrderAlertAudio();
    const next = !soundEnabled;
    setSoundEnabled(next);
    setOrderAlertSoundEnabled(next);
    if (next) {
      void playOrderAlertSound({ force: true });
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          void unlockOrderAlertAudio();
          setIsOpen(true);
        }}
        aria-label={`Order notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={isOpen}
        className="relative p-2 text-[#5F5A54] hover:bg-[#E8DCC9] rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-[#C65A28]/20"
        title="Order Notifications"
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 bg-[#B94A48] text-white text-[10px] font-bold rounded-full ring-2 ring-white flex items-center justify-center leading-none">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-[#3A2418]/20 backdrop-blur-sm z-50"
              onClick={() => setIsOpen(false)}
            />

            {/* Drawer */}
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed top-0 right-0 bottom-0 w-full sm:w-96 bg-[#FFFDF8] shadow-2xl z-50 flex flex-col border-l border-[#E8DCC9]"
            >
              {/* Header */}
              <div className="flex items-center justify-between px-6 py-4 border-b border-[#E8DCC9]">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-[#3A2418]">Order Alerts</h2>
                  {unreadCount > 0 && (
                    <span className="bg-[#C65A28]/10 text-[#C65A28] text-xs font-bold px-2 py-0.5 rounded-full">
                      {unreadCount} new
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleSound()}
                    className={cn(
                      'p-2 rounded-full transition-colors',
                      soundEnabled
                        ? 'text-[#C65A28] hover:bg-[#C65A28]/10'
                        : 'text-[#8B857D] hover:bg-[#E8DCC9]'
                    )}
                    title={soundEnabled ? 'Mute order alert sound' : 'Unmute order alert sound'}
                    aria-label={soundEnabled ? 'Mute order alert sound' : 'Unmute order alert sound'}
                  >
                    {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                  </button>
                  {user?.id && unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleMarkAllOrdersRead()}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-[#C65A28] hover:bg-[#C65A28]/10 rounded-lg transition-colors"
                      title="Mark all orders as read"
                    >
                      <CheckCheck className="w-4 h-4" />
                      <span className="hidden sm:inline">Mark all</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="p-2 text-[#8B857D] hover:text-[#5F5A54] hover:bg-[#E8DCC9] rounded-full transition-colors"
                    aria-label="Close notifications"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Tabs */}
              <div className="flex items-center px-6 border-b border-[#E8DCC9]">
                <button
                  type="button"
                  onClick={() => setActiveTab('all')}
                  className={cn(
                    'px-4 py-3 text-sm font-medium border-b-2 transition-colors',
                    activeTab === 'all'
                      ? 'border-[#C65A28] text-[#C65A28]'
                      : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'
                  )}
                >
                  All ({orderNotifications.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('unread')}
                  className={cn(
                    'px-4 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
                    activeTab === 'unread'
                      ? 'border-[#C65A28] text-[#C65A28]'
                      : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'
                  )}
                >
                  Unread ({unreadCount})
                  {unreadCount > 0 && (
                    <span className="w-2 h-2 rounded-full bg-[#B94A48]" />
                  )}
                </button>
              </div>

              {/* Content */}
              <div className="flex-1 overflow-y-auto scrollbar-hide">
                {loading && orderNotifications.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-center px-6">
                    <RefreshCw className="w-7 h-7 animate-spin text-[#C65A28] mb-3" />
                    <p className="text-sm text-[#5F5A54]">Loading order notifications...</p>
                  </div>
                ) : error && orderNotifications.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-center px-6">
                    <AlertCircle className="w-8 h-8 text-[#B94A48] mb-2" />
                    <p className="text-sm text-[#3A2418] font-medium mb-3">{error}</p>
                    {user?.id && (
                      <button
                        type="button"
                        onClick={() => fetchNotifications(user.id)}
                        className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#C65A28] text-white hover:bg-[#b04f22] transition-colors"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                ) : filteredNotifications.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-center px-6">
                    <div className="w-16 h-16 bg-[#FAF5EC] rounded-full flex items-center justify-center mb-4">
                      <ShoppingCart className="w-8 h-8 text-[#8B857D]" />
                    </div>
                    <h3 className="text-[#3A2418] font-medium mb-1">
                      {activeTab === 'unread' ? 'No unread orders' : 'No new orders yet'}
                    </h3>
                    <p className="text-sm text-[#5F5A54]">
                      New orders received from customers will appear here in real time.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#E8DCC9]/60">
                    {filteredNotifications.map((notification) => (
                      <div
                        key={notification.id}
                        onClick={() => handleNotificationClick(notification)}
                        className={cn(
                          'p-5 hover:bg-[#FAF5EC] transition-colors cursor-pointer group relative',
                          !notification.is_read && 'bg-[#FAF5EC]/70'
                        )}
                      >
                        {!notification.is_read && (
                          <div className="absolute left-0 top-0 bottom-0 w-1 bg-[#C65A28]" />
                        )}
                        <div className="flex gap-3.5">
                          <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 bg-orange-100 text-[#C65A28]">
                            <ShoppingCart className="w-5 h-5" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-2 mb-1">
                              <p
                                className={cn(
                                  'text-sm font-semibold leading-snug',
                                  !notification.is_read ? 'text-[#3A2418]' : 'text-[#5F5A54]'
                                )}
                              >
                                {notification.title}
                              </p>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void deleteNotification(notification.id);
                                }}
                                aria-label="Delete notification"
                                className="opacity-0 group-hover:opacity-100 p-1 text-[#8B857D] hover:text-[#B94A48] rounded transition-all shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <p className="text-sm text-[#5F5A54] mb-2 leading-relaxed">
                              {notification.message}
                            </p>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs text-[#8B857D] font-medium">
                                {formatAdminTime(notification.created_at)}
                              </span>
                              <span className="text-xs font-semibold text-[#C65A28] opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 transition-opacity">
                                View Order
                                <ExternalLink className="w-3 h-3" />
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="px-6 py-3 border-t border-[#E8DCC9] bg-[#FAF5EC]/50 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    navigate('/admin/dashboard/orders');
                  }}
                  className="text-xs font-semibold text-[#C65A28] hover:underline"
                >
                  View All Orders →
                </button>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      void unlockOrderAlertAudio().then(() => playOrderAlertSound({ force: true }));
                    }}
                    className="text-xs font-medium text-[#5F5A54] hover:text-[#3A2418] inline-flex items-center gap-1"
                    title="Play order alert sound"
                  >
                    <Volume2 className="w-3.5 h-3.5 text-[#C65A28]" />
                    Test sound
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (user?.id) void fetchNotifications(user.id);
                    }}
                    className="text-xs font-medium text-[#5F5A54] hover:text-[#3A2418] inline-flex items-center gap-1"
                  >
                    <RefreshCw className={cn('w-3 h-3', loading && 'animate-spin')} />
                    Refresh
                  </button>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
