export const LOGO_PATH = '/images/oda-logo.png.jpeg';

export const SANTA_HAT_OVERLAY_PATH = '/assets/aistudio/image_6c390490.png';

/**
 * Centralized seasonal festive decoration configuration.
 * Set `enableChristmasLogoHats` to `false` (or set VITE_DISABLE_CHRISTMAS_DECORATIONS=true)
 * after the festive season to disable all Santa hat overlays without altering original logos.
 */
export const FESTIVE_DECORATIONS = {
  enableChristmasLogoHats: import.meta.env.VITE_DISABLE_CHRISTMAS_DECORATIONS !== 'true',
} as const;

