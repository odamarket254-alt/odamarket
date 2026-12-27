import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { Package, ArrowRight, ChevronLeft, ChevronRight, Star, ShoppingCart, Heart, Eye } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Link } from 'react-router-dom';
import { OptimizedImage } from '../ui/OptimizedImage';
import { useCartStore } from '../../store/useCartStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useWishlistStore } from '../../store/useWishlistStore';
import { useHorizontalScroll } from '../../hooks/useHorizontalScroll';
import { notify } from '../../lib/notify';
import { logClientDeveloperError } from '../../lib/errorHandling';
import { useTranslation } from '../../context/LanguageContext';

interface WholesaleSectionProps {
  products?: any[];
}

export const WholesaleSection = ({ products: initialProducts }: WholesaleSectionProps) => {
  const { t, language } = useTranslation();
  const [products, setProducts] = useState<any[]>(initialProducts || []);
  const [isLoading, setIsLoading] = useState(!initialProducts);
  const {
    scrollRef,
    canScrollLeft,
    canScrollRight,
    isDragging,
    scrollLeft,
    scrollRight,
    containerHandlers,
  } = useHorizontalScroll(products.length);

  const fetchWholesaleProducts = async () => {
    try {
      if (products.length === 0) setIsLoading(true);
      const { data, error } = await supabase
        .from('products')
        .select('*, brands (name), category:categories!left(name)')
        .eq('is_wholesale', true)
        .eq('is_active', true)
        .eq('is_public', true)
        .order('created_at', { ascending: false })
        .limit(10);
        
      if (error) {
        throw error;
      }
      setProducts(data || []);
    } catch (err) {
      logClientDeveloperError(err, { operation: 'catalog_load', extra: { component: 'WholesaleSection' } });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (initialProducts) {
      setProducts(initialProducts);
      setIsLoading(false);
      return;
    }
    fetchWholesaleProducts();
    const channel = supabase.channel("wholesale_changes_" + Math.random().toString(36).substring(7)).on("postgres_changes", { event: "*", schema: "public", table: "products" }, () => fetchWholesaleProducts()).subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [initialProducts]);

  if (isLoading || products.length === 0) {
    return null; // Don't show anything if loading or no wholesale products
  }

  return (
    <div className="w-full bg-[#FAF5EC] py-10 md:py-14 text-[#3A2418]">
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-end mb-6">
          <div>
            <h2 className="text-2xl sm:text-3xl font-bold flex items-center gap-3 text-[#3A2418]">
              {language === 'sw' ? 'Bidhaa za Jumla' : 'Wholesale Products'}
            </h2>
            <p className="text-[#5F5A54] mt-1.5 text-sm md:text-base">
              {language === 'sw' ? 'Nunua kwa jumla na uokoe zaidi kila siku' : 'Buy in bulk and save more everyday'}
            </p>
          </div>
          <Link
            to="/products?is_wholesale=true"
            className="hidden sm:flex items-center gap-2 text-sm font-semibold text-[#C65A28] hover:underline"
          >
            {t('home.view_all', 'View All')} <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
        {/* Horizontal Carousel (All Devices) */}
        <div className="relative group">
          {canScrollLeft && (
            <button
              type="button"
              onClick={scrollLeft}
              aria-label="Scroll wholesale products left"
              className="hidden md:flex absolute -left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-white border border-[#E5E7EB] shadow-md items-center justify-center text-[#3A2418] hover:text-[#C65A28] hover:border-[#C65A28] transition-all"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}
          {canScrollRight && (
            <button
              type="button"
              onClick={scrollRight}
              aria-label="Scroll wholesale products right"
              className="hidden md:flex absolute -right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-white border border-[#E5E7EB] shadow-md items-center justify-center text-[#3A2418] hover:text-[#C65A28] hover:border-[#C65A28] transition-all"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
          <div
            ref={scrollRef}
            {...containerHandlers}
            className={cn(
              "flex items-stretch overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0 snap-x snap-mandatory md:snap-none gap-3 md:gap-4 scrollbar-hide [&::-webkit-scrollbar]:hidden select-none",
              isDragging ? "cursor-grabbing" : "cursor-grab"
            )}
            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
          >
            {products.map(product => (
              <div 
                key={product.id} 
                className="snap-start shrink-0 w-[165px] sm:w-[185px] md:w-[195px] lg:w-[205px]"
              >
                <WholesaleProductCard product={product} />
              </div>
            ))}
          </div>
        </div>
        
        {/* Mobile View All Link */}
        <div className="mt-6 flex justify-center sm:hidden">
          <Link
            to="/products?is_wholesale=true"
            className="flex items-center justify-center gap-2 w-full max-w-[200px] py-2.5 px-4 border border-[#C65A28] text-[#C65A28] rounded-full text-sm font-medium hover:bg-[#C65A28] hover:text-white transition-colors"
          >
            {language === 'sw' ? 'Tazama Bidhaa Zote' : 'View All Products'} <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    </div>
  );
};

const WholesaleProductCard = ({ product }: { product: any }) => {
  const addItem = useCartStore((state) => state.addItem);
  const { user } = useAuthStore();
  const { toggleWishlist, isInWishlist } = useWishlistStore();
  const [isHovered, setIsHovered] = useState(false);
  
  const isWishlisted = isInWishlist(product.id);

  const handleAdd = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    addItem({
      id: product.id,
      name: product.name,
      price: product.wholesale_price || product.price || 0,
      image_url: product.image_url || "",
      seller_id: product.seller_id,
    }, product.wholesale_min_qty || 1);
    notify.success("Added bulk to cart");
  };

  const handleWishlist = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) {
      notify.warning("Please sign in to manage your wishlist.");
      return;
    }
    toggleWishlist(user.id, product.id);
  };

  const retailPrice = Number(product.price || product.regular_price || 0);
  const wholesalePrice = Number(product.wholesale_price || retailPrice);
  const rating = product.rating || (Math.random() * (5 - 3.5) + 3.5).toFixed(1);
  const reviews = product.reviews_count || Math.floor(Math.random() * 200) + 10;
  const categoryName = product.category?.name || product.categories?.name || "Uncategorized";

  return (
    <div 
      className="group relative bg-white border border-[#E5E7EB] rounded-xl overflow-hidden shadow-[0_1px_4px_rgba(0,0,0,0.03)] hover:shadow-md hover:border-[#D1D5DB] transition-all flex flex-col w-full h-full"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="absolute top-0 left-0 z-20">
        <span className="inline-block bg-[#B94A48] text-white text-[10px] md:text-[11px] font-bold px-2.5 py-1 rounded-br-xl tracking-wide uppercase">
          Wholesale
        </span>
      </div>

      <div className="relative bg-white overflow-hidden flex items-center justify-center p-2.5 w-full h-[150px] sm:h-[165px] shrink-0">
        <OptimizedImage 
          src={product.image_url || ""} 
          alt={product.name} 
          imgClassName="w-full h-full object-contain transform group-hover:scale-105 transition-transform duration-300" 
          className="w-full h-full bg-white" 
          imageType="product"
        />
        
        <div className={cn(
          "absolute inset-0 bg-black/5 flex flex-col justify-center items-center gap-2 transition-all duration-300 z-10",
          isHovered ? "opacity-100" : "opacity-0"
        )}>
           <div className={`flex gap-2 transform transition-transform duration-300 ${isHovered ? 'translate-y-0' : 'translate-y-4'}`}>
             <button
               onClick={handleWishlist}
               className="w-10 h-10 rounded-full bg-[#FFFDF8] flex items-center justify-center text-[#3A2418]/60 hover:text-[#B94A48] hover:bg-[#B94A48]/10 shadow-md transition-colors"
             >
               <Heart className={cn("w-4 h-4", isWishlisted && "fill-[#B94A48] text-[#B94A48]")} />
             </button>
             <button
               className="w-10 h-10 rounded-full bg-[#FFFDF8] flex items-center justify-center text-[#3A2418]/60 hover:text-[#C65A28] hover:bg-[#C65A28]/10 shadow-md transition-colors"
             >
               <Eye className="w-4 h-4" />
             </button>
           </div>
        </div>
      </div>

      <div className="p-3 sm:p-4 flex flex-col flex-1 relative bg-[#FFFDF8] z-20">
        <Link to={`/products/${product.id}`} className="block flex-1">
          <p className="text-[10px] sm:text-xs font-semibold text-[#3A2418]/40 uppercase tracking-wider mb-1 line-clamp-1">
            {categoryName}
          </p>
          <h3 className="font-semibold text-[#3A2418] text-sm sm:text-base leading-tight mb-2 group-hover:text-[#C65A28] transition-colors line-clamp-2">
            {product.name}
          </h3>
          
          <div className="flex items-center gap-1 mb-3">
            <div className="flex text-[#D9A62E]">
              <Star className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
              <Star className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
              <Star className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
              <Star className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
              <Star className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
            </div>
            <span className="text-[10px] sm:text-xs text-[#3A2418]/60">({reviews})</span>
          </div>
          
          <div className="bg-[#FAF5EC] border border-[#E8DCC9] rounded p-2 mb-3">
             <div className="flex justify-between items-center text-[10px] sm:text-xs text-[#5F5A54]">
               <span>Min Qty: <strong className="text-[#3A2418]">{product.wholesale_min_qty || 1}</strong></span>
               <span>Unit: <strong className="text-[#3A2418]">{product.wholesale_unit || 'Item'}</strong></span>
             </div>
          </div>
        </Link>
        
        <div className="flex items-center justify-between mt-auto pt-3 border-t border-[#E8DCC9]">
          <div className="flex flex-col">
            <span className="text-[10px] sm:text-xs text-[#3A2418]/40 line-through">Retail: KSh {retailPrice.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
            <span className="text-sm sm:text-lg font-bold text-[#B94A48] leading-none mt-0.5">KSh {wholesalePrice.toLocaleString('en-US', {minimumFractionDigits: 2})}</span>
          </div>
          <button
            onClick={handleAdd}
            className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-gradient-to-r from-[#C65A28] to-[#D9A62E] text-white hover:shadow-lg hover:scale-110 flex items-center justify-center transition-all duration-300 shadow-[0_4px_10px_rgba(198,90,40,0.3)] shrink-0"
          >
            <ShoppingCart className="w-4 h-4 sm:w-4 sm:h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
