/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { Toaster } from "./components/ui/Sonner";
import { useEffect, Suspense, lazy, type ComponentType, type LazyExoticComponent } from "react";
import { applySeoMeta } from "./lib/seo";
import { buildCanonicalUrl, isPrivateOrExcludedPath, SITE_NAME } from "./lib/seoConfig";
import { supabase } from "./lib/supabase";
import { useAuthStore, loadStoredPendingOtpChallenge } from "./store/useAuthStore";
import { Loader2 } from "lucide-react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { CookieConsent } from "./components/ui/CookieConsent";
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from './context/LanguageContext';
import { Analytics } from "@vercel/analytics/react";
import { CUSTOMER_MESSAGES, logClientDeveloperError } from "./lib/errorHandling";
import { notify } from "./lib/notify";

const queryClient = new QueryClient();

// Layouts
import { Logo } from "./components/ui/Logo";
import RootLayout from "./components/layout/RootLayout";
import DashboardLayout from "./components/layout/DashboardLayout";
import AdminDashboardLayout from "./components/layout/admin/AdminDashboardLayout";
import DeliveryDashboardLayout from "./components/layout/delivery/DeliveryDashboardLayout";
import RoleRedirect from "./components/layout/RoleRedirect";
import ProtectedRoute from "./components/layout/ProtectedRoute";

function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await factory();
    } catch (firstError: any) {
      // Brief pause and single retry for transient dev-server restarts or network blips
      await new Promise((resolve) => setTimeout(resolve, 350));
      try {
        return await factory();
      } catch (retryError: any) {
        const msg = String(retryError?.message || firstError?.message || "");
        const isDynamicImportError =
          msg.includes("Failed to fetch dynamically imported module") ||
          msg.includes("Importing a module script failed") ||
          msg.includes("error loading dynamically imported module");

        if (isDynamicImportError && typeof window !== "undefined") {
          try {
            const reloadKey = "oda_chunk_reload_ts";
            const lastReload = Number(window.sessionStorage.getItem(reloadKey) || "0");
            const now = Date.now();
            if (!lastReload || now - lastReload > 10000) {
              window.sessionStorage.setItem(reloadKey, String(now));
              window.location.reload();
              return new Promise<{ default: T }>(() => {});
            }
          } catch {
            // Fall through to ErrorBoundary if sessionStorage is unavailable
          }
        }
        throw retryError;
      }
    }
  });
}

// Lazy Loaded Pages
const HomePage = lazyWithRetry(() => import("./pages/HomePage"));
const LoginPage = lazyWithRetry(() => import("./pages/LoginPage"));
const RegisterPage = lazyWithRetry(() => import("./pages/RegisterPage"));
const ForgotPasswordPage = lazyWithRetry(() => import("./pages/ForgotPasswordPage"));
const ResetPasswordPage = lazyWithRetry(() => import("./pages/ResetPasswordPage"));
const ProductsPage = lazyWithRetry(() => import("./pages/ProductsPage"));
const ProductDetailsPage = lazyWithRetry(() => import("./pages/ProductDetailsPage"));
const ContactPage = lazyWithRetry(() => import("./pages/ContactPage"));
const CookiePolicyPage = lazyWithRetry(() => import("./pages/CookiePolicyPage"));
const TermsAndConditionsPage = lazyWithRetry(() => import("./pages/TermsAndConditionsPage"));
const CartPage = lazyWithRetry(() => import("./pages/CartPage"));
const WishlistPage = lazyWithRetry(() => import("./pages/WishlistPage"));
const TrackOrderPage = lazyWithRetry(() => import("./pages/TrackOrderPage"));
const HelpCenterPage = lazyWithRetry(() => import("./pages/HelpCenterPage"));
const StoreLocatorPage = lazyWithRetry(() => import("./pages/StoreLocatorPage"));
const CheckoutPage = lazyWithRetry(() => import("./pages/CheckoutPage"));
const CategoriesPage = lazyWithRetry(() => import("./pages/CategoriesPage"));
const NotificationsPage = lazyWithRetry(() => import("./pages/NotificationsPage"));

