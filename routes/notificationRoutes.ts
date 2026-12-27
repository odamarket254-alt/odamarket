import express from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { sendSafeApiError } from './apiErrorHandler.js';
import { CUSTOMER_MESSAGES } from '../src/lib/errorMapper.js';

const router = express.Router();

function getSupabase(): SupabaseClient | null {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "");
  const supabaseServiceKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_SERVICE_ROLE_KEY ||
    ""
  ).trim().replace(/^["']|["']$/g, "");
  if (!supabaseUrl || !supabaseServiceKey) {
    return null;
  }
  return createClient(supabaseUrl, supabaseServiceKey);
}

/**
 * Middleware to extract and verify authenticated Supabase user
 */
async function authenticateUser(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: CUSTOMER_MESSAGES.sessionExpired,
      message: CUSTOMER_MESSAGES.sessionExpired,
      errorCode: 'SESSION_EXPIRED',
    });
  }

  const token = authHeader.split(' ')[1];
  const supabase = getSupabase();
  if (!supabase) {
    return sendSafeApiError(res, new Error('Database service unavailable'), {
      operation: 'notification',
      httpStatus: 500,
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) {
      return res.status(401).json({
        success: false,
        error: CUSTOMER_MESSAGES.sessionExpired,
        message: CUSTOMER_MESSAGES.sessionExpired,
        errorCode: 'SESSION_EXPIRED',
      });
    }
    (req as any).user = user;
    next();
  } catch (err: any) {
    return sendSafeApiError(res, err, {
      operation: 'session',
      httpStatus: 401,
      customerMessage: CUSTOMER_MESSAGES.sessionExpired,
    });
  }
}

/**
 * GET /api/notifications/mine
 * Authenticated user-scoped notification fetch (bypasses RLS recursion issues safely)
 */
