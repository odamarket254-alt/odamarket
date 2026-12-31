import React from 'react';
import { DynamicHomepage } from '../components/home/DynamicHomepage';
import { NewYearCelebrationOverlay } from '../components/home/NewYearCelebrationOverlay';
import { useSeoMeta } from '../lib/seo';
import { DEFAULT_SOCIAL_IMAGE, SITE_NAME, SITE_URL } from '../lib/seoConfig';

export default function HomePage() {
  useSeoMeta({
    title: 'ODA Market | Online Supermarket & Fresh Groceries Kenya',
    description:
      'Shop fresh produce, groceries, dairy, bakery, pantry staples, beverages, beauty & electronics online at ODA Market Kenya. Fast delivery & M-Pesa checkout.',
    canonical: `${SITE_URL}/`,
    robots: 'index, follow',
    ogType: 'website',
    ogImage: DEFAULT_SOCIAL_IMAGE,
    schemas: [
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
    ],
  });

  return (
    <div className="bg-[#FAF5EC] min-h-screen relative overflow-x-hidden">
      <NewYearCelebrationOverlay />
      <DynamicHomepage />
    </div>
  );
}
