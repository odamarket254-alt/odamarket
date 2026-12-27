import React, { useState } from 'react';
import { Download, Calendar as CalendarIcon, ExternalLink } from 'lucide-react';
import KPICards, { KpiPeriod } from '../../components/admin/dashboard/KPICards';
import SalesAnalytics from '../../components/admin/dashboard/SalesAnalytics';
import RecentOrders from '../../components/admin/dashboard/RecentOrders';
import LowStockAlerts from '../../components/admin/dashboard/LowStockAlerts';
import TopProducts from '../../components/admin/dashboard/TopProducts';
import RecentActivities from '../../components/admin/dashboard/RecentActivities';
import SystemHealth from '../../components/admin/dashboard/SystemHealth';
import QuickActions from '../../components/admin/dashboard/QuickActions';
import UnconfirmedUsersWidget from '../../components/admin/dashboard/UnconfirmedUsersWidget';
import { adminApi } from '../../lib/adminApi';
import { notify as toast } from '../../lib/notify';

export default function AdminDashboardHome() {
  const [period, setPeriod] = useState<KpiPeriod>('today');
  const [exporting, setExporting] = useState(false);

  const cyclePeriod = () => {
    setPeriod((p) => (p === 'today' ? '7d' : p === '7d' ? '30d' : 'today'));
  };

  const handleExportReport = async () => {
    setExporting(true);
    try {
      const days = period === 'today' ? 1 : period === '7d' ? 7 : 30;
      const fromIso = new Date(Date.now() - days * 86400000).toISOString();
      const res = await adminApi.get(`/finance/summary?from=${encodeURIComponent(fromIso)}`);
      const s = res?.summary || {};
      const csvRows = [
        ['Period', period],
        ['Verified Gross Revenue (KES)', String(s.grossRevenue ?? 0)],
        ['Net Revenue (KES)', String(s.netRevenue ?? 0)],
        ['Commission Revenue (KES)', String(s.totalCommission ?? 0)],
        ['Delivery Fees (KES)', String(s.totalDeliveryFees ?? 0)],
        ['Verified Paid Orders', String(s.verifiedOrderCount ?? 0)],
      ];
      const csv = csvRows.map((r) => r.join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `oda-command-center-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Summary report exported.');
    } catch (err: any) {
      toast.error(err?.message || 'Unable to export report.');
    } finally {
      setExporting(false);
    }
  };

  const periodLabel = period === 'today' ? 'Today' : period === '7d' ? 'Last 7 Days' : 'Last 30 Days';

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Command Center</h1>
          <p className="text-sm text-[#5F5A54] mt-1">Live overview of OdaMarket operations.</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={cyclePeriod}
            className="flex items-center gap-2 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] transition-colors text-sm font-medium shadow-sm whitespace-nowrap shrink-0"
          >
            <CalendarIcon className="w-4 h-4" />
            {periodLabel}
          </button>
          <button
            onClick={() => void handleExportReport()}
            disabled={exporting}
            className="flex items-center gap-2 px-3 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-60 text-white rounded-lg transition-colors text-sm font-medium shadow-sm whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Exporting...' : 'Report'}
          </button>
        </div>
      </div>

      {/* 1. KPI Cards Row */}
      <KPICards period={period} />

      {/* 2. Main Analytics & Recent Orders */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <SalesAnalytics />
        </div>
        <div className="lg:col-span-1 h-[400px]">
          <RecentOrders />
        </div>
      </div>

      {/* 3. Alerts, Top Products & Activities */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        <div className="h-[400px]">
          <LowStockAlerts />
        </div>
        <div className="h-[400px]">
          <TopProducts />
        </div>
        <div className="h-[400px]">
          <RecentActivities />
        </div>
      </div>

      {/* 4. Diagnostic: Unconfirmed Email Registrations */}
      <UnconfirmedUsersWidget />

      {/* 5. Bottom Utilities Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <QuickActions />
        </div>
        <div className="lg:col-span-1">
          <SystemHealth />
        </div>
      </div>

      {/* View Storefront Link */}
      <div className="pt-4 border-t border-[#E8DCC9] flex justify-end">
        <a
          href="/"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 text-sm font-medium text-[#5F5A54] hover:text-[#C65A28] transition-colors"
        >
          Open Storefront <ExternalLink className="w-4 h-4" />
        </a>
      </div>
    </div>
  );
}
