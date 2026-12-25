import React, { useState, useEffect, useCallback } from "react";
import { supabase } from "../../lib/supabase";
import { notify } from "../../lib/notify";
import {
  Truck,
  MapPin,
  Users,
  ClipboardList,
  Plus,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Ban,
  ShieldAlert,
  Search,
  UserCheck,
  X
} from "lucide-react";

async function getAdminHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
}

function formatKenyaTime(iso?: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-KE", {
      timeZone: "Africa/Nairobi",
      dateStyle: "medium",
      timeStyle: "short"
    });
  } catch {
    return iso;
  }
}

const ADMIN_DELIVERY_CACHE_KEY = "oda_admin_delivery_bootstrap_v1";

function readAdminDeliveryCache(): any | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage.getItem(ADMIN_DELIVERY_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function AdminDeliveryPersonnelPage() {
  const initialCache = readAdminDeliveryCache();

  const [activeTab, setActiveTab] = useState<"personnel" | "hubs" | "orders" | "audits">("personnel");
  const [loading, setLoading] = useState(!initialCache);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [schemaStatus, setSchemaStatus] = useState<{ migrated: boolean; migrationFile?: string } | null>(
    initialCache?.schemaStatus || null
  );

  const [personnel, setPersonnel] = useState<any[]>(initialCache?.personnel || []);
  const [hubs, setHubs] = useState<any[]>(initialCache?.pickupPoints || []);
  const [orders, setOrders] = useState<any[]>(initialCache?.orders || []);
  const [audits, setAudits] = useState<any[]>(initialCache?.audits || []);
  const [attempts, setAttempts] = useState<any[]>(initialCache?.attempts || []);
  const [stats, setStats] = useState(
    initialCache?.stats || {
      assignedCount: 0,
      pendingCollectionsCount: 0,
      collectedCount: 0,
      failedAttemptsCount: 0
    }
  );

  // Create / assign personnel modal/form state
  const [showNewPersonnel, setShowNewPersonnel] = useState(false);
  const [newPers, setNewPers] = useState({
    userId: "",
    fullName: "",
    email: "",
    phone: "",
    password: "",
    pickupPointId: ""
  });
  const [creatingPers, setCreatingPers] = useState(false);
  const [userLookupQuery, setUserLookupQuery] = useState("");
  const [userLookupResults, setUserLookupResults] = useState<any[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [selectedExistingUser, setSelectedExistingUser] = useState<any | null>(null);

  // Create pickup point form state
  const [showNewHub, setShowNewHub] = useState(false);
  const [newHub, setNewHub] = useState({
    name: "",
    code: "",
    city: "Nairobi",
    address: "",
    phone: "",
    operatingHours: "Mon-Sat 8:00 AM - 6:00 PM"
  });
  const [creatingHub, setCreatingHub] = useState(false);

  // Assign order inline selection & Parcel Queue filtering
  const [assignHubMap, setAssignHubMap] = useState<Record<string, string>>({});
  const [assigningOrderId, setAssigningOrderId] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState<"ready_paid" | "paid_awaiting">("ready_paid");
  const [queueSearch, setQueueSearch] = useState("");

  const abortRef = React.useRef<AbortController | null>(null);
  const lastAutoSyncAtRef = React.useRef<number>(0);
  const lastAdminSnapshotRef = React.useRef<string>(
    initialCache
      ? JSON.stringify({
          schemaStatus: initialCache.schemaStatus || null,
          personnel: initialCache.personnel || [],
          pickupPoints: initialCache.pickupPoints || [],
          orders: initialCache.orders || [],
          audits: initialCache.audits || [],
          attempts: initialCache.attempts || [],
          stats: initialCache.stats || null
        })
      : ""
  );

  const loadAllData = useCallback(async (opts?: { silent?: boolean; manual?: boolean }) => {
    if (opts?.manual && abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    const hasExistingData = Boolean(readAdminDeliveryCache());
    if (!hasExistingData && !opts?.silent) {
      setLoading(true);
    } else if (opts?.manual) {
      setIsRefreshing(true);
    }

    try {
      const headers = await getAdminHeaders();
      const res = await fetch("/api/delivery/admin/bootstrap", {
        headers,
        cache: "no-store",
        signal: controller.signal
      });
      const json = await res.json().catch(() => null);
      if (controller.signal.aborted) return;

      if (res.ok && json?.success) {
        const nextPayload = {
          schemaStatus: json.schemaStatus || null,
          personnel: json.personnel || [],
          pickupPoints: json.pickupPoints || [],
          orders: json.orders || [],
          audits: json.audits || [],
          attempts: json.attempts || [],
          stats: json.stats || null
        };
        const snapshot = JSON.stringify(nextPayload);
        if (snapshot !== lastAdminSnapshotRef.current) {
          lastAdminSnapshotRef.current = snapshot;
          if (json.schemaStatus) {
            setSchemaStatus(json.schemaStatus);
          }
          setPersonnel(nextPayload.personnel);
          setHubs(nextPayload.pickupPoints);
          setOrders(nextPayload.orders);
          setAudits(nextPayload.audits);
          setAttempts(nextPayload.attempts);
          if (json.stats) setStats(json.stats);

          try {
            if (typeof window !== "undefined") {
              window.sessionStorage.setItem(ADMIN_DELIVERY_CACHE_KEY, snapshot);
            }
          } catch {
            // Ignore quota errors
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        // Keep cached UI intact on transient blip
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        if (opts?.manual) {
          setIsRefreshing(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    void loadAllData({ silent: Boolean(readAdminDeliveryCache()) });
    return () => {
      abortRef.current?.abort();
    };
  }, [loadAllData]);

  // Event-driven Realtime sync for Admin Delivery Personnel & Parcel Operations (no periodic polling/focus loops)
  useEffect(() => {
    const triggerSilentSync = (force = false) => {
      const now = Date.now();
      if (!force && now - lastAutoSyncAtRef.current < 2000) return;
      lastAutoSyncAtRef.current = now;
      void loadAllData({ silent: true });
    };

    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let lastHiddenAt = 0;

    const broadcastChannel = supabase
      .channel("delivery-admin")
      .on("broadcast", { event: "hub_update" }, () => {
        triggerSilentSync();
      })
      .subscribe();

    const dbChannel = supabase
      .channel(`delivery-admin-db-${uniqueSuffix}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => {
        triggerSilentSync();
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "parcel_collection_audits" }, () => {
        triggerSilentSync();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_personnel" }, () => {
        triggerSilentSync();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "pickup_points" }, () => {
        triggerSilentSync();
      })
      .subscribe();

    const handleVisibleResync = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") {
        lastHiddenAt = Date.now();
      } else if (document.visibilityState === "visible" && lastHiddenAt > 0) {
        const awayMs = Date.now() - lastHiddenAt;
        lastHiddenAt = 0;
        if (awayMs >= 120_000) {
          triggerSilentSync();
        }
      }
    };
    const handleOnline = () => triggerSilentSync(true);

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
      void supabase.removeChannel(broadcastChannel);
      void supabase.removeChannel(dbChannel);
    };
  }, [loadAllData]);

  useEffect(() => {
    if (!showNewPersonnel) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearchingUsers(true);
      try {
        const headers = await getAdminHeaders();
        const params = new URLSearchParams();
        if (userLookupQuery.trim()) params.set("q", userLookupQuery.trim());
        const res = await fetch(`/api/delivery/admin/users/search?${params.toString()}`, { headers });
        const json = await res.json().catch(() => null);
        if (!cancelled && res.ok && json?.success) {
          setUserLookupResults(json.users || []);
        }
      } catch {
        // Ignore transient lookup errors
      } finally {
        if (!cancelled) setSearchingUsers(false);
      }
    }, userLookupQuery.trim() ? 220 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [showNewPersonnel, userLookupQuery]);

  const handleSelectExistingUser = (u: any) => {
    setSelectedExistingUser(u);
    setNewPers((prev) => ({
      ...prev,
      userId: u.id,
      fullName: u.fullName || prev.fullName,
      email: u.email || prev.email,
      phone: u.phone || prev.phone,
      password: "",
      pickupPointId: u.existingPickupPointId || prev.pickupPointId
    }));
  };

  const handleClearExistingSelection = () => {
    setSelectedExistingUser(null);
    setNewPers({
      userId: "",
      fullName: "",
      email: "",
      phone: "",
      password: "",
      pickupPointId: ""
    });
  };

  const handleCreatePersonnel = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = newPers.email.trim();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      notify.error("Please enter a valid email address.");
      return;
    }
    if (newPers.password.trim() && newPers.password.trim().length < 8) {
      notify.error("Password must be at least 8 characters.");
      return;
    }

    setCreatingPers(true);
    try {
      const headers = await getAdminHeaders();
      const res = await fetch("/api/delivery/admin/personnel", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(newPers)
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Failed to assign delivery personnel account.");
      } else {
        notify.success(json.message || "Delivery personnel assigned.");
        setNewPers({ userId: "", fullName: "", email: "", phone: "", password: "", pickupPointId: "" });
        setSelectedExistingUser(null);
        setUserLookupQuery("");
        setShowNewPersonnel(false);
        await loadAllData({ silent: true });
      }
    } finally {
      setCreatingPers(false);
    }
  };

  const handleUpdatePersonnel = async (id: string, payload: Record<string, any>, successMsg: string) => {
    const headers = await getAdminHeaders();
    const res = await fetch(`/api/delivery/admin/personnel/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      notify.error(json?.error || "Failed to update delivery personnel.");
    } else {
      notify.success(successMsg);
      await loadAllData({ silent: true });
    }
  };

  const handleCreateHub = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingHub(true);
    try {
      const headers = await getAdminHeaders();
      const res = await fetch("/api/delivery/admin/pickup-points", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(newHub)
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Failed to create pickup point.");
      } else {
        notify.success("Pickup point added.");
        setNewHub({ name: "", code: "", city: "Nairobi", address: "", phone: "", operatingHours: "Mon-Sat 8:00 AM - 6:00 PM" });
        setShowNewHub(false);
        await loadAllData({ silent: true });
      }
    } finally {
      setCreatingHub(false);
    }
  };

  const handleToggleHub = async (hub: any) => {
    const headers = await getAdminHeaders();
    const res = await fetch(`/api/delivery/admin/pickup-points/${hub.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ isActive: !hub.is_active })
    });
    if (res.ok) {
      notify.success(`Pickup point ${!hub.is_active ? "activated" : "deactivated"}.`);
      await loadAllData({ silent: true });
    }
  };

  const handleAssignOrder = async (order: any, readyForCollection: boolean) => {
    const selectedHubId = assignHubMap[order.id] || order.pickupPointId || hubs[0]?.id;
    if (!selectedHubId) {
      notify.error("Please select a pickup point first.");
      return;
    }
    setAssigningOrderId(order.id);
    try {
      const headers = await getAdminHeaders();
      const res = await fetch("/api/delivery/admin/assign-order", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({
          orderId: order.id,
          pickupPointId: selectedHubId,
          readyForCollection,
          notifyBuyer: readyForCollection
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Failed to assign order.");
      } else {
        notify.success(json.message || "Order updated.");
        await loadAllData({ silent: true });
      }
    } finally {
      setAssigningOrderId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">
            Delivery Personnel &amp; Pickup Operations
          </h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Manage authorized pickup attendants, collection hubs, parcel readiness, and handover audit logs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAllData({ silent: true, manual: true })}
          disabled={isRefreshing}
          className="px-3.5 py-2 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-sm font-medium text-[#3A2418] hover:bg-[#FAF5EC] inline-flex items-center gap-1.5 self-start disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin text-[#C65A28]" : ""}`} />
          <span>{isRefreshing ? "Syncing..." : "Refresh"}</span>
        </button>
      </div>

      {schemaStatus && !schemaStatus.migrated && (
        <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
          <div className="text-sm text-[#92400E]">
            <p className="font-bold">Database Migration Required</p>
            <p className="mt-0.5">
              Apply <code className="font-mono bg-white px-1.5 py-0.5 rounded">{schemaStatus.migrationFile}</code> in your Supabase SQL Editor to enable full pickup hub and audit table storage.
            </p>
          </div>
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">Assigned Parcels</p>
          <p className="text-2xl font-bold text-[#3A2418] tabular-nums mt-1">{stats.assignedCount}</p>
        </div>
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#C65A28]">Pending Collections</p>
          <p className="text-2xl font-bold text-[#C65A28] tabular-nums mt-1">{stats.pendingCollectionsCount}</p>
        </div>
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#15803D]">Collected Parcels</p>
          <p className="text-2xl font-bold text-[#166534] tabular-nums mt-1">{stats.collectedCount}</p>
        </div>
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#B91C1C]">Failed Checks</p>
          <p className="text-2xl font-bold text-[#991B1B] tabular-nums mt-1">{stats.failedAttemptsCount}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-xl p-1 w-fit">
        {[
          { id: "personnel", label: "Delivery Personnel", icon: Users },
          { id: "hubs", label: "Pickup Points", icon: MapPin },
          { id: "orders", label: "Parcel Queue", icon: Truck },
          { id: "audits", label: "Audits & Security", icon: ClipboardList }
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition ${
                active ? "bg-[#C65A28] text-white" : "text-[#5F5A54] hover:text-[#3A2418]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-16 flex justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-[#C65A28]" />
        </div>
      ) : (
        <>
          {/* TAB 1: PERSONNEL DIRECTORY */}
          {activeTab === "personnel" && (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <h2 className="text-base font-bold text-[#3A2418]">
                  Registered Attendants ({personnel.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setShowNewPersonnel((v) => !v)}
                  className="px-4 py-2 rounded-lg bg-[#C65A28] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add / Assign Personnel</span>
                </button>
              </div>

              {showNewPersonnel && (
                <form onSubmit={handleCreatePersonnel} className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#3A2418]">
                        Assign Existing User or Create Delivery Personnel
                      </h3>
                      <p className="text-xs text-[#5F5A54] mt-0.5">
                        Pick an existing ODA Market user below or enter their email directly — existing users keep their login credentials.
                      </p>
                    </div>
                  </div>

                  {/* Existing User Lookup */}
                  <div className="bg-[#FAF5EC] border border-[#E8DCC9] rounded-xl p-3.5 space-y-2.5">
                    <label className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5F5A54]">
                      Search Existing User (Optional)
                    </label>
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={userLookupQuery}
                        onChange={(e) => setUserLookupQuery(e.target.value)}
                        placeholder="Search registered users by name, email, or phone..."
                        className="w-full min-h-[40px] pl-9 pr-3 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418] focus:outline-none focus:border-[#C65A28]"
                      />
                    </div>

                    {selectedExistingUser && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
                        <div className="flex items-center gap-2 min-w-0">
                          <UserCheck className="w-4 h-4 shrink-0" />
                          <span className="truncate font-medium">
                            Selected existing user: <strong>{selectedExistingUser.fullName}</strong> ({selectedExistingUser.email})
                            {selectedExistingUser.alreadyPersonnel ? ` · Currently ${selectedExistingUser.existingEmployeeCode}` : ""}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={handleClearExistingSelection}
                          className="p-1 rounded hover:bg-white/70 shrink-0"
                          title="Clear selection"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    {!selectedExistingUser && (
                      <div className="max-h-40 overflow-y-auto divide-y divide-[#E8DCC9]/70 bg-white border border-[#E8DCC9] rounded-lg">
                        {searchingUsers ? (
                          <p className="p-2.5 text-xs text-[#5F5A54] flex items-center gap-1.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C65A28]" />
                            Searching existing users...
                          </p>
                        ) : userLookupResults.length === 0 ? (
                          <p className="p-2.5 text-xs text-[#8B857D]">
                            No matching registered users found. Enter details below to create a new account.
                          </p>
                        ) : (
                          userLookupResults.map((u) => (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() => handleSelectExistingUser(u)}
                              className="w-full px-3 py-2 text-left hover:bg-[#FAF5EC] flex items-center justify-between gap-3 transition-colors"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-[#3A2418] truncate">
                                  {u.fullName} <span className="font-normal text-[#5F5A54]">· {u.email}</span>
                                </p>
                                <p className="text-[11px] text-[#8B857D]">
                                  Role: {u.role} {u.phone ? `· ${u.phone}` : ""}
                                </p>
                              </div>
                              <span className="text-[11px] font-semibold px-2 py-1 rounded bg-[#FFF5F0] text-[#C65A28] shrink-0">
                                {u.alreadyPersonnel ? "Reassign" : "Select"}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <input
                      required
                      type="email"
                      placeholder="Email Address *"
                      value={newPers.email}
                      onChange={(e) => {
                        setSelectedExistingUser(null);
                        setNewPers({ ...newPers, userId: "", email: e.target.value });
                      }}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                    <input
                      type="text"
                      placeholder={selectedExistingUser ? "Full Name (from profile)" : "Full Name (required for new user)"}
                      value={newPers.fullName}
                      onChange={(e) => setNewPers({ ...newPers, fullName: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                    <input
                      type="text"
                      placeholder="Phone (+254...)"
                      value={newPers.phone}
                      onChange={(e) => setNewPers({ ...newPers, phone: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                    <input
                      type="password"
                      placeholder={selectedExistingUser ? "Password (optional — keep current)" : "Password (optional if user exists, min 8 for new)"}
                      value={newPers.password}
                      onChange={(e) => setNewPers({ ...newPers, password: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                    <select
                      value={newPers.pickupPointId}
                      onChange={(e) => setNewPers({ ...newPers, pickupPointId: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm bg-white"
                    >
                      <option value="">Select Pickup Point...</option>
                      {hubs.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name} ({h.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={creatingPers}
                      className="px-4 py-2 rounded-lg bg-[#C65A28] text-white text-xs font-semibold"
                    >
                      {creatingPers
                        ? "Saving..."
                        : selectedExistingUser
                          ? "Assign as Delivery Personnel"
                          : "Assign / Create Personnel"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNewPersonnel(false);
                        handleClearExistingSelection();
                      }}
                      className="px-4 py-2 rounded-lg border border-[#E8DCC9] text-xs font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl divide-y divide-[#F0E6D8]">
                {personnel.length === 0 ? (
                  <p className="p-8 text-center text-sm text-[#5F5A54]">
                    No delivery personnel accounts created yet.
                  </p>
                ) : (
                  personnel.map((p) => (
                    <div key={p.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="font-bold text-[#3A2418]">{p.full_name}</span>
                          <span className="text-[#8B857D]">·</span>
                          <span className="font-mono text-xs text-[#C65A28]">{p.employee_code}</span>
                          <span className="text-[#8B857D]">·</span>
                          <span className="text-xs font-semibold capitalize text-[#3A2418]">
                            {p.status.replace(/_/g, " ")}
                          </span>
                        </div>
                        <p className="text-xs text-[#5F5A54]">
                          {p.email} {p.phone ? `· ${p.phone}` : ""} · Collected: {p.collectedCount || 0} parcels
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={p.pickup_point_id || ""}
                          onChange={(e) =>
                            handleUpdatePersonnel(
                              p.id,
                              { pickupPointId: e.target.value || null },
                              "Pickup point updated."
                            )
                          }
                          className="min-h-[38px] px-2.5 rounded-lg border border-[#E8DCC9] bg-white text-xs text-[#3A2418]"
                        >
                          <option value="">Unassigned</option>
                          {hubs.map((h) => (
                            <option key={h.id} value={h.id}>
                              {h.name} ({h.code})
                            </option>
                          ))}
                        </select>

                        {p.status !== "active" ? (
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdatePersonnel(p.id, { status: "active", isApproved: true }, "Account approved & activated.")
                            }
                            className="min-h-[38px] px-3 rounded-lg bg-[#16A34A] text-white text-xs font-semibold inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Activate</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdatePersonnel(p.id, { status: "inactive" }, "Account deactivated.")
                              }
                              className="min-h-[38px] px-3 rounded-lg border border-[#E8DCC9] text-xs font-medium text-[#5F5A54]"
                            >
                              Deactivate
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdatePersonnel(
                                  p.id,
                                  { status: "suspended", suspensionReason: "Suspended by administrator" },
                                  "Account suspended."
                                )
                              }
                              className="min-h-[38px] px-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs font-semibold text-[#B91C1C] inline-flex items-center gap-1"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>Suspend</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB 2: PICKUP POINTS */}
          {activeTab === "hubs" && (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <h2 className="text-base font-bold text-[#3A2418]">Pickup Locations ({hubs.length})</h2>
                <button
                  type="button"
                  onClick={() => setShowNewHub((v) => !v)}
                  className="px-4 py-2 rounded-lg bg-[#C65A28] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Pickup Point</span>
                </button>
              </div>

              {showNewHub && (
                <form onSubmit={handleCreateHub} className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <input
                      required
                      type="text"
                      placeholder="Hub Name *"
                      value={newHub.name}
                      onChange={(e) => setNewHub({ ...newHub, name: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                    <input
                      type="text"
                      placeholder="Hub Code (e.g. NRB-04)"
                      value={newHub.code}
                      onChange={(e) => setNewHub({ ...newHub, code: e.target.value.toUpperCase() })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm font-mono"
                    />
                    <input
                      required
                      type="text"
                      placeholder="City *"
                      value={newHub.city}
                      onChange={(e) => setNewHub({ ...newHub, city: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                    <input
                      required
                      type="text"
                      placeholder="Street Address *"
                      value={newHub.address}
                      onChange={(e) => setNewHub({ ...newHub, address: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm sm:col-span-2"
                    />
                    <input
                      type="text"
                      placeholder="Hours (Mon-Sat 8AM-6PM)"
                      value={newHub.operatingHours}
                      onChange={(e) => setNewHub({ ...newHub, operatingHours: e.target.value })}
                      className="min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={creatingHub}
                    className="px-4 py-2 rounded-lg bg-[#C65A28] text-white text-xs font-semibold"
                  >
                    {creatingHub ? "Saving..." : "Create Pickup Point"}
                  </button>
                </form>
              )}

              <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl divide-y divide-[#F0E6D8]">
                {hubs.map((h) => (
                  <div key={h.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#3A2418]">
                        {h.name} · <span className="font-mono text-xs text-[#C65A28]">{h.code}</span>
                      </p>
                      <p className="text-xs text-[#5F5A54] mt-0.5">
                        {h.address}, {h.city} · {h.operating_hours}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleHub(h)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                        h.is_active
                          ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]"
                          : "border-[#E8DCC9] bg-[#FAF5EC] text-[#5F5A54]"
                      }`}
                    >
                      {h.is_active ? "Active" : "Inactive"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: PARCEL QUEUE */}
          {activeTab === "orders" && (() => {
            const activePaidOrders = orders.filter(
              (o) =>
                (o.paymentStatus === "success" || o.paymentStatus === "paid") &&
                !o.isCollected &&
                !o.isCancelled
            );
            const readyPaidOrders = activePaidOrders.filter((o) => Boolean(o.isReady));
            const paidAwaitingOrders = activePaidOrders.filter((o) => !o.isReady);

            const baseList = queueFilter === "ready_paid" ? readyPaidOrders : paidAwaitingOrders;
            const searchTerm = queueSearch.trim().toLowerCase();
            const filteredQueue = searchTerm
              ? baseList.filter(
                  (o) =>
                    String(o.orderNumber || "").toLowerCase().includes(searchTerm) ||
                    String(o.customerName || "").toLowerCase().includes(searchTerm) ||
                    String(o.pickupPointName || "").toLowerCase().includes(searchTerm)
                )
              : baseList;

            return (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-1.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-xl p-1 w-fit">
                    <button
                      type="button"
                      onClick={() => setQueueFilter("ready_paid")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                        queueFilter === "ready_paid"
                          ? "bg-[#C65A28] text-white"
                          : "text-[#5F5A54] hover:text-[#3A2418]"
                      }`}
                    >
                      Ready for Pickup &amp; Paid ({readyPaidOrders.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setQueueFilter("paid_awaiting")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                        queueFilter === "paid_awaiting"
                          ? "bg-[#C65A28] text-white"
                          : "text-[#5F5A54] hover:text-[#3A2418]"
                      }`}
                    >
                      Paid · Needs Prep ({paidAwaitingOrders.length})
                    </button>
                  </div>

                  <div className="relative sm:w-64">
                    <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={queueSearch}
                      onChange={(e) => setQueueSearch(e.target.value)}
                      placeholder="Search order #, customer, hub..."
                      className="w-full min-h-[38px] pl-9 pr-3 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-xs text-[#3A2418] focus:outline-none focus:border-[#C65A28]"
                    />
                  </div>
                </div>

                {filteredQueue.length === 0 ? (
                  <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-8 text-center">
                    <Truck className="w-7 h-7 text-[#8B857D] mx-auto mb-2" />
                    <p className="text-sm font-semibold text-[#3A2418]">
                      {searchTerm
                        ? "No matching parcels found"
                        : queueFilter === "ready_paid"
                          ? "No paid parcels marked Ready for Pickup right now"
                          : "No paid parcels awaiting preparation"}
                    </p>
                    <p className="text-xs text-[#5F5A54] mt-1">
                      {searchTerm
                        ? "Try a different order reference, customer name, or hub."
                        : queueFilter === "ready_paid"
                          ? paidAwaitingOrders.length > 0
                            ? `${paidAwaitingOrders.length} paid order(s) are waiting in "Paid · Needs Prep" to be assigned and marked Ready for Pickup.`
                            : "Paid orders marked Ready for Pickup will appear here."
                          : "All paid orders have been prepared or collected."}
                    </p>
                  </div>
                ) : (
                  <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl divide-y divide-[#F0E6D8]">
                    {filteredQueue.slice(0, 80).map((o) => (
                      <div key={o.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-[#3A2418]">
                            <span className="font-mono font-bold text-[#C65A28]">{o.orderNumber}</span>
                            <span className="mx-1.5 text-[#8B857D]">·</span>
                            <span>{o.customerName} ({o.maskedPhone})</span>
                          </p>
                          <p className="text-xs text-[#5F5A54]">
                            Payment: <strong className="uppercase text-[#166534]">PAID</strong> · Order: {o.orderStatus}
                            {o.pickupPointName ? ` · Hub: ${o.pickupPointName}` : " · Unassigned"}
                            {o.isReady ? " · Ready for Pickup" : " · Awaiting Readiness"}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <select
                            value={assignHubMap[o.id] || o.pickupPointId || ""}
                            onChange={(e) => setAssignHubMap((prev) => ({ ...prev, [o.id]: e.target.value }))}
                            className="min-h-[38px] px-2.5 rounded-lg border border-[#E8DCC9] bg-white text-xs text-[#3A2418]"
                          >
                            <option value="">Select hub...</option>
                            {hubs.filter((h) => h.is_active).map((h) => (
                              <option key={h.id} value={h.id}>{h.name}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={assigningOrderId === o.id}
                            onClick={() => handleAssignOrder(o, false)}
                            className="min-h-[38px] px-3 rounded-lg border border-[#E8DCC9] text-xs font-semibold text-[#3A2418]"
                          >
                            Assign Hub
                          </button>
                          {!o.isReady && (
                            <button
                              type="button"
                              disabled={assigningOrderId === o.id}
                              onClick={() => handleAssignOrder(o, true)}
                              className="min-h-[38px] px-3 rounded-lg bg-[#C65A28] disabled:opacity-45 text-white text-xs font-semibold"
                            >
                              Mark Ready for Pickup
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {/* TAB 4: COLLECTION AUDITS & SECURITY ATTEMPTS */}
          {activeTab === "audits" && (
            <div className="space-y-6">
              <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#E8DCC9]">
                  <h2 className="text-sm font-bold text-[#3A2418]">Collection Audit Trail ({audits.length})</h2>
                </div>
                {audits.length === 0 ? (
                  <p className="p-6 text-sm text-[#5F5A54] text-center">No collection audits recorded yet.</p>
                ) : (
                  <div className="divide-y divide-[#F0E6D8]">
                    {audits.map((a) => (
                      <div key={a.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-mono font-bold text-[#C65A28]">{a.order_reference}</span>
                          <span className="mx-1.5 text-[#8B857D]">·</span>
                          <span className="font-semibold text-[#3A2418]">{a.receiver_name} ({a.masked_phone})</span>
                          <p className="text-[#5F5A54] mt-0.5">
                            {a.pickup_point_name} · Verified by {a.attendant_name}
                          </p>
                        </div>
                        <span className="font-mono text-[#5F5A54] tabular-nums">{formatKenyaTime(a.collected_at)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#E8DCC9] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#C65A28]" />
                  <h2 className="text-sm font-bold text-[#3A2418]">Verification Attempts &amp; Security Log ({attempts.length})</h2>
                </div>
                {attempts.length === 0 ? (
                  <p className="p-6 text-sm text-[#5F5A54] text-center">No verification attempts logged yet.</p>
                ) : (
                  <div className="divide-y divide-[#F0E6D8]">
                    {attempts.map((att) => (
                      <div key={att.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-semibold text-[#3A2418]">{att.outcome}</span>
                          {att.submitted_order_ref && (
                            <span className="font-mono text-[#C65A28] ml-2">{att.submitted_order_ref}</span>
                          )}
                          <p className="text-[#5F5A54] mt-0.5">{att.reason}</p>
                        </div>
                        <span className="font-mono text-[#8B857D] tabular-nums">{formatKenyaTime(att.created_at)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