// Lazy Loaded Dashboard Pages
const BuyerDashboardHome = lazyWithRetry(() => import("./pages/dashboard/BuyerDashboardHome").then(m => ({ default: m.BuyerDashboardHome })));
const OrdersPage = lazyWithRetry(() => import("./pages/dashboard/OrdersPage"));
const AdminSupportPage = lazyWithRetry(() => import("./pages/dashboard/AdminSupportPage"));
const CustomerTicketTrackingPage = lazyWithRetry(() => import("./pages/CustomerTicketTrackingPage"));
const CustomerTicketDetailsPage = lazyWithRetry(() => import("./pages/CustomerTicketDetailsPage"));
const AdminProductsPage = lazyWithRetry(() => import("./pages/admin/AdminProductsPage"));
const AdminProductFormPage = lazyWithRetry(() => import("./pages/admin/AdminProductFormPage"));
const AdminWholesaleProductsPage = lazyWithRetry(() => import("./pages/admin/AdminWholesaleProductsPage"));
const AdminWholesaleProductFormPage = lazyWithRetry(() => import("./pages/admin/AdminWholesaleProductFormPage"));
const SettingsPage = lazyWithRetry(() => import("./pages/dashboard/SettingsPage"));
const PaymentMethodsPage = lazyWithRetry(() => import("./pages/dashboard/PaymentMethodsPage"));
const WhatsAppOrderingPage = lazyWithRetry(() => import("./pages/dashboard/WhatsAppOrderingPage"));
const DeliveryAddressesPage = lazyWithRetry(() => import("./pages/dashboard/DeliveryAddressesPage"));
const RewardsPage = lazyWithRetry(() => import("./pages/dashboard/RewardsPage"));

const AdminSettingsPage = lazyWithRetry(() => import("./pages/admin/AdminSettingsPage"));
const AdminOrdersPage = lazyWithRetry(() => import("./pages/dashboard/AdminOrdersPage"));
const AdminDiscountsPage = lazyWithRetry(() => import("./pages/dashboard/AdminDiscountsPage"));
const UsersPage = lazyWithRetry(() => import("./pages/dashboard/UsersPage"));
const AdminUsersPage = lazyWithRetry(() => import("./pages/admin/AdminUsersPage"));
const AdminCategoriesPage = lazyWithRetry(
  () => import("./pages/dashboard/AdminCategoriesPage"),
);
const AdminStorefrontPage = lazyWithRetry(() => import("./pages/admin/AdminStorefrontPage"));
const AdminDashboardHome = lazyWithRetry(() => import("./pages/admin/AdminDashboardHome"));
const AdminAnalyticsPage = lazyWithRetry(() => import("./pages/admin/AdminAnalyticsPage"));
const AdminSecurityPage = lazyWithRetry(() => import("./pages/admin/AdminSecurityPage"));
const AdminReportsPage = lazyWithRetry(() => import("./pages/admin/AdminReportsPage"));
const AdminAIPage = lazyWithRetry(() => import("./pages/admin/AdminAIPage"));
const AdminContentPage = lazyWithRetry(() => import("./pages/admin/AdminContentPage"));
const AdminMarketingPage = lazyWithRetry(() => import("./pages/admin/AdminMarketingPage"));
const AdminBrandsPage = lazyWithRetry(() => import("./pages/admin/AdminBrandsPage"));
const AdminInventoryPage = lazyWithRetry(() => import("./pages/admin/AdminInventoryPage"));
const AdminReviewsPage = lazyWithRetry(() => import("./pages/admin/AdminReviewsPage"));
const AdminMediaPage = lazyWithRetry(() => import("./pages/admin/AdminMediaPage"));
const AdminStoragePage = lazyWithRetry(() => import("./pages/admin/AdminStoragePage"));
const AdminNotificationsPage = lazyWithRetry(() => import("./pages/admin/AdminNotificationsPage"));
const AdminDeveloperPage = lazyWithRetry(() => import("./pages/admin/AdminDeveloperPage"));
const AdminAuditPage = lazyWithRetry(() => import("./pages/admin/AdminAuditPage"));
const AdminDeliveryPersonnelPage = lazyWithRetry(() => import("./pages/admin/AdminDeliveryPersonnelPage"));
const AdminStaffPage = lazyWithRetry(() => import("./pages/admin/AdminStaffPage"));
const AdminFinancePage = lazyWithRetry(() => import("./pages/admin/AdminFinancePage"));
const AdminDeliveriesPage = lazyWithRetry(() => import("./pages/admin/AdminDeliveriesPage"));
const AdminFlashSalesPage = lazyWithRetry(() => import("./pages/admin/AdminFlashSalesPage"));

