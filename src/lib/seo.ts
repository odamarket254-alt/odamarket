import { useEffect } from "react";
import {
  SITE_NAME,
  SITE_URL,
  DEFAULT_SOCIAL_IMAGE,
  buildCanonicalUrl,
  resolveAbsoluteImageUrl,
  sanitizeMetaText,
} from "./seoConfig";

export interface SeoMetaOptions {
  title: string;
  description: string;
  canonical?: string;
  robots?: string;
  ogType?: string;
  ogImage?: string;
  keywords?: string;
  schemas?: Record<string, unknown>[];
}

function upsertMeta(attr: "name" | "property", key: string, content: string): void {
  if (typeof document === "undefined") return;
  let el = document.head.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertCanonical(href: string): void {
  if (typeof document === "undefined") return;
  let el = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", "canonical");
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

function setJsonLdSchemas(schemas: Record<string, unknown>[]): void {
  if (typeof document === "undefined") return;
  document.head
    .querySelectorAll('script[type="application/ld+json"]')
    .forEach((node) => node.remove());

  for (const schema of schemas) {
    const script = document.createElement("script");
    script.type = "application/ld+json";
    script.setAttribute("data-seo-managed", "true");
    script.textContent = JSON.stringify(schema);
    document.head.appendChild(script);
  }
}

export function applySeoMeta(options: SeoMetaOptions): void {
  if (typeof document === "undefined") return;

  const cleanTitle = sanitizeMetaText(options.title, 70) || `${SITE_NAME} | Kenya Online Supermarket`;
  const cleanDescription =
    sanitizeMetaText(options.description, 160) ||
    "Shop fresh produce, groceries, dairy, bakery, pantry staples, beverages, beauty & electronics online at ODA Market Kenya.";
  const canonicalUrl = options.canonical || buildCanonicalUrl(window.location.pathname);
  const robots = options.robots || "index, follow";
  const ogType = options.ogType || "website";
  const ogImage = resolveAbsoluteImageUrl(options.ogImage || DEFAULT_SOCIAL_IMAGE);

  document.title = cleanTitle;
  upsertMeta("name", "description", cleanDescription);
  upsertMeta("name", "robots", robots);
  if (options.keywords) {
    upsertMeta("name", "keywords", options.keywords);
  }
  upsertCanonical(canonicalUrl);

  upsertMeta("property", "og:type", ogType);
  upsertMeta("property", "og:url", canonicalUrl);
  upsertMeta("property", "og:title", cleanTitle);
  upsertMeta("property", "og:description", cleanDescription);
  upsertMeta("property", "og:image", ogImage);
  upsertMeta("property", "og:site_name", SITE_NAME);

  upsertMeta("name", "twitter:card", "summary_large_image");
  upsertMeta("name", "twitter:title", cleanTitle);
  upsertMeta("name", "twitter:description", cleanDescription);
  upsertMeta("name", "twitter:image", ogImage);

  if (options.schemas) {
    setJsonLdSchemas(options.schemas);
  }
}

export function useSeoMeta(options: SeoMetaOptions | null): void {
  const serialized = options ? JSON.stringify(options) : "";

  useEffect(() => {
    if (!options) return;
    applySeoMeta(options);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialized]);
}

export function pingSitemapRevalidate(): void {
  if (typeof window === "undefined") return;
  try {
    void fetch("/api/seo/revalidate-sitemap", { method: "POST" }).catch(() => {});
  } catch {
    // Non-blocking sitemap cache hint
  }
}

export { SITE_URL, SITE_NAME };
