import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { CUSTOMER_MESSAGES, logClientDeveloperError, notifyAppError } from '../lib/errorHandling';
import { notify } from '../lib/notify';

interface WishlistItem {
  id: string;
  product_id: string;
  products: any;
}

interface WishlistState {
  items: WishlistItem[];
  loading: boolean;
  initialized: boolean;
  fetchWishlist: (userId: string) => Promise<void>;
  toggleWishlist: (userId: string, productId: string) => Promise<void>;
  isInWishlist: (productId: string) => boolean;
  clearWishlist: () => void;
}

export const useWishlistStore = create<WishlistState>((set, get) => ({
  items: [],
  loading: false,
  initialized: false,

  fetchWishlist: async (userId: string) => {
    if (!userId) return;
    set({ loading: true });
    try {
      const { data, error } = await supabase
        .from('wishlist_items')
        .select('id, product_id, products(*)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) {
        logClientDeveloperError(error, { operation: 'wishlist' });
        return;
      }
      set({ items: data || [], initialized: true });
    } catch (err) {
      logClientDeveloperError(err, { operation: 'wishlist' });
    } finally {
      set({ loading: false });
    }
  },

  toggleWishlist: async (userId: string, productId: string) => {
    if (!userId) {
      notify.info("Please sign in to save items to your wishlist.");
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      notify.warning(CUSTOMER_MESSAGES.network);
      return;
    }

    const { items } = get();
    const existingItem = items.find(item => item.product_id === productId);

    if (existingItem) {
      set({ items: items.filter(item => item.product_id !== productId) });
      try {
        const { error } = await supabase
          .from('wishlist_items')
          .delete()
          .eq('id', existingItem.id);

        if (error) {
          set({ items });
          notifyAppError(error, {
            operation: 'wishlist',
            fallbackMessage: 'We could not update your wishlist right now. Please try again.',
          });
          return;
        }
        notify.success("Removed from wishlist.");
      } catch (err) {
        set({ items });
        notifyAppError(err, {
          operation: 'wishlist',
          fallbackMessage: 'We could not update your wishlist right now. Please try again.',
        });
      }
    } else {
      try {
        const { data, error } = await supabase
          .from('wishlist_items')
          .insert([{ user_id: userId, product_id: productId }])
          .select('id, product_id, products(*)')
          .single();

        if (error) {
          notifyAppError(error, {
            operation: 'wishlist',
            fallbackMessage: 'We could not add this item to your wishlist. Please try again.',
          });
          return;
        }

        set({ items: [data, ...items] });
        notify.success("Added to wishlist.");
      } catch (err) {
        notifyAppError(err, {
          operation: 'wishlist',
          fallbackMessage: 'We could not add this item to your wishlist. Please try again.',
        });
      }
    }
  },

  isInWishlist: (productId: string) => {
    return get().items.some(item => item.product_id === productId);
  },

  clearWishlist: () => set({ items: [], initialized: false })
}));
