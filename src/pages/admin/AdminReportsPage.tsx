import React, { useEffect, useState, useCallback } from 'react';
import { Download, TrendingUp, ShoppingBag, Users, Package, Loader2 } from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { adminApi } from '../../lib/adminApi';
import { supabase } from '../../lib/supabase';

export default function AdminReportsPage() {
  const [summary, setSummary] = useState<any>(null);
  const [counts, setCounts] = useState({ customers: 0, products: 0, activeFlashSales: 0, coupons: 0 });
  const [loading, setLoading] = useState(true);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const from30d = new Date(Date.now() - 30 * 86400000).toISOString();
      const [finRes, custRes, prodRes, flashRes, coupRes] = await Promise.all([
        adminApi.get(`/finance/summary?from=${encodeURIComponent(from30d)}`),
        supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'customer'),
        supabase.from('products').select('id', { count: 'exact', head: true }),
        adminApi.get('/flash-sales').catch(() => ({ flashSales: [] })),
        adminApi.get('/marketing/coupons').catch(() => ({ coupons: [] })),
      ]);
      setSummary(finRes?.summary || null);
      setCounts({
        customers: custRes.count || 0,
        products: prodRes.count || 0,
        activeFlashSales: (flashRes?.flashSales || []).filter((f: any) => f.is_active).length,
        coupons: (coupRes?.coupons || []).filter((c: any) => c.is_active && !c.is_archived).length,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const fmtKes = (v: any) => `KSh ${Math.round(Number(v || 0)).toLocaleString()}`;

  const handleDownloadCsv = () => {
    const rows = [
      ['Date', 'Verified Revenue (KES)', 'Commission (KES)', 'Orders'],
      ...((summary?.chartSeries || []).map((r: any) => [
        r.date,
        String(r.revenue),
        String(r.commission),
        String(r.orders),
      ])),
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `oda-30d-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Reports & Executive Summary</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            30-day verified marketplace revenue, order throughput, catalog size, and promo activity.
          </p>
        </div>
        <button
          onClick={handleDownloadCsv}
          className="flex items-center gap-2 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap self-start"
        >
          <Download className="w-4 h-4" />
          Export 30-Day Report
        </button>
      </div>

      {loading && !summary ? (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-14 text-center">
          <Loader2 className="w-7 h-7 animate-spin text-[#C65A28] mx-auto" />
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
                <span>30-Day Verified GMV</span>
                <TrendingUp className="h-4 w-4 text-[#C65A28]" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
                {fmtKes(summary?.grossRevenue)}
              </div>
              <p className="text-xs text-[#8B857D] mt-1">Net: {fmtKes(summary?.netRevenue)}</p>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
                <span>Paid Orders (30d)</span>
                <ShoppingBag className="h-4 w-4 text-[#C65A28]" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
                {summary?.verifiedOrderCount ?? 0}
              </div>
              <p className="text-xs text-[#8B857D] mt-1">
                Commission: {fmtKes(summary?.totalCommission)}
              </p>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
                <span>Registered Buyers</span>
                <Users className="h-4 w-4 text-[#C65A28]" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
                {counts.customers.toLocaleString()}
              </div>
              <p className="text-xs text-[#8B857D] mt-1">Active coupons: {counts.coupons}</p>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
                <span>Catalog Products</span>
                <Package className="h-4 w-4 text-[#C65A28]" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
                {counts.products.toLocaleString()}
              </div>
              <p className="text-xs text-[#8B857D] mt-1">Active flash sales: {counts.activeFlashSales}</p>
            </div>
          </div>

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-6 shadow-sm">
            <h2 className="font-bold text-[#3A2418] mb-4">Daily Order Volume & Revenue (Last 30 Days)</h2>
            {Array.isArray(summary?.chartSeries) && summary.chartSeries.length > 0 ? (
              <div className="h-[340px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={summary.chartSeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E8DCC9" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#5F5A54' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#5F5A54' }} />
                    <Tooltip formatter={(val: any) => fmtKes(val)} />
                    <Bar dataKey="revenue" name="Verified Sales (KSh)" fill="#C65A28" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="py-16 text-center text-sm text-[#8B857D]">
                No verified paid order data available yet for the 30-day window.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
