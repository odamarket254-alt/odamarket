import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import AdminHomepageManagerPage from './AdminHomepageManagerPage';
import AdminBannersManager from './AdminBannersManager';

export default function AdminStorefrontPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab');
  const resolvedTab: 'banners' | 'campaign' | 'pre_footer' | 'sections' =
    initialTab === 'sections'
      ? 'sections'
      : initialTab === 'campaign'
        ? 'campaign'
        : initialTab === 'pre_footer'
          ? 'pre_footer'
          : 'banners';

  const [activeTab, setActiveTab] = useState<'banners' | 'campaign' | 'pre_footer' | 'sections'>(resolvedTab);

  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'sections' || t === 'campaign' || t === 'pre_footer' || t === 'banners') {
      setActiveTab(t);
    }
  }, [searchParams]);

  const selectTab = (tab: 'banners' | 'campaign' | 'pre_footer' | 'sections') => {
    setActiveTab(tab);
    setSearchParams({ tab });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-[#3A2418]">Storefront Management</h1>
      </div>

      <div className="flex flex-wrap gap-6 border-b border-[#E8DCC9]">
        <button
          onClick={() => selectTab('banners')}
          className={`pb-3 text-sm font-semibold transition-colors border-b-2 ${activeTab === 'banners' ? 'border-[#C65A28] text-[#C65A28]' : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'}`}
        >
          Hero Banners
        </button>
        <button
          onClick={() => selectTab('campaign')}
          className={`pb-3 text-sm font-semibold transition-colors border-b-2 ${activeTab === 'campaign' ? 'border-[#C65A28] text-[#C65A28]' : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'}`}
        >
          Campaign Banner
        </button>
        <button
          onClick={() => selectTab('pre_footer')}
          className={`pb-3 text-sm font-semibold transition-colors border-b-2 ${activeTab === 'pre_footer' ? 'border-[#C65A28] text-[#C65A28]' : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'}`}
        >
          Pre-Footer Banners
        </button>
        <button
          onClick={() => selectTab('sections')}
          className={`pb-3 text-sm font-semibold transition-colors border-b-2 ${activeTab === 'sections' ? 'border-[#C65A28] text-[#C65A28]' : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'}`}
        >
          Homepage Sections
        </button>
      </div>

      {activeTab === 'sections' ? (
        <AdminHomepageManagerPage />
      ) : activeTab === 'campaign' ? (
        <AdminBannersManager initialPlacement="promotional_banner" />
      ) : activeTab === 'pre_footer' ? (
        <AdminBannersManager initialPlacement="footer_promotions" />
      ) : (
        <AdminBannersManager initialPlacement="hero_banner" />
      )}
    </div>
  );
}
