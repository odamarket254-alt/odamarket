export const LOGO_PATH = '/images/oda-logo.png.jpeg';

export const SANTA_HAT_OVERLAY_PATH = '/assets/aistudio/image_6c390490.png';

/**
 * Centralized seasonal Christmas theme configuration.
 * Set `IS_CHRISTMAS_SEASON_ACTIVE` to `false` (or set VITE_DISABLE_CHRISTMAS_DECORATIONS=true)
 * after the festive season to cleanly disable all Christmas decorations without changing
 * any original branding, logos, layouts, or checkout flows.
 */
const IS_CHRISTMAS_LOGO_HATS_ACTIVE = import.meta.env.VITE_DISABLE_CHRISTMAS_DECORATIONS !== 'true';

export const FESTIVE_DECORATIONS = {
  enabled: IS_CHRISTMAS_LOGO_HATS_ACTIVE,
  enableChristmasLogoHats: IS_CHRISTMAS_LOGO_HATS_ACTIVE,
  enableHeaderLights: false,
  enableFallingSnow: false,
  enableHomepageDecorations: false,
  enableChristmasBanner: false,
} as const;


