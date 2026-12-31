import { useQuery } from "@tanstack/react-query";
import { useState, useEffect, useMemo, useCallback } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { Search, ChevronDown, ChevronRight, LayoutGrid, List, SlidersHorizontal, X, Loader2, Star } from "lucide-react";
import { cn } from "../lib/utils";
import { ProductCard } from "../components/products/ProductCard";
import { useTranslation } from "../context/LanguageContext";
import { CUSTOMER_MESSAGES, logClientDeveloperError } from "../lib/errorHandling";
import { useFlashSales } from "../hooks/useFlashSales";
import { useSeoMeta } from "../lib/seo";
import {
  DEFAULT_SOCIAL_IMAGE,
  SITE_URL,
  findConfirmedCategoryBySlug,
  resolveAbsoluteImageUrl,
  sanitizeMetaText,
} from "../lib/seoConfig";

const ITEMS_PER_PAGE = 20;

export default function ProductsPage() {
  useFlashSales();
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const { categorySlug } = useParams<{ categorySlug?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  
  const query = searchParams.get("q") || "";
  const categoriesParam = searchParams.get("category") || ""; 
  const brandsParam = searchParams.get("brand") || "";
  const minPriceParam = searchParams.get("minPrice") || "";
  const maxPriceParam = searchParams.get("maxPrice") || "";
  const sortParam = searchParams.get("sort") || "latest";
  const pageParam = parseInt(searchParams.get("page") || "1", 10);
  
  const selectedCategories = useMemo(() => {
    if (categorySlug && !categoriesParam) {
      return [categorySlug];
    }
    return categoriesParam ? categoriesParam.split(",").filter(Boolean) : [];
  }, [categorySlug, categoriesParam]);
  const selectedBrands = useMemo(() => brandsParam ? brandsParam.split(",").filter(Boolean) : [], [brandsParam]);

  const [products, setProducts] = useState<any[]>([]);
  const [totalProducts, setTotalProducts] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  
  // Metadata state
  const { data: metadata, isLoading: metadataLoading } = useQuery({
    queryKey: ['products-metadata'],
    queryFn: async () => {
      const [catsRes, brandsRes, rpcRes] = await Promise.all([
        supabase.from("categories").select("*").eq("is_active", true).order("name"),
        supabase.from("brands").select("id, name, slug").eq("is_active", true).order("name"),
        supabase.rpc("get_product_aggregates")
      ]);
      
      let categoryCounts = {};
      let brandCounts = {};
      let priceBounds = { min: 0, max: 10000 };
      
      if (rpcRes.data) {
        categoryCounts = rpcRes.data.category_counts || {};
        brandCounts = rpcRes.data.brand_counts || {};
        priceBounds = {
          min: rpcRes.data.min_price ? Math.floor(rpcRes.data.min_price) : 0,
          max: rpcRes.data.max_price ? Math.ceil(rpcRes.data.max_price) : 10000
        };
      }
      
      return {
        categories: catsRes.data || [],
        brands: brandsRes.data || [],
        categoryCounts,
        brandCounts,
        priceBounds
      };
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
  });

  const allCategories = metadata?.categories || [];
  const allBrands = metadata?.brands || [];
  const categoryCounts = metadata?.categoryCounts || {};
  const brandCounts = metadata?.brandCounts || {};
  const priceBounds = metadata?.priceBounds || { min: 0, max: 10000 };

  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false);
  const [localMinPrice, setLocalMinPrice] = useState(minPriceParam);
  const [localMaxPrice, setLocalMaxPrice] = useState(maxPriceParam);
  const [brandSearchQuery, setBrandSearchQuery] = useState("");

  // Update local inputs when params change or metadata loads
  useEffect(() => {
    setLocalMinPrice(minPriceParam || priceBounds.min.toString());
    setLocalMaxPrice(maxPriceParam || priceBounds.max.toString());
  }, [minPriceParam, maxPriceParam, priceBounds.min, priceBounds.max]);

  const matchedRouteCategory = useMemo(() => {
    const activeSlug = categorySlug || (selectedCategories.length === 1 ? selectedCategories[0] : undefined);
    if (!activeSlug) return null;
    const confirmed = findConfirmedCategoryBySlug(activeSlug);
    const lowerTarget = activeSlug.trim().toLowerCase();
    const dbCat =
      allCategories.find(
        (c: any) =>
          (c.slug && c.slug.toLowerCase() === lowerTarget) ||
          c.id === activeSlug ||
          (confirmed && c.slug && confirmed.aliases.includes(c.slug.toLowerCase()))
      ) || null;
    return { activeSlug, confirmed, dbCat };
  }, [categorySlug, selectedCategories, allCategories]);

  const seoMeta = useMemo(() => {
    const hasSearchOrFilterParams = Boolean(query || brandsParam || minPriceParam || maxPriceParam);
    if (categorySlug) {
      const confirmed = matchedRouteCategory?.confirmed;
      const dbCat = matchedRouteCategory?.dbCat;
      if (confirmed) {
        const canonical = `${SITE_URL}/category/${confirmed.slug}`;
        return {
          title: confirmed.seoTitle,
          description: confirmed.seoDescription,
          canonical,
          robots: hasSearchOrFilterParams ? "noindex, follow" : "index, follow",
          keywords: confirmed.keywords,
          ogImage: dbCat ? resolveAbsoluteImageUrl(dbCat.image_url || dbCat.banner_url) : DEFAULT_SOCIAL_IMAGE,
          schemas: [
            {
              "@context": "https://schema.org",
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
                { "@type": "ListItem", position: 2, name: "Categories", item: `${SITE_URL}/categories` },
                { "@type": "ListItem", position: 3, name: confirmed.name, item: canonical },
              ],
            },
          ],
        };
      }
      const catName = dbCat?.name || categorySlug.replace(/-/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
      const resolvedSlug = dbCat?.slug || categorySlug;
      const canonical = `${SITE_URL}/category/${resolvedSlug}`;
      return {
        title: sanitizeMetaText(dbCat?.seo_title || `${catName} Online in Kenya | ODA Market`, 65),
        description: sanitizeMetaText(
          dbCat?.seo_description ||
            `Shop quality ${catName} online at ODA Market Kenya. Fast doorstep delivery and convenient M-Pesa checkout.`,
          160
        ),
        canonical,
        robots: hasSearchOrFilterParams ? "noindex, follow" : "index, follow",
        ogImage: dbCat ? resolveAbsoluteImageUrl(dbCat.image_url || dbCat.banner_url) : DEFAULT_SOCIAL_IMAGE,
        schemas: [
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
              { "@type": "ListItem", position: 2, name: "Categories", item: `${SITE_URL}/categories` },
              { "@type": "ListItem", position: 3, name: catName, item: canonical },
            ],
          },
        ],
      };
    }

    if (matchedRouteCategory?.confirmed && !hasSearchOrFilterParams) {
      const confirmed = matchedRouteCategory.confirmed;
      const canonical = `${SITE_URL}/category/${confirmed.slug}`;
      return {
        title: confirmed.seoTitle,
        description: confirmed.seoDescription,
        canonical,
        robots: "index, follow",
        keywords: confirmed.keywords,
        ogImage: DEFAULT_SOCIAL_IMAGE,
        schemas: [
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
              { "@type": "ListItem", position: 2, name: "Categories", item: `${SITE_URL}/categories` },
              { "@type": "ListItem", position: 3, name: confirmed.name, item: canonical },
            ],
          },
        ],
      };
    }

    const canonical = `${SITE_URL}/products`;
    return {
      title: query
        ? `${sanitizeMetaText(query, 35)} | Search Products | ODA Market`
        : "Shop Groceries, Fresh Food & Electronics | ODA Market",
      description:
        "Browse all products on ODA Market Kenya. Shop fresh produce, groceries, dairy, bakery, pantry goods, beverages, beauty & electronics with fast delivery.",
      canonical,
      robots: query ? "noindex, follow" : "index, follow",
      ogImage: DEFAULT_SOCIAL_IMAGE,
      schemas: [
        {
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
            { "@type": "ListItem", position: 2, name: "All Products", item: canonical },
          ],
        },
      ],
    };
  }, [categorySlug, matchedRouteCategory, query, brandsParam, minPriceParam, maxPriceParam]);

  useSeoMeta(seoMeta);

