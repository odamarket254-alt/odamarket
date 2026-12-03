import { toast, type ExternalToast } from 'sonner';

/**
 * ODA Market — Consistent Notification Dispatcher
 * Wraps Sonner with calm, readable, deduplicated customer-facing notifications.
 */
export const notify = {
  success(message: string, options?: ExternalToast) {
    return toast.success(message, {
      duration: 4000,
      ...options,
    });
  },

  error(message: string, options?: ExternalToast) {
    return toast.error(message, {
      duration: 5500,
      ...options,
    });
  },

  warning(message: string, options?: ExternalToast) {
    return toast.warning(message, {
      duration: 5000,
      ...options,
    });
  },

  info(message: string, options?: ExternalToast) {
    return toast.info(message, {
      duration: 4000,
      ...options,
    });
  },

  loading(message: string, options?: ExternalToast) {
    return toast.loading(message, {
      ...options,
    });
  },

  dismiss(id?: string | number) {
    toast.dismiss(id);
  },
};
