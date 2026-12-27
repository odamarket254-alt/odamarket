import { useState, useEffect } from 'react';
import { supabase } from '../../../lib/supabase';
import { HomepageSection, SectionProduct } from '../../../types/homepage';
import { ProductCard } from '../../products/ProductCard';
import { Link } from 'react-router-dom';
import { Flame, ArrowRight, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { useTranslation } from '../../../context/LanguageContext';
import { logClientDeveloperError } from '../../../lib/errorHandling';
import { useFlashSaleStore, useLiveCountdown } from '../../../hooks/useFlashSales';
import { useHorizontalScroll } from '../../../hooks/useHorizontalScroll';

interface ProductGridSectionProps {
  section: HomepageSection;
  sectionProducts?: SectionProduct[];
  allProducts?: any[];
}

export const ProductGridSection = ({ section, sectionProducts, allProducts }: ProductGridSectionProps) => {
  const { t, language } = useTranslation();
  const [products, setProducts] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(!allProducts);
  const {
    scrollRef,
    canScrollLeft,
    canScrollRight,
    isDragging,
    scrollLeft,
    scrollRight,
    containerHandlers,
  } = useHorizontalScroll(products.length);
  const flashSaleItems = useFlashSaleStore((state) => state.items);
  const activeFlashSales = useFlashSaleStore((state) => state.sales);
  const primaryFlashSaleEndsAt = activeFlashSales?.[0]?.ends_at || flashSaleItems?.[0]?.ends_at || null;
  const flashCountdown = useLiveCountdown(
    section.type === 'flash_deals' || section.type === 'flash_sales' || section.type === 'sale'
      ? primaryFlashSaleEndsAt
      : null
  );

  const getSectionTitle = () => {
    const rawTitle = section.title || section.name || '';
    if (language !== 'sw') return rawTitle;

    const lower = rawTitle.toLowerCase();
    if (lower.includes('featured') || section.type === 'featured_products') return 'Bidhaa Zilizoteuliwa';
    if (lower.includes('flash') || section.type === 'flash_deals') return 'Ofa za Papo Hapo';
    if (lower.includes('best deal') || lower.includes('deal of the week') || section.type === 'best_deals') return 'Ofa Bora za Wiki';
    if (lower.includes('new arrival') || section.type === 'new_arrivals') return 'Bidhaa Mpya Zilizowasili';
    if (lower.includes('wholesale') || section.type === 'wholesale_products') return 'Bidhaa za Jumla';
    if (lower.includes('lowest price') || section.type === 'lowest_price') return 'Bei ya Chini Zaidi Kila Siku';
    if (lower.includes('electronics') || section.type === 'electronics_zone') return 'Vifaa vya Kielektroniki';
    if (lower.includes('choice') || section.type === 'odamarket_choice') return 'Chaguo la ODA Market';
    if (lower.includes('best seller') || section.type === 'best_sellers') return 'Zinazouzwa Zaidi';
    return rawTitle;
  };

  useEffect(() => {
    // If allProducts was provided by parent (DynamicHomepage), filter in-memory with ZERO duplicate network requests!
    if (allProducts && allProducts.length > 0) {
      const maxProducts = section.settings?.max_products || 10;
      const filters = section.settings?.filters || {};

      let filtered = [...allProducts];

      if (sectionProducts) {
        if (sectionProducts.length > 0) {
          const productIds = sectionProducts.map(sp => sp.product_id);
          filtered = filtered.filter(p => productIds.includes(p.id));
          filtered.sort((a, b) => {
            const aOrder = sectionProducts.find(sp => sp.product_id === a.id)?.sort_order || 0;
            const bOrder = sectionProducts.find(sp => sp.product_id === b.id)?.sort_order || 0;
            return aOrder - bOrder;
          });
        } else {
          setProducts([]);
          setIsLoading(false);
          return;
        }
      } else {
        if (filters.category_id) filtered = filtered.filter(p => p.category_id === filters.category_id);
        if (filters.brand_id) filtered = filtered.filter(p => p.brand_id === filters.brand_id);
        if (filters.min_price) filtered = filtered.filter(p => Number(p.price || 0) >= Number(filters.min_price));
        if (filters.max_price) filtered = filtered.filter(p => Number(p.price || 0) <= Number(filters.max_price));
        if (filters.has_discount) filtered = filtered.filter(p => p.sale_price !== null && p.sale_price !== undefined);

        switch (section.type) {
          case 'new_arrivals':
          case 'recently_restocked':
            filtered = filtered.filter(p => p.is_new_arrival);
            break;
          case 'featured_products':
          case 'featured':
            filtered = filtered.filter(p => p.is_featured);
            break;
          case 'flash_sales':
          case 'flash_deals':
          case 'sale': {
            const activeFlashItems = flashSaleItems.filter((fi) => fi.remaining_promo_stock > 0);
            const flashProductIds = new Set(activeFlashItems.map((fi) => fi.product_id));
            if (flashProductIds.size > 0) {
              const directDeals = filtered.filter((p) => flashProductIds.has(p.id));
              const seenIds = new Set(directDeals.map((p) => p.id));
              for (const fi of activeFlashItems) {
                if (fi.product && !seenIds.has(fi.product_id)) {
                  directDeals.push(fi.product);
                  seenIds.add(fi.product_id);
                }
              }
              const fallbackDeals = filtered.filter((p) => !seenIds.has(p.id) && p.is_flash_sale);
              filtered = [...directDeals, ...fallbackDeals];
            } else {
              filtered = filtered.filter(p => p.is_flash_sale);
            }
            break;
          }
          case 'best_deals':
          case 'deal_of_the_day':
            filtered = filtered.filter(p => p.is_best_deal);
            break;
          case 'wholesale':
          case 'wholesale_products':
            filtered = filtered.filter(p => p.is_wholesale);
            break;
          case 'lowest_price':
            filtered = filtered.filter(p => p.is_lowest_price).sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
            break;
          case 'electronics_zone':
          case 'electronics':
            filtered = filtered.filter(p => p.is_electronics_zone);
            break;
          case 'limited_stock':
            filtered = filtered.filter(p => p.stock > 0 && p.stock <= 10).sort((a, b) => a.stock - b.stock);
            break;
          default:
            break;
        }

        filtered = filtered.slice(0, maxProducts);
      }

      setProducts(filtered);
      setIsLoading(false);
      return;
    }

    const fetchProducts = async () => {
      try {
        if (products.length === 0) setIsLoading(true);
        let query = supabase.from('products').select(`
        *,
        category:categories!left(name),
        brands (name)
      `);

      const maxProducts = section.settings?.max_products || 10;
      const filters = section.settings?.filters || {};

      if (sectionProducts) {
        // Manual Grid
        const productIds = sectionProducts.map(sp => sp.product_id);
        if (productIds.length > 0) {
          query = query.in('id', productIds);
        } else {
          setProducts([]);
          setIsLoading(false);
          return;
        }
      } else {
        // Dynamic Grid
        if (filters.category_id) query = query.eq('category_id', filters.category_id);
        if (filters.brand_id) query = query.eq('brand_id', filters.brand_id);
        if (filters.is_organic) query = query.eq('attributes->is_organic', true);
        if (filters.is_imported) query = query.eq('attributes->is_imported', true);
        if (filters.min_price) query = query.gte('price', filters.min_price);
        if (filters.max_price) query = query.lte('price', filters.max_price);
        if (filters.has_discount) query = query.not('sale_price', 'is', null);

        // Make sure we only show active products on the storefront
        query = query.eq('is_active', true);

        // Homepage Placement Filters based on section type
        switch (section.type) {
          case 'new_arrivals':
          case 'recently_restocked':
            query = query.eq('is_new_arrival', true).order('created_at', { ascending: false });
            break;
          case 'featured_products':
          case 'featured':
            query = query.eq('is_featured', true).order('created_at', { ascending: false });
            break;
          case 'flash_sales':
          case 'flash_deals':
          case 'sale':
            query = query.eq('is_flash_sale', true).order('created_at', { ascending: false });
            break;
          case 'best_deals':
          case 'deal_of_the_day':
            query = query.eq('is_best_deal', true).order('created_at', { ascending: false });
            break;
          case 'wholesale':
          case 'wholesale_products':
            query = query.eq('is_wholesale', true).order('created_at', { ascending: false });
            break;
          case 'lowest_price':
            query = query.eq('is_lowest_price', true).order('price', { ascending: true });
            break;
          case 'electronics_zone':
          case 'electronics':
            query = query.eq('is_electronics_zone', true).order('created_at', { ascending: false });
            break;
          case 'best_sellers':
          case 'trending':
          case 'top_rated':
            query = query.order('created_at', { ascending: true }); // Fallback
            break;
          case 'limited_stock':
            query = query.gt('stock', 0).lte('stock', 10).order('stock', { ascending: true });
            break;
          default:
            break;
        }

        query = query.limit(maxProducts);
      }

      const { data, error } = await query;
      
      if (error) {
        throw error;
      }

      if (data) {
        // If it's a manual grid, sort them according to the linking table
        if (sectionProducts) {
          const sorted = data.sort((a, b) => {
            const aOrder = sectionProducts.find(sp => sp.product_id === a.id)?.sort_order || 0;
            const bOrder = sectionProducts.find(sp => sp.product_id === b.id)?.sort_order || 0;
            return aOrder - bOrder;
          });
          setProducts(sorted);
        } else if (
          (section.type === 'flash_deals' || section.type === 'flash_sales' || section.type === 'sale') &&
          flashSaleItems.length > 0
        ) {
          const activeFlash = flashSaleItems.filter((fi) => fi.remaining_promo_stock > 0 && fi.product);
          const merged: any[] = [];
          const seen = new Set<string>();
          for (const fi of activeFlash) {
            if (!seen.has(fi.product_id)) {
              merged.push(fi.product);
              seen.add(fi.product_id);
            }
          }
          for (const row of data) {
            if (!seen.has(row.id)) {
              merged.push(row);
              seen.add(row.id);
            }
          }
          setProducts(merged.slice(0, maxProducts));
        } else {
          setProducts(data);
        }
      }
      } catch (err) { 
        logClientDeveloperError(err, {
          operation: 'catalog_load',
          extra: { component: 'ProductGridSection', sectionType: section.type || section.title },
        });
      } finally {
        setIsLoading(false);
      }
    };

    fetchProducts();
  }, [section, sectionProducts, allProducts, flashSaleItems]);

  if (isLoading) return null;

  const isCarousel = true;
  const isFlashSection =
    section.type === 'flash_deals' || section.type === 'flash_sales' || section.type === 'sale';

  if (products.length === 0) {
    return (
      <section 
        className={cn(
          "max-w-[1280px] mx-auto w-full px-4 sm:px-6 md:px-12 pt-4 pb-6 md:pb-10",
          section.settings?.background_color && `bg-${section.settings.background_color}` // Normally would use exact hex or tailwind class mapping
        )}
        style={section.settings?.background_color ? { backgroundColor: section.settings.background_color } : {}}
      >
        <div className="flex items-end justify-between mb-4 md:mb-6">
          <div className="flex items-center gap-3">
            {isFlashSection && (
              <div className="p-2 bg-[#B94A48]/10 text-[#B94A48] rounded-lg">
                <Flame className="w-6 h-6" />
              </div>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h2 className={cn(
                  "text-2xl md:text-3xl font-bold",
                  section.settings?.background_color ? "text-white" : "text-[#3A2418]"
                )}>
                  {section.title || section.name}
                </h2>
                {flashCountdown && flashCountdown !== 'Ended' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#C65A28] text-white text-xs font-bold tabular-nums shadow-sm">
                    <Clock className="w-3.5 h-3.5" />
                    Ends in {flashCountdown}
                  </span>
                )}
              </div>
              {section.subtitle && (
                <p className={cn(
                  "mt-1 text-sm",
                  section.settings?.background_color ? "text-white/80" : "text-[#5F5A54]"
                )}>
                  {section.subtitle}
                </p>
              )}
            </div>
          </div>
        </div>
        <div className="w-full flex items-center justify-center p-12 bg-[#E8DCC9]/50 rounded-2xl border border-[#E8DCC9] border-dashed">
          <p className="text-[#5F5A54]">
            {isFlashSection ? 'No active flash deals.' : 
             section.type === 'featured_products' ? 'No featured products available.' : 
             'No products available.'}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section 
      className={cn(
        "max-w-[1280px] mx-auto w-full px-4 sm:px-6 md:px-12 py-4 md:py-5",
        section.settings?.background_color && `bg-${section.settings.background_color}`
      )}
      style={section.settings?.background_color ? { backgroundColor: section.settings.background_color } : {}}
    >
      <div className="flex items-end justify-between mb-3 md:mb-4">
        <div className="flex items-center gap-3">
          {isFlashSection && (
            <div className="p-2 bg-[#B94A48]/10 text-[#B94A48] rounded-lg">
              <Flame className="w-6 h-6" />
            </div>
          )}
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className={cn(
                "text-xl md:text-2xl font-bold",
                section.settings?.background_color ? "text-white" : "text-[#3A2418]"
              )}>
                {getSectionTitle()}
              </h2>
              {flashCountdown && flashCountdown !== 'Ended' && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#C65A28] text-white text-xs font-bold tabular-nums shadow-sm">
                  <Clock className="w-3.5 h-3.5" />
                  Ends in {flashCountdown}
                </span>
              )}
            </div>
            {section.subtitle && (
              <p className={cn(
                "mt-1 text-sm",
                section.settings?.background_color ? "text-white/80" : "text-[#5F5A54]"
              )}>
                {section.subtitle}
              </p>
            )}
          </div>
        </div>

        {section.settings?.show_view_all && (
          <Link 
            to={`/shop?section=${section.type}`}
            className={cn(
              "flex items-center gap-2 text-sm font-semibold hover:underline",
              section.settings?.background_color ? "text-white" : "text-[#C65A28]"
            )}
          >
            {t('home.view_all', 'View All')} <ArrowRight className="w-4 h-4" />
          </Link>
        )}
      </div>

      <div className="relative group">
        {canScrollLeft && (
          <button
            type="button"
            onClick={scrollLeft}
            aria-label="Scroll products left"
            className="hidden md:flex absolute -left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-white border border-[#E5E7EB] shadow-md items-center justify-center text-[#3A2418] hover:text-[#C65A28] hover:border-[#C65A28] transition-all"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {canScrollRight && (
          <button
            type="button"
            onClick={scrollRight}
            aria-label="Scroll products right"
            className="hidden md:flex absolute -right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-white border border-[#E5E7EB] shadow-md items-center justify-center text-[#3A2418] hover:text-[#C65A28] hover:border-[#C65A28] transition-all"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}

        <div 
          ref={scrollRef}
          {...containerHandlers}
          className={cn(
            "flex items-stretch overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0 gap-3 md:gap-4 scrollbar-hide [&::-webkit-scrollbar]:hidden snap-x snap-mandatory md:snap-none select-none",
            isDragging ? "cursor-grabbing" : "cursor-grab"
          )}
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        >
          {products.map((product) => (
            <div 
              key={product.id} 
              className="snap-start shrink-0 w-[165px] sm:w-[185px] md:w-[195px] lg:w-[205px]"
            >
              <ProductCard product={product} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
