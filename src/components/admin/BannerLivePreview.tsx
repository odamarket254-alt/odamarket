import { useState, useEffect, useRef } from 'react';
import { Monitor, Smartphone, Eye, ImagePlus, X, ArrowRight, Megaphone } from 'lucide-react';
import { BannerPreset, BANNER_SPECS } from '../../lib/bannerSpecs';
import { cn } from '../../lib/utils';

interface BannerLivePreviewProps {
  placement: 'hero_banner' | 'promotional_banner' | 'footer_promotions' | 'announcement_bar' | 'popup';
  preset?: BannerPreset;
  title?: string;
  subtitle?: string | null;
  badge?: string | null;
  buttonText?: string | null;
  secondaryButtonText?: string | null;
  desktopImageUrl?: string | null;
  mobileImageUrl?: string | null;
  bgColor?: string | null;
  bgOverlayOpacity?: number;
  textTheme?: 'auto' | 'light' | 'dark';
  statusNote?: string;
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
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.58;
}

export function BannerLivePreview({
  placement,
  preset,
  title,
  subtitle,
  badge,
  buttonText,
  secondaryButtonText,
  desktopImageUrl,
  mobileImageUrl,
  bgColor,
  bgOverlayOpacity = 0,
  textTheme = 'auto',
  statusNote = 'Preview only — not published until you save.',
}: BannerLivePreviewProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [localDesktopPreview, setLocalDesktopPreview] = useState<string | null>(null);
  const [localMobilePreview, setLocalMobilePreview] = useState<string | null>(null);
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Clean up object URLs on unmount or change
  useEffect(() => {
    return () => {
      if (localDesktopPreview) URL.revokeObjectURL(localDesktopPreview);
    };
  }, [localDesktopPreview]);

  useEffect(() => {
    return () => {
      if (localMobilePreview) URL.revokeObjectURL(localMobilePreview);
    };
  }, [localMobilePreview]);

  const effectiveDesktopUrl = localDesktopPreview || desktopImageUrl || '';
  const effectiveMobileUrl = localMobilePreview || mobileImageUrl || '';
  const activeUrl =
    viewport === 'mobile'
      ? effectiveMobileUrl || effectiveDesktopUrl
      : effectiveDesktopUrl || effectiveMobileUrl;

  useEffect(() => {
    setNaturalDims(null);
  }, [activeUrl, viewport]);

  const handleTestFile = (file: File | null) => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    if (viewport === 'mobile') {
      if (localMobilePreview) URL.revokeObjectURL(localMobilePreview);
      setLocalMobilePreview(objectUrl);
    } else {
      if (localDesktopPreview) URL.revokeObjectURL(localDesktopPreview);
      setLocalDesktopPreview(objectUrl);
    }
  };

  const clearLocalTest = () => {
    if (viewport === 'mobile' && localMobilePreview) {
      URL.revokeObjectURL(localMobilePreview);
      setLocalMobilePreview(null);
    } else if (viewport === 'desktop' && localDesktopPreview) {
      URL.revokeObjectURL(localDesktopPreview);
      setLocalDesktopPreview(null);
    }
  };

  const resolvedPreset: BannerPreset =
    preset ||
    (placement === 'hero_banner'
      ? 'standard_hero'
      : placement === 'announcement_bar'
        ? 'announcement_bar'
        : placement === 'footer_promotions'
          ? 'wide_strip'
          : placement === 'popup'
            ? 'sidebar_square'
            : 'in_content');

  const specLabel =
    viewport === 'mobile'
      ? `${BANNER_SPECS[resolvedPreset].mobilePx} px`
      : `${BANNER_SPECS[resolvedPreset].desktopPx} px`;

  const hasSeparateMobile = Boolean(effectiveMobileUrl && effectiveDesktopUrl);

  const isHero = placement === 'hero_banner';
  const isAnnouncement = placement === 'announcement_bar' || resolvedPreset === 'announcement_bar';
  const isSidebarSquare = resolvedPreset === 'sidebar_square';
  const isPreFooterExact = resolvedPreset === 'wide_strip';

  const getFrameClass = () => {
    if (isAnnouncement) {
      return viewport === 'mobile' ? 'w-full h-[60px]' : 'w-full h-[80px]';
    }
    if (isSidebarSquare) {
      return viewport === 'mobile' ? 'w-[300px] h-[250px] mx-auto' : 'w-[336px] h-[280px] mx-auto';
    }
    if (resolvedPreset === 'full_hero') {
      return viewport === 'mobile'
        ? hasSeparateMobile
          ? 'w-full aspect-[2/3]'
          : 'w-full aspect-[16/9]'
        : 'w-full aspect-[16/9]';
    }
    if (resolvedPreset === 'standard_hero') {
      return viewport === 'mobile'
        ? hasSeparateMobile
          ? 'w-full aspect-[3/4]'
          : 'w-full aspect-[16/7]'
        : 'w-full aspect-[16/5]';
    }
    if (resolvedPreset === 'wide_strip') {
      return viewport === 'mobile' ? 'w-full aspect-[3/4]' : 'w-full aspect-[1920/443]';
    }
    // in_content (1200x400 / 600x400)
    return viewport === 'mobile' ? 'w-full aspect-[3/2]' : 'w-full aspect-[3/1]';
  };

  const resolvedBg = bgColor || (isHero ? '#000000' : placement === 'footer_promotions' ? '#247A17' : '#C65A28');
  const useLightText =
    isHero ||
    textTheme === 'light' ||
    (textTheme !== 'dark' && isDarkHexColor(resolvedBg));

  const hasImage = Boolean(activeUrl);
  const usingLocalTest = viewport === 'mobile' ? Boolean(localMobilePreview) : Boolean(localDesktopPreview);

  return (
    <div className="rounded-xl border border-[#E8DCC9] bg-[#FAF5EC] overflow-hidden">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[#FFFDF8] border-b border-[#E8DCC9]">
        <div className="flex items-center gap-2 min-w-0">
          <Eye className="w-4 h-4 text-[#C65A28] shrink-0" />
          <span className="text-xs font-bold text-[#3A2418]">Live Homepage Preview</span>
          <span className="hidden sm:inline text-[11px] text-[#8B857D] truncate">— {statusNote}</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-lg border border-[#E8DCC9] bg-[#FAF5EC] p-0.5">
            <button
              type="button"
              onClick={() => setViewport('desktop')}
              className={cn(
                'inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors',
                viewport === 'desktop'
                  ? 'bg-[#C65A28] text-white'
                  : 'text-[#5F5A54] hover:text-[#3A2418]'
              )}
            >
              <Monitor className="w-3.5 h-3.5" /> Desktop
            </button>
            <button
              type="button"
              onClick={() => setViewport('mobile')}
              className={cn(
                'inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors',
                viewport === 'mobile'
                  ? 'bg-[#C65A28] text-white'
                  : 'text-[#5F5A54] hover:text-[#3A2418]'
              )}
            >
              <Smartphone className="w-3.5 h-3.5" /> Mobile
            </button>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#C65A28]/40 bg-[#FFFDF8] text-[#C65A28] hover:bg-[#C65A28]/5 text-[11px] font-semibold transition-colors"
            title="Test a local image file in the preview without uploading it yet"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            Test Image
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif"
            className="hidden"
            onChange={(e) => {
              handleTestFile(e.target.files?.[0] || null);
              e.target.value = '';
            }}
          />

          {usingLocalTest && (
            <button
              type="button"
              onClick={clearLocalTest}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-100 text-amber-800 text-[11px] font-semibold hover:bg-amber-200"
              title="Remove local test image"
            >
              <X className="w-3 h-3" /> Clear Test
            </button>
          )}
        </div>
      </div>

      {/* Preview Canvas (mimics ODA Market warm cream homepage background) */}
      <div className="p-4 flex flex-col items-center justify-center bg-[#F4ECE0]">
        <div
          className={cn(
            'transition-all duration-300',
            viewport === 'mobile'
              ? 'w-[340px] max-w-full rounded-[22px] border-[6px] border-[#3A2418] bg-[#FAF5EC] p-2.5 shadow-md'
              : 'w-full rounded-lg bg-[#FAF5EC] p-3 border border-[#E8DCC9]/80'
          )}
        >
          {/* Subtle storefront context bar */}
          <div className="flex items-center justify-between px-1 pb-2 text-[10px] font-semibold uppercase tracking-wide text-[#8B857D]">
            <span>
              {isHero
                ? 'Top of Homepage — Hero'
                : isAnnouncement
                  ? 'Above Header — Announcement Bar'
                  : placement === 'footer_promotions'
                    ? 'Before Electronics Zone — Pre-Footer'
                    : placement === 'popup'
                      ? 'Storefront Promo Card'
                      : 'Between Featured & Flash Sales'}
            </span>
            <span className="tabular-nums">{viewport === 'mobile' ? 'Mobile View' : 'Desktop View'}</span>
          </div>

          {/* Banner Frame */}
          <div
            className={cn(
              'relative overflow-hidden shadow-xs leading-none',
              isHero
                ? viewport === 'mobile'
                  ? 'rounded-[14px]'
                  : 'rounded-[18px]'
                : 'rounded-xl',
              hasImage && isPreFooterExact ? 'w-full' : getFrameClass()
            )}
          >
            {hasImage ? (
              <img
                src={activeUrl}
                alt={title || 'Banner preview'}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  setNaturalDims({ w: img.naturalWidth, h: img.naturalHeight });
                }}
                className={cn(
                  'w-full block',
                  isPreFooterExact ? 'h-auto' : 'h-full object-cover object-center'
                )}
              />
            ) : isAnnouncement ? (
              <div className="w-full h-full bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl px-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 text-[#3A2418]">
                  <span className="p-1 rounded-md bg-[#C65A28]/10 text-[#C65A28] shrink-0">
                    <Megaphone className="w-3.5 h-3.5" />
                  </span>
                  <div className="truncate text-xs">
                    {badge && (
                      <span className="font-bold text-[#C65A28] mr-1.5 uppercase text-[10px]">
                        {badge}
                      </span>
                    )}
                    <span className="font-semibold">{title || 'Your announcement text'}</span>
                    {subtitle && viewport === 'desktop' && (
                      <span className="text-[#5F5A54]"> — {subtitle}</span>
                    )}
                  </div>
                </div>
                {buttonText && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#C65A28] shrink-0">
                    {buttonText} <ArrowRight className="w-3 h-3" />
                  </span>
                )}
              </div>
            ) : isHero ? (
              <div className="relative w-full h-full flex items-center">
                <div
                  className="absolute inset-0"
                  style={{
                    backgroundColor: resolvedBg,
                    opacity: Math.max(0.35, Math.min(1, 1 - bgOverlayOpacity / 100 * 0.2)),
                  }}
                />
                <div className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/40 to-transparent md:w-3/4" />
                <div className="relative z-10 px-4 sm:px-8 max-w-lg text-white">
                  {badge && (
                    <span className="inline-block px-2 py-0.5 mb-1.5 bg-[#F97316] text-white text-[9px] font-bold uppercase tracking-wider rounded-full">
                      {badge}
                    </span>
                  )}
                  <h4
                    className={cn(
                      'font-bold leading-tight line-clamp-2',
                      viewport === 'mobile' ? 'text-base' : 'text-2xl'
                    )}
                  >
                    {title || 'Hero Headline'}
                  </h4>
                  {subtitle && (
                    <p className="mt-1 text-[11px] sm:text-xs text-gray-200 line-clamp-2">
                      {subtitle}
                    </p>
                  )}
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    {buttonText && (
                      <span className="inline-flex items-center gap-1 px-3 py-1 bg-[#F97316] text-white text-[11px] font-semibold rounded-md">
                        {buttonText} <ArrowRight className="w-3 h-3" />
                      </span>
                    )}
                    {secondaryButtonText && (
                      <span className="inline-flex items-center px-3 py-1 bg-white/15 border border-white/50 text-white text-[11px] font-semibold rounded-md">
                        {secondaryButtonText}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="relative w-full h-full flex items-center overflow-hidden"
                style={{
                  background: `linear-gradient(95deg, ${resolvedBg} 0%, ${resolvedBg}ee 58%, ${resolvedBg}cc 100%)`,
                }}
              >
                {bgOverlayOpacity > 0 && (
                  <div
                    className="absolute inset-0 pointer-events-none bg-black"
                    style={{ opacity: Math.min(0.7, bgOverlayOpacity / 100) }}
                  />
                )}
                <div
                  className={cn(
                    'relative z-10 flex w-full px-4 sm:px-6 gap-2',
                    viewport === 'mobile' || isSidebarSquare
                      ? 'flex-col items-start justify-center'
                      : 'items-center justify-between',
                    useLightText ? 'text-white' : 'text-[#1F1A17]'
                  )}
                >
                  <div className="min-w-0">
                    {badge && (
                      <span
                        className={cn(
                          'inline-block text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full mb-1',
                          useLightText ? 'bg-white/20 text-white' : 'bg-[#3A2418]/10 text-[#3A2418]'
                        )}
                      >
                        {badge}
                      </span>
                    )}
                    <h4
                      className={cn(
                        'font-extrabold leading-tight line-clamp-2',
                        viewport === 'mobile' || isSidebarSquare ? 'text-sm' : 'text-lg'
                      )}
                    >
                      {title || 'Campaign Banner Title'}
                    </h4>
                    {subtitle && (
                      <p
                        className={cn(
                          'mt-0.5 text-[11px] line-clamp-1',
                          useLightText ? 'text-white/90' : 'text-[#3A2418]/85'
                        )}
                      >
                        {subtitle}
                      </p>
                    )}
                  </div>
                  {buttonText && (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 px-3 py-1 rounded-md text-[11px] font-bold shrink-0',
                        useLightText ? 'bg-white text-[#3A2418]' : 'bg-[#3A2418] text-white'
                      )}
                    >
                      {buttonText} <ArrowRight className="w-3 h-3" />
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Below-preview spec readout */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[#5F5A54]">
            <span>
              Target size: <strong className="text-[#3A2418] tabular-nums">{specLabel}</strong>
            </span>
            {naturalDims ? (
              <span className="tabular-nums">
                {usingLocalTest ? 'Test file: ' : 'Image: '}
                <strong className="text-[#3A2418]">
                  {naturalDims.w} × {naturalDims.h} px
                </strong>
              </span>
            ) : (
              <span className="text-[#8B857D]">
                Click <strong className="text-[#C65A28]">Test Image</strong> to preview a file before uploading
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
