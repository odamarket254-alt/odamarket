export type BannerPreset =
  | 'full_hero'
  | 'standard_hero'
  | 'announcement_bar'
  | 'in_content'
  | 'sidebar_square'
  | 'wide_strip';

export interface BannerSpec {
  id: BannerPreset;
  label: string;
  desktopPx: string;
  mobilePx: string;
  aspectRatioLabel: string;
  desktopAspectClass: string;
  mobileAspectClass: string;
  hint: string;
}

export const BANNER_SPECS: Record<BannerPreset, BannerSpec> = {
  full_hero: {
    id: 'full_hero',
    label: 'Full-Screen Hero',
    desktopPx: '1920 × 1080',
    mobilePx: '800 × 1200',
    aspectRatioLabel: '16:9 (Desktop) / 2:3 (Mobile)',
    desktopAspectClass: 'md:aspect-[16/9]',
    mobileAspectClass: 'aspect-[2/3]',
    hint: 'Best for immersive full-width hero slides.',
  },
  standard_hero: {
    id: 'standard_hero',
    label: 'Standard Hero Header',
    desktopPx: '1920 × 600 (or 1600 × 500)',
    mobilePx: '750 × 1000',
    aspectRatioLabel: '~3:1 (Desktop) / 3:4 (Mobile)',
    desktopAspectClass: 'md:aspect-[16/5]',
    mobileAspectClass: 'aspect-[3/4]',
    hint: 'Recommended for the main storefront hero carousel.',
  },
  announcement_bar: {
    id: 'announcement_bar',
    label: 'Top Announcement Bar',
    desktopPx: '1920 × 80 (to 120)',
    mobilePx: '375 × 60 (to 100)',
    aspectRatioLabel: 'Ultra-wide',
    desktopAspectClass: 'md:aspect-[16/1]',
    mobileAspectClass: 'aspect-[15/3]',
    hint: 'Slim strip at the top of the homepage.',
  },
  in_content: {
    id: 'in_content',
    label: 'In-Content / Blog Banner',
    desktopPx: '1200 × 400',
    mobilePx: '600 × 400',
    aspectRatioLabel: '3:1',
    desktopAspectClass: 'md:aspect-[3/1]',
    mobileAspectClass: 'aspect-[3/2]',
    hint: 'Ideal for mid-page campaign banners and promos.',
  },
  wide_strip: {
    id: 'wide_strip',
    label: 'Pre-Footer Banner',
    desktopPx: '1920 × 443',
    mobilePx: '750 × 1000',
    aspectRatioLabel: '4.33:1 (Desktop) / 3:4 (Mobile)',
    desktopAspectClass: 'md:aspect-[1920/443]',
    mobileAspectClass: 'aspect-[3/4]',
    hint: 'Exact separate desktop and mobile pre-footer banner versions.',
  },
  sidebar_square: {
    id: 'sidebar_square',
    label: 'Sidebar / Square Ad',
    desktopPx: '300 × 250 or 336 × 280',
    mobilePx: '300 × 250',
    aspectRatioLabel: '~6:5',
    desktopAspectClass: 'md:aspect-[6/5]',
    mobileAspectClass: 'aspect-[6/5]',
    hint: 'Compact square-ish ad card.',
  },
};

export const BANNER_SPECS_LIST: BannerSpec[] = [
  BANNER_SPECS.full_hero,
  BANNER_SPECS.standard_hero,
  BANNER_SPECS.announcement_bar,
  BANNER_SPECS.in_content,
  BANNER_SPECS.wide_strip,
  BANNER_SPECS.sidebar_square,
];