// 2. Fetch Filtered Products
  const fetchProducts = useCallback(async () => {
    if (metadataLoading) return;
    
    setLoading(true);
    setLoadError(null);
    try {
      let q = supabase
        .from("products")
        .select(`
          id, name, slug, price, sale_price, wholesale_price, stock, category_id, brand_id, image_url,
          category:categories(slug, name),
          brand:brands(slug, name)
        `, { count: 'exact' })
        .eq("is_active", true);

      if (query) {
        q = q.ilike("name", `%${query}%`);
      }
      
      // Filter by Categories (supports /category/:categorySlug, aliases, IDs, and child subcategories)
      if (selectedCategories.length > 0 && allCategories.length > 0) {
        const directMatchedIds = new Set<string>();
        for (const sel of selectedCategories) {
          const lowerSel = sel.trim().toLowerCase();
          const confirmed = findConfirmedCategoryBySlug(lowerSel);
          for (const cat of allCategories) {
            const catSlug = (cat.slug || "").toLowerCase();
            if (
              catSlug === lowerSel ||
              cat.id === sel ||
              (confirmed && confirmed.aliases.includes(catSlug)) ||
              (confirmed && cat.name?.toLowerCase() === confirmed.name.toLowerCase())
            ) {
              directMatchedIds.add(cat.id);
            }
          }
        }
        // Include child subcategories under matched root categories
        for (const cat of allCategories) {
          if (cat.parent_id && directMatchedIds.has(cat.parent_id)) {
            directMatchedIds.add(cat.id);
          }
        }
        const catIds = Array.from(directMatchedIds);
        if (catIds.length > 0) {
          q = q.in("category_id", catIds);
        } else {
          q = q.in("category_id", ['00000000-0000-0000-0000-000000000000']);
        }
      }
      
      // Filter by Brands
      if (selectedBrands.length > 0 && allBrands.length > 0) {
        const brandIds = allBrands.filter(b => selectedBrands.includes(b.slug)).map(b => b.id);
        if (brandIds.length > 0) {
          q = q.in("brand_id", brandIds);
        } else {
          q = q.in("brand_id", ['00000000-0000-0000-0000-000000000000']);
        }
      }

      // Filter by Price
      if (minPriceParam) {
         q = q.or(`and(sale_price.is.null,price.gte.${minPriceParam}),and(sale_price.not.is.null,sale_price.gte.${minPriceParam})`);
      }
      if (maxPriceParam) {
         q = q.or(`and(sale_price.is.null,price.lte.${maxPriceParam}),and(sale_price.not.is.null,sale_price.lte.${maxPriceParam})`);
      }

      // Sorting
      switch(sortParam) {
        case 'price_asc':
          q = q.order('price', { ascending: true });
          break;
        case 'price_desc':
          q = q.order('price', { ascending: false });
          break;
        case 'latest':
          q = q.order('created_at', { ascending: false });
          break;
        default:
          q = q.order('created_at', { ascending: false });
          break;
      }

      // Pagination
      const from = (pageParam - 1) * ITEMS_PER_PAGE;
      const to = from + ITEMS_PER_PAGE - 1;
      q = q.range(from, to);

      const { data, count, error } = await q;
      
      if (error) {
        const norm = logClientDeveloperError(error, { operation: 'catalog_load' });
        setLoadError(norm.isNetworkError ? CUSTOMER_MESSAGES.network : CUSTOMER_MESSAGES.catalogLoad);
      } else {
        setProducts(data || []);
        setTotalProducts(count || 0);
      }
    } catch (err) {
      const norm = logClientDeveloperError(err, { operation: 'catalog_load' });
      setLoadError(norm.isNetworkError ? CUSTOMER_MESSAGES.network : CUSTOMER_MESSAGES.catalogLoad);
    } finally {
      setLoading(false);
    }
  }, [query, selectedCategories, selectedBrands, minPriceParam, maxPriceParam, sortParam, pageParam, metadataLoading, allCategories, allBrands]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const updateParams = (updates: Record<string, string | null>) => {
    const newParams = new URLSearchParams(searchParams);
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === "") {
        newParams.delete(key);
      } else {
        newParams.set(key, value);
      }
    });
    if (!updates.page) {
      newParams.delete("page");
    }
    setSearchParams(newParams);
  };

  const toggleCategory = (slug: string) => {
    const newCats = selectedCategories.includes(slug)
      ? selectedCategories.filter(c => c !== slug)
      : [...selectedCategories, slug];
    if (categorySlug) {
      if (newCats.length === 1) {
        navigate(`/category/${newCats[0]}`);
      } else if (newCats.length === 0) {
        navigate('/products');
      } else {
        navigate(`/products?category=${encodeURIComponent(newCats.join(","))}`);
      }
      return;
    }
    updateParams({ category: newCats.join(",") });
  };

  const toggleBrand = (slug: string) => {
    const newBrands = selectedBrands.includes(slug)
      ? selectedBrands.filter(b => b !== slug)
      : [...selectedBrands, slug];
    updateParams({ brand: newBrands.join(",") });
  };
  
  const applyPriceFilter = () => {
    updateParams({ minPrice: localMinPrice, maxPrice: localMaxPrice });
  };
  
  const clearFilters = () => {
    if (categorySlug) {
      navigate('/products');
      return;
    }
    updateParams({ category: null, brand: null, minPrice: null, maxPrice: null, q: null });
    setLocalMinPrice(priceBounds.min.toString());
    setLocalMaxPrice(priceBounds.max.toString());
  };

  const totalPages = Math.max(1, Math.ceil(totalProducts / ITEMS_PER_PAGE));
  const filteredBrands = allBrands.filter(b => b.name.toLowerCase().includes(brandSearchQuery.toLowerCase()));
  const displayCategories = allCategories.filter(c => categoryCounts[c.id] > 0 || selectedCategories.includes(c.slug));

  const activeCategoryLabel =
    matchedRouteCategory?.confirmed?.name ||
    matchedRouteCategory?.dbCat?.name ||
    (categorySlug ? categorySlug.replace(/-/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()) : null);

  return (
    <div className="min-h-screen bg-[#F8FAFC] pt-[80px] lg:pt-[100px] pb-24 font-sans text-[#111827]">
      <div className="border-b border-[#E5E7EB] bg-[#FFFDF8]">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <nav aria-label="Breadcrumb" className="flex text-[13px] font-medium text-[#6B7280]">
            <Link to="/" className="hover:text-[#C65A28] transition-colors">{t('nav.home', 'Home')}</Link>
            <ChevronRight className="w-4 h-4 mx-2" />
            <Link to="/categories" className="hover:text-[#C65A28] transition-colors cursor-pointer">{t('nav.categories', 'Categories')}</Link>
            <ChevronRight className="w-4 h-4 mx-2" />
            <span className="text-[#3A2418] font-bold">
              {activeCategoryLabel || t('products.all_products', 'All Products')}
            </span>
          </nav>
        </div>
      </div>

      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 mt-8">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 mb-8">
          <div>
            <h1 className="text-[28px] lg:text-[32px] font-black tracking-tight text-[#3A2418] mb-2">
              {query
                ? `${t('products.results_for', 'Results for')} "${query}"`
                : activeCategoryLabel || t('products.all_products', 'All Products')}
            </h1>
            <p className="text-[#6B7280] font-medium">
              {t('products.showing_results', 'Showing products')} {totalProducts > 0 ? (pageParam - 1) * ITEMS_PER_PAGE + 1 : 0}–{Math.min(pageParam * ITEMS_PER_PAGE, totalProducts)} / {totalProducts}
            </p>
          </div>

          <div className="flex items-center gap-4">
            <button 
              onClick={() => setIsMobileFiltersOpen(true)}
              className="lg:hidden flex items-center gap-2 h-10 px-4 bg-[#FFFDF8] border border-[#E5E7EB] rounded-lg text-[#374151] font-medium text-[14px]"
            >
              <SlidersHorizontal className="w-4 h-4" />
              {t('products.filter_by', 'Filters')}
            </button>

            <div className="hidden sm:flex bg-[#FFFDF8] border border-[#E5E7EB] rounded-lg p-1">
              <button 
                onClick={() => setViewMode("grid")}
                className={cn("w-8 h-8 rounded-md flex items-center justify-center transition-colors", viewMode === "grid" ? "bg-[#F8FAFC] text-[slate-900] shadow-sm" : "text-[#6B7280] hover:text-[slate-900]")}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button 
                onClick={() => setViewMode("list")}
                className={cn("w-8 h-8 rounded-md flex items-center justify-center transition-colors", viewMode === "list" ? "bg-[#F8FAFC] text-[slate-900] shadow-sm" : "text-[#6B7280] hover:text-[slate-900]")}
              >
                <List className="w-4 h-4" />
              </button>
            </div>

            <div className="relative">
              <select 
                value={sortParam}
                onChange={(e) => updateParams({ sort: e.target.value })}
                className="h-10 pl-4 pr-10 bg-[#FFFDF8] border border-[#E5E7EB] rounded-lg text-[#374151] font-medium text-[14px] appearance-none focus:outline-none focus:border-[slate-900] cursor-pointer"
              >
                <option value="latest">{t('products.sort_newest', 'Latest Arrivals')}</option>
                <option value="price_asc">{t('products.sort_price_low', 'Price: Low to High')}</option>
                <option value="price_desc">{t('products.sort_price_high', 'Price: High to Low')}</option>
              </select>
              <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#6B7280] pointer-events-none" />
            </div>
          </div>
        </div>

        <div className="flex gap-8 items-start">
          {/* Filters Sidebar */}
          <div className={cn(
            "fixed inset-0 z-50 lg:relative lg:inset-auto lg:w-[280px] shrink-0 bg-[#FFFDF8] lg:bg-transparent lg:z-0 transition-transform duration-300 overflow-y-auto lg:overflow-visible",
            isMobileFiltersOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
          )}>
            <div className="bg-[#FFFDF8] rounded-[18px] lg:border border-[#E5E7EB] shadow-sm p-6 space-y-8 min-h-screen lg:min-h-0 sticky top-[120px]">
              <div className="flex items-center justify-between lg:hidden mb-4 pb-4 border-b border-[#E5E7EB]">
                <h2 className="text-[18px] font-bold text-[slate-900]">Filters</h2>
                <button onClick={() => setIsMobileFiltersOpen(false)} className="p-2 -mr-2 text-[#6B7280]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Categories */}
              {displayCategories.length > 0 && (
                <div>
                  <h3 className="text-[16px] font-bold text-[#111827] mb-4">Categories</h3>
                  <div className="space-y-3 max-h-[240px] overflow-y-auto pr-2 custom-scrollbar">
                    {displayCategories.map((cat) => (
                      <label key={cat.id} className="flex items-center justify-between cursor-pointer group">
                        <div className="flex items-center gap-3">
                          <input 
                            type="checkbox" 
                            checked={selectedCategories.includes(cat.slug)}
                            onChange={() => toggleCategory(cat.slug)}
                            className="w-4 h-4 rounded border-[#D1D5DB] text-[#C65A28] focus:ring-[#C65A28]/20" 
                          />
                          <span className="text-[14px] text-[#374151] group-hover:text-[#C65A28] transition-colors">{cat.name}</span>
                        </div>
                        <span className="text-[12px] text-[#9CA3AF] bg-[#F8FAFC] px-2 py-0.5 rounded-full">{categoryCounts[cat.id] || 0}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Price Range */}
              <div className="pt-6 border-t border-[#E5E7EB]">
                <h3 className="text-[16px] font-bold text-[#111827] mb-4">Price Range (KSh)</h3>
                <div className="flex items-center gap-3">
                  <input 
                    type="number" 
                    value={localMinPrice}
                    onChange={(e) => setLocalMinPrice(e.target.value)}
                    placeholder={priceBounds.min.toString()} 
                    className="w-full h-10 px-3 border border-[#E5E7EB] rounded-lg text-[14px] focus:outline-none focus:border-[slate-900]" 
                  />
                  <span className="text-[#9CA3AF]">-</span>
                  <input 
                    type="number" 
                    value={localMaxPrice}
                    onChange={(e) => setLocalMaxPrice(e.target.value)}
                    placeholder={priceBounds.max.toString()} 
                    className="w-full h-10 px-3 border border-[#E5E7EB] rounded-lg text-[14px] focus:outline-none focus:border-[slate-900]" 
                  />
                </div>
                <button 
                  onClick={applyPriceFilter}
                  className="w-full mt-4 h-10 bg-[#F8FAFC] text-[slate-900] font-bold text-[14px] rounded-lg hover:bg-[#E5E7EB] transition-colors"
                >
                  Apply Price
                </button>
              </div>

              {/* Brands */}
              {allBrands.length > 0 && (
                <div className="pt-6 border-t border-[#E5E7EB]">
                  <h3 className="text-[16px] font-bold text-[#111827] mb-4">Brands</h3>
                  <div className="relative mb-4">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
                    <input 
                      type="text" 
                      value={brandSearchQuery}
                      onChange={(e) => setBrandSearchQuery(e.target.value)}
                      placeholder="Search brands..." 
                      className="w-full h-10 pl-9 pr-3 border border-[#E5E7EB] rounded-lg text-[14px] focus:outline-none focus:border-[slate-900]" 
                    />
                  </div>
                  <div className="space-y-3 max-h-[160px] overflow-y-auto pr-2 custom-scrollbar">
                    {filteredBrands.filter(b => brandCounts[b.id] > 0 || selectedBrands.includes(b.slug)).map((brand) => (
                      <label key={brand.id} className="flex items-center justify-between cursor-pointer group">
                        <div className="flex items-center gap-3">
                          <input 
                            type="checkbox" 
                            checked={selectedBrands.includes(brand.slug)}
                            onChange={() => toggleBrand(brand.slug)}
                            className="w-4 h-4 rounded border-[#D1D5DB] text-[#C65A28] focus:ring-[#C65A28]/20" 
                          />
                          <span className="text-[14px] text-[#374151] group-hover:text-[#C65A28] transition-colors">{brand.name}</span>
                        </div>
                        <span className="text-[12px] text-[#9CA3AF] bg-[#F8FAFC] px-2 py-0.5 rounded-full">{brandCounts[brand.id] || 0}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Product Grid */}
          <div className="flex-1 w-full relative min-h-[400px]">
            {loading ? (
              <div className="absolute inset-0 flex items-center justify-center bg-[#F8FAFC]/50 backdrop-blur-sm z-10">
                <Loader2 className="w-8 h-8 animate-spin text-[#C65A28]" />
              </div>
            ) : null}
            
            {loadError && !loading ? (
              <div className="flex flex-col items-center justify-center py-20 bg-[#FFFDF8] rounded-[18px] border border-[#E5E7EB] shadow-sm text-center px-4">
                <h2 className="text-[22px] font-bold text-[#3A2418] mb-2">Unable to load products</h2>
                <p className="text-[#6B7280] max-w-md mx-auto mb-6">{loadError}</p>
                <button
                  onClick={fetchProducts}
                  className="h-[46px] px-6 bg-[#C65A28] hover:bg-[#A0451C] text-white font-bold rounded-xl transition-colors"
                >
                  Try Again
                </button>
              </div>
            ) : products.length === 0 && !loading ? (
              <div className="flex flex-col items-center justify-center py-20 bg-[#FFFDF8] rounded-[18px] border border-[#E5E7EB] shadow-sm text-center px-4">
                <div className="w-24 h-24 bg-[#F8FAFC] rounded-full flex items-center justify-center mb-6">
                  <Search className="h-10 w-10 text-[#9CA3AF]" />
                </div>
                <h2 className="text-[24px] font-bold text-[slate-900] mb-3">No products found</h2>
                <p className="text-[#6B7280] max-w-md mx-auto mb-8">We couldn't find anything matching your search criteria. Try adjusting your filters or search term.</p>
                <div className="flex gap-4">
                  <button onClick={clearFilters} className="h-[48px] px-6 bg-[#FFFDF8] border border-[#E5E7EB] hover:bg-[#F8FAFC] text-[slate-900] font-bold rounded-xl transition-colors">
                    Clear Filters
                  </button>
                  <Link to="/" className="h-[48px] px-6 bg-[slate-900] hover:bg-[slate-900]/90 text-white font-bold rounded-xl flex items-center justify-center transition-colors">
                    Continue Shopping
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <div className={cn(
                  "grid gap-4 sm:gap-6 w-full",
                  viewMode === "grid" 
                    ? "grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5" 
                    : "grid-cols-1"
                )}>
                  {products.map((p, i) => (
                    <ProductCard key={p.id} product={p} index={i} viewMode={viewMode} />
                  ))}
                </div>

                {/* Pagination */}
                {totalPages > 1 && (
                  <div className="mt-12 flex items-center justify-center gap-2">
                    <button 
                      onClick={() => updateParams({ page: (pageParam - 1).toString() })}
                      disabled={pageParam <= 1}
                      className="w-10 h-10 rounded-lg flex items-center justify-center border border-[#E5E7EB] bg-[#FFFDF8] text-[#6B7280] hover:bg-[#F8FAFC] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-5 h-5 rotate-180" />
                    </button>
                    
                    {Array.from({ length: totalPages }).map((_, idx) => {
                      const page = idx + 1;
                      // Show limited pages logic (simple version)
                      if (
                        page === 1 || 
                        page === totalPages || 
                        (page >= pageParam - 1 && page <= pageParam + 1)
                      ) {
                        return (
                          <button 
                            key={page}
                            onClick={() => updateParams({ page: page.toString() })}
                            className={cn(
                              "w-10 h-10 rounded-lg flex items-center justify-center font-bold transition-colors text-[14px]",
                              page === pageParam ? "bg-[slate-900] text-white" : "border border-[#E5E7EB] bg-[#FFFDF8] text-[#374151] hover:bg-[#F8FAFC]"
                            )}
                          >
                            {page}
                          </button>
                        );
                      } else if (
                        page === pageParam - 2 || 
                        page === pageParam + 2
                      ) {
                        return <span key={page} className="text-[#6B7280]">...</span>;
                      }
                      return null;
                    })}
                    
                    <button 
                      onClick={() => updateParams({ page: (pageParam + 1).toString() })}
                      disabled={pageParam >= totalPages}
                      className="w-10 h-10 rounded-lg flex items-center justify-center border border-[#E5E7EB] bg-[#FFFDF8] text-[#6B7280] hover:bg-[#F8FAFC] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
