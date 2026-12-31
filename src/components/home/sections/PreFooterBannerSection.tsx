import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { HomepageSection, HomepageBanner } from '../../../types/homepage';
import { cn } from '../../../lib/utils';

interface PreFooterBannerSectionProps {
  section: HomepageSection;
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

export const PreFooterBannerSection = ({ section }: PreFooterBannerSectionProps) => {
  const allBanners: HomepageBanner[] = section.settings?.banners || [];
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  const activeBanners = allBanners
    .filter((b) => {
      if (!b.is_active) return false;
      if (b.start_date && new Date(b.start_date) > now) return false;
      if (b.end_date && new Date(b.end_date) < now) return false;
      return true;
    })
    .sort((a, b) => (a.position || 0) - (b.position || 0));

  if (activeBanners.length === 0) return null;

  return (
    <section
      aria-label="Promotional Banners"
      className="max-w-[1280px] mx-auto w-full px-4 sm:px-6 md:px-12 pt-4 pb-0 md:pt-5 md:pb-1"
    >
      <div className="flex flex-col gap-3">
        {activeBanners.map((banner) => {
          const hasImage = Boolean(banner.desktop_image_url || banner.mobile_image_url);
          const bgColor = banner.bg_color || '#F7D154';
          const useLightText =
            banner.text_theme === 'light'
              ? true
              : banner.text_theme === 'dark'
                ? false
                : isDarkHexColor(bgColor);

          const targetUrl = banner.button_link?.trim() || '/products';
          const isExternal = /^https?:\/\//i.test(targetUrl);

          const preset = banner.banner_preset || 'wide_strip';
          const isSidebarSquare = preset === 'sidebar_square';
          const isAnnouncementBar = preset === 'announcement_bar';
          const desktopSrc = banner.desktop_image_url || banner.mobile_image_url || '';
          const mobileSrc = banner.mobile_image_url || banner.desktop_image_url || '';

          const textFallbackFrameClass =
            preset === 'in_content'
              ? 'w-full aspect-[3/2] md:aspect-[3/1] max-h-[400px]'
              : preset === 'full_hero'
                ? 'w-full aspect-[2/3] md:aspect-[16/9]'
                : preset === 'announcement_bar'
                  ? 'w-full h-[60px] sm:h-[80px] md:h-[96px] max-h-[120px]'
                  : preset === 'sidebar_square'
                    ? 'w-full max-w-[336px] aspect-[6/5]'
                    : 'w-full aspect-[3/4] md:aspect-[1920/443]';

          const textFallbackContent = (isMobileVariant: boolean) => (
            <div
              className={cn(
                'relative flex overflow-hidden w-full h-full',
                isMobileVariant ? 'flex-col justify-center items-start' : 'items-center'
              )}
              style={{
                background: `linear-gradient(95deg, ${bgColor} 0%, ${bgColor}ee 58%, ${bgColor}cc 100%)`,
              }}
            >
              {(banner.bg_overlay_opacity ?? 0) > 0 && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{
                    backgroundColor: '#000000',
                    opacity: Math.min(0.7, (banner.bg_overlay_opacity || 0) / 100),
                  }}
                />
              )}

              <div
                className={cn(
                  'relative z-10 flex flex-col items-start justify-center w-full',
                  isMobileVariant ? 'px-6 py-8' : 'px-5 sm:px-8 py-4',
                  useLightText ? 'text-white' : 'text-[#1F1A17]'
                )}
              >
                {banner.badge && (
                  <span
                    className={cn(
                      'inline-block text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full mb-2',
                      useLightText
                        ? 'bg-white/20 text-white'
                        : 'bg-[#3A2418]/10 text-[#3A2418]'
                    )}
                  >
                    {banner.badge}
                  </span>
                )}
                {banner.title && (
                  <h3
                    className={cn(
                      'font-extrabold leading-[1.12] tracking-tight',
                      isMobileVariant ? 'text-3xl line-clamp-4' : 'text-lg sm:text-2xl lg:text-3xl line-clamp-2'
                    )}
                  >
                    {banner.title}
                  </h3>
                )}
                {banner.subtitle && (
                  <p
                    className={cn(
                      'mt-2 font-medium leading-snug',
                      isMobileVariant ? 'text-base line-clamp-3' : 'text-xs sm:text-sm line-clamp-1',
                      useLightText ? 'text-white/90' : 'text-[#3A2418]/85'
                    )}
                  >
                    {banner.subtitle}
                  </p>
                )}
                {banner.button_text && (
                  <span
                    className={cn(
                      'mt-4 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-md text-xs sm:text-sm font-bold shadow-xs transition-transform group-hover:translate-x-0.5',
                      useLightText
                        ? 'bg-white text-[#1F1A17]'
                        : 'bg-[#9A6B00] text-white'
                    )}
                  >
                    <span>{banner.button_text}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                )}
              </div>
            </div>
          );

          const cardInner = hasImage ? (
            <>
              {/* Desktop version: natural rendered height with no forced extra vertical space */}
              <div
                className={cn(
                  'hidden md:block w-full overflow-hidden leading-none',
                  isAnnouncementBar && 'max-h-[120px]',
                  isSidebarSquare && 'aspect-[6/5]'
                )}
              >
                <img
                  src={desktopSrc}
                  alt={banner.title || 'Promotional Banner'}
                  className={cn(
                    'w-full block',
                    isSidebarSquare
                      ? 'h-full object-contain object-center'
                      : isAnnouncementBar
                        ? 'h-full max-h-[120px] object-cover object-center'
                        : 'h-auto object-center'
                  )}
                  loading="lazy"
                />
              </div>

              {/* Mobile version: natural rendered height with no forced extra vertical space */}
              <div
                className={cn(
                  'block md:hidden w-full overflow-hidden leading-none',
                  isAnnouncementBar && 'max-h-[100px]',
                  isSidebarSquare && 'aspect-[6/5]'
                )}
              >
                <img
                  src={mobileSrc}
                  alt={banner.title || 'Promotional Banner'}
                  className={cn(
                    'w-full block',
                    isSidebarSquare
                      ? 'h-full object-contain object-center'
                      : isAnnouncementBar
                        ? 'h-full max-h-[100px] object-cover object-center'
                        : 'h-auto object-center'
                  )}
                  loading="lazy"
                />
              </div>
            </>
          ) : (
            <>
              <div className={cn('hidden md:block relative overflow-hidden', textFallbackFrameClass)}>
                {textFallbackContent(false)}
              </div>
              <div className={cn('block md:hidden relative overflow-hidden', textFallbackFrameClass)}>
                {textFallbackContent(true)}
              </div>
            </>
          );

          const sharedClass = cn(
            'group block rounded-xl overflow-hidden shadow-xs hover:shadow-md transition-all leading-none',
            isSidebarSquare ? 'w-full max-w-[336px] mx-auto' : 'w-full'
          );

          if (isExternal) {
            return (
              <a
                key={banner.id}
                href={targetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={sharedClass}
              >
                {cardInner}
              </a>
            );
          }

          return (
            <Link key={banner.id} to={targetUrl} className={sharedClass}>
              {cardInner}
            </Link>
          );
        })}
      </div>
    </section>
  );
};
