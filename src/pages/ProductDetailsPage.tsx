import { useState, useEffect, useMemo } from "react";
import { useParams, Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useCartStore } from "../store/useCartStore";
import { useWishlistStore } from "../store/useWishlistStore";
import { useAuthStore } from "../store/useAuthStore";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/Button";
import { OptimizedImage } from "../components/ui/OptimizedImage";
import { ProductCard } from "../components/products/ProductCard";
import {
  Minus,
  Plus,
  ShoppingCart,
  Heart,
  Share2,
  Clock,
  ChevronLeft,
  ChevronRight,
  Check,
} from "lucide-react";
import { CUSTOMER_MESSAGES, logClientDeveloperError } from "../lib/errorHandling";
import { notify } from "../lib/notify";
import { adminApi } from "../lib/adminApi";
import { useFlashSales, useLiveCountdown } from "../hooks/useFlashSales";
import { useStoreSettings } from "../hooks/useStoreSettings";
import { useHorizontalScroll } from "../hooks/useHorizontalScroll";
import { useSeoMeta } from "../lib/seo";
import {
  DEFAULT_SOCIAL_IMAGE,
  SITE_NAME,
  SITE_URL,
  findConfirmedCategoryBySlug,
  resolveAbsoluteImageUrl,
  sanitizeMetaText,
} from "../lib/seoConfig";

interface CarouselSectionProps {
  title: string;
  seeAllTo: string;
  products: any[];
}

