import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { HomepageSection, HomepageBanner } from '../../types/homepage';
import { Plus, GripVertical, Trash2, Edit2, Image as ImageIcon } from 'lucide-react';
import { notify } from '../../lib/notify';
import { notifyAppError } from '../../lib/errorHandling';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, DragEndEvent } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ImageUpload } from '../../components/ui/ImageUpload';
import { BannerLivePreview } from '../../components/admin/BannerLivePreview';
import { BANNER_SPECS, BANNER_SPECS_LIST } from '../../lib/bannerSpecs';

type BannerPlacement = 'hero_banner' | 'promotional_banner' | 'footer_promotions';

interface AdminBannersManagerProps {
  initialPlacement?: BannerPlacement;
}

function SortableBannerItem({
  banner,
  placement,
  isEditing,
  editForm,
  setEditForm,
  setIsEditing,
  handleSaveEdit,
  handleDelete,
  toggleActive
}: any) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: banner.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 1 : 0,
    position: 'relative' as const,
  };

  const isPreFooter = placement === 'footer_promotions';
  const isCampaignBanner = placement === 'promotional_banner';
  const isPromoOrPreFooter = isPreFooter || isCampaignBanner;
  const activePreset =
    editForm.banner_preset ||
    banner.banner_preset ||
    (isPreFooter ? 'wide_strip' : isCampaignBanner ? 'in_content' : 'standard_hero');
  const activeSpec = BANNER_SPECS[activePreset] || BANNER_SPECS.standard_hero;

  return (
    <div ref={setNodeRef} style={style} className={`border border-[#E8DCC9] rounded-xl overflow-hidden ${isDragging ? 'shadow-lg bg-white ring-2 ring-[#C65A28]' : 'bg-[#FAF5EC]/50'} flex flex-col md:flex-row`}>
      {/* Drag Handle & Image Preview */}
      <div className="w-full md:w-56 flex bg-[#E8DCC9]/40 relative shrink-0">
        <div {...attributes} {...listeners} className="flex items-center justify-center w-8 bg-[#FAF5EC] hover:bg-[#E8DCC9] cursor-grab active:cursor-grabbing border-r border-[#E8DCC9] shrink-0">
          <GripVertical className="w-4 h-4 text-[#5F5A54]" />
        </div>
        <div
          className="flex-1 h-32 relative flex items-center justify-center"
          style={isPromoOrPreFooter && banner.bg_color ? { backgroundColor: banner.bg_color } : undefined}
        >
          {banner.desktop_image_url ? (
            <img src={banner.desktop_image_url} alt={banner.title} className="w-full h-full object-cover" />
          ) : (
            <div className="flex items-center justify-center w-full h-full text-[#8B857D]">
              <ImageIcon className="w-8 h-8" />
            </div>
          )}
          {!banner.is_active && (
            <div className="absolute inset-0 bg-black/50 flex items-center justify-center text-white text-xs font-bold uppercase tracking-wider">Inactive</div>
          )}
        </div>
      </div>

      {/* Details */}
      <div className="p-4 flex-1 bg-[#FFFDF8]">
        {isEditing === banner.id ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <BannerLivePreview
                placement={placement}
                preset={activePreset}
                title={editForm.title}
                subtitle={editForm.subtitle}
                badge={editForm.badge}
                buttonText={editForm.button_text}
                secondaryButtonText={editForm.secondary_button_text}
                desktopImageUrl={editForm.desktop_image_url}
                mobileImageUrl={editForm.mobile_image_url}
                bgColor={editForm.bg_color}
                bgOverlayOpacity={editForm.bg_overlay_opacity ?? 0}
                textTheme={editForm.text_theme || 'auto'}
                statusNote="Not live on homepage until you click Save Changes."
              />
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#5F5A54] mb-1">Title</label>
                <input type="text" value={editForm.title || ''} onChange={e => setEditForm({ ...editForm, title: e.target.value })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F5A54] mb-1">Subtitle</label>
                <input type="text" value={editForm.subtitle || ''} onChange={e => setEditForm({ ...editForm, subtitle: e.target.value })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F5A54] mb-1">Badge (Optional)</label>
                <input type="text" value={editForm.badge || ''} onChange={e => setEditForm({ ...editForm, badge: e.target.value })} placeholder="e.g. FLASH SALE" className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
              </div>

              {isPromoOrPreFooter && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-[#5F5A54] mb-1">Banner Layout</label>
                    <select
                      value={editForm.display_mode || 'promo_card'}
                      onChange={e => setEditForm({ ...editForm, display_mode: e.target.value as 'promo_card' | 'image_only' })}
                      className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]"
                    >
                      <option value="promo_card">Promo Card (Text + Image)</option>
                      <option value="image_only">Full Image Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5F5A54] mb-1">Text Color</label>
                    <select
                      value={editForm.text_theme || 'auto'}
                      onChange={e => setEditForm({ ...editForm, text_theme: e.target.value as 'auto' | 'light' | 'dark' })}
                      className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]"
                    >
                      <option value="auto">Auto Contrast</option>
                      <option value="light">White Text</option>
                      <option value="dark">Dark Text</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-[#5F5A54] mb-1">Overlay Opacity (%)</label>
                  <input type="number" min="0" max="100" value={editForm.bg_overlay_opacity ?? 0} onChange={e => setEditForm({ ...editForm, bg_overlay_opacity: parseInt(e.target.value || '0', 10) })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F5A54] mb-1">
                    {isPromoOrPreFooter ? 'Background Color' : 'Overlay Color'}
                  </label>
                  <input type="color" value={editForm.bg_color || (isPreFooter ? '#247A17' : '#C65A28')} onChange={e => setEditForm({ ...editForm, bg_color: e.target.value })} className="w-full h-[38px] cursor-pointer rounded-md border border-[#E8DCC9] p-0.5 bg-white" />
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#5F5A54] mb-1">Banner Size Preset</label>
                <select
                  value={editForm.banner_preset || (isPreFooter ? 'wide_strip' : isCampaignBanner ? 'in_content' : 'standard_hero')}
                  onChange={e => setEditForm({ ...editForm, banner_preset: e.target.value as HomepageBanner['banner_preset'] })}
                  className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]"
                >
                  {!isPromoOrPreFooter ? (
                    <>
                      <option value="standard_hero">Standard Hero Header — 1920×600 / 750×1000 (~3:1 / 3:4)</option>
                      <option value="full_hero">Full-Screen Hero — 1920×1080 / 800×1200 (16:9 / 2:3)</option>
                    </>
                  ) : (
                    <>
                      <option value="in_content">In-Content / Blog Banner — 1200×400 / 600×400 (3:1)</option>
                      {isPreFooter && (
                        <option value="wide_strip">
                          Pre-Footer Banner — 1920×443 (4.33:1) / 750×1000 (3:4)
                        </option>
                      )}
                      <option value="announcement_bar">Top Announcement Bar — 1920×80–120 / 375×60–100</option>
                      <option value="sidebar_square">Sidebar / Square Ad — 300×250 or 336×280 (~6:5)</option>
                      <option value="full_hero">Full-Screen Hero — 1920×1080 / 800×1200 (16:9 / 2:3)</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-[#5F5A54]">
                    {isPreFooter && activePreset === 'wide_strip' ? 'Desktop Banner Version' : 'Desktop Image'}
                  </label>
                  <span className="text-[11px] font-medium text-[#C65A28]">
                    {activeSpec.desktopPx} px{activePreset === 'wide_strip' ? ' (4.33:1)' : ''}
                  </span>
                </div>
                <ImageUpload
                  value={editForm.desktop_image_url || ''}
                  onChange={url => setEditForm({ ...editForm, desktop_image_url: url })}
                  bucket="banners"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-[#5F5A54]">
                    {isPreFooter && activePreset === 'wide_strip'
                      ? 'Mobile Banner Version'
                      : 'Mobile Image (Optional)'}
                  </label>
                  <span className="text-[11px] font-medium text-[#C65A28]">
                    {activeSpec.mobilePx} px{activePreset === 'wide_strip' ? ' (3:4)' : ''}
                  </span>
                </div>
                <ImageUpload
                  value={editForm.mobile_image_url || ''}
                  onChange={url => setEditForm({ ...editForm, mobile_image_url: url })}
                  bucket="banners"
                />
              </div>
              <div className="grid grid-cols-2 gap-2 mt-3">
                <div>
                  <label className="block text-xs font-medium text-[#5F5A54] mb-1">Button Text</label>
                  <input type="text" value={editForm.button_text || ''} onChange={e => setEditForm({ ...editForm, button_text: e.target.value })} placeholder="Shop Now" className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F5A54] mb-1">Button Link URL</label>
                  <input type="text" value={editForm.button_link || ''} onChange={e => setEditForm({ ...editForm, button_link: e.target.value })} placeholder="/products" className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                </div>
              </div>
              {!isPromoOrPreFooter && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-[#5F5A54] mb-1">Secondary CTA Text</label>
                    <input type="text" value={editForm.secondary_button_text || ''} onChange={e => setEditForm({ ...editForm, secondary_button_text: e.target.value })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5F5A54] mb-1">Secondary CTA URL</label>
                    <input type="text" value={editForm.secondary_button_link || ''} onChange={e => setEditForm({ ...editForm, secondary_button_link: e.target.value })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-[#5F5A54] mb-1">Start Date (Optional)</label>
                  <input type="datetime-local" value={editForm.start_date?.slice(0, 16) || ''} onChange={e => setEditForm({ ...editForm, start_date: e.target.value ? new Date(e.target.value).toISOString() : null })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F5A54] mb-1">End Date (Optional)</label>
                  <input type="datetime-local" value={editForm.end_date?.slice(0, 16) || ''} onChange={e => setEditForm({ ...editForm, end_date: e.target.value ? new Date(e.target.value).toISOString() : null })} className="w-full text-sm border-[#E8DCC9] bg-white rounded-md p-2 border text-[#3A2418]" />
                </div>
              </div>
            </div>
            <div className="md:col-span-2 flex justify-end gap-2 mt-2 pt-4 border-t border-[#E8DCC9]">
              <button type="button" onClick={() => setIsEditing(null)} className="px-4 py-2 text-sm text-[#5F5A54] font-medium hover:bg-[#FAF5EC] rounded-md">Cancel</button>
              <button type="button" onClick={handleSaveEdit} className="px-4 py-2 text-sm bg-[#C65A28] text-white font-medium hover:bg-[#b04f22] rounded-md">Save Changes</button>
            </div>
          </div>
        ) : (
          <div className="flex justify-between items-start h-full gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <h3 className="font-bold text-base sm:text-lg text-[#3A2418]">{banner.title || '(Image Banner)'}</h3>
                {banner.badge && <span className="text-[10px] bg-[#C65A28]/10 text-[#C65A28] px-2 py-0.5 rounded-full font-bold">{banner.badge}</span>}
              </div>
              {banner.subtitle && <p className="text-sm text-[#5F5A54] mb-2">{banner.subtitle}</p>}
              <div className="flex flex-wrap gap-2 text-xs text-[#5F5A54]">
                {banner.button_text && <span className="bg-[#FAF5EC] border border-[#E8DCC9] px-2 py-1 rounded">Button: {banner.button_text}</span>}
                {banner.button_link && <span className="bg-[#FAF5EC] border border-[#E8DCC9] px-2 py-1 rounded font-mono">{banner.button_link}</span>}
                {!isPromoOrPreFooter && banner.secondary_button_text && <span className="bg-[#FAF5EC] border border-[#E8DCC9] px-2 py-1 rounded">Secondary: {banner.secondary_button_text}</span>}
              </div>
            </div>

            <div className="flex flex-col gap-2 items-end shrink-0">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => toggleActive(banner.id, banner.is_active)} className={`px-3 py-1.5 text-xs font-semibold rounded-md border ${banner.is_active ? 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100' : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'}`}>
                  {banner.is_active ? 'Active' : 'Inactive'}
                </button>
                <button type="button" onClick={() => { setIsEditing(banner.id); setEditForm(banner); }} className="p-1.5 text-[#5F5A54] hover:text-[#C65A28] hover:bg-[#FAF5EC] rounded-md transition-colors">
                  <Edit2 className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => handleDelete(banner.id)} className="p-1.5 text-[#5F5A54] hover:text-[#B94A48] hover:bg-[#B94A48]/10 rounded-md transition-colors">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AdminBannersManager({ initialPlacement = 'hero_banner' }: AdminBannersManagerProps) {
  const [placement, setPlacement] = useState<BannerPlacement>(initialPlacement);
  const [section, setSection] = useState<HomepageSection | null>(null);
  const [banners, setBanners] = useState<HomepageBanner[]>([]);
  const [isEditing, setIsEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<HomepageBanner>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setPlacement(initialPlacement);
  }, [initialPlacement]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  useEffect(() => {
    setIsEditing(null);
    setEditForm({});
    void fetchBanners(placement);
  }, [placement]);

  const fetchBanners = async (targetType: BannerPlacement) => {
    setLoading(true);
    const { data, error } = await supabase
      .from('homepage_sections')
      .select('*')
      .eq('type', targetType)
      .limit(1)
      .single();

    if (data) {
      const mapped = {
        ...data,
        name: data.name || data.title || '',
        settings: data.settings || data.content || {}
      };
      setSection(mapped);
      setBanners(mapped.settings?.banners?.sort((a: any, b: any) => (a.position || 0) - (b.position || 0)) || []);
    } else if (error && error.code !== 'PGRST116') {
      notifyAppError(error, { operation: 'general' });
    } else {
      const newSection = {
        title:
          targetType === 'footer_promotions'
            ? 'Pre-Footer Banners'
            : targetType === 'promotional_banner'
              ? 'Campaign Offer'
              : 'Hero Banners',
        type: targetType,
        is_active: true,
        sort_order:
          targetType === 'footer_promotions'
            ? 999
            : targetType === 'promotional_banner'
              ? 3
              : 0,
        content: { banners: [] }
      };
      const { data: created, error: createError } = await supabase
        .from('homepage_sections')
        .insert(newSection)
        .select()
        .single();

      if (createError) {
        notifyAppError(createError, { operation: 'general' });
      } else if (created) {
        const mappedCreated = {
          ...created,
          name: created.name || created.title || '',
          settings: created.settings || created.content || {}
        };
        setSection(mappedCreated);
        setBanners([]);
      }
    }
    setLoading(false);
  };

  const saveBanners = async (updatedBanners: HomepageBanner[]) => {
    if (!section) return;

    const positionedBanners = updatedBanners.map((b, i) => ({ ...b, position: i }));

    const { error } = await supabase
      .from('homepage_sections')
      .update({
        is_active: true,
        content: { ...section.settings, banners: positionedBanners }
      })
      .eq('id', section.id);

    if (error) {
      notifyAppError(error, { operation: 'general' });
    } else {
      setBanners(positionedBanners);
      notify.success('Banners updated successfully');
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = banners.findIndex((b) => b.id === active.id);
      const newIndex = banners.findIndex((b) => b.id === over.id);

      const newArray = arrayMove(banners, oldIndex, newIndex);
      setBanners(newArray);
      await saveBanners(newArray);
    }
  };

  const handleAdd = () => {
    const isPreFooter = placement === 'footer_promotions';
    const isCampaignBanner = placement === 'promotional_banner';
    const isPromoOrPreFooter = isPreFooter || isCampaignBanner;
    const newBanner: HomepageBanner = {
      id: crypto.randomUUID(),
      title: isPreFooter
        ? 'Big Savings Every Day'
        : isCampaignBanner
          ? 'Seasonal Campaign'
          : 'New Banner',
      subtitle: isPreFooter
        ? 'Save More, Live Better'
        : isCampaignBanner
          ? 'Shop limited-time featured deals'
          : '',
      badge: isCampaignBanner ? 'CAMPAIGN' : '',
      button_text: 'Shop Now',
      button_link: '/products',
      secondary_button_text: '',
      secondary_button_link: '',
      bg_overlay_opacity: isPromoOrPreFooter ? 0 : 20,
      bg_color: isPreFooter ? '#247A17' : isCampaignBanner ? '#C65A28' : '#000000',
      desktop_image_url: '',
      mobile_image_url: '',
      text_theme: 'auto',
      display_mode: 'promo_card',
      banner_preset: isPreFooter ? 'wide_strip' : isCampaignBanner ? 'in_content' : 'standard_hero',
      is_active: isPromoOrPreFooter,
      position: banners.length,
      start_date: null,
      end_date: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    setIsEditing(newBanner.id);
    setEditForm(newBanner);
    setBanners([...banners, newBanner]);
  };

  const handleSaveEdit = () => {
    if (!isEditing) return;
    const updated = banners.map(b => b.id === isEditing ? { ...b, ...editForm, updated_at: new Date().toISOString() } as HomepageBanner : b);
    void saveBanners(updated);
    setIsEditing(null);
  };

  const handleDelete = (id: string) => {
    if (!confirm('Are you sure you want to delete this banner?')) return;
    const updated = banners.filter(b => b.id !== id);
    void saveBanners(updated);
  };

  const toggleActive = (id: string, current: boolean) => {
    const updated = banners.map(b => b.id === id ? { ...b, is_active: !current } : b);
    void saveBanners(updated);
  };

  const isPreFooter = placement === 'footer_promotions';
  const isCampaignBanner = placement === 'promotional_banner';

  return (
    <div className="space-y-6 bg-[#FFFDF8] p-5 sm:p-6 rounded-xl shadow-sm border border-[#E8DCC9]">
      {/* Placement Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E8DCC9] pb-4">
        <div className="inline-flex flex-wrap p-1 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] gap-1">
          <button
            type="button"
            onClick={() => setPlacement('hero_banner')}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              placement === 'hero_banner'
                ? 'bg-[#C65A28] text-white shadow-xs'
                : 'text-[#5F5A54] hover:text-[#3A2418]'
            }`}
          >
            Hero Banners (Top)
          </button>
          <button
            type="button"
            onClick={() => setPlacement('promotional_banner')}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              placement === 'promotional_banner'
                ? 'bg-[#C65A28] text-white shadow-xs'
                : 'text-[#5F5A54] hover:text-[#3A2418]'
            }`}
          >
            Campaign Banner (Mid-Page)
          </button>
          <button
            type="button"
            onClick={() => setPlacement('footer_promotions')}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              placement === 'footer_promotions'
                ? 'bg-[#C65A28] text-white shadow-xs'
                : 'text-[#5F5A54] hover:text-[#3A2418]'
            }`}
          >
            Pre-Footer Banners (Before Footer)
          </button>
        </div>

        <button
          type="button"
          onClick={handleAdd}
          className="bg-[#C65A28] text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-[#b04f22] flex items-center gap-2 transition-colors"
        >
          <Plus className="w-4 h-4" />
          {isPreFooter
            ? 'Add Pre-Footer Banner'
            : isCampaignBanner
              ? 'Add Campaign Banner'
              : 'Add Hero Banner'}
        </button>
      </div>

      <div>
        <h2 className="text-lg font-bold text-[#3A2418]">
          {isPreFooter
            ? 'Pre-Footer Banners'
            : isCampaignBanner
              ? 'Campaign Banners'
              : 'Hero Banners'}
        </h2>
        <p className="text-xs sm:text-sm text-[#5F5A54] mt-0.5">
          {isPreFooter
            ? 'Displayed right before Electronics Zone. Separate versions: 1920 × 443 px (4.33:1) for Desktop and 750 × 1000 px (3:4) for Mobile.'
            : isCampaignBanner
              ? 'Displayed between Featured Products and Flash Sales. Recommended: 1200 × 400 px (Desktop) / 600 × 400 px (Mobile).'
              : 'Displayed in the main hero carousel at the top of the homepage. Recommended: 1920 × 600 px (Desktop) / 750 × 1000 px (Mobile).'}
        </p>
      </div>

      {/* Compact Banner Dimensions Guide */}
      <details className="rounded-xl border border-[#E8DCC9] bg-[#FAF5EC]/70">
        <summary className="px-4 py-2.5 text-xs font-bold text-[#3A2418] cursor-pointer select-none">
          Recommended Banner Dimensions Guide
        </summary>
        <div className="overflow-x-auto px-4 pb-3">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E8DCC9] text-[#5F5A54]">
                <th className="py-1.5 pr-3 font-semibold">Banner Type</th>
                <th className="py-1.5 pr-3 font-semibold">Desktop (px)</th>
                <th className="py-1.5 pr-3 font-semibold">Mobile (px)</th>
                <th className="py-1.5 font-semibold">Aspect Ratio</th>
              </tr>
            </thead>
            <tbody className="text-[#3A2418] divide-y divide-[#E8DCC9]/60">
              {BANNER_SPECS_LIST.map((spec) => (
                <tr key={spec.id}>
                  <td className="py-1.5 pr-3 font-medium">{spec.label}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{spec.desktopPx}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{spec.mobilePx}</td>
                  <td className="py-1.5 text-[#5F5A54]">{spec.aspectRatioLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      {loading ? (
        <div className="py-10 text-center text-sm text-[#5F5A54]">Loading banners...</div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={banners.map(b => b.id)} strategy={verticalListSortingStrategy}>
            <div className="space-y-4">
              {banners.map((banner) => (
                <SortableBannerItem
                  key={banner.id}
                  banner={banner}
                  placement={placement}
                  isEditing={isEditing}
                  editForm={editForm}
                  setEditForm={setEditForm}
                  setIsEditing={setIsEditing}
                  handleSaveEdit={handleSaveEdit}
                  handleDelete={handleDelete}
                  toggleActive={toggleActive}
                />
              ))}
              {banners.length === 0 && (
                <div className="text-center py-12 bg-[#FAF5EC] rounded-xl border border-dashed border-[#E8DCC9]">
                  <h3 className="text-base font-semibold text-[#3A2418] mb-1">
                    {isPreFooter
                      ? 'No pre-footer banners yet'
                      : isCampaignBanner
                        ? 'No campaign banners yet'
                        : 'No hero banners'}
                  </h3>
                  <p className="text-sm text-[#5F5A54]">
                    {isPreFooter
                      ? 'Click "Add Pre-Footer Banner" above to place promotional banners right before the footer.'
                      : isCampaignBanner
                        ? 'Click "Add Campaign Banner" above to place a campaign banner between Featured Products and Flash Sales.'
                        : 'Add a banner to display on the homepage slider.'}
                  </p>
                </div>
              )}
            </div>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}
