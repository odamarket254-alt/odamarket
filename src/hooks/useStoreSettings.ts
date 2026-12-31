import { useEffect } from 'react';
import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { adminApi } from '../lib/adminApi';

export interface PublicStoreConfig {
  general: {
    marketplace_name: string;
    tagline: string;
    currency_code: string;
    currency_symbol: string;
    timezone: string;
    default_commission_rate: number;
    maintenance_mode: boolean;
  };
  branding: {
    logo_url: string;
    favicon_url: string;
    primary_color: string;
    secondary_color: string;
    accent_color: string;
    email_header_text: string;
  };
  contact: {
    support_email: string;
    support_phone: string;
    whatsapp_number: string;
    physical_address: string;
    city: string;
    country: string;
  };
  orders: {
    auto_cancel_unpaid_hours: number;
    allow_guest_browsing: boolean;
    min_order_amount: number;
    require_pickup_verification: boolean;
    enable_third_party_collection: boolean;
  };
  delivery: {
    standard_fee: number;
    express_fee: number;
    pickup_fee: number;
    free_delivery_threshold: number;
    enable_standard: boolean;
    enable_express: boolean;
    enable_pickup: boolean;
    estimated_standard_hours: string;
    estimated_express_hours: string;
  };
  payments: {
    mpesa_enabled: boolean;
    payhero_enabled: boolean;
    allow_manual_confirmation: boolean;
    payment_timeout_seconds: number;
  };
}

export const DEFAULT_PUBLIC_CONFIG: PublicStoreConfig = {
  general: {
    marketplace_name: 'ODA Market',
    tagline: 'Fresh Groceries, Electronics & Everyday Essentials Delivered Fast',
    currency_code: 'KES',
    currency_symbol: 'KSh',
    timezone: 'Africa/Nairobi',
    default_commission_rate: 8.5,
    maintenance_mode: false,
  },
  branding: {
    logo_url: '',
    favicon_url: '',
    primary_color: '#C65A28',
    secondary_color: '#FAF5EC',
    accent_color: '#3A2418',
    email_header_text: 'ODA Market Marketplace',
  },
  contact: {
    support_email: 'support@odamarket.co.ke',
    support_phone: '+254700000000',
    whatsapp_number: '+254700000000',
    physical_address: 'Nairobi Central Business District',
    city: 'Nairobi',
    country: 'Kenya',
  },
  orders: {
    auto_cancel_unpaid_hours: 24,
    allow_guest_browsing: true,
    min_order_amount: 1,
    require_pickup_verification: true,
    enable_third_party_collection: true,
  },
  delivery: {
    standard_fee: 0,
    express_fee: 250,
    pickup_fee: 0,
    free_delivery_threshold: 5000,
    enable_standard: true,
    enable_express: true,
    enable_pickup: true,
    estimated_standard_hours: '24-48 hours',
    estimated_express_hours: '2-4 hours',
  },
  payments: {
    mpesa_enabled: true,
    payhero_enabled: true,
    allow_manual_confirmation: false,
    payment_timeout_seconds: 120,
  },
};

interface StoreConfigState {
  config: PublicStoreConfig;
  loaded: boolean;
  loading: boolean;
  fetchConfig: (force?: boolean) => Promise<void>;
}

const useStoreConfigStore = create<StoreConfigState>((set, get) => ({
  config: DEFAULT_PUBLIC_CONFIG,
  loaded: false,
  loading: false,
  fetchConfig: async (force = false) => {
    if (!force && (get().loaded || get().loading)) return;
    set({ loading: true });
    try {
      const res = await adminApi.publicGet('/public/store-config');
      if (res?.success && res?.config) {
        set({
          config: {
            general: { ...DEFAULT_PUBLIC_CONFIG.general, ...(res.config.general || {}) },
            branding: { ...DEFAULT_PUBLIC_CONFIG.branding, ...(res.config.branding || {}) },
            contact: { ...DEFAULT_PUBLIC_CONFIG.contact, ...(res.config.contact || {}) },
            orders: { ...DEFAULT_PUBLIC_CONFIG.orders, ...(res.config.orders || {}) },
            delivery: { ...DEFAULT_PUBLIC_CONFIG.delivery, ...(res.config.delivery || {}) },
            payments: { ...DEFAULT_PUBLIC_CONFIG.payments, ...(res.config.payments || {}) },
          },
          loaded: true,
          loading: false,
        });
      } else {
        set({ loaded: true, loading: false });
      }
    } catch {
      set({ loaded: true, loading: false });
    }
  },
}));

let settingsChannel: ReturnType<typeof supabase.channel> | null = null;
let settingsRefs = 0;

export function useStoreSettings() {
  const { config, loaded, loading, fetchConfig } = useStoreConfigStore();

  useEffect(() => {
    void fetchConfig();
    settingsRefs += 1;
    if (!settingsChannel) {
      settingsChannel = supabase
        .channel('oda_public_store_settings_sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'store_settings' }, () => {
          void fetchConfig(true);
        })
        .subscribe();
    }
    return () => {
      settingsRefs = Math.max(0, settingsRefs - 1);
      if (settingsRefs === 0 && settingsChannel) {
        supabase.removeChannel(settingsChannel);
        settingsChannel = null;
      }
    };
  }, [fetchConfig]);

  return {
    config,
    loaded,
    loading,
    refresh: () => fetchConfig(true),
  };
}
