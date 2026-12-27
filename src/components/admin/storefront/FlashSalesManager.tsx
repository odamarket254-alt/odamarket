import React, { useEffect, useState, useCallback } from 'react';
import { Zap, Plus, Trash2, Play, Pause, Clock, Loader2, RefreshCw, X, CalendarClock } from 'lucide-react';
import { notify as toast } from '../../../lib/notify';
import { supabase } from '../../../lib/supabase';
import { adminApi } from '../../../lib/adminApi';
import { useAdminPermissions } from '../../../hooks/useAdminPermissions';
import { useLiveCountdown } from '../../../hooks/useFlashSales';

function SaleCountdown({ targetAt, prefix = 'Ends in' }: { targetAt: string; prefix?: string }) {
  const label = useLiveCountdown(targetAt);
  if (!label || label === 'Ended') return null;
  return (
    <span className="font-mono text-xs font-semibold tabular-nums text-[#C65A28]">
      {prefix} {label}
    </span>
  );
}

function toLocalDateTimeInput(date: Date): string {
  const offsetMs = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

export function FlashSalesManager() {
  const { can } = useAdminPermissions();
  const [flashSales, setFlashSales] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateSale, setShowCreateSale] = useState(false);
  const [editingSaleId, setEditingSaleId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [saleForm, setSaleForm] = useState({
    title: '',
    description: '',
    badge_text: 'FLASH SALE',
    starts_at: toLocalDateTimeInput(new Date(Date.now() - 60000)),
    ends_at: toLocalDateTimeInput(new Date(Date.now() + 24 * 3600000)),
    is_active: true,
  });

  // Add item form per flash sale
  const [addingSaleId, setAddingSaleId] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState({
    product_id: '',
    flash_price: '',
    promo_stock_limit: '10',
    max_qty_per_order: '3',
  });

  const canCreate = can('flash_sales', 'create');
  const canEdit = can('flash_sales', 'edit');
  const canDelete = can('flash_sales', 'delete');

  const loadFlashSales = useCallback(async () => {
    setLoading(true);
    try {
      const [fsRes, prodRes] = await Promise.all([
        adminApi.get('/flash-sales'),
        supabase.from('products').select('id, name, price, sale_price, stock, image_url').eq('is_active', true).order('name'),
      ]);
      setFlashSales(Array.isArray(fsRes?.flashSales) ? fsRes.flashSales : []);
      setProducts(prodRes.data || []);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load flash sales.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFlashSales();
  }, [loadFlashSales]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_flash_sales_manager_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'flash_sales' }, () => void loadFlashSales())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'flash_sale_items' }, () => void loadFlashSales())
      .subscribe();
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.clearInterval(timer);
      supabase.removeChannel(channel);
    };
  }, [loadFlashSales]);

  const openCreateModal = () => {
    setEditingSaleId(null);
    setSaleForm({
      title: '',
      description: '',
      badge_text: 'FLASH SALE',
      starts_at: toLocalDateTimeInput(new Date(Date.now() - 60000)),
      ends_at: toLocalDateTimeInput(new Date(Date.now() + 24 * 3600000)),
      is_active: true,
    });
    setShowCreateSale(true);
  };

  const openEditScheduleModal = (sale: any) => {
    const startRaw = sale.starts_at || sale.start_time;
    const endRaw = sale.ends_at || sale.end_time;
    setEditingSaleId(sale.id);
    setSaleForm({
      title: sale.title || '',
      description: sale.description || '',
      badge_text: sale.badge_text || 'FLASH SALE',
      starts_at: startRaw ? toLocalDateTimeInput(new Date(startRaw)) : toLocalDateTimeInput(new Date()),
      ends_at: endRaw ? toLocalDateTimeInput(new Date(endRaw)) : toLocalDateTimeInput(new Date(Date.now() + 24 * 3600000)),
      is_active: sale.is_active !== false,
    });
    setShowCreateSale(true);
  };

  const applySchedulePreset = (startOffsetMinutes: number, durationHours: number) => {
    const start = new Date(Date.now() + startOffsetMinutes * 60000);
    const end = new Date(start.getTime() + durationHours * 3600000);
    setSaleForm((prev) => ({
      ...prev,
      starts_at: toLocalDateTimeInput(start),
      ends_at: toLocalDateTimeInput(end),
    }));
  };

  const handleSaveSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saleForm.title.trim()) {
      toast.error('Flash sale title is required.');
      return;
    }
    if (new Date(saleForm.ends_at).getTime() <= new Date(saleForm.starts_at).getTime()) {
      toast.error('End date/time must be strictly after start date/time.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...saleForm,
        starts_at: new Date(saleForm.starts_at).toISOString(),
        ends_at: new Date(saleForm.ends_at).toISOString(),
      };
      if (editingSaleId) {
        await adminApi.patch(`/flash-sales/${editingSaleId}`, payload);
        toast.success('Flash sale schedule updated.');
      } else {
        await adminApi.post('/flash-sales', payload);
        toast.success('Flash sale campaign scheduled.');
      }
      setShowCreateSale(false);
      setEditingSaleId(null);
      await loadFlashSales();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save flash sale.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSale = async (sale: any) => {
    try {
      await adminApi.patch(`/flash-sales/${sale.id}`, { is_active: !sale.is_active });
      toast.success(`${sale.title} ${!sale.is_active ? 'activated' : 'paused'}.`);
      await loadFlashSales();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to update flash sale.');
    }
  };

  const handleDeleteSale = async (sale: any) => {
    if (!window.confirm(`Delete flash sale "${sale.title}" and all its promotional items?`)) return;
    try {
      await adminApi.del(`/flash-sales/${sale.id}`);
      toast.success('Flash sale deleted.');
      await loadFlashSales();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete flash sale.');
    }
  };

  const handleAddItem = async (e: React.FormEvent, saleId: string) => {
    e.preventDefault();
    const product = products.find((p) => p.id === itemForm.product_id);
    if (!product) {
      toast.error('Please select a product.');
      return;
    }
    const flashPrice = Number(itemForm.flash_price);
    const promoLimit = Number(itemForm.promo_stock_limit);
    const origPrice = Number(product.price || 0);

    if (!Number.isFinite(flashPrice) || flashPrice <= 0 || flashPrice >= origPrice) {
      toast.error(`Flash price must be strictly lower than original price (KSh ${origPrice.toLocaleString()}).`);
      return;
    }
    if (!Number.isFinite(promoLimit) || promoLimit <= 0 || promoLimit > Number(product.stock || 0)) {
      toast.error(`Promo stock cap cannot exceed available inventory (${product.stock} units).`);
      return;
    }

    setSaving(true);
    try {
      await adminApi.post(`/flash-sales/${saleId}/items`, {
        product_id: itemForm.product_id,
        flash_price: flashPrice,
        promo_stock_limit: promoLimit,
        max_qty_per_order: Number(itemForm.max_qty_per_order || 5),
      });
      toast.success(`${product.name} added to flash sale.`);
      setAddingSaleId(null);
      setItemForm({ product_id: '', flash_price: '', promo_stock_limit: '10', max_qty_per_order: '3' });
      await loadFlashSales();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to add product to flash sale.');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveItem = async (saleId: string, itemId: string) => {
    try {
      await adminApi.del(`/flash-sales/${saleId}/items/${itemId}`);
      toast.success('Product removed from flash sale.');
      await loadFlashSales();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to remove product.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#3A2418] flex items-center gap-2">
            <Zap className="w-5 h-5 text-[#C65A28]" />
            Flash Sales Manager
          </h2>
          <p className="text-sm text-[#5F5A54]">
            Schedule timed flash deals with capped promo inventory that enforces server-side checkout pricing.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => void loadFlashSales()}
            className="flex items-center gap-1.5 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreate && (
            <button
              onClick={openCreateModal}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Flash Sale
            </button>
          )}
        </div>
      </div>

      {loading && flashSales.length === 0 ? (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-12 text-center">
          <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mx-auto" />
        </div>
      ) : flashSales.length === 0 ? (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-12 text-center text-[#8B857D]">
          <Zap className="w-10 h-10 mx-auto mb-2 opacity-30" />
          No flash sale campaigns yet. Create one to launch limited-time pricing across your storefront.
        </div>
      ) : (
        <div className="space-y-5">
          {flashSales.map((sale) => {
            const startAt = sale.starts_at || sale.start_time;
            const endAt = sale.ends_at || sale.end_time;
            const started = new Date(startAt).getTime() <= nowMs;
            const ended = new Date(endAt).getTime() <= nowMs;
            const live = sale.is_active && started && !ended;
            const items = Array.isArray(sale.items) ? sale.items : [];

            return (
              <div key={sale.id} className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
                <div className="px-6 py-4 bg-[#FAF5EC] border-b border-[#E8DCC9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h3 className="text-lg font-bold text-[#3A2418]">{sale.title}</h3>
                      <span
                        className={`text-xs font-bold uppercase ${
                          ended ? 'text-[#8B857D]' : live ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {ended ? 'Ended' : live ? 'Live Now' : sale.is_active ? 'Scheduled' : 'Paused'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-[#5F5A54] mt-1 tabular-nums">
                      <span>{new Date(startAt).toLocaleString()} → {new Date(endAt).toLocaleString()}</span>
                      {!ended && !started && sale.is_active && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-[#C65A28]" />
                          <SaleCountdown targetAt={startAt} prefix="Starts in" />
                        </span>
                      )}
                      {!ended && started && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-[#C65A28]" />
                          <SaleCountdown targetAt={endAt} prefix="Ends in" />
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {canEdit && (
                      <>
                        <button
                          onClick={() => openEditScheduleModal(sale)}
                          className="px-3 py-1.5 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-xs font-semibold text-[#3A2418] hover:bg-[#FAF5EC]"
                        >
                          <CalendarClock className="w-3.5 h-3.5 inline mr-1 text-[#C65A28]" />
                          Schedule Time
                        </button>
                        <button
                          onClick={() => setAddingSaleId(addingSaleId === sale.id ? null : sale.id)}
                          className="px-3 py-1.5 rounded-lg bg-[#C65A28] text-white text-xs font-semibold hover:bg-[#B24E20]"
                        >
                          <Plus className="w-3.5 h-3.5 inline mr-1" />
                          Add Product
                        </button>
                        <button
                          onClick={() => void handleToggleSale(sale)}
                          className="px-3 py-1.5 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-xs font-semibold text-[#3A2418]"
                        >
                          {sale.is_active ? (
                            <>
                              <Pause className="w-3.5 h-3.5 inline mr-1" /> Pause
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 inline mr-1" /> Activate
                            </>
                          )}
                        </button>
                      </>
                    )}
                    {canDelete && (
                      <button
                        onClick={() => void handleDeleteSale(sale)}
                        className="p-1.5 rounded-lg border border-red-200 text-[#B94A48] hover:bg-red-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {addingSaleId === sale.id && (
                  <form
                    onSubmit={(e) => handleAddItem(e, sale.id)}
                    className="p-5 bg-[#FAF5EC]/70 border-b border-[#E8DCC9] grid grid-cols-1 sm:grid-cols-5 gap-3 text-sm"
                  >
                    <select
                      required
                      value={itemForm.product_id}
                      onChange={(e) => setItemForm({ ...itemForm, product_id: e.target.value })}
                      className="sm:col-span-2 px-3 py-2 bg-white border border-[#E8DCC9] rounded-lg"
                    >
                      <option value="">Select Product...</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} (KSh {Number(p.price).toLocaleString()} · Stock: {p.stock})
                        </option>
                      ))}
                    </select>
                    <input
                      required
                      type="number"
                      min="1"
                      placeholder="Flash Price (KSh)"
                      value={itemForm.flash_price}
                      onChange={(e) => setItemForm({ ...itemForm, flash_price: e.target.value })}
                      className="px-3 py-2 bg-white border border-[#E8DCC9] rounded-lg"
                    />
                    <input
                      required
                      type="number"
                      min="1"
                      placeholder="Promo Stock Cap"
                      value={itemForm.promo_stock_limit}
                      onChange={(e) => setItemForm({ ...itemForm, promo_stock_limit: e.target.value })}
                      className="px-3 py-2 bg-white border border-[#E8DCC9] rounded-lg"
                    />
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="1"
                        title="Max Qty Per Order"
                        placeholder="Max/Order"
                        value={itemForm.max_qty_per_order}
                        onChange={(e) => setItemForm({ ...itemForm, max_qty_per_order: e.target.value })}
                        className="w-20 px-2 py-2 bg-white border border-[#E8DCC9] rounded-lg"
                      />
                      <button
                        type="submit"
                        disabled={saving}
                        className="flex-1 px-3 py-2 bg-[#C65A28] text-white rounded-lg font-semibold text-xs"
                      >
                        Add
                      </button>
                    </div>
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
                      <tr>
                        <th className="px-5 py-3 font-semibold">Product</th>
                        <th className="px-5 py-3 font-semibold">Flash vs Original</th>
                        <th className="px-5 py-3 font-semibold">Promo Stock Progress</th>
                        <th className="px-5 py-3 font-semibold">Max / Order</th>
                        <th className="px-5 py-3 font-semibold text-right">Remove</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E8DCC9]">
                      {items.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-5 py-6 text-center text-xs text-[#8B857D]">
                            No products added to this flash sale yet. Click &ldquo;Add Product&rdquo; above.
                          </td>
                        </tr>
                      ) : (
                        items.map((it: any) => {
                          const sold = Number(it.promo_sold_count || 0);
                          const cap = Math.max(1, Number(it.promo_stock_limit || 1));
                          const pct = Math.min(100, Math.round((sold / cap) * 100));
                          const discPct = Math.round(((Number(it.original_price) - Number(it.flash_price)) / Number(it.original_price || 1)) * 100);
                          return (
                            <tr key={it.id} className="hover:bg-[#FAF5EC]/40">
                              <td className="px-5 py-3 font-semibold text-[#3A2418]">
                                {it.product?.name || it.product_id}
                                <span className="ml-2 text-xs font-normal text-[#8B857D]">
                                  (Total Stock: {it.product?.stock ?? '—'})
                                </span>
                              </td>
                              <td className="px-5 py-3 tabular-nums">
                                <span className="font-bold text-[#C65A28]">
                                  KSh {Number(it.flash_price).toLocaleString()}
                                </span>
                                <span className="ml-2 text-xs line-through text-[#8B857D]">
                                  KSh {Number(it.original_price).toLocaleString()}
                                </span>
                                <span className="ml-2 text-xs font-semibold text-emerald-700">-{discPct}%</span>
                              </td>
                              <td className="px-5 py-3 w-56">
                                <div className="flex justify-between text-xs text-[#5F5A54] mb-1 tabular-nums">
                                  <span>{sold} sold</span>
                                  <span>{Math.max(0, cap - sold)} left</span>
                                </div>
                                <div className="h-2 bg-[#E8DCC9] rounded-full overflow-hidden">
                                  <div className="h-full bg-[#C65A28]" style={{ width: `${pct}%` }} />
                                </div>
                              </td>
                              <td className="px-5 py-3 text-xs text-[#5F5A54] tabular-nums">
                                {it.max_qty_per_order ?? 5}
                              </td>
                              <td className="px-5 py-3 text-right">
                                {canEdit && (
                                  <button
                                    onClick={() => void handleRemoveItem(sale.id, it.id)}
                                    className="p-1.5 rounded-lg text-[#B94A48] hover:bg-red-50"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showCreateSale && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveSale}
            className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-xl max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E8DCC9] pb-3">
              <h2 className="text-lg font-bold text-[#3A2418]">
                {editingSaleId ? 'Schedule Flash Sale Time' : 'Schedule New Flash Sale'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setShowCreateSale(false);
                  setEditingSaleId(null);
                }}
                className="p-1 text-[#5F5A54]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Title *</label>
                <input
                  required
                  value={saleForm.title}
                  onChange={(e) => setSaleForm({ ...saleForm, title: e.target.value })}
                  placeholder="e.g. Weekend Mega Flash Sale"
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1.5">Quick Schedule Presets</label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applySchedulePreset(-1, 24)}
                    className="px-2.5 py-1 rounded-md border border-[#E8DCC9] bg-[#FAF5EC] hover:bg-[#E8DCC9]/50 text-xs font-medium text-[#3A2418]"
                  >
                    Start Now (24h)
                  </button>
                  <button
                    type="button"
                    onClick={() => applySchedulePreset(5, 2)}
                    className="px-2.5 py-1 rounded-md border border-[#E8DCC9] bg-[#FAF5EC] hover:bg-[#E8DCC9]/50 text-xs font-medium text-[#3A2418]"
                  >
                    In 5 mins (2h)
                  </button>
                  <button
                    type="button"
                    onClick={() => applySchedulePreset(60, 6)}
                    className="px-2.5 py-1 rounded-md border border-[#E8DCC9] bg-[#FAF5EC] hover:bg-[#E8DCC9]/50 text-xs font-medium text-[#3A2418]"
                  >
                    In 1 hour (6h)
                  </button>
                  <button
                    type="button"
                    onClick={() => applySchedulePreset(-1, 48)}
                    className="px-2.5 py-1 rounded-md border border-[#E8DCC9] bg-[#FAF5EC] hover:bg-[#E8DCC9]/50 text-xs font-medium text-[#3A2418]"
                  >
                    Weekend (48h)
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#5F5A54] mb-1">Starts At *</label>
                  <input
                    required
                    type="datetime-local"
                    value={saleForm.starts_at}
                    onChange={(e) => setSaleForm({ ...saleForm, starts_at: e.target.value })}
                    className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#5F5A54] mb-1">Ends At *</label>
                  <input
                    required
                    type="datetime-local"
                    value={saleForm.ends_at}
                    onChange={(e) => setSaleForm({ ...saleForm, ends_at: e.target.value })}
                    className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block font-medium text-[#5F5A54] mb-1">Badge Label</label>
                  <input
                    value={saleForm.badge_text}
                    onChange={(e) => setSaleForm({ ...saleForm, badge_text: e.target.value })}
                    className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                  />
                </div>
                <label className="flex items-center gap-2 pt-5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={saleForm.is_active}
                    onChange={(e) => setSaleForm({ ...saleForm, is_active: e.target.checked })}
                    className="rounded border-[#E8DCC9] text-[#C65A28]"
                  />
                  <span className="text-sm font-medium text-[#3A2418]">Enable automatically at start time</span>
                </label>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={saleForm.description}
                  onChange={(e) => setSaleForm({ ...saleForm, description: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E8DCC9]">
              <button
                type="button"
                onClick={() => {
                  setShowCreateSale(false);
                  setEditingSaleId(null);
                }}
                className="px-4 py-2 border border-[#E8DCC9] rounded-lg text-sm font-medium text-[#5F5A54]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg text-sm font-medium"
              >
                {saving
                  ? 'Saving...'
                  : editingSaleId
                    ? 'Save Schedule'
                    : 'Create Flash Sale'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
