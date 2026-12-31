import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { Loader2, RefreshCw, Megaphone, ArrowRight } from 'lucide-react';
import { HomepageSection, SectionProduct } from '../../types/homepage';
import { HeroBannerSection } from './sections/HeroBannerSection';
import { ProductGridSection } from './sections/ProductGridSection';
import { CategoryGridSection } from './sections/CategoryGridSection';
import { PreFooterBannerSection } from './sections/PreFooterBannerSection';
import { CampaignBannerSection } from './sections/CampaignBannerSection';
import { WholesaleSection } from './WholesaleSection';
import { CUSTOMER_MESSAGES, handleAppError, logClientDeveloperError } from '../../lib/errorHandling';
import { useFlashSales } from '../../hooks/useFlashSales';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { adminApi } from '../../lib/adminApi';

export const DynamicHomepage = () => {
  const [sections, setSections] = useState<HomepageSection[]>([]);
  const [featuredProducts, setFeaturedProducts] = useState<SectionProduct[]>([]);
  const [allProducts, setAllProducts] = useState<any[]>([]);
  const [allCategories, setAllCategories] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const { campaigns, items: activeFlashSaleItems } = useFlashSales();
  useStoreSettings();

  const fetchHomepageData = useCallback(async () => {
    try {
      setError(null);
      
      // Centralized single batch request for all homepage data
      // Eliminates 8-10 duplicate queries that previously hit Supabase simultaneously
      const [sectionsRes, featuredProductsRes, productsRes, categoriesRes] = await Promise.all([
        supabase
          .from('homepage_sections')
          .select('*').limit(100)
          .eq('is_active', true)
          .order('sort_order', { ascending: true }),
        supabase
          .from('featured_products')
          .select('*').limit(100),
        supabase
          .from('products')
          .select(`
            *,
            category:categories!left(name),
            brands (name)
          `)
          .eq('is_active', true)
          .order('created_at', { ascending: false }),
        supabase
          .from('categories')
          .select('id, name, slug, image_url, sort_order')
          .is('parent_id', null)
          .eq('is_active', true)
          .order('sort_order', { ascending: true })
          .limit(8)
      ]);

      if (sectionsRes.error && sectionsRes.error.code !== 'PGRST205') {
        logClientDeveloperError(sectionsRes.error, { operation: 'catalog_load', extra: { query: 'homepage_sections' } });
        throw sectionsRes.error;
      }

      if (featuredProductsRes.error && featuredProductsRes.error.code !== 'PGRST205') {
        logClientDeveloperError(featuredProductsRes.error, { operation: 'catalog_load', extra: { query: 'featured_products' } });
      }

      if (productsRes.error) {
        logClientDeveloperError(productsRes.error, { operation: 'catalog_load', extra: { query: 'products' } });
      } else if (productsRes.data) {
        setAllProducts(productsRes.data);
      }

      if (categoriesRes.error) {
        logClientDeveloperError(categoriesRes.error, { operation: 'catalog_load', extra: { query: 'categories' } });
      } else if (categoriesRes.data) {
        setAllCategories(categoriesRes.data);
      }

      if (sectionsRes.error?.code === 'PGRST205' || !sectionsRes.data || sectionsRes.data.length === 0) {
        setSections([
          { id: 'fallback-hero', type: 'hero_banner', name: 'Welcome', title: 'Welcome', is_active: true, sort_order: 1, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-categories', type: 'category_grid', name: 'Top Categories', title: 'Top Categories', is_active: true, sort_order: 2, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-featured', type: 'featured_products', name: 'Featured Products', title: 'Featured Products', is_active: true, sort_order: 3, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-flash', type: 'flash_deals', name: 'Flash Sales', title: 'Flash Sales', is_active: true, sort_order: 4, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-best-deals', type: 'best_deals', name: 'Best Deals of the Week', title: 'Best Deals of the Week', is_active: true, sort_order: 5, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-promo', type: 'promotional_banner', name: 'Promotional Banner', title: 'Promotional Banner', is_active: true, sort_order: 6, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-new-arrivals', type: 'new_arrivals', name: 'New Arrivals', title: 'New Arrivals', is_active: true, sort_order: 7, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-wholesale', type: 'wholesale_products', name: 'Wholesale Products', title: 'Wholesale Products', is_active: true, sort_order: 8, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-lowest', type: 'lowest_price', name: 'Lowest Price Everyday', title: 'Lowest Price Everyday', is_active: true, sort_order: 9, settings: {}, subtitle: null, created_at: '', updated_at: '' },
          { id: 'fallback-electronics', type: 'electronics_zone', name: 'Electronics Zone', title: 'Electronics Zone', is_active: true, sort_order: 10, settings: {}, subtitle: null, created_at: '', updated_at: '' }
        ] as HomepageSection[]);
        setFeaturedProducts(featuredProductsRes.data ? (featuredProductsRes.data as SectionProduct[]) : []);
      } else {
        const mappedSections = (sectionsRes.data as any[]).map(s => ({
          ...s,
          name: s.name || s.title || '',
          settings: s.settings || s.content || {}
        }));
        setSections(mappedSections as HomepageSection[]);
        setFeaturedProducts(featuredProductsRes.data as SectionProduct[]);
      }
    } catch (err: any) {
      const normalized = handleAppError(err, {
        operation: 'catalog_load',
        fallbackMessage: CUSTOMER_MESSAGES.catalogLoad,
      });
      setError(normalized.customerMessage);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHomepageData();

    const scheduleRefresh = () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        void fetchHomepageData();
      }, 350);
    };

    const channel = supabase
      .channel('oda_storefront_live_sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'homepage_sections' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'featured_products' }, scheduleRefresh)
      .subscribe();

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      supabase.removeChannel(channel);
    };
  }, [fetchHomepageData]);

  if (error && sections.length === 0) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center flex-col gap-4 text-[#B94A48] px-4 text-center">
        <p className="font-semibold text-lg">Unable to load homepage content.</p>
        <p className="text-sm text-gray-500 max-w-md">{error}</p>
        <button
          onClick={() => {
            setIsLoading(true);
            fetchHomepageData();
          }}
          className="flex items-center gap-2 px-5 py-2.5 bg-[#C65A28] text-white rounded-full font-medium hover:bg-[#b04f22] transition-colors"
        >
          <RefreshCw className="w-4 h-4" /> Try Again
        </button>
      </div>
    );
  }

  if (isLoading && sections.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-[#C65A28]" />
      </div>
    );
  }

  const wholesaleProducts = allProducts.filter(p => p.is_wholesale);
  const topAnnouncement = campaigns.find(
    (c: any) => c.campaign_type === 'announcement'
  ) as any;
  const hasFlashSection = sections.some(
    (s) => s.type === 'flash_deals' || s.type === 'flash_sales' || s.type === 'sale'
  );
  const hasAnyFlashProducts =
    activeFlashSaleItems.length > 0 || allProducts.some((p) => Boolean(p.is_flash_sale));

  const renderFallbackFlashSection = () => (
    <div className="w-full" key="live-flash-sales">
      <ProductGridSection
        section={{
          id: 'live-flash-sales',
          type: 'flash_deals',
          name: 'Flash Sales',
          title: 'Flash Sales',
          subtitle: 'Limited-time deals ending soon',
          is_active: true,
          sort_order: 2,
          settings: { max_products: 10, show_view_all: true },
          created_at: '',
          updated_at: '',
        }}
        allProducts={allProducts.length > 0 ? allProducts : undefined}
      />
    </div>
  );

  const promoBannerSections = sections.filter((s) => s.type === 'promotional_banner');
  const footerPromoSections = sections.filter((s) => s.type === 'footer_promotions');
  const mainSections = sections.filter(
    (s) => s.type !== 'footer_promotions' && s.type !== 'promotional_banner'
  );

  const featuredIdx = mainSections.findIndex(
    (s) => s.type === 'featured_products' || s.type === 'featured'
  );
  const flashIdx = mainSections.findIndex(
    (s) => s.type === 'flash_deals' || s.type === 'flash_sales' || s.type === 'sale'
  );
  const categoryIdx = mainSections.findIndex((s) => s.type === 'category_grid');
  const heroIdx = mainSections.findIndex((s) => s.type === 'hero_banner');
  const electronicsIdx = mainSections.findIndex(
    (s) => s.type === 'electronics_zone' || s.type === 'electronics'
  );

  const fallbackInsertAfterIdx =
    featuredIdx >= 0 ? featuredIdx : categoryIdx >= 0 ? categoryIdx : heroIdx >= 0 ? heroIdx : -1;

  const campaignInsertAfterIdx =
    featuredIdx >= 0 && flashIdx >= 0
      ? Math.min(featuredIdx, flashIdx)
      : featuredIdx >= 0
        ? featuredIdx
        : flashIdx >= 0
          ? flashIdx - 1
          : fallbackInsertAfterIdx;

  return (
    <div className="flex flex-col gap-0 pb-10">
      {topAnnouncement && (
        <div className="max-w-[1280px] mx-auto w-full px-4 sm:px-6 md:px-12 pt-3">
          {topAnnouncement.image_url ? (
            <Link
              to={topAnnouncement.cta_link || topAnnouncement.cta_url || '/products'}
              onClick={() => {
                void adminApi.publicPost(`/public/campaigns/${topAnnouncement.id}/track`, { event: 'click' });
              }}
              className="block w-full h-[60px] sm:h-[80px] md:h-[96px] max-h-[120px] rounded-xl overflow-hidden shadow-xs hover:shadow-md transition-shadow"
            >
              <img
                src={topAnnouncement.image_url}
                alt={topAnnouncement.title || 'Announcement'}
                className="w-full h-full object-cover object-center"
              />
            </Link>
          ) : (
            <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-xs min-h-[60px] md:min-h-[80px] max-h-[100px] md:max-h-[120px]">
              <div className="flex items-center gap-2.5 text-sm text-[#3A2418]">
                <span className="p-1.5 rounded-lg bg-[#C65A28]/10 text-[#C65A28] shrink-0">
                  <Megaphone className="w-4 h-4" />
                </span>
                <div>
                  {topAnnouncement.badge_text && (
                    <span className="font-bold text-[#C65A28] mr-2 uppercase text-xs tracking-wide">
                      {topAnnouncement.badge_text}
                    </span>
                  )}
                  <span className="font-semibold">{topAnnouncement.title}</span>
                  {topAnnouncement.description && (
                    <span className="text-[#5F5A54] hidden sm:inline"> — {topAnnouncement.description}</span>
                  )}
                </div>
              </div>
              {(topAnnouncement.cta_link || topAnnouncement.cta_url) && (
                <Link
                  to={topAnnouncement.cta_link || topAnnouncement.cta_url || '/products'}
                  onClick={() => {
                    void adminApi.publicPost(`/public/campaigns/${topAnnouncement.id}/track`, { event: 'click' });
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-[#C65A28] hover:underline whitespace-nowrap shrink-0"
                >
                  {topAnnouncement.cta_text || topAnnouncement.cta_label || 'Shop Now'}
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              )}
            </div>
          )}
        </div>
      )}
      {campaignInsertAfterIdx === -1 && (
        <CampaignBannerSection promoSections={promoBannerSections} campaigns={campaigns} />
      )}
      {!hasFlashSection && hasAnyFlashProducts && fallbackInsertAfterIdx === -1 && renderFallbackFlashSection()}
      {mainSections.map((section, index) => {
        const renderContent = () => {
          switch (section.type) {
            case 'hero_banner':
              return <HeroBannerSection key={section.id} section={section} />;
            
            case 'promotional_banner':
              return null;
            case 'wholesale_products':
              return (
                <div className={index % 2 === 1 ? "w-full bg-[#E8DCC9] py-2" : "w-full"} key={section.id}>
                  <WholesaleSection products={wholesaleProducts.length > 0 ? wholesaleProducts : undefined} />
                </div>
              );
            case 'category_grid':
              return (
                <CategoryGridSection 
                  key={section.id} 
                  section={section} 
                  categories={allCategories.length > 0 ? allCategories : undefined}
                  products={allProducts.length > 0 ? allProducts : undefined}
                />
              );
            
            case 'odamarket_choice':
            case 'buy_more_save_more':
            case 'custom_grid':
              const sectionProducts = featuredProducts
                .filter(fp => fp.section_id === section.id)
                .sort((a, b) => a.sort_order - b.sort_order);
              return (
                <div className={index % 2 === 1 ? "w-full bg-[#E8DCC9] py-2" : "w-full"} key={section.id}>
                  <ProductGridSection 
                    section={section} 
                    sectionProducts={sectionProducts} 
                    allProducts={allProducts.length > 0 ? allProducts : undefined}
                  />
                </div>
              );
            
            case 'featured_products':
            case 'featured':
            case 'flash_deals':
            case 'flash_sales':
            case 'sale':
            case 'best_sellers':
            case 'new_arrivals':
            case 'best_deals':
            case 'lowest_price':
            case 'electronics_zone':
            case 'top_rated':
            case 'trending':
            case 'organic':
            case 'budget_deals':
            case 'imported':
            case 'recently_restocked':
            case 'limited_stock':
              return (
                <div className={index % 2 === 1 ? "w-full bg-[#E8DCC9] py-2" : "w-full"} key={section.id}>
                  <ProductGridSection 
                    section={section} 
                    allProducts={allProducts.length > 0 ? allProducts : undefined}
                  />
                </div>
              );
              
            default:
              return null;
          }
        };

        return (
          <React.Fragment key={section.id}>
            {electronicsIdx >= 0 &&
              index === electronicsIdx &&
              footerPromoSections.map((footerSection) => (
                <PreFooterBannerSection key={footerSection.id} section={footerSection} />
              ))}
            {renderContent()}
            {index === campaignInsertAfterIdx && (
              <CampaignBannerSection promoSections={promoBannerSections} campaigns={campaigns} />
            )}
            {!hasFlashSection && hasAnyFlashProducts && index === fallbackInsertAfterIdx && renderFallbackFlashSection()}
          </React.Fragment>
        );
      })}
      {electronicsIdx === -1 &&
        footerPromoSections.map((section) => (
          <PreFooterBannerSection key={section.id} section={section} />
        ))}
    </div>
  );
};
