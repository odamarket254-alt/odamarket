import { Link } from "react-router-dom";
import { Plus, Heart, Clock } from "lucide-react";
import { useCartStore } from "../../store/useCartStore";
import { useWishlistStore } from "../../store/useWishlistStore";
import { useAuthStore } from "../../store/useAuthStore";
import {
  useFlashSaleStore,
  useLiveFlashEndsIn,
  formatFlashEndStamp,
} from "../../hooks/useFlashSales";
import { notify } from "../../lib/notify";
import { cn } from "../../lib/utils";
import { OptimizedImage } from "../ui/OptimizedImage";
import { useTranslation } from "../../context/LanguageContext";

export const ProductCard = ({ product, index, viewMode = "grid" }: { product: any; index?: number; viewMode?: "grid" | "list" }) => {
  const addItem = useCartStore((state) => state.addItem);
  const { user } = useAuthStore();
  const { toggleWishlist, isInWishlist } = useWishlistStore();
  const { t } = useTranslation();
  const isWished = isInWishlist(product.id);
  const flashDeal = useFlashSaleStore((state) => state.itemsByProductId[product.id]);

  const hasFlashDeal = Boolean(flashDeal && flashDeal.remaining_promo_stock > 0);
  const isProductFlagFlash = Boolean(product.is_flash_sale);
  const showFlashCard = hasFlashDeal || isProductFlagFlash;
  const baseOriginalPrice = Number(product.regular_price || product.price || 0);
  const regularPrice = hasFlashDeal
    ? Number(flashDeal!.flash_price)
    : Number(product.sale_price || product.regular_price || product.price || 0);
  const strikePrice = hasFlashDeal
    ? Number(flashDeal!.original_price || baseOriginalPrice)
    : product.sale_price && Number(product.sale_price) < baseOriginalPrice
      ? baseOriginalPrice
      : 0;

  const flashEndsInLabel = useLiveFlashEndsIn(hasFlashDeal ? flashDeal?.ends_at : null);
  const flashEndStamp = hasFlashDeal ? formatFlashEndStamp(flashDeal?.ends_at) : "";
  const discountPercent =
    hasFlashDeal && flashDeal!.discount_percent && Number(flashDeal!.discount_percent) > 0
      ? Math.round(Number(flashDeal!.discount_percent))
      : strikePrice > regularPrice
        ? Math.max(1, Math.round(((strikePrice - regularPrice) / strikePrice) * 100))
        : 0;

  const handleAdd = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    addItem({
      id: product.id,
      name: product.name,
      price: String(regularPrice),
      image_url: product.image_url || "",
      seller_id: product.seller_id,
    }, product.wholesale_min_qty || 1);
    notify.success(t('product.added', "Added to cart"));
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

  // Attempt to extract a weight/size from the product name (e.g. 500g, 1kg) or default to product unit
  const sizeMatch = product.name?.match(/(\d+(?:\.\d+)?\s*(?:g|kg|ml|l|oz|lb|pcs|pack))/i);
  const variantText = sizeMatch ? sizeMatch[1].toLowerCase() : (product.unit || product.wholesale_unit || "1 pc");

  const isList = viewMode === "list";
  const isOutOfStock = typeof product.stock === 'number' && product.stock <= 0;

  return (
    <div
      className={cn(
        "group relative bg-white border border-[#E5E7EB] rounded-xl overflow-hidden shadow-[0_1px_4px_rgba(0,0,0,0.03)] hover:shadow-md hover:border-[#D1D5DB] transition-all flex w-full h-full",
        isList ? "flex-row h-[168px]" : "flex-col"
      )}
    >
      {/* Top-left badge flush against corner */}
      {isOutOfStock ? (
        <div className="absolute top-0 left-0 bg-[#B94A48] text-white text-[10px] md:text-[11px] font-bold px-2.5 py-1 rounded-br-xl tracking-wide z-10 pointer-events-none uppercase whitespace-nowrap">
          {t('product.out_of_stock', 'Out of Stock')}
        </div>
      ) : discountPercent > 0 ? (
        <div className="absolute top-0 left-0 bg-[#B94A48] text-white text-[10px] md:text-[11px] font-bold px-2.5 py-1 rounded-br-xl tracking-wide z-10 pointer-events-none uppercase whitespace-nowrap tabular-nums">
          {discountPercent}% OFF
        </div>
      ) : showFlashCard ? (
        <div className="absolute top-0 left-0 bg-[#B94A48] text-white text-[10px] md:text-[11px] font-bold px-2.5 py-1 rounded-br-xl tracking-wide z-10 pointer-events-none uppercase whitespace-nowrap">
          FLASH DEAL
        </div>
      ) : null}

      {/* Subtle wishlist toggle on hover or when wished */}
      <button
        onClick={handleWishlist}
        className={cn(
          "absolute top-2 right-2 w-7 h-7 rounded-full bg-white/95 text-[#C65A28] flex items-center justify-center shadow-sm border border-[#E5E7EB] hover:scale-105 active:scale-95 transition-all z-10",
          isWished ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        )}
        aria-label="Toggle wishlist"
      >
        <Heart className={cn("w-3.5 h-3.5", isWished ? "fill-[#C65A28]" : "stroke-[2px]")} />
      </button>

      {/* Image Stage */}
      <div
        className={cn(
          "relative bg-white flex items-center justify-center shrink-0",
          isList ? "w-[140px] h-full p-2.5" : "w-full h-[150px] sm:h-[165px] p-2.5"
        )}
      >
        <Link to={`/products/${product.id}`} className="block w-full h-full relative z-0">
          <OptimizedImage
            src={product.image_url || ""}
            alt={product.name}
            imgClassName="w-full h-full object-contain"
            className="w-full h-full bg-white"
            imageType="product"
          />
        </Link>

        {/* ODA Market Theme Circular Add Button */}
        {!isList && (
          <button
            onClick={handleAdd}
            disabled={isOutOfStock}
            className={cn(
              "absolute bottom-2 right-2.5 w-[32px] h-[32px] rounded-full flex items-center justify-center border-[1.5px] border-white transition-all z-10",
              isOutOfStock
                ? "bg-gray-200 text-gray-400 cursor-not-allowed"
                : "bg-[#C65A28] hover:bg-[#b04f22] text-white shadow-[0_2px_8px_rgba(198,90,40,0.28)] hover:scale-105 active:scale-95"
            )}
            aria-label="Add to cart"
          >
            <Plus className="w-[18px] h-[18px] stroke-[2.5px]" />
          </button>
        )}
      </div>

      {/* Info Area */}
      <div className={cn("flex flex-col text-left flex-1 min-w-0", isList ? "p-3 justify-between" : "px-3 pb-3 pt-1")}>
        <div>
          {showFlashCard && (
            (flashEndsInLabel && flashEndsInLabel !== 'Ended') ? (
              <p className="text-[11px] md:text-[12px] font-bold text-[#B94A48] leading-tight mb-1 tabular-nums">
                {flashEndsInLabel}
              </p>
            ) : (
              <p className="text-[11px] md:text-[12px] font-bold text-[#B94A48] leading-tight mb-1">
                Flash Deal
              </p>
            )
          )}

          <Link to={`/products/${product.id}`} className="block">
            <h3 className="text-[#111827] text-[13px] md:text-[14px] font-normal leading-snug line-clamp-2 hover:text-[#C65A28] transition-colors">
              {product.name}
            </h3>
          </Link>
        </div>

        <div className="mt-2">
          <div className="flex items-baseline flex-wrap gap-1.5 tabular-nums">
            <span className="text-[15px] md:text-[16px] font-extrabold text-black tracking-tight">
              KES {regularPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            {strikePrice > regularPrice && (
              <span className="text-[11px] md:text-[12px] text-[#6B7280] line-through">
                {strikePrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 mt-1">
            <div className="min-w-0">
              <p className="text-[11px] md:text-[12px] text-[#6B7280] leading-tight truncate">
                {variantText}
              </p>
              {hasFlashDeal && flashEndStamp && (
                <p className="mt-1 flex items-center gap-1 text-[11px] text-[#6B7280] leading-tight tabular-nums">
                  <Clock className="w-3.5 h-3.5 shrink-0 stroke-[1.75]" />
                  <span className="truncate">{flashEndStamp}</span>
                </p>
              )}
            </div>

            {isList && (
              <button
                onClick={handleAdd}
                disabled={isOutOfStock}
                className={cn(
                  "shrink-0 w-[32px] h-[32px] rounded-full flex items-center justify-center border-[1.5px] border-white transition-all",
                  isOutOfStock
                    ? "bg-gray-200 text-gray-400 cursor-not-allowed"
                    : "bg-[#C65A28] hover:bg-[#b04f22] text-white shadow-[0_2px_8px_rgba(198,90,40,0.28)] hover:scale-105 active:scale-95"
                )}
                aria-label="Add to cart"
              >
                <Plus className="w-[18px] h-[18px] stroke-[2.5px]" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

