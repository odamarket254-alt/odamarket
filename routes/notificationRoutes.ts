import express from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { sendSafeApiError } from './apiErrorHandler.js';
import { CUSTOMER_MESSAGES } from '../src/lib/errorMapper.js';

const router = express.Router();

function getSupabase(): SupabaseClient | null {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "");
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim().replace(/^["']|["']$/g, "");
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

export default router;
