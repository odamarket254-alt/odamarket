export const SITE_URL = "https://odamarket.co.ke";
export const SITE_NAME = "ODA Market";
export const DEFAULT_SOCIAL_IMAGE = `${SITE_URL}/images/oda-logo.png.jpeg`;

export interface ConfirmedCategorySeo {
  slug: string;
  name: string;
  aliases: string[];
  seoTitle: string;
  seoDescription: string;
  keywords: string;
}

export const CONFIRMED_CATEGORIES: ConfirmedCategorySeo[] = [
  {
    slug: "beauty",
    name: "Beauty",
    aliases: ["beauty", "beauty-personal-care", "personal-care"],
    seoTitle: "Beauty & Personal Care Products | ODA Market Kenya",
    seoDescription:
      "Shop skincare, haircare, fragrances & everyday beauty essentials online at ODA Market Kenya. Genuine brands, great prices & fast delivery.",
    keywords: "beauty products Kenya, skincare Nairobi, haircare online, ODA Market beauty",
  },
  {
    slug: "groceries",
    name: "Groceries",
    aliases: ["groceries", "grocery"],
    seoTitle: "Online Groceries & Supermarket Deals | ODA Market",
    seoDescription:
      "Order everyday groceries, household supplies & kitchen staples online at ODA Market Kenya. Fast doorstep delivery and secure M-Pesa checkout.",
    keywords: "online groceries Kenya, supermarket Nairobi, buy groceries online, ODA Market",
  },
  {
    slug: "fresh-produce",
    name: "Fresh Produce",
    aliases: ["fresh-produce", "produce", "fruits-vegetables"],
    seoTitle: "Fresh Produce, Fruits & Vegetables | ODA Market",
    seoDescription:
      "Buy farm-fresh fruits, crisp vegetables, herbs & organic produce online at ODA Market Kenya. Hand-picked daily quality delivered straight to you.",
    keywords: "fresh produce Kenya, fresh vegetables Nairobi, fruits delivery, ODA Market",
  },
  {
    slug: "dairy-and-eggs",
    name: "Dairy & Eggs",
    aliases: ["dairy-and-eggs", "dairy-eggs", "dairy"],
    seoTitle: "Fresh Milk, Dairy & Farm Eggs Online | ODA Market",
    seoDescription:
      "Shop fresh milk, yogurt, cheese, butter & farm-fresh eggs at ODA Market Kenya. Chilled quality dairy staples delivered fast across Nairobi & Kenya.",
    keywords: "dairy and eggs Kenya, fresh milk delivery, yogurt cheese online, ODA Market",
  },
  {
    slug: "bakery-and-bread",
    name: "Bakery & Bread",
    aliases: ["bakery-and-bread", "bakery", "bread"],
    seoTitle: "Fresh Bread, Cakes & Bakery Online | ODA Market",
    seoDescription:
      "Order freshly baked bread, buns, pastries, cakes & croissants online at ODA Market Kenya. Delicious daily bakery favorites delivered to your door.",
    keywords: "bakery online Kenya, fresh bread Nairobi, pastries cakes delivery, ODA Market",
  },
  {
    slug: "pantry-and-dry-goods",
    name: "Pantry & Dry Goods",
    aliases: ["pantry-and-dry-goods", "pantry", "dry-goods"],
    seoTitle: "Pantry Staples, Rice, Flour & Oils | ODA Market",
    seoDescription:
      "Stock up on rice, cooking oil, maize meal, pasta, sugar & dry goods online at ODA Market Kenya. Affordable everyday pantry essentials delivered fast.",
    keywords: "pantry staples Kenya, rice flour cooking oil online, dry goods Nairobi, ODA Market",
  },
  {
    slug: "beverages",
    name: "Beverages",
    aliases: ["beverages", "drinks"],
    seoTitle: "Drinks, Juices, Tea, Coffee & Water | ODA Market",
    seoDescription:
      "Shop bottled water, fruit juices, sodas, tea, coffee & energy drinks online at ODA Market Kenya. Refreshing beverages with convenient M-Pesa checkout.",
    keywords: "beverages Kenya, drinks delivery Nairobi, juices water coffee online, ODA Market",
  },
  {
    slug: "electronics",
    name: "Electronics",
    aliases: ["electronics", "electronic", "appliances"],
    seoTitle: "Electronics, Appliances & Gadgets | ODA Market Kenya",
    seoDescription:
      "Shop TVs, kitchen appliances, smartphones, audio & home electronics online at ODA Market Kenya. Trusted warranty-backed tech with fast delivery.",
    keywords: "electronics Kenya, home appliances Nairobi, gadgets online shopping, ODA Market",
  },
];

export const NOINDEX_PATH_PREFIXES = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/cart",
  "/wishlist",
  "/checkout",
  "/notifications",
  "/authorize-collection",
  "/dashboard",
  "/buyer",
  "/seller",
  "/delivery",
  "/admin",
  "/api",
];

export function isPrivateOrExcludedPath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return NOINDEX_PATH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

export function normalizePathname(pathname: string): string {
  const clean = (pathname || "/").split("?")[0].split("#")[0].trim();
  if (!clean || clean === "/") return "/";
  const withSlash = clean.startsWith("/") ? clean : `/${clean}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : "/";
}

export function buildCanonicalUrl(pathname: string): string {
  const normalized = normalizePathname(pathname);
  return normalized === "/" ? `${SITE_URL}/` : `${SITE_URL}${normalized}`;
}

export function findConfirmedCategoryBySlug(slugOrAlias?: string | null): ConfirmedCategorySeo | undefined {
  if (!slugOrAlias) return undefined;
  const target = slugOrAlias.trim().toLowerCase();
  return CONFIRMED_CATEGORIES.find(
    (c) => c.slug === target || c.aliases.includes(target)
  );
}

export function sanitizeMetaText(input?: string | null, maxLength = 160): string {
  if (!input) return "";
  const plain = input
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLength) return plain;
  const truncated = plain.slice(0, maxLength - 3).trim();
  const lastSpace = truncated.lastIndexOf(" ");
  return (lastSpace > 40 ? truncated.slice(0, lastSpace) : truncated) + "...";
}

export function resolveAbsoluteImageUrl(url?: string | null): string {
  if (!url || !url.trim()) return DEFAULT_SOCIAL_IMAGE;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) return `${SITE_URL}${trimmed}`;
  return `${SITE_URL}/${trimmed}`;
}
