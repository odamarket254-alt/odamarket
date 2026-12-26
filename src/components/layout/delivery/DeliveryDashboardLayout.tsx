import { useState, useEffect, useCallback, useRef } from "react";
import { Outlet, Navigate, Link, useLocation } from "react-router-dom";
import { useAuthStore } from "../../../store/useAuthStore";
import { supabase } from "../../../lib/supabase";
import { cn } from "../../../lib/utils";
import { Logo } from "../../ui/Logo";
import {
  LayoutDashboard,
  ShieldCheck,
  Package,
  CheckCircle2,
  History,
  UserCheck,
  LogOut,
  Menu,
  X,
  MapPin,
  Loader2,
  AlertTriangle
} from "lucide-react";

export interface DeliveryPersonnelData {
  id: string;
  userId: string;
  fullName: string;
  email: string;
  phone: string | null;
  employeeCode: string | null;
  status: "pending_approval" | "active" | "inactive" | "suspended";
  isApproved: boolean;
  pickupPointId: string | null;
  pickupPoint: {
    id: string;
    name: string;
    code: string;
    city: string;
    address: string;
    phone?: string | null;
    operating_hours?: string | null;
    is_active: boolean;
  } | null;
}

export interface DeliveryOverviewData {
  stats: {
    totalAssigned: number;
    pendingCollections: number;
    collectedParcels: number;
    awaitingPickup: number;
  };
  recentActivities: any[];
}

export interface DeliveryOutletContext {
  personnel: DeliveryPersonnelData | null;
  loadingPersonnel: boolean;
  personnelError: string | null;
  overview: DeliveryOverviewData | null;
  overviewError: string | null;
  isRefreshingBootstrap: boolean;
  liveVersion: number;
  refreshPersonnel: () => Promise<void>;
  refreshOverview: () => Promise<void>;
  notifyLiveUpdate: () => void;
}

const DELIVERY_BOOTSTRAP_CACHE_PREFIX = "oda_delivery_bootstrap_v1:";