// Lazy Loaded Delivery Personnel Panel Views
const DeliveryOverviewView = lazyWithRetry(() => import("./pages/delivery/DeliveryPanelViews").then(m => ({ default: m.DeliveryOverviewView })));
const DeliveryVerifyView = lazyWithRetry(() => import("./pages/delivery/DeliveryPanelViews").then(m => ({ default: m.DeliveryVerifyView })));
const DeliveryOrdersListView = lazyWithRetry(() => import("./pages/delivery/DeliveryPanelViews").then(m => ({ default: m.DeliveryOrdersListView })));
const DeliveryHistoryView = lazyWithRetry(() => import("./pages/delivery/DeliveryPanelViews").then(m => ({ default: m.DeliveryHistoryView })));
const DeliveryProfileView = lazyWithRetry(() => import("./pages/delivery/DeliveryPanelViews").then(m => ({ default: m.DeliveryProfileView })));
const ThirdPartyAuthorizationPage = lazyWithRetry(() => import("./pages/delivery/ThirdPartyAuthorizationPage"));

function LoadingFallback() {
  return (
    <div className="h-screen w-full flex flex-col items-center justify-center bg-[#F8F9FB]">
      <Logo className="w-[140px] md:w-[160px] animate-pulse" />
    </div>
  );
}

function RouteSeoGuard() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (isPrivateOrExcludedPath(pathname)) {
      applySeoMeta({
        title: `${SITE_NAME} | Online Supermarket Kenya`,
        description: "ODA Market Kenya online customer portal and checkout.",
        canonical: buildCanonicalUrl(pathname),
        robots: "noindex, nofollow",
        schemas: [],
      });
    }
  }, [pathname]);
  return null;
}

