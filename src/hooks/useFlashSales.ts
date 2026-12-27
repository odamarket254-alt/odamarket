import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { adminApi } from '../lib/adminApi';

export interface ActiveFlashDeal {
  flash_sale_item_id: string;
  flash_sale_id: string;
  flash_sale_title: string;
  badge_text: string;
  starts_at: string;
  ends_at: string;
  product_id: string;
  original_price: number;
  flash_price: number;
  discount_percent: number;
  promo_stock_limit: number;
  promo_sold_count: number;
  remaining_promo_stock: number;
  max_qty_per_order: number;
  product?: any;
}

export interface ActiveCampaign {
  id: string;
  title: string;
  description?: string | null;
  campaign_type: 'banner' | 'flyer' | 'announcement' | 'email' | 'popup';
  status: string;
  target_segment: string;
  headline?: string | null;
  body_text?: string | null;
  cta_label?: string | null;
  cta_url?: string | null;
  image_url?: string | null;
  badge_text?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  impressions_count: number;
  clicks_count: number;
  conversions_count: number;
  attributed_revenue: number;
}

interface FlashSaleStoreState {
  sales: any[];
  upcomingSales: any[];
  items: ActiveFlashDeal[];
  itemsByProductId: Record<string, ActiveFlashDeal>;
  campaigns: ActiveCampaign[];
  loaded: boolean;
  loading: boolean;
  fetchPromotions: (force?: boolean) => Promise<void>;
}

let promoTransitionTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePromoTransition(
  nextTransitionAt: string | null | undefined,
  serverNow: string | null | undefined,
  onTrigger: () => void
) {
  if (promoTransitionTimer) {
    clearTimeout(promoTransitionTimer);
    promoTransitionTimer = null;
  }
  if (!nextTransitionAt) return;

  const targetMs = new Date(nextTransitionAt).getTime();
  if (!Number.isFinite(targetMs)) return;

  const serverMs = serverNow ? new Date(serverNow).getTime() : Date.now();
  const clockSkewMs = Number.isFinite(serverMs) ? Date.now() - serverMs : 0;
  const rawDelayMs = targetMs + clockSkewMs - Date.now() + 300;
  const maxTimeoutMs = 24 * 60 * 60 * 1000;
  const delayMs = Math.max(500, Math.min(rawDelayMs, maxTimeoutMs));

  promoTransitionTimer = setTimeout(() => {
    promoTransitionTimer = null;
    onTrigger();
  }, delayMs);
}

export const useFlashSaleStore = create<FlashSaleStoreState>((set, get) => ({
  sales: [],
  upcomingSales: [],
  items: [],
  itemsByProductId: {},
  campaigns: [],
  loaded: false,
  loading: false,
  fetchPromotions: async (force = false) => {
    if (!force && (get().loaded || get().loading)) return;
    set({ loading: true });
    try {
      const [flashRes, campRes] = await Promise.all([
        adminApi.publicGet('/public/flash-sales').catch(() => null),
        adminApi.publicGet('/public/campaigns').catch(() => null),
      ]);

      const nextItems: ActiveFlashDeal[] = Array.isArray(flashRes?.items) ? flashRes.items : [];
      const map: Record<string, ActiveFlashDeal> = {};
      for (const item of nextItems) {
        if (!item?.product_id) continue;
        const existing = map[item.product_id];
        if (
          !existing ||
          (item.remaining_promo_stock > 0 &&
            (existing.remaining_promo_stock <= 0 || item.flash_price < existing.flash_price))
        ) {
          map[item.product_id] = item;
        }
      }

      set({
        sales: Array.isArray(flashRes?.sales) ? flashRes.sales : [],
        upcomingSales: Array.isArray(flashRes?.upcomingSales) ? flashRes.upcomingSales : [],
        items: nextItems,
        itemsByProductId: map,
        campaigns: Array.isArray(campRes?.campaigns) ? campRes.campaigns : [],
        loaded: true,
        loading: false,
      });

      schedulePromoTransition(flashRes?.nextTransitionAt, flashRes?.serverNow, () => {
        void get().fetchPromotions(true);
      });
    } catch {
      set({ loaded: true, loading: false });
    }
  },
}));

