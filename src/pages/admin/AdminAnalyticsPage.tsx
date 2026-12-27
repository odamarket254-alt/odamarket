import React, { useEffect, useState } from 'react';
import { Download, Megaphone, Zap, Tag, Loader2 } from 'lucide-react';
import { adminApi } from '../../lib/adminApi';

export default function AdminAnalyticsPage() {
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [flashSales, setFlashSales] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [cRes, cpRes, fRes] = await Promise.all([
          adminApi.get('/marketing/campaigns').catch(() => ({ campaigns: [] })),
          adminApi.get('/marketing/coupons').catch(() => ({ coupons: [] })),
          adminApi.get('/flash-sales').catch(() => ({ flashSales: [] })),
        ]);
        setCampaigns(cRes?.campaigns || []);
        setCoupons(cpRes?.coupons || []);
        setFlashSales(fRes?.flashSales || []);
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, []);

  const totalImpressions = campaigns.reduce((s, c) => s + Number(c.impressions_count || 0), 0);
  const totalClicks = campaigns.reduce((s, c) => s + Number(c.clicks_count || 0), 0);
  const totalAttributed = campaigns.reduce((s, c) => s + Number(c.attributed_revenue || 0), 0);
  const totalCouponSavings = coupons.reduce((s, c) => s + Number(c.total_discount_given || 0), 0);
  const totalCouponRev = coupons.reduce((s, c) => s + Number(c.total_attributed_revenue || 0), 0);

  const handleExport = () => {
    const rows = [
      ['Campaign', 'Type', 'Status', 'Impressions', 'Clicks', 'Conversions', 'Attributed Revenue (KES)'],
      ...campaigns.map((c) => [
        c.title,
        c.campaign_type,
        c.status,
        String(c.impressions_count || 0),
        String(c.clicks_count || 0),
        String(c.conversions_count || 0),
        String(c.attributed_revenue || 0),
      ]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `oda-promotion-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Promotions & Conversion Analytics</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Live attribution metrics for campaigns, discount coupons, and flash sale promotions.
          </p>
        </div>
        <button
          onClick={handleExport}
          className="flex items-center gap-2 px-3.5 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] font-medium text-sm shadow-sm self-start"
        >
          <Download className="w-4 h-4" />
          Export Report
        </button>
      </div>

      {loading ? (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-14 text-center">
          <Loader2 className="w-7 h-7 animate-spin text-[#C65A28] mx-auto" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
            <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
              <span>Campaign Reach & CTR</span>
              <Megaphone className="w-4 h-4 text-[#C65A28]" />
            </div>
            <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
              {totalImpressions.toLocaleString()} views · {totalClicks.toLocaleString()} clicks
            </div>
            <p className="text-xs text-[#8B857D] mt-1 tabular-nums">
              Attributed revenue: KSh {Math.round(totalAttributed).toLocaleString()}
            </p>
          </div>

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
            <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
              <span>Coupon Attribution</span>
              <Tag className="w-4 h-4 text-[#C65A28]" />
            </div>
            <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
              KSh {Math.round(totalCouponRev).toLocaleString()}
            </div>
            <p className="text-xs text-[#8B857D] mt-1 tabular-nums">
              Discounts redeemed: KSh {Math.round(totalCouponSavings).toLocaleString()} ({coupons.length} codes)
            </p>
          </div>

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
            <div className="flex items-center justify-between text-xs font-semibold uppercase text-[#5F5A54]">
              <span>Flash Sale Campaigns</span>
              <Zap className="w-4 h-4 text-[#C65A28]" />
            </div>
            <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
              {flashSales.length} total ({flashSales.filter((f) => f.is_active).length} active)
            </div>
            <p className="text-xs text-[#8B857D] mt-1">
              Total promo units sold:{' '}
              {flashSales.reduce(
                (sum, f) =>
                  sum + (f.items || []).reduce((s: number, it: any) => s + Number(it.promo_sold_count || 0), 0),
                0
              )}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
