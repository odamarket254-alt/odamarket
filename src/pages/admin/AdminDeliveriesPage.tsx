import React, { useState, useEffect, useCallback } from 'react';
import { Truck, Search, RefreshCw, MapPin, Loader2 } from 'lucide-react';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';

export default function AdminDeliveriesPage() {
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const fetchDeliveries = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('id, order_number, status, payment_status, total, delivery_fee, pickup_point_id, notes, created_at, profiles:user_id(first_name, last_name, email, phone_number)')
        .eq('payment_status', 'success')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      setOrders(data || []);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load deliveries queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchDeliveries();
  }, [fetchDeliveries]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_deliveries_queue_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void fetchDeliveries();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchDeliveries]);

  const handleStatusChange = async (orderId: string, nextStatus: string) => {
    try {
      const { error } = await supabase
        .from('orders')
        .update({ status: nextStatus, updated_at: new Date().toISOString() })
        .eq('id', orderId);
      if (error) throw error;
      toast.success(`Delivery status updated to ${nextStatus.replace(/_/g, ' ')}.`);
      void fetchDeliveries();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update status.');
    }
  };

  const filtered = orders.filter((o) => {
    if (statusFilter !== 'all' && o.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      String(o.order_number || '').toLowerCase().includes(q) ||
      String(o.profiles?.first_name || '').toLowerCase().includes(q) ||
      String(o.profiles?.email || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Deliveries & Dispatch</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Real-time fulfillment status for verified paid orders across pickup hubs and courier dispatches.
          </p>
        </div>
        <button
          onClick={() => void fetchDeliveries()}
          className="flex items-center gap-2 px-3.5 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium self-start whitespace-nowrap"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh Queue
        </button>
      </div>

      <div className="bg-[#FFFDF8] p-4 rounded-2xl border border-[#E8DCC9] flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order number, customer name, email..."
            className="w-full pl-9 pr-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm"
        >
          <option value="all">All Dispatch Stages</option>
          <option value="processing">Processing</option>
          <option value="shipped">In Transit / Shipped</option>
          <option value="ready_for_pickup">Ready for Pickup</option>
          <option value="delivered">Delivered / Collected</option>
        </select>
      </div>

      <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Order</th>
                <th className="px-5 py-3.5 font-semibold">Buyer</th>
                <th className="px-5 py-3.5 font-semibold">Delivery Mode</th>
                <th className="px-5 py-3.5 font-semibold">Fee / Total</th>
                <th className="px-5 py-3.5 font-semibold">Fulfillment Stage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8DCC9]">
              {loading && orders.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-12 text-center text-[#5F5A54]">
                    <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mx-auto mb-2" />
                    Loading dispatch queue...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-12 text-center text-[#8B857D]">
                    <Truck className="w-10 h-10 mx-auto mb-2 opacity-30" />
                    No paid orders in dispatch queue.
                  </td>
                </tr>
              ) : (
                filtered.map((o) => {
                  let parsed: any = {};
                  try {
                    parsed = typeof o.notes === 'string' ? JSON.parse(o.notes) : o.notes || {};
                  } catch {
                    parsed = {};
                  }
                  const mode = parsed.deliveryMethod || (o.pickup_point_id ? 'pickup' : 'standard');
                  return (
                    <tr key={o.id} className="hover:bg-[#FAF5EC]/60">
                      <td className="px-5 py-3.5 font-semibold text-[#3A2418]">
                        {o.order_number || `#${o.id.slice(0, 8)}`}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-[#3A2418]">
                          {[o.profiles?.first_name, o.profiles?.last_name].filter(Boolean).join(' ') || 'Buyer'}
                        </div>
                        <div className="text-xs text-[#5F5A54]">{o.profiles?.phone_number || o.profiles?.email || '—'}</div>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-[#5F5A54] capitalize">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-[#C65A28]" />
                          {mode}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 tabular-nums">
                        <div className="font-semibold text-[#3A2418]">KSh {Math.round(Number(o.total || 0)).toLocaleString()}</div>
                        <div className="text-xs text-[#8B857D]">Fee: KSh {Math.round(Number(o.delivery_fee || 0)).toLocaleString()}</div>
                      </td>
                      <td className="px-5 py-3.5">
                        <select
                          value={o.status || 'processing'}
                          onChange={(e) => void handleStatusChange(o.id, e.target.value)}
                          className="px-2.5 py-1.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-xs font-medium text-[#3A2418]"
                        >
                          <option value="processing">Processing</option>
                          <option value="shipped">Shipped / In Transit</option>
                          <option value="ready_for_pickup">Ready for Pickup</option>
                          <option value="delivered">Delivered / Collected</option>
                        </select>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