function readDeliveryBootstrapCache(userId?: string): {
  personnel: DeliveryPersonnelData;
  overview: DeliveryOverviewData | null;
} | null {
  try {
    if (typeof window === "undefined" || !userId) return null;
    const raw = window.sessionStorage.getItem(`${DELIVERY_BOOTSTRAP_CACHE_PREFIX}${userId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const NAV_ITEMS = [
  { label: "Dashboard Overview", shortLabel: "Overview", path: "/delivery/dashboard", icon: LayoutDashboard, exact: true },
  { label: "Verify Order / Parcel", shortLabel: "Verify", path: "/delivery/dashboard/verify", icon: ShieldCheck },
  { label: "Pending Collections", shortLabel: "Pending", path: "/delivery/dashboard/pending", icon: Package },
  { label: "Collected Parcels", shortLabel: "Collected", path: "/delivery/dashboard/collected", icon: CheckCircle2 },
  { label: "Collection History", shortLabel: "History", path: "/delivery/dashboard/history", icon: History },
  { label: "Profile & Settings", shortLabel: "Profile", path: "/delivery/dashboard/profile", icon: UserCheck }
];

export default function DeliveryDashboardLayout() {
  const { user, profile, isLoading: authLoading, pendingOtpChallenge, signOut } = useAuthStore();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const initialCache = readDeliveryBootstrapCache(user?.id);
  const [personnel, setPersonnel] = useState<DeliveryPersonnelData | null>(initialCache?.personnel || null);
  const [overview, setOverview] = useState<DeliveryOverviewData | null>(initialCache?.overview || null);
  const [loadingPersonnel, setLoadingPersonnel] = useState(!initialCache?.personnel);
  const [isRefreshingBootstrap, setIsRefreshingBootstrap] = useState(false);
  const [personnelError, setPersonnelError] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [liveVersion, setLiveVersion] = useState(0);
  const lastAutoSyncAtRef = useRef<number>(0);
  const bootstrappedUserIdRef = useRef<string | null>(null);
  const lastBootstrapSnapshotRef = useRef<string>(
    initialCache ? JSON.stringify({ personnel: initialCache.personnel, overview: initialCache.overview || null }) : ""
  );

  const loadBootstrap = useCallback(async (opts?: { silent?: boolean; manual?: boolean }) => {
    const cached = readDeliveryBootstrapCache(user?.id);
    if (!cached && !opts?.silent) {
      setLoadingPersonnel(true);
    } else if (opts?.manual) {
      setIsRefreshingBootstrap(true);
    }
    setPersonnelError(null);
    setOverviewError(null);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setPersonnelError("Your session has expired. Please sign in again.");
        setLoadingPersonnel(false);
        if (opts?.manual) setIsRefreshingBootstrap(false);
        return;
      }

      const res = await fetch("/api/delivery/bootstrap", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store"
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setPersonnelError(json?.error || "Unable to verify delivery personnel access.");
        setPersonnel(null);
        setOverview(null);
        lastBootstrapSnapshotRef.current = "";
        if (res.status === 401 || res.status === 403) {
          try {
            if (typeof window !== "undefined" && user?.id) {
              window.sessionStorage.removeItem(`${DELIVERY_BOOTSTRAP_CACHE_PREFIX}${user.id}`);
            }
          } catch {
            // Ignore storage errors
          }
        }
      } else {
        const nextOverview: DeliveryOverviewData | null = json.overview
          ? {
              stats: json.overview.stats,
              recentActivities: json.overview.recentActivities || []
            }
          : null;
        const snapshot = JSON.stringify({ personnel: json.personnel, overview: nextOverview });
        if (snapshot !== lastBootstrapSnapshotRef.current) {
          lastBootstrapSnapshotRef.current = snapshot;
          setPersonnel(json.personnel);
          setOverview(nextOverview);
          try {
            if (typeof window !== "undefined" && user?.id) {
              window.sessionStorage.setItem(
                `${DELIVERY_BOOTSTRAP_CACHE_PREFIX}${user.id}`,
                snapshot
              );
            }
          } catch {
            // Ignore quota errors
          }
        }
        setOverviewError(json.overviewError || null);
      }
    } catch {
      if (!cached) {
        setPersonnelError("Could not connect to server to verify delivery credentials.");
      }
    } finally {
      setLoadingPersonnel(false);
      if (opts?.manual) {
        setIsRefreshingBootstrap(false);
      }
    }
  }, [user?.id]);

  const refreshOverviewOnly = useCallback(async () => {
    await loadBootstrap({ silent: true, manual: true });
    setLiveVersion((v) => v + 1);
  }, [loadBootstrap]);

  const triggerLiveSync = useCallback((opts?: { force?: boolean; bumpChildren?: boolean }) => {
    const now = Date.now();
    if (!opts?.force && now - lastAutoSyncAtRef.current < 2000) {
      return;
    }
    lastAutoSyncAtRef.current = now;
    void loadBootstrap({ silent: true });
    if (opts?.bumpChildren !== false) {
      setLiveVersion((v) => v + 1);
    }
  }, [loadBootstrap]);

  const notifyLiveUpdate = useCallback(() => {
    triggerLiveSync({ force: true, bumpChildren: true });
  }, [triggerLiveSync]);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!user?.id || profile?.role !== "delivery_personnel" || pendingOtpChallenge) {
      bootstrappedUserIdRef.current = null;
      return;
    }
    if (bootstrappedUserIdRef.current === user.id) {
      return;
    }
    bootstrappedUserIdRef.current = user.id;
    void loadBootstrap({ silent: Boolean(readDeliveryBootstrapCache(user.id)) });
  }, [user?.id, profile?.role, pendingOtpChallenge, loadBootstrap]);

  // Event-driven Realtime updates only (no periodic polling / focus reload loops)
  useEffect(() => {
    if (!user?.id || profile?.role !== "delivery_personnel" || pendingOtpChallenge) {
      return;
    }

    const pickupPointId = personnel?.pickupPointId || null;
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let hasSubscribedOnce = false;
    let needsReconnectResync = false;
    let lastHiddenAt = 0;
    const activeChannels: any[] = [];

    // 1. Watch own delivery_personnel row for hub reassignments / approval / suspension changes
    const personnelChannel = supabase
      .channel(`dp-profile-${user.id}-${uniqueSuffix}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "delivery_personnel",
          filter: `user_id=eq.${user.id}`
        },
        () => {
          triggerLiveSync({ force: true, bumpChildren: true });
        }
      )
      .subscribe();
    activeChannels.push(personnelChannel);

    // 2. Watch assigned pickup hub broadcast & Postgres table updates
    if (pickupPointId) {
      const hubBroadcastChannel = supabase
        .channel(`delivery-hub:${pickupPointId}`)
        .on("broadcast", { event: "hub_update" }, () => {
          triggerLiveSync({ bumpChildren: true });
        })
        .subscribe((status: string) => {
          if (status === "SUBSCRIBED") {
            if (hasSubscribedOnce && needsReconnectResync) {
              needsReconnectResync = false;
              triggerLiveSync({ bumpChildren: true });
            }
            hasSubscribedOnce = true;
          } else if (hasSubscribedOnce && (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED")) {
            needsReconnectResync = true;
          }
        });
      activeChannels.push(hubBroadcastChannel);

      const hubDbChannel = supabase
        .channel(`delivery-hub-db-${pickupPointId}-${uniqueSuffix}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "orders",
            filter: `pickup_point_id=eq.${pickupPointId}`
          },
          () => {
            triggerLiveSync({ bumpChildren: true });
          }
        )
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "parcel_collection_audits",
            filter: `pickup_point_id=eq.${pickupPointId}`
          },
          () => {
            triggerLiveSync({ bumpChildren: true });
          }
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "third_party_collection_authorizations",
            filter: `pickup_point_id=eq.${pickupPointId}`
          },
          () => {
            triggerLiveSync({ bumpChildren: true });
          }
        )
        .subscribe();
      activeChannels.push(hubDbChannel);
    }

    const handleVisibleResync = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") {
        lastHiddenAt = Date.now();
      } else if (document.visibilityState === "visible" && lastHiddenAt > 0) {
        const awayMs = Date.now() - lastHiddenAt;
        lastHiddenAt = 0;
        if (awayMs >= 120_000) {
          triggerLiveSync({ bumpChildren: true });
        }
      }
    };

    const handleOnline = () => triggerLiveSync({ force: true, bumpChildren: true });

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibleResync);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", handleOnline);
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibleResync);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("online", handleOnline);
      }
      for (const ch of activeChannels) {
        void supabase.removeChannel(ch);
      }
    };
  }, [user?.id, profile?.role, pendingOtpChallenge, personnel?.pickupPointId, triggerLiveSync]);

  if ((authLoading || (!profile && user)) && !pendingOtpChallenge) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-[#FAF5EC]">
        <Loader2 className="h-8 w-8 animate-spin text-[#C65A28]" />
      </div>
    );
  }

  if (!user || !profile || pendingOtpChallenge) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (profile.role !== "delivery_personnel") {
    return <Navigate to="/dashboard" replace />;
  }

  const handleSignOut = async () => {
    signOut();
    await supabase.auth.signOut().catch(() => {});
  };

  const isActivePath = (path: string, exact?: boolean) =>
    exact ? location.pathname === path : location.pathname.startsWith(path);

  return (
    <div className="min-h-[100dvh] bg-[#FAF5EC] text-[#3A2418] flex flex-col md:flex-row font-sans">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:sticky md:top-0 md:h-[100dvh] bg-[#FFFDF8] border-r border-[#E8DCC9] shrink-0">
        <div className="p-5 border-b border-[#E8DCC9] flex items-center justify-between">
          <Link to="/delivery/dashboard" className="flex items-center gap-2">
            <Logo className="w-28" />
          </Link>
        </div>

        <div className="px-5 py-4 border-b border-[#E8DCC9] bg-[#FAF5EC]/60">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            Pickup Attendant
          </p>
          <p className="text-sm font-semibold text-[#3A2418] truncate mt-0.5">
            {personnel?.fullName || profile.full_name || profile.email}
          </p>
          {personnel?.pickupPoint ? (
            <div className="mt-2 flex items-start gap-1.5 text-xs text-[#5F5A54]">
              <MapPin className="w-3.5 h-3.5 text-[#C65A28] shrink-0 mt-0.5" />
              <span className="leading-snug font-medium text-[#3A2418]">
                {personnel.pickupPoint.name} · <span className="font-mono text-[11px] text-[#8B857D]">{personnel.pickupPoint.code}</span>
              </span>
            </div>
          ) : (
            <p className="mt-1.5 text-xs text-[#B45309]">No pickup hub assigned</p>
          )}
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isActivePath(item.path, item.exact);
            return (
              <Link
                key={item.path}
                to={item.path}
                className={cn(
                  "flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap",
                  active
                    ? "bg-[#C65A28] text-white"
                    : "text-[#5F5A54] hover:bg-[#FAF5EC] hover:text-[#3A2418]"
                )}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#E8DCC9]">
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-sm font-medium text-[#5F5A54] hover:bg-[#FEF2F2] hover:text-[#B91C1C] transition-colors"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="md:hidden sticky top-0 z-30 bg-[#FFFDF8] border-b border-[#E8DCC9] px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle delivery navigation"
            className="p-2 -ml-1 rounded-lg border border-[#E8DCC9] text-[#3A2418] hover:bg-[#FAF5EC]"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <div className="min-w-0">
            <p className="text-xs font-bold tracking-tight text-[#C65A28] uppercase">ODA Delivery Panel</p>
            <p className="text-xs text-[#5F5A54] truncate">
              {personnel?.pickupPoint?.name || "Parcel Collection"}
            </p>
          </div>
        </div>
        <Link
          to="/delivery/dashboard/verify"
          className="px-3 py-2 rounded-lg bg-[#C65A28] text-white text-xs font-semibold shrink-0"
        >
          Verify Parcel
        </Link>
      </header>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed inset-0 z-40 bg-black/40" onClick={() => setMobileMenuOpen(false)}>
          <div
            className="w-72 max-w-[85vw] h-full bg-[#FFFDF8] border-r border-[#E8DCC9] p-4 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-[#E8DCC9]">
              <Logo className="w-24" />
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-lg text-[#5F5A54]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="py-3 border-b border-[#E8DCC9] text-xs">
              <p className="font-semibold text-[#3A2418]">{personnel?.fullName || profile.email}</p>
              <p className="text-[#5F5A54] mt-0.5">{personnel?.pickupPoint?.name || "No hub assigned"}</p>
            </div>
            <nav className="flex-1 py-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isActivePath(item.path, item.exact);
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
                      active ? "bg-[#C65A28] text-white" : "text-[#5F5A54] hover:bg-[#FAF5EC]"
                    )}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
            <button
              type="button"
              onClick={handleSignOut}
              className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium text-[#B91C1C] bg-[#FEF2F2]"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 min-w-0 pb-20 md:pb-8">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {personnelError ? (
            <div className="bg-[#FFFDF8] border border-[#FECACA] rounded-xl p-6 text-center max-w-lg mx-auto my-8">
              <AlertTriangle className="w-8 h-8 text-[#DC2626] mx-auto mb-3" />
              <h2 className="text-lg font-bold text-[#3A2418]">Delivery Access Unavailable</h2>
              <p className="text-sm text-[#5F5A54] mt-1">{personnelError}</p>
              <div className="mt-5 flex justify-center gap-3">
                <button
                  type="button"
                  onClick={() => loadBootstrap()}
                  className="px-4 py-2 rounded-lg bg-[#C65A28] text-white text-sm font-semibold"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-4 py-2 rounded-lg border border-[#E8DCC9] text-sm font-medium text-[#3A2418]"
                >
                  Sign Out
                </button>
              </div>
            </div>
          ) : (
            <Outlet
              context={{
                personnel,
                loadingPersonnel,
                personnelError,
                overview,
                overviewError,
                isRefreshingBootstrap,
                liveVersion,
                refreshPersonnel: () => loadBootstrap({ silent: true }),
                refreshOverview: refreshOverviewOnly,
                notifyLiveUpdate
              } satisfies DeliveryOutletContext}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-[#FFFDF8] border-t border-[#E8DCC9] grid grid-cols-5 h-16">
        {NAV_ITEMS.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active = isActivePath(item.path, item.exact);
          return (
            <Link
              key={item.path}
              to={item.path}
              className={cn(
                "flex flex-col items-center justify-center gap-1 text-[11px] font-medium",
                active ? "text-[#C65A28]" : "text-[#5F5A54]"
              )}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate">{item.shortLabel}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
