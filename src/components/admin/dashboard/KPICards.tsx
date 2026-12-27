import React, { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase';
import {
  Users,
  Package,
  ShoppingBag,
  DollarSign,
  AlertTriangle,
  Truck,
  Clock,
  CheckCircle,
  XCircle,
} from 'lucide-react';
import { motion } from 'framer-motion';

export type KpiPeriod = 'today' | '7d' | '30d';

const fetchKPIData = async (period: KpiPeriod) => {
  const start = new Date();
  if (period === 'today') {
    start.setHours(0, 0, 0, 0);
  } else if (period === '7d') {
    start.setDate(start.getDate() - 7);
  } else {
    start.setDate(start.getDate() - 30);
  }
  const sinceIso = start.toISOString();

  const [
    { count: periodOrders },
    { count: pendingOrders },
    { count: completedOrders },
    { count: cancelledOrders },
    { count: periodCustomers },
    { count: totalProducts },
    { count: totalSellers },
    { data: revenueData },
    { data: lowStockData },
  ] = await Promise.all([
    supabase
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .eq('payment_status', 'success')
      .gte('created_at', sinceIso),
    supabase
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .or('status.eq.pending,payment_status.eq.pending,payment_status.eq.processing'),
    supabase
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'delivered')
      .eq('payment_status', 'success'),
    supabase
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .or('status.eq.cancelled,payment_status.eq.failed,payment_status.eq.abandoned,payment_status.eq.cancelled'),
    supabase.from('profiles').select('*', { count: 'exact', head: true }).gte('created_at', sinceIso),
    supabase.from('products').select('*', { count: 'exact', head: true }),
    supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'seller'),
    supabase.from('orders').select('total').eq('payment_status', 'success').gte('created_at', sinceIso),
    supabase.from('products').select('stock, low_stock_threshold').limit(500),
  ]);

  const periodRevenue = revenueData?.reduce((sum, order) => sum + Number(order.total || 0), 0) || 0;

  let lowStockCount = 0;
  let outOfStockCount = 0;

  lowStockData?.forEach((p) => {
    if (p.stock === 0) outOfStockCount++;
    else if (p.stock <= (p.low_stock_threshold || 10)) lowStockCount++;
  });

  return {
    periodRevenue,
    periodOrders: periodOrders || 0,
    pendingOrders: pendingOrders || 0,
    completedOrders: completedOrders || 0,
    cancelledOrders: cancelledOrders || 0,
    periodCustomers: periodCustomers || 0,
    totalProducts: totalProducts || 0,
    totalSellers: totalSellers || 0,
    lowStockCount,
    outOfStockCount,
  };
};

export default function KPICards({ period = 'today' }: { period?: KpiPeriod }) {
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-kpi', period],
    queryFn: () => fetchKPIData(period),
    refetchInterval: 60000,
  });

  useEffect(() => {
    const channel = supabase
      .channel('admin_kpi_live_sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void queryClient.invalidateQueries({ queryKey: ['admin-kpi'] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => {
        void queryClient.invalidateQueries({ queryKey: ['admin-kpi'] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => {
        void queryClient.invalidateQueries({ queryKey: ['admin-kpi'] });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [queryClient]);

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-6 animate-pulse">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
          <div key={i} className="bg-[#FFFDF8] rounded-2xl h-32 border border-[#E8DCC9] p-6">
            <div className="h-4 bg-[#E8DCC9] w-1/2 rounded mb-2"></div>
            <div className="h-8 bg-[#E8DCC9] w-3/4 rounded"></div>
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-[#B94A48] p-4 bg-[#B94A48]/10 rounded-xl border border-red-100">
        Failed to load KPIs.
      </div>
    );
  }

  const periodLabel = period === 'today' ? "Today's" : period === '7d' ? '7-Day' : '30-Day';

  const kpis = [
    {
      title: `${periodLabel} Revenue`,
      value: `KSh ${(data?.periodRevenue || 0).toLocaleString()}`,
      icon: DollarSign,
      color: 'text-[#C65A28]',
      bg: 'bg-[#E8DCC9]',
    },
    {
      title: `${periodLabel} Paid Orders`,
      value: String(data?.periodOrders ?? 0),
      icon: ShoppingBag,
      color: 'text-[#C65A28]',
      bg: 'bg-[#E8DCC9]',
    },
    {
      title: 'Pending Orders',
      value: String(data?.pendingOrders ?? 0),
      icon: Clock,
      color: 'text-[#D9A62E]',
      bg: 'bg-[#D9A62E]/10',
    },
    {
      title: 'Completed Orders',
      value: String(data?.completedOrders ?? 0),
      icon: CheckCircle,
      color: 'text-[#C65A28]',
      bg: 'bg-[#E8DCC9]',
    },
    {
      title: 'Cancelled / Failed',
      value: String(data?.cancelledOrders ?? 0),
      icon: XCircle,
      color: 'text-[#B94A48]',
      bg: 'bg-[#B94A48]/10',
    },
    {
      title: 'New Signups',
      value: String(data?.periodCustomers ?? 0),
      icon: Users,
      color: 'text-[#C65A28]',
      bg: 'bg-[#E8DCC9]',
    },
    {
      title: 'Total Products',
      value: String(data?.totalProducts ?? 0),
      icon: Package,
      color: 'text-[#6B8E23]',
      bg: 'bg-[#E8DCC9]',
    },
    {
      title: 'Verified Sellers',
      value: String(data?.totalSellers ?? 0),
      icon: Truck,
      color: 'text-[#D9A62E]',
      bg: 'bg-[#D9A62E]/10',
    },
    {
      title: 'Low Stock',
      value: String(data?.lowStockCount ?? 0),
      icon: AlertTriangle,
      color: 'text-[#C65A28]',
      bg: 'bg-[#C65A28]/10',
    },
    {
      title: 'Out of Stock',
      value: String(data?.outOfStockCount ?? 0),
      icon: AlertTriangle,
      color: 'text-[#B94A48]',
      bg: 'bg-[#B94A48]/10',
    },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-4">
      {kpis.map((stat, i) => (
        <motion.div
          key={stat.title}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: i * 0.03 }}
          className="bg-[#FFFDF8] rounded-2xl p-5 border border-[#E8DCC9] shadow-sm relative overflow-hidden group hover:border-[#C65A28]/30 transition-colors"
        >
          <div className="flex justify-between items-start gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#5F5A54] line-clamp-1">{stat.title}</p>
              <h3 className="text-xl font-bold text-[#3A2418] mt-2 tabular-nums">{stat.value}</h3>
            </div>
            <div className={`p-2 rounded-xl shrink-0 ${stat.bg} ${stat.color}`}>
              <stat.icon className="w-4 h-4" />
            </div>
          </div>
        </motion.div>
      ))}
    </div>
  );
}