export default function App() {
  const { setUser, setProfile, setLoading, setPendingOtpChallenge } = useAuthStore();

  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === "oda_pending_login_otp") {
        const latestChallenge = loadStoredPendingOtpChallenge();
        setPendingOtpChallenge(latestChallenge);
      }
    };
    window.addEventListener("storage", handleStorageChange);

    const handleOffline = () => {
      notify.warning(CUSTOMER_MESSAGES.network, { id: "oda-network-status", duration: 6000 });
    };
    const handleOnline = () => {
      notify.success("You are back online.", { id: "oda-network-status", duration: 3000 });
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    let activeProfileFetch: { userId: string; promise: Promise<void> } | null = null;

    const hydrateCachedProfileIfAvailable = (sessionUser: any): boolean => {
      try {
        if (typeof window === "undefined" || !sessionUser?.id) return false;
        const cachedRaw = window.sessionStorage.getItem(`oda_cached_profile_v1:${sessionUser.id}`);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (parsed && parsed.id === sessionUser.id && parsed.role) {
            setProfile(parsed);
            setLoading(false);
            return true;
          }
        }
        if (sessionUser?.app_metadata?.role === "delivery_personnel" || sessionUser?.user_metadata?.role === "delivery_personnel") {
          setProfile({
            id: sessionUser.id,
            email: sessionUser.email || "",
            full_name: sessionUser.user_metadata?.full_name || "",
            role: "delivery_personnel",
          } as any);
          setLoading(false);
          return true;
        }
      } catch {
        // Ignore storage errors
      }
      return false;
    };

    const runProfileFetch = (userId: string, sessionUser?: any) => {
      if (activeProfileFetch && activeProfileFetch.userId === userId) {
        return activeProfileFetch.promise;
      }
      const p = fetchProfile(userId, 3, sessionUser).finally(() => {
        if (activeProfileFetch?.userId === userId) {
          activeProfileFetch = null;
        }
      });
      activeProfileFetch = { userId, promise: p };
      return p;
    };

    const initSession = async () => {
      try {
        const activeChallenge = loadStoredPendingOtpChallenge();
        setPendingOtpChallenge(activeChallenge);

        if (activeChallenge) {
          // Do not expose any authenticated session while an OTP challenge is pending
          setUser(null);
          setProfile(null);
          setLoading(false);
          return;
        }

        const { data: { session }, error } = await supabase.auth.getSession();
        if (error) {
          const norm = logClientDeveloperError(error, { operation: "session" });
          if (norm.isSessionExpired || error.message.includes("Refresh Token") || error.message.includes("refresh_token")) {
            await supabase.auth.signOut().catch(() => {});
          }
        }
        setUser(session?.user ?? null);
        if (session?.user) {
          if (session.user.app_metadata?.is_deleted || session.user.user_metadata?.is_deleted) {
            await supabase.auth.signOut().catch(() => {});
            setUser(null);
            setProfile(null);
            setLoading(false);
            return;
          }
          const hadCache = hydrateCachedProfileIfAvailable(session.user);
          if (!hadCache) setLoading(true);
          void runProfileFetch(session.user.id, session.user);
        } else {
          setLoading(false);
        }
      } catch (e) {
        logClientDeveloperError(e, { operation: "session" });
        setLoading(false);
      }
    };
    initSession();

    // Listen for changes on auth state (logged in, signed out, etc.)
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      const activeChallenge = loadStoredPendingOtpChallenge();
      if (activeChallenge) {
        setUser(null);
        setProfile(null);
        setLoading(false);
        return;
      }
      const currentState = useAuthStore.getState();
      const sameUser = Boolean(session?.user?.id && currentState.user?.id === session.user.id);
      if (!(event === "TOKEN_REFRESHED" && sameUser && currentState.profile)) {
        setUser(session?.user ?? null);
      }
      if (session?.user) {
        if (event === "INITIAL_SESSION" && activeProfileFetch?.userId === session.user.id) {
          return;
        }
        if (event === "TOKEN_REFRESHED" && sameUser && currentState.profile) {
          return;
        }
        const hadCache = (sameUser && Boolean(currentState.profile)) || hydrateCachedProfileIfAvailable(session.user);
        if (!hadCache) setLoading(true);
        void runProfileFetch(session.user.id, session.user);
      } else {
        setProfile(null);
        setLoading(false);
      }
    });

    return () => {
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      subscription.unsubscribe();
    };
  }, []);

  const fetchProfile = async (userId: string, retries = 3, sessionUser?: any): Promise<void> => {
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select('*')
        .eq("id", userId)
        .maybeSingle();

      if (error && retries > 0 && error.code === "PGRST116") {
        await new Promise((r) => setTimeout(r, 400));
        return fetchProfile(userId, retries - 1, sessionUser);
      }

      let profileRow: any = !error ? data : null;
      let unresolvedError: any = error;

      if (error) {
        try {
          const { data: sessionRes } = await supabase.auth.getSession();
          const accessToken = sessionRes?.session?.access_token;
          if (accessToken) {
            const fallbackRes = await fetch("/api/auth/me-profile", {
              headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (fallbackRes.ok) {
              const fallbackPayload = await fallbackRes.json().catch(() => null);
              if (fallbackPayload?.success && fallbackPayload?.profile) {
                profileRow = fallbackPayload.profile;
                unresolvedError = null;
              }
            }
          }
        } catch {
          // Keep original error to log below if fallback fails
        }
      }

      if (unresolvedError) {
        logClientDeveloperError(unresolvedError, { operation: "session" });
      }

      const activeSessionUser = sessionUser || useAuthStore.getState().user;
      const isDeliveryMeta =
        activeSessionUser?.app_metadata?.role === "delivery_personnel" ||
        activeSessionUser?.user_metadata?.role === "delivery_personnel";

      let resolvedProfile: any = null;
      if (profileRow) {
        const normalizedRole =
          profileRow.role === "supplier"
            ? "seller"
            : profileRow.role === "delivery_personnel" || isDeliveryMeta
              ? "delivery_personnel"
              : profileRow.role;
        resolvedProfile = { ...profileRow, role: normalizedRole };
      } else if (isDeliveryMeta) {
        resolvedProfile = {
          id: userId,
          email: activeSessionUser?.email || "",
          full_name: activeSessionUser?.user_metadata?.full_name || "",
          role: "delivery_personnel",
        };
      }

      if (resolvedProfile) {
        const existingProfile = useAuthStore.getState().profile;
        const serializedNext = JSON.stringify(resolvedProfile);
        const serializedPrev = existingProfile ? JSON.stringify(existingProfile) : "";
        if (serializedNext !== serializedPrev) {
          setProfile(resolvedProfile);
        }
        try {
          if (typeof window !== "undefined") {
            window.sessionStorage.setItem(`oda_cached_profile_v1:${userId}`, serializedNext);
          }
        } catch {
          // Ignore storage quota issues
        }
      }

      setLoading(false);
    } catch (e) {
      logClientDeveloperError(e, { operation: "session" });
      setLoading(false);
    }
  };

  return (
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <BrowserRouter>
          <RouteSeoGuard />
          <ErrorBoundary>
        <Suspense fallback={<LoadingFallback />}>
          <Routes>
            <Route element={<RootLayout />}>
              <Route path="/" element={<HomePage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/products" element={<ProductsPage />} />
              <Route path="/products/:id" element={<ProductDetailsPage />} />
              <Route path="/category/:categorySlug" element={<ProductsPage />} />
              <Route path="/categories" element={<CategoriesPage />} />
              <Route path="/cart" element={<CartPage />} />
              <Route path="/wishlist" element={<WishlistPage />} />
              <Route path="/checkout" element={<CheckoutPage />} />
                                                        <Route path="/contact" element={<ContactPage />} />
              <Route path="/track-order" element={<TrackOrderPage />} />
              <Route path="/help-center" element={<HelpCenterPage />} />
              <Route path="/help-center/track" element={<CustomerTicketTrackingPage />} />
              <Route path="/help-center/ticket/:id" element={<CustomerTicketDetailsPage />} />
              <Route path="/store-locator" element={<StoreLocatorPage />} />
              <Route path="/cookie-policy" element={<CookiePolicyPage />} />
              <Route path="/terms-and-conditions" element={<TermsAndConditionsPage />} />
              <Route path="/terms" element={<TermsAndConditionsPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
            </Route>

            {/* Standalone Buyer Email Authorization Route */}
            <Route path="/authorize-collection" element={<ThirdPartyAuthorizationPage />} />

            {/* Role Routing Interceptor */}
            <Route path="/dashboard" element={<RoleRedirect />} />

            {/* Buyer Routes */}
            <Route element={<ProtectedRoute allowedRoles={["buyer", "customer"]} />}>
              <Route path="/buyer/dashboard" element={<DashboardLayout />}>
                <Route index element={<BuyerDashboardHome />} />
                <Route path="orders" element={<OrdersPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="track" element={<TrackOrderPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="payments" element={<PaymentMethodsPage />} />
                <Route path="coupons" element={<RewardsPage />} />
                <Route path="whatsapp-ordering" element={<WhatsAppOrderingPage />} />
                <Route path="addresses" element={<DeliveryAddressesPage />} />
                <Route path="rewards" element={<RewardsPage />} />

              </Route>
            </Route>

            {/* Seller Routes */}
            

            {/* Delivery Personnel Routes */}
            <Route element={<ProtectedRoute allowedRoles={["delivery_personnel"]} />}>
              <Route path="/delivery/dashboard" element={<DeliveryDashboardLayout />}>
                <Route index element={<DeliveryOverviewView />} />
                <Route path="verify" element={<DeliveryVerifyView />} />
                <Route path="pending" element={<DeliveryOrdersListView mode="pending" />} />
                <Route path="collected" element={<DeliveryOrdersListView mode="collected" />} />
                <Route path="history" element={<DeliveryHistoryView />} />
                <Route path="profile" element={<DeliveryProfileView />} />
              </Route>
            </Route>

            {/* Admin Routes */}
            <Route element={<ProtectedRoute allowedRoles={["admin", "super_admin", "manager", "cashier", "warehouse_staff", "moderator", "support_agent", "content_manager"]} />}>
              <Route path="/admin/dashboard" element={<AdminDashboardLayout />}>
                <Route index element={<AdminDashboardHome />} />
                <Route path="customers" element={<AdminUsersPage />} />
                <Route path="wishlists" element={<AdminUsersPage />} />
                <Route path="suppliers" element={<AdminUsersPage />} />
                <Route path="analytics" element={<AdminAnalyticsPage />} />
                <Route path="storefront" element={<AdminStorefrontPage />} />
                <Route path="products" element={<AdminProductsPage />} />
                <Route path="products/:id" element={<AdminProductFormPage />} />
                <Route path="variants" element={<AdminProductsPage />} />
                <Route path="wholesale" element={<AdminWholesaleProductsPage />} />
                <Route path="wholesale/:id" element={<AdminWholesaleProductFormPage />} />
                <Route path="orders" element={<AdminOrdersPage />} />
                <Route path="orders/:orderId" element={<AdminOrdersPage />} />
                <Route path="payments" element={<AdminFinancePage key="finance-payments" defaultTab="payments" />} />
                <Route path="refunds" element={<AdminFinancePage key="finance-refunds" defaultTab="refunds" />} />
                <Route path="deliveries" element={<AdminDeliveriesPage />} />
                <Route path="delivery-personnel" element={<AdminDeliveryPersonnelPage />} />
                <Route path="third-party-collections" element={<AdminDeliveryPersonnelPage defaultTab="third_party" />} />
                <Route path="discounts" element={<AdminDiscountsPage />} />
                <Route path="flash-sales" element={<AdminFlashSalesPage />} />
                <Route path="categories" element={<AdminCategoriesPage />} />
                <Route path="subcategories" element={<AdminCategoriesPage />} />
                <Route path="support" element={<AdminSupportPage />} />
                <Route path="content" element={<AdminContentPage />} />
                <Route path="marketing" element={<AdminMarketingPage />} />
                <Route path="brands" element={<AdminBrandsPage />} />
                <Route path="inventory" element={<AdminInventoryPage />} />
                <Route path="warehouses" element={<AdminInventoryPage />} />
                <Route path="transfers" element={<AdminInventoryPage />} />
                <Route path="adjustments" element={<AdminInventoryPage />} />
                <Route path="purchase-orders" element={<AdminInventoryPage />} />
                <Route path="reviews" element={<AdminReviewsPage />} />
                <Route path="media" element={<AdminMediaPage />} />
                <Route path="reports" element={<AdminReportsPage />} />
                <Route path="finance/revenue" element={<AdminFinancePage key="finance-revenue" defaultTab="revenue" />} />
                <Route path="finance/expenses" element={<AdminFinancePage key="finance-expenses" defaultTab="expenses" />} />
                <Route path="staff/employees" element={<AdminStaffPage key="staff-employees" defaultTab="employees" />} />
                <Route path="staff/roles" element={<AdminStaffPage key="staff-roles" defaultTab="roles" />} />
                <Route path="staff/permissions" element={<AdminStaffPage key="staff-permissions" defaultTab="permissions" />} />
                <Route path="settings" element={<AdminSettingsPage />} />
                <Route path="security" element={<AdminSecurityPage />} />
                <Route path="ai" element={<AdminAIPage />} />
                <Route path="notifications" element={<AdminNotificationsPage />} />
                <Route path="storage" element={<AdminStoragePage />} />
                <Route path="developer" element={<AdminDeveloperPage />} />
                <Route path="audit" element={<AdminAuditPage />} />
              </Route>
            </Route>

            {/* Catch-all route to prevent blank/white screen on unhandled URLs */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
      <Toaster position="top-center" closeButton />
      <CookieConsent />
      <Analytics />
    </BrowserRouter>
    </LanguageProvider>
    </QueryClientProvider>
  );
}
