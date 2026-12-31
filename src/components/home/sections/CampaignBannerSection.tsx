import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { HomepageSection, HomepageBanner } from '../../../types/homepage';
import { ActiveCampaign } from '../../../hooks/useFlashSales';
import { adminApi } from '../../../lib/adminApi';
import { cn } from '../../../lib/utils';

interface CampaignBannerSectionProps {
  promoSections: HomepageSection[];
  campaigns: ActiveCampaign[];
}

interface UnifiedCampaignBanner {
  id: string;
  title: string;
  subtitle?: string | null;
  badge?: string | null;
  imageUrl?: string | null;
  mobileImageUrl?: string | null;
  targetUrl: string;
  buttonText?: string | null;
  bgColor?: string | null;
  textTheme?: 'auto' | 'light' | 'dark';
  bgOverlayOpacity?: number;
  bannerPreset?: HomepageBanner['banner_preset'];
  source: 'storefront' | 'marketing';
  campaignId?: string;
}

function isDarkHexColor(hex?: string | null): boolean {
  if (!hex) return false;
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6 && clean.length !== 3) return false;
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.58;
}

export const CampaignBannerSection = ({ promoSections, campaigns }: CampaignBannerSectionProps) => {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  const storefrontItems: UnifiedCampaignBanner[] = [];
  for (const section of promoSections) {
    const banners: HomepageBanner[] = Array.isArray(section.settings?.banners)
      ? section.settings.banners
      : [];
    const active = banners
      .filter((b) => {
        if (!b.is_active) return false;
        if (b.start_date && new Date(b.start_date) > now) return false;
        if (b.end_date && new Date(b.end_date) < now) return false;
        return true;
      })
      .sort((a, b) => (a.position || 0) - (b.position || 0));

    for (const b of active) {
      storefrontItems.push({
        id: `banner-${b.id}`,
        title: b.title || '',
        subtitle: b.subtitle,
        badge: b.badge,
        imageUrl: b.desktop_image_url || b.mobile_image_url || '',
        mobileImageUrl: b.mobile_image_url,
        targetUrl: b.button_link?.trim() || '/products',
        buttonText: b.button_text,
        bgColor: b.bg_color || '#C65A28',
        textTheme: b.text_theme || 'auto',
        bgOverlayOpacity: b.bg_overlay_opacity ?? 0,
        bannerPreset: b.banner_preset || 'in_content',
        source: 'storefront',
      });
    }
  }

  const marketingItems: UnifiedCampaignBanner[] = (campaigns || [])
    .filter((c: any) => c && (c.campaign_type === 'banner' || c.campaign_type === 'flyer'))
    .filter((c: any) => {
      if (c.starts_at && new Date(c.starts_at) > now) return false;
      if (c.ends_at && new Date(c.ends_at) < now) return false;
      return true;
    })
    .map((c: any) => ({
      id: `campaign-${c.id}`,
      campaignId: c.id,
      title: c.headline || c.title || '',
      subtitle: c.description || c.body_text || null,
      badge: c.badge_text || null,
      imageUrl: c.image_url || '',
      mobileImageUrl: null,
      targetUrl: (c.cta_link || c.cta_url || '/products').trim() || '/products',
      buttonText: c.cta_text || c.cta_label || 'Shop Now',
      bgColor: '#C65A28',
      textTheme: 'light',
      bgOverlayOpacity: 0,
      bannerPreset: 'in_content',
      source: 'marketing',
    }));

  const items = [...storefrontItems, ...marketingItems];
  if (items.length === 0) return null;

  const handleTrackClick = (item: UnifiedCampaignBanner) => {
    if (item.source === 'marketing' && item.campaignId) {
      void adminApi.publicPost(`/public/campaigns/${item.campaignId}/track`, { event: 'click' });
    }
  };

  return (
    <section
      aria-label="Campaign Banners"
      className="max-w-[1280px] mx-auto w-full px-4 sm:px-6 md:px-12 py-3 md:py-5"
    >
      <div className="grid grid-cols-1 gap-4">
        {items.map((item) => {
          const hasImage = Boolean(item.imageUrl || item.mobileImageUrl);
          const imageUrl = item.imageUrl || item.mobileImageUrl || '';
          const bgColor = item.bgColor || '#C65A28';
          const useLightText =
            item.textTheme === 'light'
              ? true
              : item.textTheme === 'dark'
                ? false
                : isDarkHexColor(bgColor);
          const isExternal = /^https?:\/\//i.test(item.targetUrl);

          const preset = item.bannerPreset || 'in_content';
          const isSidebarSquare = preset === 'sidebar_square';
          const frameSizeClass =
            preset === 'full_hero'
              ? 'w-full aspect-[2/3] md:aspect-[16/9]'
              : preset === 'announcement_bar'
                ? 'w-full h-[60px] sm:h-[80px] md:h-[96px] max-h-[120px]'
                : preset === 'wide_strip'
                  ? 'w-full aspect-[3/4] md:aspect-[1920/443]'
                  : preset === 'sidebar_square'
                    ? 'w-full max-w-[336px] aspect-[6/5]'
                    : 'w-full aspect-[3/2] md:aspect-[3/1] max-h-[400px]';

          const cardInner = hasImage ? (
            <div className={cn('relative overflow-hidden', frameSizeClass)}>
              <picture className="block w-full h-full">
                {item.mobileImageUrl && item.imageUrl && (
                  <source media="(max-width: 767px)" srcSet={item.mobileImageUrl} />
                )}
                <img
                  src={imageUrl}
                  alt={item.title || 'Campaign Banner'}
                  className="w-full h-full object-cover object-center group-hover:scale-[1.01] transition-transform duration-500"
                  loading="lazy"
                />
              </picture>
            </div>
          ) : (
            <div
              className={cn('relative flex items-center overflow-hidden', frameSizeClass)}
              style={{
                background: `linear-gradient(95deg, ${bgColor} 0%, ${bgColor}ee 58%, ${bgColor}cc 100%)`,
              }}
            >
              {(item.bgOverlayOpacity ?? 0) > 0 && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{
                    backgroundColor: '#000000',
                    opacity: Math.min(0.7, (item.bgOverlayOpacity || 0) / 100),
                  }}
                />
              )}

              <div
                className={cn(
                  'relative z-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 w-full px-5 sm:px-8 py-4',
                  useLightText ? 'text-white' : 'text-[#1F1A17]'
                )}
              >
                <div className="min-w-0">
                  {item.badge && (
                    <span
                      className={cn(
                        'inline-block text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full mb-1.5',
                        useLightText
                          ? 'bg-white/20 text-white'
                          : 'bg-[#3A2418]/10 text-[#3A2418]'
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                  {item.title && (
                    <h3 className="text-lg sm:text-2xl font-extrabold leading-[1.12] tracking-tight line-clamp-2">
                      {item.title}
                    </h3>
                  )}
                  {item.subtitle && (
                    <p
                      className={cn(
                        'mt-1 text-xs sm:text-sm font-medium leading-snug line-clamp-1',
                        useLightText ? 'text-white/90' : 'text-[#3A2418]/85'
                      )}
                    >
                      {item.subtitle}
                    </p>
                  )}
                </div>

                {item.buttonText && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 px-4 py-2 sm:px-5 sm:py-2.5 rounded-md text-xs sm:text-sm font-bold shadow-xs transition-transform group-hover:translate-x-0.5 shrink-0 self-start sm:self-center',
                      useLightText ? 'bg-white text-[#3A2418]' : 'bg-[#3A2418] text-white'
                    )}
                  >
                    <span>{item.buttonText}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                )}
              </div>
            </div>
          );

          const sharedClass = cn(
            'group block rounded-xl overflow-hidden shadow-xs hover:shadow-md transition-all',
            isSidebarSquare ? 'w-full max-w-[336px] mx-auto' : 'w-full'
          );

          if (isExternal) {
            return (
              <a
                key={item.id}
                href={item.targetUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => handleTrackClick(item)}
                className={sharedClass}
              >
                {cardInner}
              </a>
            );
          }

          return (
            <Link
              key={item.id}
              to={item.targetUrl}
              onClick={() => handleTrackClick(item)}
              className={sharedClass}
            >
              {cardInner}
            </Link>
          );
        })}
      </div>
    </section>
  );
};