function HorizontalProductCarousel({ title, seeAllTo, products }: CarouselSectionProps) {
  const {
    scrollRef,
    canScrollLeft,
    canScrollRight,
    isDragging,
    scrollLeft,
    scrollRight,
    containerHandlers,
  } = useHorizontalScroll(products.length);

  if (!products || products.length === 0) return null;

  return (
    <section className="mt-8">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg md:text-xl font-bold text-[#3A2418]">{title}</h2>
        <Link
          to={seeAllTo}
          className="text-xs sm:text-sm font-semibold text-[#C65A28] hover:underline whitespace-nowrap shrink-0"
        >
          See All
        </Link>
      </div>

      <div className="relative group">
        {canScrollLeft && (
          <button
            type="button"
            onClick={scrollLeft}
            aria-label={`Scroll ${title} left`}
            className="hidden md:flex absolute -left-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-white border border-[#E8DCC9] shadow-md items-center justify-center text-[#3A2418] hover:text-[#C65A28] hover:border-[#C65A28] transition-all"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {canScrollRight && (
          <button
            type="button"
            onClick={scrollRight}
            aria-label={`Scroll ${title} right`}
            className="hidden md:flex absolute -right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-white border border-[#E8DCC9] shadow-md items-center justify-center text-[#3A2418] hover:text-[#C65A28] hover:border-[#C65A28] transition-all"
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
          style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
        >
          {products.map((item) => (
            <div
              key={item.id}
              className="snap-start shrink-0 w-[165px] sm:w-[185px] md:w-[195px] lg:w-[205px]"
            >
              <ProductCard product={item} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function ProductDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const [product, setProduct] = useState<any>(null);
  const [galleryImages, setGalleryImages] = useState<string[]>([]);
  const [selectedImage, setSelectedImage] = useState<string>("");
  const [catalogProducts, setCatalogProducts] = useState<any[]>([]);
  const [productInfo, setProductInfo] = useState<string>("");
  const [selectedBundleIds, setSelectedBundleIds] = useState<string[]>([]);
  const [openAccordion, setOpenAccordion] = useState<string | null>("description");
  const [loading, setLoading] = useState(true);
  const [queryErrorMessage, setQueryErrorMessage] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);

  const addItem = useCartStore((state) => state.addItem);
  const { user } = useAuthStore();
  const { toggleWishlist, isInWishlist } = useWishlistStore();
  const { itemsByProductId } = useFlashSales();
  const { config: storeConfig } = useStoreSettings();

  const flashDeal = product?.id ? itemsByProductId[product.id] : undefined;
  const hasFlashDeal = Boolean(flashDeal && flashDeal.remaining_promo_stock > 0);
  const countdown = useLiveCountdown(hasFlashDeal ? flashDeal?.ends_at : null);
  const isWished = product ? isInWishlist(product.id) : false;

  const fetchProductData = async () => {
    if (!id) return;
    try {
      setLoading(true);
      setQueryErrorMessage(null);
      setQuantity(1);

      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
      const prodRes = await supabase
        .from("products")
        .select("*, category:categories!left(id, name, slug), brands(id, name, slug)")
        .eq(isUuid ? "id" : "slug", id)
        .single();

      if (prodRes.error) {
        const normalized = logClientDeveloperError(prodRes.error, { operation: "product_load" });
        if (prodRes.error.code === "PGRST116") {
          setProduct(null);
        } else {
          setQueryErrorMessage(normalized.customerMessage || CUSTOMER_MESSAGES.productLoad);
        }
        return;
      }

      const loadedProduct = prodRes.data;
      const resolvedId = loadedProduct.id;
      setProduct(loadedProduct);

      const [imgRes, relatedRes, infoRes] = await Promise.all([
        supabase
          .from("product_images")
          .select("id, url, sort_order")
          .eq("product_id", resolvedId)
          .order("sort_order", { ascending: true }),
        supabase
          .from("products")
          .select("*, category:categories!left(id, name, slug), brands(id, name, slug)")
          .eq("is_active", true)
          .neq("id", resolvedId)
          .order("is_featured", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(24),
        adminApi.publicGet(`/public/products/${resolvedId}/information`).catch(() => ({ information: "" })),
      ]);

      const urls: string[] = [];
      if (loadedProduct?.image_url) urls.push(loadedProduct.image_url);
      if (Array.isArray(imgRes.data)) {
        for (const row of imgRes.data) {
          if (row?.url && !urls.includes(row.url)) {
            urls.push(row.url);
          }
        }
      }
      setGalleryImages(urls);
      setSelectedImage(urls[0] || "");

      const liveCatalog = Array.isArray(relatedRes.data) ? relatedRes.data : [];
      setCatalogProducts(liveCatalog);
      setProductInfo(typeof infoRes?.information === "string" ? infoRes.information.trim() : "");
    } catch (err: any) {
      const normalized = logClientDeveloperError(err, { operation: "product_load" });
      setQueryErrorMessage(normalized.customerMessage || CUSTOMER_MESSAGES.productLoad);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    void fetchProductData();
  }, [id]);

  // Derive real "Frequently bought together", "Top Sellers", and "Also Viewed" lists from current DB products
  const { frequentlyBoughtItems, topSellers, alsoViewedItems } = useMemo(() => {
    if (!product || catalogProducts.length === 0) {
      return { frequentlyBoughtItems: [], topSellers: [], alsoViewedItems: [] };
    }

    const inStockCatalog = catalogProducts.filter(
      (p) => typeof p.stock !== "number" || p.stock > 0
    );

    const sameCategory = catalogProducts.filter(
      (p) => product.category_id && p.category_id === product.category_id
    );
    const otherCategories = catalogProducts.filter(
      (p) => !product.category_id || p.category_id !== product.category_id
    );

    // Frequently bought together: prioritize complementary items from catalog (different or same category, in stock)
    const bundleCandidates = [...inStockCatalog.filter((p) => p.id !== product.id)];
    const bundleList = bundleCandidates.slice(0, 4);

    // Top Sellers: prioritize best deals, featured, or flash sale products from real catalog
    const topRanked = [...catalogProducts].sort((a, b) => {
      const score = (x: any) =>
        (x.is_best_deal ? 4 : 0) +
        (x.is_featured ? 2 : 0) +
        (x.is_flash_sale ? 2 : 0) +
        (itemsByProductId[x.id] ? 3 : 0);
      return score(b) - score(a);
    });
    const topList = topRanked.slice(0, 12);

    // People Who Viewed This Item Also Viewed: prioritize same category first, then remaining catalog
    const alsoViewedList = [...sameCategory, ...otherCategories].slice(0, 12);

    return {
      frequentlyBoughtItems: bundleList,
      topSellers: topList,
      alsoViewedItems: alsoViewedList,
    };
  }, [product, catalogProducts, itemsByProductId]);

  useEffect(() => {
    setSelectedBundleIds(frequentlyBoughtItems.map((item) => item.id));
  }, [frequentlyBoughtItems]);

  const effectiveUnitPrice = hasFlashDeal
    ? Number(flashDeal!.flash_price)
    : Number(product?.sale_price || product?.price || product?.regular_price || 0);

  const originalDisplayPrice = hasFlashDeal
    ? Number(flashDeal!.original_price || product?.price || product?.regular_price || 0)
    : Number(product?.price || product?.regular_price || 0);

  const isOutOfStock = typeof product?.stock === "number" && product.stock <= 0;

  const productSeoMeta = useMemo(() => {
    if (loading) return null;
    if (!product || product.is_active === false || product.is_public === false) {
      return {
        title: `Product Not Found | ${SITE_NAME}`,
        description: "Browse groceries, fresh produce, dairy, bakery, pantry goods, beverages, beauty & electronics at ODA Market Kenya.",
        canonical: `${SITE_URL}/products/${id || ""}`,
        robots: "noindex, nofollow",
        ogImage: DEFAULT_SOCIAL_IMAGE,
        schemas: [],
      };
    }

    const canonicalUrl = `${SITE_URL}/products/${product.id}`;
    const catSlugRaw = product.category?.slug;
    const confirmedCat = findConfirmedCategoryBySlug(catSlugRaw);
    const catName = confirmedCat?.name || product.category?.name || "Products";
    const catUrl = confirmedCat
      ? `${SITE_URL}/category/${confirmedCat.slug}`
      : catSlugRaw
        ? `${SITE_URL}/category/${catSlugRaw}`
        : `${SITE_URL}/products`;

    const primaryImage = resolveAbsoluteImageUrl(galleryImages[0] || product.image_url);
    const imageList = galleryImages.length > 0
      ? galleryImages.map((img) => resolveAbsoluteImageUrl(img))
      : [primaryImage];

    const fallbackDescription = `Order ${product.name}${catName !== "Products" ? ` in ${catName}` : ""} online at ${SITE_NAME} Kenya for KSh ${effectiveUnitPrice.toLocaleString("en-US")}. Fast doorstep delivery & M-Pesa checkout.`;
    const description = sanitizeMetaText(product.seo_description || product.description || fallbackDescription, 160);
    const title = sanitizeMetaText(product.seo_title || `Buy ${product.name} Online | ${SITE_NAME} Kenya`, 65);

    const productSchema: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.name,
      image: imageList,
      description,
      sku: product.sku || product.id,
      category: catName,
      offers: {
        "@type": "Offer",
        url: canonicalUrl,
        priceCurrency: "KES",
        price: effectiveUnitPrice.toFixed(2),
        availability: isOutOfStock
          ? "https://schema.org/OutOfStock"
          : "https://schema.org/InStock",
        itemCondition: "https://schema.org/NewCondition",
        seller: {
          "@type": "Organization",
          name: SITE_NAME,
        },
      },
    };

    if (product.brands?.name) {
      productSchema.brand = {
        "@type": "Brand",
        name: product.brands.name,
      };
    }

    if (Number(product.reviews_count) > 0 && Number(product.rating) > 0) {
      productSchema.aggregateRating = {
        "@type": "AggregateRating",
        ratingValue: Number(product.rating).toFixed(1),
        reviewCount: Number(product.reviews_count),
      };
    }

    const breadcrumbSchema: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: catName, item: catUrl },
        { "@type": "ListItem", position: 3, name: product.name, item: canonicalUrl },
      ],
    };

    return {
      title,
      description,
      canonical: canonicalUrl,
      robots: "index, follow",
      ogType: "product",
      ogImage: primaryImage,
      schemas: [productSchema, breadcrumbSchema],
    };
  }, [loading, product, id, galleryImages, effectiveUnitPrice, isOutOfStock]);

  useSeoMeta(productSeoMeta);

  const discountPercent = useMemo(() => {
    if (hasFlashDeal && flashDeal!.discount_percent && Number(flashDeal!.discount_percent) > 0) {
      return Math.round(Number(flashDeal!.discount_percent));
    }
    if (originalDisplayPrice > effectiveUnitPrice && originalDisplayPrice > 0) {
      return Math.max(1, Math.round(((originalDisplayPrice - effectiveUnitPrice) / originalDisplayPrice) * 100));
    }
    return 0;
  }, [hasFlashDeal, flashDeal, originalDisplayPrice, effectiveUnitPrice]);

  const maxAllowedQty = hasFlashDeal
    ? Math.max(1, Math.min(Number(product?.stock ?? 999), flashDeal!.max_qty_per_order, flashDeal!.remaining_promo_stock))
    : typeof product?.stock === "number" && product.stock > 0
      ? product.stock
      : 999;

  useEffect(() => {
    setQuantity((q) => Math.max(1, Math.min(q, maxAllowedQty)));
  }, [maxAllowedQty]);

  const getItemUnitPrice = (item: any) => {
    const deal = itemsByProductId[item.id];
    if (deal && deal.remaining_promo_stock > 0) return Number(deal.flash_price);
    return Number(item.sale_price || item.price || item.regular_price || 0);
  };

  const getItemOriginalPrice = (item: any) => {
    const deal = itemsByProductId[item.id];
    if (deal && deal.remaining_promo_stock > 0) return Number(deal.original_price || item.price || 0);
    return Number(item.price || item.regular_price || 0);
  };

  const bundleTotal = useMemo(() => {
    return frequentlyBoughtItems
      .filter((item) => selectedBundleIds.includes(item.id))
      .reduce((sum, item) => sum + getItemUnitPrice(item), 0);
  }, [frequentlyBoughtItems, selectedBundleIds, itemsByProductId]);

  const handleToggleBundleItem = (itemId: string) => {
    setSelectedBundleIds((prev) =>
      prev.includes(itemId) ? prev.filter((x) => x !== itemId) : [...prev, itemId]
    );
  };

  const handleAddBundleToCart = () => {
    const chosen = frequentlyBoughtItems.filter((item) => selectedBundleIds.includes(item.id));
    if (chosen.length === 0) {
      notify.info("Select at least one product to add to cart.");
      return;
    }
    for (const item of chosen) {
      addItem(
        {
          id: item.id,
          name: item.name,
          price: String(getItemUnitPrice(item)),
          image_url: item.image_url || "",
          seller_id: item.seller_id,
        },
        1
      );
    }
    notify.success(`Added ${chosen.length} item${chosen.length > 1 ? "s" : ""} to cart.`);
  };

  const handleAddToCart = () => {
    if (!product || isOutOfStock) return;
    addItem(
      {
        id: product.id,
        name: product.name,
        price: String(effectiveUnitPrice),
        image_url: product.image_url || "",
        seller_id: product.seller_id,
      },
      quantity
    );
    notify.success(`Added ${quantity} ${quantity > 1 ? "items" : "item"} to cart.`);
  };

  const handleWishlist = (e: any) => {
    e.preventDefault();
    if (!user) {
      notify.info("Please sign in to save items to your wishlist.");
      return;
    }
    if (product) {
      toggleWishlist(user.id, product.id);
    }
  };

  const handleShare = async () => {
    const shareUrl = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: product?.name || "ODA Market", url: shareUrl });
        return;
      }
    } catch {
      // Fallback to clipboard copy
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      notify.success("Product link copied to clipboard.");
    } catch {
      notify.info(shareUrl);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF5EC] pt-32 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-[#C65A28] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (queryErrorMessage) {
    return (
      <div className="min-h-screen bg-[#FAF5EC] pt-32 pb-20 flex flex-col items-center justify-center gap-4 px-4 text-center">
        <div className="max-w-md w-full bg-[#FFFDF8] border border-[#E8DCC9] rounded-[20px] p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-[#3A2418] mb-2">Unable to Load Product</h1>
          <p className="text-sm text-[#5F5A54] mb-6">{queryErrorMessage}</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              onClick={() => void fetchProductData()}
              className="px-6 py-2.5 bg-[#C65A28] text-white rounded-full font-medium hover:bg-[#b04f22] transition-colors"
            >
              Try Again
            </button>
            <Link
              to="/products"
              className="px-6 py-2.5 bg-[#FAF5EC] border border-[#E8DCC9] text-[#3A2418] rounded-full font-medium hover:bg-[#E8DCC9] transition-colors"
            >
              Browse Products
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="min-h-screen bg-[#FAF5EC] pt-32 flex flex-col items-center justify-center gap-4 px-4 text-center">
        <h1 className="text-2xl font-bold text-[#3A2418]">Product not found</h1>
        <p className="text-[#5F5A54] max-w-md">
          The product you are looking for does not exist or has been removed.
        </p>
        <div className="flex gap-4">
          <button
            onClick={() => void fetchProductData()}
            className="px-5 py-2.5 bg-[#E8DCC9] text-[#3A2418] rounded-full font-medium hover:bg-[#dfd1bd] transition-colors"
          >
            Try Again
          </button>
          <Link
            to="/products"
            className="px-5 py-2.5 bg-[#C65A28] text-white rounded-full font-medium hover:bg-[#b04f22] transition-colors"
          >
            Browse Products
          </Link>
        </div>
      </div>
    );
  }

  const [wholePrice, fracPrice] = effectiveUnitPrice.toFixed(2).split(".");
  const sizeMatch = product.name?.match(/(\d+(?:\.\d+)?\s*(?:g|kg|ml|l|oz|lb|pcs|pack))/i);
  const packSize = sizeMatch ? sizeMatch[1].toLowerCase() : product.wholesale_unit || "Standard";
  const marketplaceName = storeConfig.general.marketplace_name || "ODA Market";
  const categoryName = product.category?.name || null;
  const brandName = product.brands?.name || null;

  const adminDescription = typeof product.description === "string" ? product.description.trim() : "";

  const accordionItems = [
    {
      key: "description",
      title: "Description",
      content: adminDescription ? (
        <div className="whitespace-pre-line">{adminDescription}</div>
      ) : (
        <p className="italic text-[#8B857D]">No description added yet.</p>
      ),
    },
    {
      key: "information",
      title: "Information",
      content: productInfo ? (
        <div className="whitespace-pre-line">{productInfo}</div>
      ) : (
        <p className="italic text-[#8B857D]">No information added yet.</p>
      ),
    },
  ];

  const confirmedCategory = findConfirmedCategoryBySlug(product.category?.slug);
  const resolvedCategoryPath = confirmedCategory
    ? `/category/${confirmedCategory.slug}`
    : product.category?.slug
      ? `/category/${product.category.slug}`
      : "/products";

  return (
    <div className="w-full bg-[#FAF5EC] text-[#3A2418] pt-20 md:pt-24 pb-16">
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
        {/* Top Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-2 text-xs font-medium text-[#5F5A54] mb-5 overflow-x-auto whitespace-nowrap pb-1"
        >
          <Link to="/" className="text-[#C65A28] hover:underline shrink-0">
            Home
          </Link>
          <span aria-hidden="true">&gt;</span>
          <Link to="/products" className="text-[#C65A28] hover:underline shrink-0">
            Products
          </Link>
          {categoryName && (
            <>
              <span aria-hidden="true">&gt;</span>
              <Link
                to={resolvedCategoryPath}
                className="text-[#C65A28] hover:underline shrink-0"
              >
                {categoryName}
              </Link>
            </>
          )}
          <span aria-hidden="true">&gt;</span>
          <span className="text-[#3A2418] truncate max-w-[240px] sm:max-w-md">{product.name}</span>
        </nav>

        {/* Main 3-Column Product Hero */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Column 1: Image Gallery + Thumbnails */}
          <div className="lg:col-span-4">
            <div className="relative bg-white border border-[#E8DCC9] rounded-2xl p-5 sm:p-6 aspect-square flex items-center justify-center shadow-[0_1px_6px_rgba(58,36,24,0.04)] overflow-hidden">
              {isOutOfStock && (
                <div className="absolute top-0 left-0 bg-[#B94A48] text-white text-xs font-bold px-3 py-1 rounded-br-xl uppercase tracking-wide z-10">
                  Out of Stock
                </div>
              )}

              <div className="absolute top-3 right-3 flex flex-col gap-2 z-10">
                <button
                  type="button"
                  onClick={handleShare}
                  aria-label="Share product"
                  className="w-9 h-9 rounded-full bg-[#FAF5EC] hover:bg-[#E8DCC9] text-[#3A2418] flex items-center justify-center border border-[#E8DCC9] transition-colors"
                >
                  <Share2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleWishlist}
                  aria-label="Toggle wishlist"
                  className="w-9 h-9 rounded-full bg-[#FAF5EC] hover:bg-[#E8DCC9] text-[#C65A28] flex items-center justify-center border border-[#E8DCC9] transition-colors"
                >
                  <Heart className={cn("w-4 h-4", isWished ? "fill-[#C65A28]" : "")} />
                </button>
              </div>

              <OptimizedImage
                src={selectedImage || product.image_url || ""}
                alt={product.name}
                imgClassName="w-full h-full object-contain"
                className="w-full h-full bg-white"
                priority={true}
                imageType="product"
              />
            </div>

            {galleryImages.length > 0 && (
              <div className="flex items-center gap-2.5 mt-3 overflow-x-auto pb-1">
                {galleryImages.map((imgUrl, idx) => {
                  const isActive = (selectedImage || galleryImages[0]) === imgUrl;
                  return (
                    <button
                      key={`${imgUrl}-${idx}`}
                      type="button"
                      onClick={() => setSelectedImage(imgUrl)}
                      className={cn(
                        "w-14 h-14 rounded-lg bg-white p-1 shrink-0 overflow-hidden transition-all",
                        isActive
                          ? "border-2 border-[#C65A28] shadow-xs"
                          : "border border-[#E8DCC9] opacity-80 hover:opacity-100"
                      )}
                      aria-label={`View image ${idx + 1}`}
                    >
                      <OptimizedImage
                        src={imgUrl}
                        alt={`${product.name} view ${idx + 1}`}
                        imgClassName="w-full h-full object-contain"
                        className="w-full h-full bg-white"
                        imageType="product"
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Column 2: Product Core Info + Pack/Seller Boxes + Frequently Bought Together */}
          <div className="lg:col-span-5 flex flex-col">
            <div className="bg-white border border-[#E8DCC9] rounded-2xl p-5 sm:p-6 shadow-[0_1px_6px_rgba(58,36,24,0.04)]">
              {/* Brand / Category Subline */}
              {(brandName || categoryName) && (
                <div className="text-xs text-[#5F5A54] mb-1">
                  {brandName ? (
                    <>
                      More From{" "}
                      <Link
                        to={`/products?brand=${product.brands.slug || product.brands.id}`}
                        className="font-bold text-[#C65A28] hover:underline uppercase"
                      >
                        {brandName}
                      </Link>
                    </>
                  ) : (
                    <Link
                      to={resolvedCategoryPath}
                      className="font-bold text-[#C65A28] hover:underline uppercase"
                    >
                      {categoryName}
                    </Link>
                  )}
                </div>
              )}

              {/* Product Title */}
              <h1 className="text-xl sm:text-2xl font-bold text-[#3A2418] leading-snug mb-2">
                {product.name}
              </h1>

              {/* Flash / Discount Badge & Live Countdown */}
              {(hasFlashDeal || discountPercent > 0) && (
                <div className="mb-3 space-y-1.5">
                  {discountPercent > 0 && (
                    <span className="inline-block bg-[#B94A48] text-white text-[11px] font-bold px-2 py-0.5 rounded uppercase tracking-wide tabular-nums">
                      {discountPercent}% OFF
                    </span>
                  )}
                  {hasFlashDeal && countdown && countdown !== "Ended" && (
                    <p className="text-xs font-bold text-[#B94A48] flex items-center gap-1.5 tabular-nums">
                      <Clock className="w-3.5 h-3.5" />
                      Ends in {countdown}
                    </p>
                  )}
                </div>
              )}

              <div className="border-t border-[#E8DCC9] my-3" />

              {/* Price Row */}
              <div className="flex items-baseline flex-wrap gap-2 tabular-nums">
                <div className="flex items-baseline">
                  <span className="text-xs font-bold text-[#3A2418] mr-1">KES</span>
                  <span className="text-2xl sm:text-[26px] font-extrabold text-[#3A2418] tracking-tight leading-none">
                    {Number(wholePrice).toLocaleString("en-US")}
                  </span>
                  <span className="text-xs font-bold text-[#3A2418] ml-0.5">.{fracPrice}</span>
                </div>

                {originalDisplayPrice > effectiveUnitPrice && (
                  <>
                    <span className="text-xs sm:text-sm text-[#8B857D] line-through">
                      KES {originalDisplayPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    {discountPercent > 0 && (
                      <span className="text-xs font-bold text-[#B94A48]">{discountPercent}% off</span>
                    )}
                  </>
                )}
              </div>
              <p className="text-[11px] text-[#8B857D] mt-0.5">Including VAT</p>

              {/* Spec Boxes (Pack Size + Sold & Shipped) */}
              <div className="grid grid-cols-2 gap-2.5 mt-4 max-w-xs">
                <div className="bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg px-3 py-2">
                  <span className="block text-[10px] text-[#8B857D] uppercase tracking-wide">Pack Size</span>
                  <span className="block text-xs font-bold text-[#3A2418] mt-0.5 truncate">{packSize}</span>
                </div>
                <div className="bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg px-3 py-2">
                  <span className="block text-[10px] text-[#8B857D] uppercase tracking-wide">Sold &amp; Shipped</span>
                  <span className="block text-xs font-bold text-[#3A2418] mt-0.5 truncate">{marketplaceName}</span>
                </div>
              </div>

              {/* Wholesale Option (preserved for wholesale products) */}
              {product.wholesale_price != null && (
                <div className="mt-4 p-3.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-xl">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="inline-block bg-[#B94A48] text-white text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
                      Wholesale
                    </span>
                    <span className="text-xs font-semibold text-[#5F5A54]">
                      Min {product.wholesale_min_qty || 1} {product.wholesale_unit || "items"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <strong className="text-[#C65A28] text-sm tabular-nums">
                      KES {Number(product.wholesale_price).toLocaleString()} / unit
                    </strong>
                    <Button
                      size="sm"
                      onClick={() => {
                        const minQty = product.wholesale_min_qty || 1;
                        addItem(
                          {
                            id: product.id + "_wholesale",
                            name: product.name + " (Wholesale)",
                            price: String(product.wholesale_price),
                            image_url: product.image_url || "",
                            seller_id: product.seller_id,
                          },
                          minQty
                        );
                        notify.success(`Added ${minQty} wholesale items to cart.`);
                      }}
                      disabled={isOutOfStock}
                      className="bg-[#3A2418] hover:bg-[#3A2418]/90 text-white text-xs h-8 px-3 rounded-lg"
                    >
                      Buy Wholesale
                    </Button>
                  </div>
                </div>
              )}

              {/* Frequently Bought Together Card (live fetched products) */}
              {frequentlyBoughtItems.length > 0 && (
                <div className="mt-5 border border-[#E8DCC9] rounded-xl p-4 bg-[#FFFDF8]">
                  <h2 className="text-sm font-bold text-[#3A2418] mb-3">Frequently bought together</h2>

                  <div className="space-y-3">
                    {frequentlyBoughtItems.map((item) => {
                      const checked = selectedBundleIds.includes(item.id);
                      const unitPrice = getItemUnitPrice(item);
                      const origPrice = getItemOriginalPrice(item);
                      const pctOff =
                        origPrice > unitPrice && origPrice > 0
                          ? Math.round(((origPrice - unitPrice) / origPrice) * 100)
                          : 0;

                      return (
                        <div key={item.id} className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleToggleBundleItem(item.id)}
                            aria-label={`Select ${item.name}`}
                            className={cn(
                              "w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors",
                              checked
                                ? "bg-[#C65A28] border-[#C65A28] text-white"
                                : "bg-white border-[#D6C7B2]"
                            )}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3px]" />}
                          </button>

                          <Link
                            to={`/products/${item.id}`}
                            className="w-11 h-11 rounded-lg bg-white border border-[#E8DCC9] p-1 shrink-0 flex items-center justify-center overflow-hidden"
                          >
                            <OptimizedImage
                              src={item.image_url || ""}
                              alt={item.name}
                              imgClassName="w-full h-full object-contain"
                              className="w-full h-full bg-white"
                              imageType="product"
                            />
                          </Link>

                          <div className="min-w-0 flex-1">
                            <Link
                              to={`/products/${item.id}`}
                              className="text-xs text-[#3A2418] hover:text-[#C65A28] font-medium line-clamp-1 block"
                            >
                              {item.name}
                            </Link>
                            <div className="flex items-baseline gap-1.5 mt-0.5 tabular-nums">
                              <span className="text-xs font-bold text-[#3A2418]">
                                KES {unitPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                              {origPrice > unitPrice && (
                                <>
                                  <span className="text-[10px] text-[#8B857D] line-through">
                                    KES {origPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                  </span>
                                  {pctOff > 0 && (
                                    <span className="text-[10px] font-bold text-[#B94A48]">
                                      {pctOff}% off
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={handleAddBundleToCart}
                    disabled={selectedBundleIds.length === 0}
                    className="mt-4 w-full py-2.5 px-3 rounded-lg bg-[#FAF5EC] hover:bg-[#C65A28] text-[#C65A28] hover:text-white border border-[#E8DCC9] hover:border-[#C65A28] text-xs font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed tabular-nums"
                  >
                    Add All To Cart (KES {bundleTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Column 3: Sticky Delivery & Add to Cart Box */}
          <div className="lg:col-span-3 lg:sticky lg:top-24">
            <div className="bg-white border border-[#E8DCC9] rounded-2xl p-4 sm:p-5 shadow-[0_1px_6px_rgba(58,36,24,0.04)] space-y-4">
              <div>
                <h2 className="text-xs font-bold text-[#3A2418] mb-2">Get It Delivered</h2>
                <div className="border border-[#E8DCC9] bg-[#FFFDF8] rounded-xl p-3">
                  <span className="block text-[11px] text-[#8B857D]">
                    {storeConfig.delivery.enable_express ? "Express Window" : "Standard Delivery"}
                  </span>
                  <span className="block text-xs font-bold text-[#3A2418] mt-0.5">
                    {storeConfig.delivery.enable_express
                      ? `Today · ${storeConfig.delivery.estimated_express_hours}`
                      : storeConfig.delivery.estimated_standard_hours}
                  </span>
                </div>
              </div>

              {/* Quantity Stepper */}
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-[#5F5A54]">Quantity</span>
                <div className="flex items-center border border-[#E8DCC9] rounded-lg bg-[#FAF5EC]">
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    aria-label="Decrease quantity"
                    className="w-8 h-8 flex items-center justify-center text-[#3A2418] hover:text-[#C65A28]"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-8 text-center text-xs font-bold text-[#3A2418] tabular-nums">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.min(maxAllowedQty, q + 1))}
                    aria-label="Increase quantity"
                    className="w-8 h-8 flex items-center justify-center text-[#3A2418] hover:text-[#C65A28]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {hasFlashDeal && flashDeal && (
                <p className="text-[11px] text-[#5F5A54] tabular-nums">
                  {flashDeal.remaining_promo_stock} left at flash price · Max {flashDeal.max_qty_per_order} per order
                </p>
              )}

              {/* Primary Terracotta CTA */}
              <button
                type="button"
                onClick={handleAddToCart}
                disabled={isOutOfStock}
                className={cn(
                  "w-full h-11 rounded-lg font-bold text-sm flex items-center justify-center gap-2 transition-colors shadow-sm",
                  isOutOfStock
                    ? "bg-gray-200 text-gray-500 cursor-not-allowed"
                    : "bg-[#C65A28] hover:bg-[#b04f22] text-white"
                )}
              >
                <ShoppingCart className="w-4 h-4" />
                {isOutOfStock ? "Out of Stock" : "Add to cart"}
              </button>

              <button
                type="button"
                onClick={handleWishlist}
                className="w-full py-2 rounded-lg border border-[#E8DCC9] text-xs font-semibold text-[#5F5A54] hover:text-[#C65A28] hover:border-[#C65A28] flex items-center justify-center gap-1.5 transition-colors"
              >
                <Heart className={cn("w-3.5 h-3.5", isWished ? "fill-[#C65A28] text-[#C65A28]" : "")} />
                {isWished ? "Saved in Wishlist" : "Save to Wishlist"}
              </button>
            </div>
          </div>
        </div>

        {/* Full-Width Accordion Info Sections */}
        <div className="mt-8 space-y-2.5">
          {accordionItems.map((section) => {
            const isOpen = openAccordion === section.key;
            return (
              <div
                key={section.key}
                className="bg-white border border-[#E8DCC9] rounded-xl overflow-hidden shadow-[0_1px_4px_rgba(58,36,24,0.03)]"
              >
                <button
                  type="button"
                  onClick={() => setOpenAccordion(isOpen ? null : section.key)}
                  aria-expanded={isOpen}
                  className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-[#FFFDF8] transition-colors"
                >
                  <span className="text-sm font-bold text-[#3A2418]">{section.title}</span>
                  {isOpen ? (
                    <Minus className="w-4 h-4 text-[#5F5A54] shrink-0" />
                  ) : (
                    <Plus className="w-4 h-4 text-[#5F5A54] shrink-0" />
                  )}
                </button>
                {isOpen && (
                  <div className="px-5 pb-4 pt-1 border-t border-[#E8DCC9]/60 text-sm text-[#5F5A54] leading-relaxed">
                    {section.content}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Two Live Product Recommendation Carousels */}
        <HorizontalProductCarousel
          title="Top Sellers"
          seeAllTo="/products"
          products={topSellers}
        />

        <HorizontalProductCarousel
          title="People Who Viewed This Item Also Viewed"
          seeAllTo={categoryName ? resolvedCategoryPath : "/products"}
          products={alsoViewedItems}
        />
      </div>
    </div>
  );
}
