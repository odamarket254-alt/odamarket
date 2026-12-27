import React, { useState, useEffect, useCallback } from 'react';
import {
  DollarSign,
  TrendingUp,
  CreditCard,
  RotateCcw,
  Receipt,
  Download,
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  Calendar,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

interface AdminFinancePageProps {
  defaultTab?: 'revenue' | 'payments' | 'refunds' | 'expenses';
}

export default function AdminFinancePage({ defaultTab = 'revenue' }: AdminFinancePageProps) {
  const { can } = useAdminPermissions();
  const [activeTab, setActiveTab] = useState<'revenue' | 'payments' | 'refunds' | 'expenses'>(defaultTab);
  const [rangePreset, setRangePreset] = useState<'7d' | '30d' | '90d' | 'all'>('30d');
  const [summary, setSummary] = useState<any>(null);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [refunds, setRefunds] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [txStatusFilter, setTxStatusFilter] = useState('all');

  // Expense modal state
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [expenseForm, setExpenseForm] = useState({
    category: 'Logistics & Fuel',
    title: '',
    amount: '',
    reference_number: '',
    notes: '',
    incurred_at: new Date().toISOString().slice(0, 10),
  });

  // Refund modal state
  const [showRefundForm, setShowRefundForm] = useState(false);
  const [refundForm, setRefundForm] = useState({
    order_id: '',
    amount: '',
    reason: '',
    refund_method: 'mpesa',
    recipient_phone: '',
  });
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);

  const computeDateQuery = useCallback(() => {
    if (rangePreset === 'all') return '';
    const days = rangePreset === '7d' ? 7 : rangePreset === '30d' ? 30 : 90;
    const from = new Date(Date.now() - days * 86400000).toISOString();
    return `?from=${encodeURIComponent(from)}`;
  }, [rangePreset]);

  const loadFinance = useCallback(async () => {
    setLoading(true);
    try {
      const q = computeDateQuery();
      const txQuery = txStatusFilter !== 'all' ? `?status=${encodeURIComponent(txStatusFilter)}` : '';
      const [sumRes, txRes, refRes, expRes] = await Promise.all([
        adminApi.get(`/finance/summary${q}`),
        adminApi.get(`/finance/transactions${txQuery}`),
        adminApi.get('/finance/refunds'),
        adminApi.get('/finance/expenses'),
      ]);
      setSummary(sumRes?.summary || null);
      setTransactions(Array.isArray(txRes?.transactions) ? txRes.transactions : []);
      setRefunds(Array.isArray(refRes?.refunds) ? refRes.refunds : []);
      setExpenses(Array.isArray(expRes?.expenses) ? expRes.expenses : []);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load financial records.');
    } finally {
      setLoading(false);
    }
  }, [computeDateQuery, txStatusFilter]);

  useEffect(() => {
    void loadFinance();
  }, [loadFinance]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_finance_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => void loadFinance())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_transactions' }, () => void loadFinance())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_refunds' }, () => void loadFinance())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'finance_expenses' }, () => void loadFinance())
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadFinance]);

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await adminApi.post('/finance/expenses', {
        ...expenseForm,
        amount: Number(expenseForm.amount),
      });
      toast.success('Operational expense recorded.');
      setShowExpenseForm(false);
      setExpenseForm({
        category: 'Logistics & Fuel',
        title: '',
        amount: '',
        reference_number: '',
        notes: '',
        incurred_at: new Date().toISOString().slice(0, 10),
      });
      await loadFinance();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to record expense.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteExpense = async (id: string) => {
    try {
      await adminApi.del(`/finance/expenses/${id}`);
      toast.success('Expense removed.');
      await loadFinance();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to delete expense.');
    }
  };

  const handleCreateRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await adminApi.post('/finance/refunds', {
        ...refundForm,
        amount: Number(refundForm.amount),
      });
      toast.success('Refund request recorded.');
      setShowRefundForm(false);
      setRefundForm({ order_id: '', amount: '', reason: '', refund_method: 'mpesa', recipient_phone: '' });
      await loadFinance();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create refund request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateRefundStatus = async (refundId: string, status: 'approved' | 'processed' | 'rejected') => {
    try {
      await adminApi.patch(`/finance/refunds/${refundId}`, { status });
      toast.success(`Refund marked as ${status}.`);
      await loadFinance();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to update refund.');
    }
  };

  const handleExportFinanceCsv = () => {
    const rows: string[][] = [
      ['Metric', 'Value (KES)'],
      ['Verified Gross Sales', String(summary?.grossRevenue ?? 0)],
      ['Delivery Fees Collected', String(summary?.totalDeliveryFees ?? 0)],
      ['Coupon Discounts Given', String(summary?.totalDiscounts ?? 0)],
      ['Platform Commission Revenue', String(summary?.totalCommission ?? 0)],
      ['Processed Refunds', String(summary?.refundedAmount ?? 0)],
      ['Operational Expenses', String(summary?.totalExpenses ?? 0)],
      ['Net Operating Revenue', String(summary?.netRevenue ?? 0)],
      ['Verified Paid Orders', String(summary?.verifiedOrderCount ?? 0)],
      [],
      ['Payment Transactions Reference', 'Order', 'Phone', 'Amount (KES)', 'Status', 'M-Pesa Receipt', 'Date'],
      ...transactions.map((t) => [
        t.external_reference || t.payhero_reference || t.id,
        t.order?.order_number || t.order_id,
        t.phone_number || '',
        String(t.amount || 0),
        t.payment_status || '',
        t.mpesa_receipt_number || '',
        t.created_at || '',
      ]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `oda-finance-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const fmtKes = (v: any) => `KSh ${Math.round(Number(v || 0)).toLocaleString()}`;

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Finance & Revenue Ledger</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Strictly calculated from verified successful payments (pending, cancelled & failed checkouts excluded).
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-[#FFFDF8] border border-[#E8DCC9] rounded-lg p-1 text-xs">
            <Calendar className="w-3.5 h-3.5 text-[#8B857D] ml-1.5" />
            {(['7d', '30d', '90d', 'all'] as const).map((p) => (
              <button
                key={p}
                onClick={() => setRangePreset(p)}
                className={`px-2.5 py-1 rounded-md font-medium uppercase ${
                  rangePreset === p ? 'bg-[#C65A28] text-white' : 'text-[#5F5A54] hover:bg-[#FAF5EC]'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          <button
            onClick={() => void loadFinance()}
            className="flex items-center gap-1.5 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={handleExportFinanceCsv}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#5F5A54] font-semibold uppercase">
            <span>Verified Revenue</span>
            <DollarSign className="w-4 h-4 text-[#C65A28]" />
          </div>
          <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
            {fmtKes(summary?.grossRevenue)}
          </div>
          <p className="text-xs text-[#8B857D] mt-1 tabular-nums">
            {summary?.verifiedOrderCount ?? 0} verified paid order(s)
          </p>
        </div>

        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#5F5A54] font-semibold uppercase">
            <span>Net Revenue</span>
            <TrendingUp className="w-4 h-4 text-emerald-700" />
          </div>
          <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
            {fmtKes(summary?.netRevenue)}
          </div>
          <p className="text-xs text-[#8B857D] mt-1 tabular-nums">
            After {fmtKes(summary?.refundedAmount)} refunds & {fmtKes(summary?.totalExpenses)} expenses
          </p>
        </div>

        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#5F5A54] font-semibold uppercase">
            <span>Commission ({summary?.commissionRate ?? 8.5}%)</span>
            <CreditCard className="w-4 h-4 text-[#C65A28]" />
          </div>
          <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
            {fmtKes(summary?.totalCommission)}
          </div>
          <p className="text-xs text-[#8B857D] mt-1 tabular-nums">
            Delivery collected: {fmtKes(summary?.totalDeliveryFees)}
          </p>
        </div>

        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#5F5A54] font-semibold uppercase">
            <span>Pending Refunds</span>
            <RotateCcw className="w-4 h-4 text-amber-700" />
          </div>
          <div className="text-2xl font-bold text-[#3A2418] mt-2 tabular-nums">
            {summary?.pendingRefundsCount ?? 0}
          </div>
          <p className="text-xs text-[#8B857D] mt-1 tabular-nums">
            Discounts applied: {fmtKes(summary?.totalDiscounts)}
          </p>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-2 border-b border-[#E8DCC9] pb-1 overflow-x-auto">
        {[
          { id: 'revenue', label: 'Revenue & Commission', icon: TrendingUp },
          { id: 'payments', label: 'M-Pesa Transactions', icon: CreditCard },
          { id: 'refunds', label: 'Refunds', icon: RotateCcw },
          { id: 'expenses', label: 'Expenses', icon: Receipt },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id as any)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-t-lg border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === t.id
                ? 'border-[#C65A28] text-[#C65A28] bg-[#FFFDF8]'
                : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'
            }`}
          >
            <t.icon className="w-4 h-4" />
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'revenue' && (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-6 shadow-sm">
          <h2 className="font-bold text-[#3A2418] mb-4">Daily Verified Revenue vs Commission</h2>
          {Array.isArray(summary?.chartSeries) && summary.chartSeries.length > 0 ? (
            <div className="h-[340px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={summary.chartSeries} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8DCC9" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#5F5A54' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#5F5A54' }} />
                  <Tooltip
                    formatter={(value: any) => fmtKes(value)}
                    contentStyle={{
                      backgroundColor: '#FFFDF8',
                      borderColor: '#E8DCC9',
                      borderRadius: '12px',
                    }}
                  />
                  <Area type="monotone" dataKey="revenue" name="Gross Sales" stroke="#C65A28" fill="#C65A28" fillOpacity={0.18} />
                  <Area type="monotone" dataKey="commission" name="Commission" stroke="#3A2418" fill="#3A2418" fillOpacity={0.12} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="py-16 text-center text-sm text-[#8B857D]">
              No verified paid transactions found within the selected period.
            </div>
          )}
        </div>
      )}

      {activeTab === 'payments' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between bg-[#FFFDF8] p-4 rounded-2xl border border-[#E8DCC9]">
            <select
              value={txStatusFilter}
              onChange={(e) => setTxStatusFilter(e.target.value)}
              className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
            >
              <option value="all">All Payment Statuses</option>
              <option value="successful">Successful</option>
              <option value="processing">Processing</option>
              <option value="pending">Pending</option>
              <option value="cancelled">Cancelled</option>
              <option value="failed">Failed</option>
            </select>
            <span className="text-xs text-[#5F5A54] tabular-nums">{transactions.length} transactions</span>
          </div>

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Order</th>
                    <th className="px-5 py-3 font-semibold">References & Receipt</th>
                    <th className="px-5 py-3 font-semibold">Phone</th>
                    <th className="px-5 py-3 font-semibold">Amount</th>
                    <th className="px-5 py-3 font-semibold">Status</th>
                    <th className="px-5 py-3 font-semibold">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DCC9]">
                  {transactions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-[#8B857D]">
                        No payment transactions recorded.
                      </td>
                    </tr>
                  ) : (
                    transactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-[#FAF5EC]/60">
                        <td className="px-5 py-3 font-semibold text-[#3A2418]">
                          {tx.order?.order_number || String(tx.order_id || '').slice(0, 8)}
                        </td>
                        <td className="px-5 py-3 text-xs">
                          <div className="font-mono text-[#3A2418]">{tx.payhero_reference || tx.external_reference}</div>
                          {tx.mpesa_receipt_number && (
                            <div className="text-emerald-700 font-semibold">Receipt: {tx.mpesa_receipt_number}</div>
                          )}
                        </td>
                        <td className="px-5 py-3 text-xs text-[#5F5A54] tabular-nums">{tx.phone_number || '—'}</td>
                        <td className="px-5 py-3 font-semibold text-[#3A2418] tabular-nums">{fmtKes(tx.amount)}</td>
                        <td className="px-5 py-3">
                          <span
                            className={`text-xs font-semibold uppercase ${
                              tx.payment_status === 'successful'
                                ? 'text-emerald-700'
                                : tx.payment_status === 'processing'
                                ? 'text-amber-700'
                                : 'text-[#B94A48]'
                            }`}
                          >
                            {tx.payment_status}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-xs text-[#5F5A54] tabular-nums">
                          {new Date(tx.created_at).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'refunds' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            {can('finance', 'create') && (
              <button
                onClick={() => setShowRefundForm(!showRefundForm)}
                className="flex items-center gap-1.5 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Log Refund Request
              </button>
            )}
          </div>

          {showRefundForm && (
            <form onSubmit={handleCreateRefund} className="bg-[#FFFDF8] p-5 rounded-2xl border border-[#E8DCC9] grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <input
                required
                placeholder="Order UUID"
                value={refundForm.order_id}
                onChange={(e) => setRefundForm({ ...refundForm, order_id: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <input
                required
                type="number"
                placeholder="Amount (KSh)"
                value={refundForm.amount}
                onChange={(e) => setRefundForm({ ...refundForm, amount: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <input
                required
                placeholder="Reason for refund"
                value={refundForm.reason}
                onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <input
                placeholder="Recipient M-Pesa Phone (optional)"
                value={refundForm.recipient_phone}
                onChange={(e) => setRefundForm({ ...refundForm, recipient_phone: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <div className="sm:col-span-2 flex justify-end gap-2">
                <button type="button" onClick={() => setShowRefundForm(false)} className="px-3 py-1.5 border border-[#E8DCC9] rounded-lg">
                  Cancel
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-1.5 bg-[#C65A28] text-white rounded-lg font-medium">
                  Submit Refund
                </button>
              </div>
            </form>
          )}

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Order</th>
                    <th className="px-5 py-3 font-semibold">Amount</th>
                    <th className="px-5 py-3 font-semibold">Reason</th>
                    <th className="px-5 py-3 font-semibold">Status</th>
                    <th className="px-5 py-3 font-semibold text-right">Workflow</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DCC9]">
                  {refunds.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-10 text-center text-[#8B857D]">
                        No refunds requested yet.
                      </td>
                    </tr>
                  ) : (
                    refunds.map((ref) => (
                      <tr key={ref.id} className="hover:bg-[#FAF5EC]/60">
                        <td className="px-5 py-3 font-semibold text-[#3A2418]">
                          {ref.order?.order_number || String(ref.order_id).slice(0, 8)}
                        </td>
                        <td className="px-5 py-3 font-bold text-[#3A2418] tabular-nums">{fmtKes(ref.amount)}</td>
                        <td className="px-5 py-3 text-xs text-[#5F5A54]">{ref.reason}</td>
                        <td className="px-5 py-3">
                          <span
                            className={`text-xs font-semibold uppercase ${
                              ref.status === 'processed' || ref.status === 'approved'
                                ? 'text-emerald-700'
                                : ref.status === 'rejected'
                                ? 'text-[#B94A48]'
                                : 'text-amber-700'
                            }`}
                          >
                            {ref.status}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right space-x-1.5 whitespace-nowrap">
                          {can('finance', 'approve') && ref.status === 'pending' && (
                            <>
                              <button
                                onClick={() => void handleUpdateRefundStatus(ref.id, 'processed')}
                                className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-700"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />
                                Mark Processed
                              </button>
                              <button
                                onClick={() => void handleUpdateRefundStatus(ref.id, 'rejected')}
                                className="px-2.5 py-1 rounded-lg bg-red-50 border border-red-200 text-xs font-semibold text-[#B94A48]"
                              >
                                <XCircle className="w-3.5 h-3.5 inline mr-1" />
                                Reject
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'expenses' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            {can('finance', 'create') && (
              <button
                onClick={() => setShowExpenseForm(!showExpenseForm)}
                className="flex items-center gap-1.5 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Record Expense
              </button>
            )}
          </div>

          {showExpenseForm && (
            <form onSubmit={handleCreateExpense} className="bg-[#FFFDF8] p-5 rounded-2xl border border-[#E8DCC9] grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
              <input
                required
                placeholder="Expense Title *"
                value={expenseForm.title}
                onChange={(e) => setExpenseForm({ ...expenseForm, title: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <select
                value={expenseForm.category}
                onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              >
                <option>Logistics & Fuel</option>
                <option>Hub Operations</option>
                <option>Marketing & Ads</option>
                <option>Packaging & Supplies</option>
                <option>Staff & Allowances</option>
                <option>Software & Cloud</option>
              </select>
              <input
                required
                type="number"
                placeholder="Amount (KSh) *"
                value={expenseForm.amount}
                onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <input
                type="date"
                value={expenseForm.incurred_at}
                onChange={(e) => setExpenseForm({ ...expenseForm, incurred_at: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <input
                placeholder="Reference / Receipt No."
                value={expenseForm.reference_number}
                onChange={(e) => setExpenseForm({ ...expenseForm, reference_number: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <input
                placeholder="Notes"
                value={expenseForm.notes}
                onChange={(e) => setExpenseForm({ ...expenseForm, notes: e.target.value })}
                className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
              />
              <div className="sm:col-span-3 flex justify-end gap-2">
                <button type="button" onClick={() => setShowExpenseForm(false)} className="px-3 py-1.5 border border-[#E8DCC9] rounded-lg">
                  Cancel
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-1.5 bg-[#C65A28] text-white rounded-lg font-medium">
                  Save Expense
                </button>
              </div>
            </form>
          )}

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Date</th>
                    <th className="px-5 py-3 font-semibold">Title & Ref</th>
                    <th className="px-5 py-3 font-semibold">Category</th>
                    <th className="px-5 py-3 font-semibold">Amount</th>
                    <th className="px-5 py-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DCC9]">
                  {expenses.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-10 text-center text-[#8B857D]">
                        No operational expenses recorded yet.
                      </td>
                    </tr>
                  ) : (
                    expenses.map((exp) => (
                      <tr key={exp.id} className="hover:bg-[#FAF5EC]/60">
                        <td className="px-5 py-3 text-xs text-[#5F5A54] tabular-nums">
                          {new Date(exp.incurred_at).toLocaleDateString()}
                        </td>
                        <td className="px-5 py-3">
                          <div className="font-semibold text-[#3A2418]">{exp.title}</div>
                          {exp.reference_number && (
                            <div className="text-xs font-mono text-[#8B857D]">{exp.reference_number}</div>
                          )}
                        </td>
                        <td className="px-5 py-3 text-xs text-[#5F5A54]">{exp.category}</td>
                        <td className="px-5 py-3 font-bold text-[#3A2418] tabular-nums">{fmtKes(exp.amount)}</td>
                        <td className="px-5 py-3 text-right">
                          {can('finance', 'delete') && (
                            <button
                              onClick={() => void handleDeleteExpense(exp.id)}
                              className="p-1.5 rounded-lg text-[#B94A48] hover:bg-red-50"
                              title="Delete Expense"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
