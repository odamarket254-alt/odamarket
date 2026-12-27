import React, { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase';
import { adminApi } from '../../../lib/adminApi';
import { Clock, Loader2, User, ShoppingBag, ShieldCheck } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';

export default function RecentActivities() {
  const queryClient = useQueryClient();

  const { data: activities, isLoading } = useQuery({
    queryKey: ['recent-activities'],
    queryFn: async () => {
      try {
        const auditRes = await adminApi.get('/audit-logs?limit=8');
        if (Array.isArray(auditRes?.logs) && auditRes.logs.length > 0) {
          return auditRes.logs.map((l: any) => ({
            id: `audit-${l.id}`,
            title: l.action,
            desc: `${l.actor_email || l.actor_name || 'System'} · ${l.module}${l.target_label ? ` (${l.target_label})` : ''}`,
            date: new Date(l.created_at),
            icon: ShieldCheck,
            color: 'text-[#C65A28]',
            bg: 'bg-[#FAF5EC]',
          }));
        }
      } catch {
        // Fall back to orders & profiles below if user lacks audit view permission
      }

      const [ordersRes, profilesRes] = await Promise.all([
        supabase
          .from('orders')
          .select('id, created_at, status, order_number, profiles:user_id(first_name, last_name)')
          .order('created_at', { ascending: false })
          .limit(5),
        supabase
          .from('profiles')
          .select('id, created_at, first_name, last_name, role')
          .order('created_at', { ascending: false })
          .limit(5),
      ]);

      const orders = (ordersRes.data || []).map((o: any) => ({
        id: `order-${o.id}`,
        title: `Order ${o.status || 'created'}`,
        desc: `${o.profiles?.first_name || 'Guest'} · ${o.order_number || `#${o.id.substring(0, 8).toUpperCase()}`}`,
        date: new Date(o.created_at),
        icon: ShoppingBag,
        color: 'text-[#C65A28]',
        bg: 'bg-[#FAF5EC]',
      }));

      const profiles = (profilesRes.data || []).map((p: any) => ({
        id: `profile-${p.id}`,
        title: `New ${p.role || 'user'} registered`,
        desc: `${p.first_name || 'A user'} joined ODA Market`,
        date: new Date(p.created_at),
        icon: User,
        color: 'text-[#C65A28]',
        bg: 'bg-[#E8DCC9]',
      }));

      return [...orders, ...profiles]
        .sort((a, b) => b.date.getTime() - a.date.getTime())
        .slice(0, 6);
    },
  });

  useEffect(() => {
    const channel = supabase
      .channel('admin_recent_activities_realtime')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'admin_audit_logs' }, () => {
        void queryClient.invalidateQueries({ queryKey: ['recent-activities'] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void queryClient.invalidateQueries({ queryKey: ['recent-activities'] });
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'profiles' }, () => {
        void queryClient.invalidateQueries({ queryKey: ['recent-activities'] });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [queryClient]);

  return (
    <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm p-6 h-full flex flex-col">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-lg font-bold text-[#3A2418]">Recent Activities</h2>
        <Clock className="w-5 h-5 text-[#8B857D]" />
      </div>

      <div className="flex-1 overflow-y-auto pr-2">
        {isLoading ? (
          <div className="h-full flex items-center justify-center">
            <Loader2 className="w-8 h-8 text-[#C65A28] animate-spin" />
          </div>
        ) : activities && activities.length > 0 ? (
          <div className="relative border-l-2 border-[#E8DCC9] ml-3 space-y-6">
            {activities.map((activity: any) => (
              <div key={activity.id} className="relative pl-6">
                <div
                  className={`absolute -left-[17px] top-1 w-8 h-8 rounded-full ${activity.bg} flex items-center justify-center border-4 border-white shadow-sm`}
                >
                  <activity.icon className={`w-3.5 h-3.5 ${activity.color}`} />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[#3A2418] truncate">{activity.title}</p>
                  <p className="text-xs text-[#5F5A54] mt-0.5 truncate">{activity.desc}</p>
                  <span className="text-[10px] font-medium text-[#8B857D] mt-1 block">
                    {formatDistanceToNow(activity.date, { addSuffix: true })}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="h-full flex items-center justify-center text-[#8B857D] text-sm">
            No recent activities
          </div>
        )}
      </div>
    </div>
  );
}
