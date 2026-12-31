import express from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  SITE_URL,
  SITE_NAME,
  DEFAULT_SOCIAL_IMAGE,
  CONFIRMED_CATEGORIES,
  buildCanonicalUrl,
  findConfirmedCategoryBySlug,
  isPrivateOrExcludedPath,
  normalizePathname,
  resolveAbsoluteImageUrl,
  sanitizeMetaText,
} from '../src/lib/seoConfig.js';

const router = express.Router();

let realtimeChannelStarted = false;
let lastSitemapInvalidateAt = 0;

export function invalidateSitemapCache(): void {
  lastSitemapInvalidateAt = Date.now();
}

export function getLastSitemapInvalidateAt(): number {
  return lastSitemapInvalidateAt;
}

function getSeoSupabaseClient(): SupabaseClient | null {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  )
    .trim()
    .replace(/^["']|["']$/g, '');

  if (!url || !key) return null;
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export function startSitemapRealtimeWatcher(): void {
  if (realtimeChannelStarted) return;
  const supabase = getSeoSupabaseClient();
  if (!supabase) return;

  try {
    realtimeChannelStarted = true;
    supabase
      .channel('oda_seo_sitemap_sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => {
        invalidateSitemapCache();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'categories' }, () => {
        invalidateSitemapCache();
      })
      .subscribe();
  } catch {
    realtimeChannelStarted = false;
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonLdStringify(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function formatW3cDate(dateInput?: string | null): string | null {
  if (!dateInput) return null;
  const parsed = new Date(dateInput);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

interface SitemapUrlEntry {
  loc: string;
  lastmod?: string | null;
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority?: string;
}

async function fetchAllEligibleProducts(supabase: SupabaseClient): Promise<Array<{ id: string; updated_at?: string | null; created_at?: string | null }>> {
  const pageSize = 1000;
  let offset = 0;
  const results: Array<{ id: string; updated_at?: string | null; created_at?: string | null }> = [];
  let hasIsPublicColumn = true;

  while (true) {
    let query = supabase
      .from('products')
      .select('id, updated_at, created_at')
      .eq('is_active', true)
      .order('updated_at', { ascending: false, nullsFirst: false })
      .range(offset, offset + pageSize - 1);

    if (hasIsPublicColumn) {
      query = query.or('is_public.is.null,is_public.eq.true');
    }

    const { data, error } = await query;

    if (error) {
      if (hasIsPublicColumn && (error.code === '42703' || String(error.message || '').includes('is_public'))) {
        hasIsPublicColumn = false;
        continue;
      }
      console.error('[SEO Sitemap] Failed querying eligible products:', error.message);
      break;
    }

    if (!data || data.length === 0) break;
    results.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return results;
}

async function fetchConfirmedCategoryTimestamps(supabase: SupabaseClient): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  try {
    const { data, error } = await supabase
      .from('categories')
      .select('slug, updated_at, created_at, is_active')
      .eq('is_active', true);

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const matched = findConfirmedCategoryBySlug(row.slug);
        if (matched) {
          const ts = formatW3cDate(row.updated_at || row.created_at);
          if (ts) map[matched.slug] = ts;
        }
      }
    }
  } catch {
    // Graceful fallback if categories lookup fails
  }
  return map;
}

export async function generateSitemapData(): Promise<{
  xml: string;
  urls: string[];
  categoryCount: number;
  productCount: number;
}> {
  const supabase = getSeoSupabaseClient();
  const todayIso = new Date().toISOString();

  const entries: SitemapUrlEntry[] = [];
  const seenLocs = new Set<string>();

  const pushEntry = (entry: SitemapUrlEntry) => {
    if (seenLocs.has(entry.loc)) return;
    seenLocs.add(entry.loc);
    entries.push(entry);
  };

  // 1. Homepage
  pushEntry({
    loc: `${SITE_URL}/`,
    lastmod: todayIso,
    changefreq: 'daily',
    priority: '1.0',
  });

  // 2. Public Discovery Hubs
  pushEntry({
    loc: `${SITE_URL}/categories`,
    lastmod: todayIso,
    changefreq: 'weekly',
    priority: '0.8',
  });
  pushEntry({
    loc: `${SITE_URL}/products`,
    lastmod: todayIso,
    changefreq: 'daily',
    priority: '0.8',
  });

  // 3. Confirmed 8 Category Pages
  const categoryTimestamps = supabase ? await fetchConfirmedCategoryTimestamps(supabase) : {};
  for (const cat of CONFIRMED_CATEGORIES) {
    pushEntry({
      loc: `${SITE_URL}/category/${cat.slug}`,
      lastmod: categoryTimestamps[cat.slug] || todayIso,
      changefreq: 'daily',
      priority: '0.9',
    });
  }

  // 4. Every Published & Publicly Accessible Product
  let productCount = 0;
  if (supabase) {
    const products = await fetchAllEligibleProducts(supabase);
    for (const product of products) {
      if (!product?.id) continue;
      const loc = `${SITE_URL}/products/${encodeURIComponent(String(product.id))}`;
      if (!seenLocs.has(loc)) {
        productCount += 1;
      }
      pushEntry({
        loc,
        lastmod: formatW3cDate(product.updated_at || product.created_at) || todayIso,
        changefreq: 'daily',
        priority: '0.8',
      });
    }
  }

  const xmlRows = entries
    .map((entry) => {
      const parts = [
        `  <url>`,
        `    <loc>${escapeXml(entry.loc)}</loc>`,
      ];
      if (entry.lastmod) {
        parts.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
      }
      if (entry.changefreq) {
        parts.push(`    <changefreq>${entry.changefreq}</changefreq>`);
      }
      if (entry.priority) {
        parts.push(`    <priority>${entry.priority}</priority>`);
      }
      parts.push(`  </url>`);
      return parts.join('\n');
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlRows}\n</urlset>\n`;

  return {
    xml,
    urls: entries.map((e) => e.loc),
    categoryCount: CONFIRMED_CATEGORIES.length,
    productCount,
  };
}

export function buildRobotsTxt(): string {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /category/',
    'Allow: /products/',
    'Allow: /categories',
    'Allow: /assets/',
    'Allow: /images/',
    'Allow: /favicon.ico',
    'Allow: /favicon.png',
    'Allow: /apple-touch-icon.png',
    'Disallow: /login',
    'Disallow: /register',
    'Disallow: /forgot-password',
    'Disallow: /reset-password',
    'Disallow: /cart',
    'Disallow: /wishlist',
    'Disallow: /checkout',
    'Disallow: /notifications',
    'Disallow: /authorize-collection',
    'Disallow: /dashboard',
    'Disallow: /buyer/',
    'Disallow: /seller/',
    'Disallow: /delivery/',
    'Disallow: /admin/',
    'Disallow: /api/',
    '',
    'User-agent: Googlebot',
    'Allow: /',
    'Allow: /category/',
    'Allow: /products/',
    'Allow: /categories',
    'Disallow: /login',
    'Disallow: /register',
    'Disallow: /forgot-password',
    'Disallow: /reset-password',
    'Disallow: /cart',
    'Disallow: /wishlist',
    'Disallow: /checkout',
    'Disallow: /notifications',
    'Disallow: /authorize-collection',
    'Disallow: /dashboard',
    'Disallow: /buyer/',
    'Disallow: /seller/',
    'Disallow: /delivery/',
    'Disallow: /admin/',
    'Disallow: /api/',
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    '',
  ].join('\n');
}

router.get('/sitemap.xml', async (_req, res) => {
  try {
    const { xml } = await generateSitemapData();
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(xml);
  } catch (err: any) {
    console.error('[SEO] Sitemap generation failed:', err?.message || err);
    return res.status(500).type('text/plain').send('Failed to generate sitemap');
  }
});

router.get('/api/sitemap.xml', async (_req, res) => {
  try {
    const { xml } = await generateSitemapData();
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(xml);
  } catch (err: any) {
    console.error('[SEO] Sitemap generation failed:', err?.message || err);
    return res.status(500).type('text/plain').send('Failed to generate sitemap');
  }
});

router.get('/robots.txt', (_req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).send(buildRobotsTxt());
});

router.get('/api/robots.txt', (_req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).send(buildRobotsTxt());
});

router.post('/api/seo/revalidate-sitemap', (_req, res) => {
  invalidateSitemapCache();
  return res.status(200).json({ success: true, revalidatedAt: new Date().toISOString() });
});

interface HeadMetaPayload {
  title: string;
  description: string;
  canonical: string;
  robots: string;
  ogType: string;
  ogImage: string;
  schemas: Record<string, unknown>[];
}

function buildHomepageSchemas(): Record<string, unknown>[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: SITE_NAME,
      url: `${SITE_URL}/`,
      logo: DEFAULT_SOCIAL_IMAGE,
      contactPoint: {
        '@type': 'ContactPoint',
        telephone: '+254792867386',
        contactType: 'customer service',
        areaServed: 'KE',
        availableLanguage: ['English', 'Swahili'],
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE_NAME,
      url: `${SITE_URL}/`,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${SITE_URL}/products?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
  ];
}

async function resolveRouteHeadMeta(reqPath: string): Promise<HeadMetaPayload> {
  const pathname = normalizePathname(reqPath);

  if (isPrivateOrExcludedPath(pathname)) {
    return {
      title: `${SITE_NAME} | Kenya Online Supermarket`,
      description: 'Manage your ODA Market account, cart, and orders online.',
      canonical: buildCanonicalUrl(pathname),
      robots: 'noindex, nofollow',
      ogType: 'website',
      ogImage: DEFAULT_SOCIAL_IMAGE,
      schemas: [],
    };
  }

  // Homepage
  if (pathname === '/') {
    return {
      title: 'ODA Market | Online Supermarket & Fresh Groceries Kenya',
      description:
        'Shop fresh produce, groceries, dairy, bakery, pantry staples, beverages, beauty & electronics online at ODA Market Kenya. Fast delivery & M-Pesa checkout.',
      canonical: `${SITE_URL}/`,
      robots: 'index, follow',
      ogType: 'website',
      ogImage: DEFAULT_SOCIAL_IMAGE,
      schemas: buildHomepageSchemas(),
    };
  }

  // Categories hub
  if (pathname === '/categories') {
    return {
      title: 'Shop All Product Categories | ODA Market Kenya',
      description:
        'Browse all online shopping categories at ODA Market Kenya: Beauty, Groceries, Fresh Produce, Dairy & Eggs, Bakery & Bread, Pantry, Beverages & Electronics.',
      canonical: `${SITE_URL}/categories`,
      robots: 'index, follow',
      ogType: 'website',
      ogImage: DEFAULT_SOCIAL_IMAGE,
      schemas: [
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Categories', item: `${SITE_URL}/categories` },
          ],
        },
      ],
    };
  }

  // Category page: /category/:categorySlug
  if (pathname.startsWith('/category/')) {
    const rawSlug = decodeURIComponent(pathname.slice('/category/'.length)).split('/')[0];
    const confirmed = findConfirmedCategoryBySlug(rawSlug);
    if (confirmed) {
      const canonical = `${SITE_URL}/category/${confirmed.slug}`;
      return {
        title: confirmed.seoTitle,
        description: confirmed.seoDescription,
        canonical,
        robots: 'index, follow',
        ogType: 'website',
        ogImage: DEFAULT_SOCIAL_IMAGE,
        schemas: [
          {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
              { '@type': 'ListItem', position: 2, name: 'Categories', item: `${SITE_URL}/categories` },
              { '@type': 'ListItem', position: 3, name: confirmed.name, item: canonical },
            ],
          },
        ],
      };
    }

    const supabase = getSeoSupabaseClient();
    if (supabase && rawSlug) {
      try {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawSlug);
        const { data: cat } = await supabase
          .from('categories')
          .select('id, name, slug, seo_title, seo_description, banner_url, image_url')
          .eq(isUuid ? 'id' : 'slug', rawSlug)
          .eq('is_active', true)
          .maybeSingle();

        if (cat) {
          const resolvedSlug = cat.slug || cat.id;
          const canonical = `${SITE_URL}/category/${resolvedSlug}`;
          return {
            title: sanitizeMetaText(cat.seo_title || `${cat.name} Online in Kenya | ODA Market`, 65),
            description: sanitizeMetaText(
              cat.seo_description ||
                `Shop quality ${cat.name} products online at ODA Market Kenya. Discover great prices, fresh stock, and fast doorstep delivery with M-Pesa checkout.`,
              160
            ),
            canonical,
            robots: 'index, follow',
            ogType: 'website',
            ogImage: resolveAbsoluteImageUrl(cat.image_url || cat.banner_url),
            schemas: [
              {
                '@context': 'https://schema.org',
                '@type': 'BreadcrumbList',
                itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
                  { '@type': 'ListItem', position: 2, name: 'Categories', item: `${SITE_URL}/categories` },
                  { '@type': 'ListItem', position: 3, name: cat.name, item: canonical },
                ],
              },
            ],
          };
        }
      } catch {
        // Fallback below
      }
    }
  }

  // Individual product page: /products/:id
  if (pathname.startsWith('/products/')) {
    const prodParam = decodeURIComponent(pathname.slice('/products/'.length)).split('/')[0];
    const supabase = getSeoSupabaseClient();
    if (supabase && prodParam) {
      try {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(prodParam);
        const { data: prod, error: prodError } = await supabase
          .from('products')
          .select('*, category:categories!left(id, name, slug), brands(id, name, slug)')
          .eq(isUuid ? 'id' : 'slug', prodParam)
          .maybeSingle();

        if (prodError) {
          console.error('[SEO Head] Product query error:', prodError.message);
        }

        if (prod && prod.is_active !== false && prod.is_public !== false) {
          const productUrl = `${SITE_URL}/products/${prod.id}`;
          const effectivePrice = Number(prod.sale_price || prod.price || 0);
          const inStock = typeof prod.stock === 'number' ? prod.stock > 0 : true;
          const catObj: any = Array.isArray(prod.category) ? prod.category[0] : prod.category;
          const brandObj: any = Array.isArray(prod.brands) ? prod.brands[0] : prod.brands;
          const confirmedCat = findConfirmedCategoryBySlug(catObj?.slug);
          const catName = confirmedCat?.name || catObj?.name || 'Products';
          const catUrl = confirmedCat
            ? `${SITE_URL}/category/${confirmedCat.slug}`
            : catObj?.slug
              ? `${SITE_URL}/category/${catObj.slug}`
              : `${SITE_URL}/products`;

          const title = sanitizeMetaText(
            prod.seo_title || `Buy ${prod.name} Online | ${SITE_NAME} Kenya`,
            65
          );
          const fallbackDesc = `Order ${prod.name}${catObj?.name ? ` in ${catObj.name}` : ''} online at ${SITE_NAME} Kenya for KSh ${effectivePrice.toLocaleString('en-US')}. Fast delivery & secure M-Pesa payment.`;
          const description = sanitizeMetaText(prod.seo_description || prod.description || fallbackDesc, 160);
          const ogImage = resolveAbsoluteImageUrl(prod.image_url);

          const productSchema: Record<string, unknown> = {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: prod.name,
            image: [ogImage],
            description,
            sku: prod.sku || prod.id,
            category: catName,
            offers: {
              '@type': 'Offer',
              url: productUrl,
              priceCurrency: 'KES',
              price: effectivePrice.toFixed(2),
              availability: inStock
                ? 'https://schema.org/InStock'
                : 'https://schema.org/OutOfStock',
              itemCondition: 'https://schema.org/NewCondition',
              seller: {
                '@type': 'Organization',
                name: SITE_NAME,
              },
            },
          };

          if (brandObj?.name) {
            productSchema.brand = {
              '@type': 'Brand',
              name: brandObj.name,
            };
          }

          if (Number(prod.reviews_count) > 0 && Number(prod.rating) > 0) {
            productSchema.aggregateRating = {
              '@type': 'AggregateRating',
              ratingValue: Number(prod.rating).toFixed(1),
              reviewCount: Number(prod.reviews_count),
            };
          }

          const breadcrumbItems = [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: catName, item: catUrl },
            { '@type': 'ListItem', position: 3, name: prod.name, item: productUrl },
          ];

          return {
            title,
            description,
            canonical: productUrl,
            robots: 'index, follow',
            ogType: 'product',
            ogImage,
            schemas: [
              productSchema,
              {
                '@context': 'https://schema.org',
                '@type': 'BreadcrumbList',
                itemListElement: breadcrumbItems,
              },
            ],
          };
        }

        if (!prodError && prod === null) {
          return {
            title: `Product Not Found | ${SITE_NAME}`,
            description: 'Browse fresh groceries, electronics, beauty & everyday essentials at ODA Market Kenya.',
            canonical: buildCanonicalUrl(pathname),
            robots: 'noindex, nofollow',
            ogType: 'website',
            ogImage: DEFAULT_SOCIAL_IMAGE,
            schemas: [],
          };
        }
      } catch {
        // Fallback below
      }
    }
  }

  // All products catalog
  if (pathname === '/products') {
    return {
      title: 'Shop Groceries, Fresh Food & Electronics | ODA Market',
      description:
        'Browse all products on ODA Market Kenya. Shop fresh produce, groceries, dairy, bakery, pantry goods, beverages, beauty & electronics with fast delivery.',
      canonical: `${SITE_URL}/products`,
      robots: 'index, follow',
      ogType: 'website',
      ogImage: DEFAULT_SOCIAL_IMAGE,
      schemas: [
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'All Products', item: `${SITE_URL}/products` },
          ],
        },
      ],
    };
  }

  // Other public informational pages
  return {
    title: 'ODA Market | Online Supermarket & Fresh Groceries Kenya',
    description:
      'Shop groceries, fresh produce, dairy, bakery, pantry essentials, beverages, beauty & electronics online at ODA Market Kenya with M-Pesa checkout.',
    canonical: buildCanonicalUrl(pathname),
    robots: 'index, follow',
    ogType: 'website',
    ogImage: DEFAULT_SOCIAL_IMAGE,
    schemas: buildHomepageSchemas(),
  };
}

export async function injectSeoIntoHtml(htmlTemplate: string, requestUrl: string): Promise<{ html: string; robots: string }> {
  const pathOnly = requestUrl.split('?')[0] || '/';
  const meta = await resolveRouteHeadMeta(pathOnly);

  let html = htmlTemplate;

  const escapedTitle = escapeHtml(meta.title);
  const escapedDescription = escapeHtml(meta.description);
  const escapedCanonical = escapeHtml(meta.canonical);
  const escapedRobots = escapeHtml(meta.robots);
  const escapedOgType = escapeHtml(meta.ogType);
  const escapedOgImage = escapeHtml(meta.ogImage);

  html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapedTitle}</title>`);
  html = html.replace(
    /<meta\s+name=["']description["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta name="description" content="${escapedDescription}" />`
  );
  html = html.replace(
    /<link\s+rel=["']canonical["']\s+href=["'][^"']*["']\s*\/?>/i,
    () => `<link rel="canonical" href="${escapedCanonical}" />`
  );
  html = html.replace(
    /<meta\s+name=["']robots["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta name="robots" content="${escapedRobots}" />`
  );
  html = html.replace(
    /<meta\s+property=["']og:type["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta property="og:type" content="${escapedOgType}" />`
  );
  html = html.replace(
    /<meta\s+property=["']og:url["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta property="og:url" content="${escapedCanonical}" />`
  );
  html = html.replace(
    /<meta\s+property=["']og:title["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta property="og:title" content="${escapedTitle}" />`
  );
  html = html.replace(
    /<meta\s+property=["']og:description["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta property="og:description" content="${escapedDescription}" />`
  );
  html = html.replace(
    /<meta\s+property=["']og:image["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta property="og:image" content="${escapedOgImage}" />`
  );
  html = html.replace(
    /<meta\s+name=["']twitter:title["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta name="twitter:title" content="${escapedTitle}" />`
  );
  html = html.replace(
    /<meta\s+name=["']twitter:description["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta name="twitter:description" content="${escapedDescription}" />`
  );
  html = html.replace(
    /<meta\s+name=["']twitter:image["']\s+content=["'][^"']*["']\s*\/?>/i,
    () => `<meta name="twitter:image" content="${escapedOgImage}" />`
  );

  // Replace static JSON-LD script(s) cleanly with route-specific structured data
  const jsonLdTags = meta.schemas
    .map((schema) => `<script type="application/ld+json" data-seo-ssr="true">${safeJsonLdStringify(schema)}</script>`)
    .join('\n    ');

  if (/<script\s+type=["']application\/ld\+json["'][\s\S]*?<\/script>/i.test(html)) {
    html = html.replace(/<script\s+type=["']application\/ld\+json["'][\s\S]*?<\/script>/i, () => jsonLdTags);
  } else if (jsonLdTags) {
    html = html.replace('</head>', () => `    ${jsonLdTags}\n  </head>`);
  }

  return { html, robots: meta.robots };
}

export default router;