router.get('/mine', authenticateUser, async (req, res) => {
  const user = (req as any).user;
  const supabase = getSupabase();
  if (!supabase) {
    return sendSafeApiError(res, new Error('Database service unavailable'), {
      operation: 'notification',
      httpStatus: 500,
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }

  try {
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      return sendSafeApiError(res, error, {
        operation: 'notification',
        customerMessage: CUSTOMER_MESSAGES.general,
        userId: user.id,
      });
    }

    return res.status(200).json({
      success: true,
      notifications: data || [],
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, {
      operation: 'notification',
      customerMessage: CUSTOMER_MESSAGES.general,
      userId: user.id,
    });
  }
});

/**
 * PATCH /api/notifications/mark-read
 * Authenticated user-scoped mark-as-read handler
 */
router.patch('/mark-read', authenticateUser, async (req, res) => {
  const user = (req as any).user;
  const { id, ids, all } = req.body || {};
  const supabase = getSupabase();
  if (!supabase) {
    return sendSafeApiError(res, new Error('Database service unavailable'), {
      operation: 'notification',
      httpStatus: 500,
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }

  try {
    let query = supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', user.id);

    if (typeof id === 'string' && id.trim()) {
      query = query.eq('id', id.trim());
    } else if (Array.isArray(ids) && ids.length > 0) {
      query = query.in('id', ids.map((item: any) => String(item)));
    } else if (all) {
      query = query.eq('is_read', false);
    } else {
      return res.status(400).json({
        success: false,
        error: 'Notification identifier is required.',
      });
    }

    const { error } = await query;
    if (error) {
      return sendSafeApiError(res, error, {
        operation: 'notification',
        customerMessage: CUSTOMER_MESSAGES.general,
        userId: user.id,
      });
    }

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, {
      operation: 'notification',
      customerMessage: CUSTOMER_MESSAGES.general,
      userId: user.id,
    });
  }
});

/**
 * DELETE /api/notifications/:id
 * Authenticated user-scoped delete handler
 */
router.delete('/:id', authenticateUser, async (req, res) => {
  const user = (req as any).user;
  const notificationId = req.params.id;
  if (!notificationId) {
    return res.status(400).json({ success: false, error: 'Notification ID is required.' });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return sendSafeApiError(res, new Error('Database service unavailable'), {
      operation: 'notification',
      httpStatus: 500,
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }

  try {
    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('id', notificationId)
      .eq('user_id', user.id);

    if (error) {
      return sendSafeApiError(res, error, {
        operation: 'notification',
        customerMessage: CUSTOMER_MESSAGES.general,
        userId: user.id,
      });
    }

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, {
      operation: 'notification',
      customerMessage: CUSTOMER_MESSAGES.general,
      userId: user.id,
    });
  }
});

/**
 * POST /api/notifications/broadcast-announcement
 * Admin-only broadcast of promotional or system announcements via in-app notifications
 */
router.post('/broadcast-announcement', authenticateUser, async (req, res) => {
  const user = (req as any).user;
  const { title, body, url } = req.body;

  if (!title || !body) {
    return res.status(400).json({ error: 'Title and body are required.' });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return sendSafeApiError(res, new Error('Database service unavailable'), {
      operation: 'notification',
      httpStatus: 500,
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }

  try {
    // Verify admin role
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || (profile.role !== 'admin' && profile.role !== 'super_admin')) {
      return res.status(403).json({
        success: false,
        error: CUSTOMER_MESSAGES.unauthorized,
        message: CUSTOMER_MESSAGES.unauthorized,
      });
    }

    // Fetch buyer user profiles
    const { data: profiles, error: profilesErr } = await supabase
      .from('profiles')
      .select('id')
      .limit(1000);

    if (profilesErr) {
      return sendSafeApiError(res, profilesErr, {
        operation: 'notification',
        customerMessage: CUSTOMER_MESSAGES.general,
      });
    }

    const recipients = profiles || [];
    if (recipients.length > 0) {
      const notificationsToInsert = recipients.map((p) => ({
        user_id: p.id,
        title: title.trim(),
        message: body.trim(),
        type: 'promotional_announcement',
        is_read: false
      }));

      const { error: insertErr } = await supabase
        .from('notifications')
        .insert(notificationsToInsert);

      if (insertErr) {
        console.warn('[Notification-Route] In-app broadcast insert warning:', insertErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Announcement broadcast successfully to ${recipients.length} in-app inbox(es).`,
      totalSent: recipients.length
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, {
      operation: 'notification',
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }
});

const ADMIN_IN_APP_ROLES = ['admin', 'super_admin', 'manager', 'moderator', 'support_agent'];

async function fetchAdminProfileIds(supabase: SupabaseClient): Promise<string[]> {
  // Note: profiles.role is a PostgreSQL enum (user_role) that may only contain 'customer', 'seller', 'admin', etc.
  // Passing non-existent enum values like 'super_admin' inside .in('role', [...]) causes Postgres to fail the query.
  // Fetch non-customer profiles (or fallback to eq('role', 'admin')) and filter in JS.
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, role')
      .neq('role', 'customer')
      .limit(500);

    if (!error && Array.isArray(data)) {
      const matched = data
        .filter((p: any) => ADMIN_IN_APP_ROLES.includes(String(p.role || '').toLowerCase()))
        .map((p: any) => p.id)
        .filter(Boolean);
      if (matched.length > 0) return matched;
    }
  } catch {
    // Fall through to strict admin equality query
  }

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, role')
      .eq('role', 'admin')
      .limit(100);

    if (!error && Array.isArray(data)) {
      return data.map((p: any) => p.id).filter(Boolean);
    }
    if (error) {
      console.error('[Admin-Notifications] Failed to query admin profiles:', error.message);
    }
  } catch (err: any) {
    console.error('[Admin-Notifications] Exception querying admin profiles:', err?.message || err);
  }

  return [];
}

// Active SSE connections per admin userId for zero-refresh instant order bell delivery
interface AdminSseClient {
  id: string;
  userId: string;
  res: express.Response;
}

const adminSseClients = new Map<string, AdminSseClient>();

function emitAdminOrderSseEvent(rows: any[]): void {
  if (!Array.isArray(rows) || rows.length === 0 || adminSseClients.size === 0) return;

  for (const row of rows) {
    if (!row?.user_id) continue;
    const serialized = `event: new_order_notification\ndata: ${JSON.stringify(row)}\n\n`;
    for (const [clientId, client] of adminSseClients.entries()) {
      if (client.userId === row.user_id) {
        if (client.res.writableEnded || client.res.destroyed) {
          adminSseClients.delete(clientId);
          continue;
        }
        try {
          client.res.write(serialized);
        } catch {
          adminSseClients.delete(clientId);
        }
      }
    }
  }
}

/**
 * Inserts an idempotent in-app notification row into `public.notifications` for all
 * administrative staff accounts and pushes immediately via SSE + Realtime Broadcast.
 */
export async function createAdminInAppNotification(
  supabase: SupabaseClient,
  params: {
    title: string;
    message: string;
    type: string;
    orderId?: string | null;
  }
): Promise<{ created: number; rows?: any[] }> {
  try {
    const adminIds = await fetchAdminProfileIds(supabase);
    if (adminIds.length === 0) {
      console.warn('[Admin-Notifications] No admin profiles found to notify.');
      return { created: 0, rows: [] };
    }

    // Deduplicate against existing notifications of the same type so retries/webhooks never double-notify
    let existingUserIds = new Set<string>();
    try {
      const { data: existingRows } = await supabase
        .from('notifications')
        .select('user_id')
        .in('user_id', adminIds)
        .eq('type', params.type);

      if (Array.isArray(existingRows)) {
        existingUserIds = new Set(existingRows.map((r: any) => r.user_id).filter(Boolean));
      }
    } catch {
      // Proceed cleanly if query fails
    }

    const targets = adminIds.filter((uid: string) => !existingUserIds.has(uid));
    if (targets.length === 0) {
      return { created: 0, rows: [] };
    }

    const rows = targets.map((uid: string) => ({
      user_id: uid,
      order_id: params.orderId || null,
      title: params.title,
      message: params.message,
      type: params.type,
      is_read: false
    }));

    let insertRes = await supabase.from('notifications').insert(rows).select();
    if (insertRes.error && /order_id/i.test(insertRes.error.message || '')) {
      // Schema fallback if older database table lacks order_id column
      const fallbackRows = targets.map((uid: string) => ({
        user_id: uid,
        title: params.title,
        message: params.message,
        type: params.type,
        is_read: false
      }));
      insertRes = await supabase.from('notifications').insert(fallbackRows).select();
    }

    if (insertRes.error) {
      console.error('[Admin-Notifications] Insert error:', insertRes.error.message);
      return { created: 0, rows: [] };
    }

    const insertedRows = Array.isArray(insertRes.data) && insertRes.data.length > 0 ? insertRes.data : rows;

    // 1. Instant zero-latency push to all connected admin browser tabs over SSE
    emitAdminOrderSseEvent(insertedRows);

    // 2. Best-effort Supabase Realtime broadcast push as a second transport
    try {
      if (typeof (supabase as any).channel === 'function') {
        const channel = (supabase as any).channel('admin-order-notifications');
        channel.subscribe((status: string) => {
          if (status === 'SUBSCRIBED') {
            for (const row of insertedRows) {
              void channel.send({
                type: 'broadcast',
                event: 'new_order_notification',
                payload: row
              });
            }
            setTimeout(() => {
              try {
                (supabase as any).removeChannel(channel);
              } catch {
                // ignore
              }
            }, 1200);
          }
        });
      }
    } catch {
      // Non-fatal
    }

    return { created: insertedRows.length, rows: insertedRows };
  } catch (err: any) {
    console.error('[Admin-Notifications] Non-fatal helper error:', err?.message || err);
    return { created: 0, rows: [] };
  }
}

async function notifyAdminForPaidOrderRecord(
  supabase: SupabaseClient,
  ord: { id: string; user_id?: string | null; order_number?: string | null; total?: number | string | null; notes?: any }
): Promise<{ created: number; rows: any[] }> {
  let parsedNotes: any = {};
  try {
    parsedNotes = typeof ord.notes === 'string' ? JSON.parse(ord.notes) : ord.notes || {};
  } catch {
    parsedNotes = {};
  }

  let customerName =
    parsedNotes?.contactDetails?.fullName ||
    parsedNotes?.shippingDetails?.recipientName ||
    '';
  if (!customerName && ord.user_id) {
    const { data: custProf } = await supabase
      .from('profiles')
      .select('first_name, last_name')
      .eq('id', ord.user_id)
      .maybeSingle();
    if (custProf) {
      customerName = [custProf.first_name, custProf.last_name].filter(Boolean).join(' ').trim();
    }
  }
  customerName = customerName || 'Customer';

  const displayOrder = ord.order_number || `#ODA-${String(ord.id).slice(0, 8).toUpperCase()}`;
  const totalKsh = Math.round(Number(ord.total || 0)).toLocaleString();

  const result = await createAdminInAppNotification(supabase, {
    orderId: ord.id,
    title: 'New Order Received! 📦',
    message: `Order ${displayOrder} (KSh ${totalKsh}) received from ${customerName}.`,
    type: `admin_new_order:${ord.id}`
  });

  if (!parsedNotes?.admin_bell_notified) {
    try {
      await supabase
        .from('orders')
        .update({ notes: JSON.stringify({ ...parsedNotes, admin_bell_notified: true }) })
        .eq('id', ord.id);
    } catch {
      // non-fatal
    }
  }

  return { created: result.created, rows: result.rows || [] };
}

export async function syncRecentPaidOrdersForAdmins(
  supabase: SupabaseClient
): Promise<{ synced: number; createdNotifications: any[] }> {
  const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: recentPaidOrders, error: ordersErr } = await supabase
    .from('orders')
    .select('id, user_id, order_number, total, notes, payment_status, created_at')
    .in('payment_status', ['success', 'paid'])
    .gte('created_at', sinceIso)
    .order('created_at', { ascending: false })
    .limit(20);

  if (ordersErr || !recentPaidOrders || recentPaidOrders.length === 0) {
    return { synced: 0, createdNotifications: [] };
  }

  let synced = 0;
  const createdNotifications: any[] = [];
  for (const ord of recentPaidOrders) {
    let parsedNotes: any = {};
    try {
      parsedNotes = typeof ord.notes === 'string' ? JSON.parse(ord.notes) : ord.notes || {};
    } catch {
      parsedNotes = {};
    }

    if (parsedNotes?.admin_bell_notified) {
      continue;
    }

    const res = await notifyAdminForPaidOrderRecord(supabase, ord);
    if (res.created > 0) {
      synced += res.created;
      createdNotifications.push(...res.rows);
    }
  }

  return { synced, createdNotifications };
}

/**
 * GET /api/notifications/admin-stream
 * Server-Sent Events (SSE) stream delivering instant zero-refresh order notifications
 * to connected Admin Panel sessions.
 */
router.get('/admin-stream', authenticateUser, async (req, res) => {
  const user = (req as any).user;
  const supabase = getSupabase();
  if (!supabase) {
    return res.status(503).json({ success: false, error: 'Service unavailable' });
  }

  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || !ADMIN_IN_APP_ROLES.includes(String(profile.role || '').toLowerCase())) {
      return res.status(403).json({ success: false, error: CUSTOMER_MESSAGES.unauthorized });
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    const clientId = `${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    adminSseClients.set(clientId, { id: clientId, userId: user.id, res });

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    // Ensure any paid orders from the last 24h not yet notified are immediately pushed
    void syncRecentPaidOrdersForAdmins(supabase)
      .then(({ createdNotifications }) => {
        if (createdNotifications.length > 0) {
          for (const row of createdNotifications) {
            if (row?.user_id === user.id) {
              try {
                res.write(`event: new_order_notification\ndata: ${JSON.stringify(row)}\n\n`);
              } catch {
                // ignore closed socket
              }
            }
          }
        }
      })
      .catch(() => {});

    const keepAliveTimer = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAliveTimer);
        adminSseClients.delete(clientId);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAliveTimer);
      adminSseClients.delete(clientId);
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, {
      operation: 'notification',
      customerMessage: CUSTOMER_MESSAGES.general
    });
  }
});

/**
 * POST /api/notifications/sync-admin-orders
 * Ensures any paid orders from the last 24 hours that have not yet generated an
 * admin bell notification are synced cleanly.
 */
router.post('/sync-admin-orders', authenticateUser, async (req, res) => {
  const user = (req as any).user;
  const supabase = getSupabase();
  if (!supabase) {
    return res.status(200).json({ success: false, synced: 0, notifications: [] });
  }

  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || !ADMIN_IN_APP_ROLES.includes(String(profile.role || '').toLowerCase())) {
      return res.status(403).json({ success: false, error: CUSTOMER_MESSAGES.unauthorized });
    }

    const { synced, createdNotifications } = await syncRecentPaidOrdersForAdmins(supabase);
    const forThisAdmin = createdNotifications.filter((n) => n?.user_id === user.id);

    return res.status(200).json({
      success: true,
      synced,
      notifications: forThisAdmin
    });
  } catch (err: any) {
    console.warn('[Admin-Notifications] Sync warning:', err?.message || err);
    return res.status(200).json({ success: false, synced: 0, notifications: [] });
  }
});

let watcherStarted = false;

/**
 * Starts a persistent backend Supabase Realtime subscription on `public.orders` so that
 * even if an order is marked paid by an external webhook or another deployment, this server
 * immediately creates the admin bell notification and pushes it to all open Admin SSE tabs.
 */
export function startAdminOrderRealtimeWatcher(): void {
  if (watcherStarted) return;
  const supabase = getSupabase();
  if (!supabase || typeof (supabase as any).channel !== 'function') return;
  watcherStarted = true;

  const handleOrderRow = async (ord: any) => {
    if (!ord?.id) return;
    const payStatus = String(ord.payment_status || '').toLowerCase();
    if (payStatus !== 'success' && payStatus !== 'paid') return;
    await notifyAdminForPaidOrderRecord(supabase, ord);
  };

  const subscribeWatcher = () => {
    const channel = supabase
      .channel(`server-admin-orders-watcher-${Date.now()}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'orders' },
        (payload: any) => {
          void handleOrderRow(payload?.new);
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders' },
        (payload: any) => {
          void handleOrderRow(payload?.new);
        }
      )
      .subscribe((status: string) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          try {
            supabase.removeChannel(channel);
          } catch {
            // ignore
          }
          setTimeout(subscribeWatcher, 5000);
        }
      });
  };

  subscribeWatcher();
}

export default router;