let promoChannel: ReturnType<typeof supabase.channel> | null = null;
let promoRefs = 0;

export function useFlashSales() {
  const { sales, upcomingSales, items, itemsByProductId, campaigns, loaded, loading, fetchPromotions } =
    useFlashSaleStore();

  useEffect(() => {
    void fetchPromotions();
    promoRefs += 1;

    if (!promoChannel) {
      promoChannel = supabase
        .channel('oda_public_promotions_sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'flash_sales' }, () => {
          void fetchPromotions(true);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'flash_sale_items' }, () => {
          void fetchPromotions(true);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'marketing_campaigns' }, () => {
          void fetchPromotions(true);
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            void fetchPromotions(true);
          }
        });
    }

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void fetchPromotions(true);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      promoRefs = Math.max(0, promoRefs - 1);
      if (promoRefs === 0 && promoChannel) {
        supabase.removeChannel(promoChannel);
        promoChannel = null;
      }
    };
  }, [fetchPromotions]);

  return {
    sales,
    upcomingSales,
    items,
    itemsByProductId,
    campaigns,
    loaded,
    loading,
    refresh: () => fetchPromotions(true),
  };
}

export function formatCountdown(endsAt: string | null | undefined, nowMs: number = Date.now()): string {
  if (!endsAt) return '';
  const diff = new Date(endsAt).getTime() - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return 'Ended';

  const totalSeconds = Math.floor(diff / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) {
    return `${days}d ${pad(hours)}h ${pad(minutes)}m`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function useLiveCountdown(endsAt: string | null | undefined): string {
  const [label, setLabel] = useState(() => formatCountdown(endsAt));

  useEffect(() => {
    if (!endsAt) {
      setLabel('');
      return;
    }
    const update = () => setLabel(formatCountdown(endsAt));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  return label;
}

export function formatFlashEndsIn(endsAt: string | null | undefined, nowMs: number = Date.now()): string {
  if (!endsAt) return '';
  const diff = new Date(endsAt).getTime() - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return 'Ended';

  const totalSeconds = Math.floor(diff / 1000);
  const totalMinutes = Math.floor(diff / 60000);
  const totalHours = Math.floor(diff / 3600000);
  const totalDays = Math.floor(totalHours / 24);

  if (totalHours >= 48) {
    return `Ends in ${totalDays} days`;
  }
  if (totalHours >= 2) {
    return `Ends in ${totalHours} hrs`;
  }
  if (totalHours === 1) {
    return 'Ends in 1 hr';
  }
  if (totalMinutes >= 2) {
    return `Ends in ${totalMinutes} mins`;
  }
  if (totalMinutes === 1) {
    return 'Ends in 1 min';
  }
  return `Ends in ${Math.max(1, totalSeconds)}s`;
}

export function formatFlashEndStamp(endsAt: string | null | undefined): string {
  if (!endsAt) return '';
  const date = new Date(endsAt);
  if (!Number.isFinite(date.getTime())) return '';

  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);

  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const timeStr = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (isSameDay(date, now)) {
    return `Tod. ${timeStr}`;
  }
  if (isSameDay(date, tomorrow)) {
    return `Tom. ${timeStr}`;
  }
  const dateStr = date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  return `${dateStr}, ${timeStr}`;
}

export function useLiveFlashEndsIn(endsAt: string | null | undefined): string {
  const [label, setLabel] = useState(() => formatFlashEndsIn(endsAt));

  useEffect(() => {
    if (!endsAt) {
      setLabel('');
      return;
    }
    const update = () => setLabel(formatFlashEndsIn(endsAt));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  return label;
}

