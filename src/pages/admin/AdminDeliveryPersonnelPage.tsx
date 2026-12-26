import React, { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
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
  ShieldCheck,
  Search,
  UserCheck,
  Eye,
  EyeOff,
  Trash2,
  X
} from "lucide-react";

const ID_TYPE_LABELS: Record<string, string> = {
  national_id: "National ID",
  passport: "Passport",
  driving_license: "Driving License",
  alien_id: "Alien ID",
  military_id: "Military ID",
  student_id: "Student ID",
  other: "Other ID"
};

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

export type AdminDeliveryTab = "personnel" | "hubs" | "orders" | "audits" | "third_party";

export default function AdminDeliveryPersonnelPage({
  defaultTab = "personnel"
}: {
  defaultTab?: AdminDeliveryTab;
}) {
  const initialCache = readAdminDeliveryCache();
  const [searchParams] = useSearchParams();
  const urlTab = searchParams.get("tab") as AdminDeliveryTab | null;

  const [activeTab, setActiveTab] = useState<AdminDeliveryTab>(urlTab || defaultTab);
  const [loading, setLoading] = useState(!initialCache);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [schemaStatus, setSchemaStatus] = useState<{
    migrated: boolean;
    migrationFile?: string;
    thirdPartyMigrated?: boolean;
  } | null>(initialCache?.schemaStatus || null);

  const [personnel, setPersonnel] = useState<any[]>(initialCache?.personnel || []);
  const [hubs, setHubs] = useState<any[]>(initialCache?.pickupPoints || []);
  const [orders, setOrders] = useState<any[]>(initialCache?.orders || []);
  const [audits, setAudits] = useState<any[]>(initialCache?.audits || []);
  const [attempts, setAttempts] = useState<any[]>(initialCache?.attempts || []);
  const [thirdPartyRecords, setThirdPartyRecords] = useState<any[]>(initialCache?.thirdPartyRecords || []);
  const [thirdPartyAuths, setThirdPartyAuths] = useState<any[]>(initialCache?.thirdPartyAuthorizations || []);
  const [thirdPartyLogs, setThirdPartyLogs] = useState<any[]>(initialCache?.thirdPartyAccessLogs || []);
  const [stats, setStats] = useState(
    initialCache?.stats || {
      assignedCount: 0,
      pendingCollectionsCount: 0,
      collectedCount: 0,
      failedAttemptsCount: 0,
      thirdPartyCount: 0
    }
  );

  useEffect(() => {
    setActiveTab(urlTab || defaultTab);
  }, [urlTab, defaultTab]);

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

  // Third-party collection records UI state
  const [thirdPartySearch, setThirdPartySearch] = useState("");
  const [thirdPartySubTab, setThirdPartySubTab] = useState<"records" | "requests" | "logs">("records");
  const [revealedIdMap, setRevealedIdMap] = useState<Record<string, { idNumber: string; redacted: boolean }>>({});
  const [revealingRecordId, setRevealingRecordId] = useState<string | null>(null);
  const [enforcingRetention, setEnforcingRetention] = useState(false);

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
          thirdPartyRecords: initialCache.thirdPartyRecords || [],
          thirdPartyAuthorizations: initialCache.thirdPartyAuthorizations || [],
          thirdPartyAccessLogs: initialCache.thirdPartyAccessLogs || [],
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
          thirdPartyRecords: json.thirdPartyRecords || [],
          thirdPartyAuthorizations: json.thirdPartyAuthorizations || [],
          thirdPartyAccessLogs: json.thirdPartyAccessLogs || [],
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
          setThirdPartyRecords(nextPayload.thirdPartyRecords);
          setThirdPartyAuths(nextPayload.thirdPartyAuthorizations);
          setThirdPartyLogs(nextPayload.thirdPartyAccessLogs);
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
      .on("postgres_changes", { event: "*", schema: "public", table: "third_party_collection_authorizations" }, () => {
        triggerSilentSync();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "third_party_collection_records" }, () => {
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

  const handleToggleRevealId = async (recordId: string) => {
    if (revealedIdMap[recordId]) {
      setRevealedIdMap((prev) => {
        const next = { ...prev };
        delete next[recordId];
        return next;
      });
      return;
    }

    setRevealingRecordId(recordId);
    try {
      const headers = await getAdminHeaders();
      const res = await fetch(`/api/delivery/admin/third-party-collections/${encodeURIComponent(recordId)}/reveal-id`, {
        method: "POST",
        headers
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Could not decrypt identification number.");
        return;
      }
      setRevealedIdMap((prev) => ({
        ...prev,
        [recordId]: {
          idNumber: json.idNumber,
          redacted: Boolean(json.redacted)
        }
      }));
      void loadAllData({ silent: true });
    } catch {
      notify.error("Network error revealing identity record.");
    } finally {
      setRevealingRecordId(null);
    }
  };

  const handleEnforceRetention = async () => {
    setEnforcingRetention(true);
    try {
      const headers = await getAdminHeaders();
      const res = await fetch("/api/delivery/admin/third-party-collections/enforce-retention", {
        method: "POST",
        headers
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Could not enforce retention policy.");
        return;
      }
      notify.success(json.message || "Retention check completed.");
      setRevealedIdMap({});
      await loadAllData({ silent: true });
    } catch {
      notify.error("Network error enforcing retention policy.");
    } finally {
      setEnforcingRetention(false);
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
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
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
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#3A2418]">Third-Party Pickups</p>
          <p className="text-2xl font-bold text-[#3A2418] tabular-nums mt-1">
            {stats.thirdPartyCount ?? thirdPartyRecords.length}
          </p>
        </div>
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-4 col-span-2 lg:col-span-1">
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
          { id: "third_party", label: "Third-Party Collections", icon: ShieldCheck },
          { id: "audits", label: "Audits & Security", icon: ClipboardList }
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as AdminDeliveryTab)}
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

          {/* TAB 4: THIRD-PARTY COLLECTION RECORDS */}
          {activeTab === "third_party" && (() => {
            const qNorm = thirdPartySearch.trim().toLowerCase();
            const filteredRecords = qNorm
              ? thirdPartyRecords.filter(
                  (r) =>
                    String(r.order_reference || "").toLowerCase().includes(qNorm) ||
                    String(r.representative_full_name || "").toLowerCase().includes(qNorm) ||
                    String(r.representative_phone || "").toLowerCase().includes(qNorm) ||
                    String(r.original_buyer_name || "").toLowerCase().includes(qNorm) ||
                    String(r.attendant_name || "").toLowerCase().includes(qNorm)
                )
              : thirdPartyRecords;

            const filteredAuths = qNorm
              ? thirdPartyAuths.filter(
                  (a) =>
                    String(a.order_reference || "").toLowerCase().includes(qNorm) ||
                    String(a.representative_full_name || "").toLowerCase().includes(qNorm) ||
                    String(a.representative_phone || "").toLowerCase().includes(qNorm)
                )
              : thirdPartyAuths;

            return (
              <div className="space-y-5">
                {schemaStatus && schemaStatus.thirdPartyMigrated === false && (
                  <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-4 flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
                    <div className="text-sm text-[#92400E]">
                      <p className="font-bold">Third-Party Collection Migration Required</p>
                      <p className="mt-0.5">
                        Apply{" "}
                        <code className="font-mono bg-white px-1.5 py-0.5 rounded">
                          supabase/migrations/20261225000002_third_party_collection.sql
                        </code>{" "}
                        in your Supabase SQL Editor to enable encrypted third-party collection tables and strict RLS policies.
                      </p>
                    </div>
                  </div>
                )}

                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-1.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-xl p-1 w-fit">
                    {[
                      { id: "records", label: `Completed Collections (${filteredRecords.length})` },
                      { id: "requests", label: `Buyer Authorizations (${filteredAuths.length})` },
                      { id: "logs", label: `Access Audit & Retention (${thirdPartyLogs.length})` }
                    ].map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => setThirdPartySubTab(sub.id as any)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                          thirdPartySubTab === sub.id
                            ? "bg-[#C65A28] text-white"
                            : "text-[#5F5A54] hover:text-[#3A2418]"
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative sm:w-80">
                    <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={thirdPartySearch}
                      onChange={(e) => setThirdPartySearch(e.target.value)}
                      placeholder="Search order #, representative, or phone..."
                      className="w-full min-h-[40px] pl-9 pr-3 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-xs text-[#3A2418] focus:outline-none focus:border-[#C65A28]"
                    />
                  </div>
                </div>

                {/* Sub-tab 1: Completed Third-Party Collection Records */}
                {thirdPartySubTab === "records" && (
                  <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl divide-y divide-[#F0E6D8]">
                    {filteredRecords.length === 0 ? (
                      <div className="p-10 text-center">
                        <ShieldCheck className="w-8 h-8 text-[#8B857D] mx-auto mb-2" />
                        <p className="text-sm font-semibold text-[#3A2418]">
                          {qNorm ? "No matching third-party collection records" : "No third-party collections recorded yet"}
                        </p>
                        <p className="text-xs text-[#5F5A54] mt-1">
                          When an authorized representative collects a parcel after buyer email approval, both identities are logged here separately.
                        </p>
                      </div>
                    ) : (
                      filteredRecords.map((rec) => {
                        const revealed = revealedIdMap[rec.id];
                        return (
                          <div key={rec.id} className="p-5 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="font-mono font-bold text-[#C65A28]">{rec.order_reference}</span>
                                <span className="text-[#8B857D]">·</span>
                                <span className="font-semibold text-[#3A2418]">{rec.pickup_point_name}</span>
                                <span className="text-[#8B857D]">·</span>
                                <span className="text-xs font-semibold text-[#166534] capitalize">
                                  Authorization: {rec.authorization_status}
                                </span>
                              </div>
                              <span className="text-xs font-mono text-[#5F5A54] tabular-nums">
                                Collected: {formatKenyaTime(rec.collected_at)}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#FAF5EC]/60 border border-[#E8DCC9] rounded-xl p-4">
                              <div>
                                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
                                  Original Buyer (Order Owner)
                                </p>
                                <p className="text-sm font-bold text-[#3A2418] mt-1">
                                  {rec.original_buyer_name || "Registered Buyer"}
                                </p>
                                <p className="text-xs text-[#5F5A54] font-mono tabular-nums mt-0.5">
                                  {rec.original_buyer_masked_phone || "—"} · Approved: {formatKenyaTime(rec.authorized_at)}
                                </p>
                              </div>

                              <div>
                                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#C65A28]">
                                  Actual Collector (Authorized Representative)
                                </p>
                                <p className="text-sm font-bold text-[#3A2418] mt-1">
                                  {rec.representative_full_name}
                                  {rec.relationship_to_buyer ? (
                                    <span className="font-normal text-[#5F5A54] ml-1.5">
                                      ({rec.relationship_to_buyer})
                                    </span>
                                  ) : null}
                                </p>
                                <p className="text-xs text-[#5F5A54] font-mono tabular-nums mt-0.5">
                                  Phone: {rec.representative_phone} · {ID_TYPE_LABELS[rec.representative_id_type] || rec.representative_id_type}
                                  {rec.representative_id_masked && !revealed
                                    ? ` · ID: ${rec.representative_id_masked}`
                                    : ""}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#5F5A54]">
                              <div className="tabular-nums">
                                Released by Attendant: <strong className="text-[#3A2418]">{rec.attendant_name}</strong>
                                {rec.notes ? ` · Note: ${rec.notes}` : ""}
                                {" · "}
                                {rec.sensitive_data_redacted_at
                                  ? `ID redacted on ${formatKenyaTime(rec.sensitive_data_redacted_at)}`
                                  : `ID retention until ${formatKenyaTime(rec.retention_expires_at)}`}
                              </div>

                              {rec.has_encrypted_id && !rec.sensitive_data_redacted_at && (
                                <div className="flex items-center gap-2 shrink-0">
                                  {revealed && (
                                    <span className="font-mono font-bold text-[#3A2418] bg-[#FAF5EC] border border-[#E8DCC9] px-2.5 py-1 rounded">
                                      {revealed.idNumber}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    disabled={revealingRecordId === rec.id}
                                    onClick={() => void handleToggleRevealId(rec.id)}
                                    className="px-2.5 py-1.5 rounded-lg border border-[#E8DCC9] bg-white hover:bg-[#FAF5EC] text-xs font-semibold text-[#3A2418] inline-flex items-center gap-1.5"
                                  >
                                    {revealingRecordId === rec.id ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C65A28]" />
                                    ) : revealed ? (
                                      <EyeOff className="w-3.5 h-3.5" />
                                    ) : (
                                      <Eye className="w-3.5 h-3.5 text-[#C65A28]" />
                                    )}
                                    <span>{revealed ? "Hide ID" : "Reveal ID (Audited)"}</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* Sub-tab 2: Buyer Email Authorization Requests */}
                {thirdPartySubTab === "requests" && (
                  <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl divide-y divide-[#F0E6D8]">
                    {filteredAuths.length === 0 ? (
                      <p className="p-8 text-center text-sm text-[#5F5A54]">
                        No third-party authorization email requests found.
                      </p>
                    ) : (
                      filteredAuths.map((auth) => (
                        <div key={auth.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div>
                            <p className="text-sm font-semibold text-[#3A2418]">
                              <span className="font-mono text-[#C65A28]">{auth.order_reference}</span>
                              <span className="mx-1.5 text-[#8B857D]">·</span>
                              <span>{auth.representative_full_name}</span>
                              <span className="mx-1.5 text-[#8B857D]">·</span>
                              <span className="font-mono tabular-nums text-[#5F5A54]">{auth.representative_phone}</span>
                            </p>
                            <p className="text-[#5F5A54] mt-0.5 tabular-nums">
                              Hub: {auth.pickup_point_name || "Pickup Point"} · Requested by {auth.requested_by_attendant_name}
                              {auth.relationship_to_buyer ? ` · Relationship: ${auth.relationship_to_buyer}` : ""}
                            </p>
                          </div>
                          <div className="text-left sm:text-right shrink-0 tabular-nums">
                            <p className="font-bold uppercase tracking-[0.04em] text-[#3A2418]">
                              {auth.authorization_status}
                            </p>
                            <p className="font-mono text-[#8B857D] mt-0.5">
                              {auth.responded_at
                                ? `Responded: ${formatKenyaTime(auth.responded_at)}`
                                : `Requested: ${formatKenyaTime(auth.requested_at)}`}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Sub-tab 3: Identity Access Audit Logs & Retention Policy */}
                {thirdPartySubTab === "logs" && (
                  <div className="space-y-4">
                    <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <h3 className="text-sm font-bold text-[#3A2418]">90-Day Identity Retention &amp; Access Policy</h3>
                        <p className="text-xs text-[#5F5A54] mt-1">
                          Optional identification numbers are AES-256 encrypted, never exposed to delivery personnel or public order details, and automatically redacted after 90 days while retaining the masked collection audit record.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={enforcingRetention}
                        onClick={() => void handleEnforceRetention()}
                        className="px-4 py-2.5 rounded-lg border border-[#E8DCC9] bg-[#FAF5EC] hover:bg-[#F3E9D8] text-xs font-semibold text-[#3A2418] inline-flex items-center gap-2 shrink-0 self-start"
                      >
                        {enforcingRetention ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C65A28]" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5 text-[#C65A28]" />
                        )}
                        <span>Run Retention Redaction</span>
                      </button>
                    </div>

                    <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-[#E8DCC9]">
                        <h3 className="text-sm font-bold text-[#3A2418]">
                          Third-Party Identity Access &amp; Change Trail ({thirdPartyLogs.length})
                        </h3>
                      </div>
                      {thirdPartyLogs.length === 0 ? (
                        <p className="p-6 text-center text-sm text-[#5F5A54]">
                          No identity access events logged yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#F0E6D8]">
                          {thirdPartyLogs.map((log) => (
                            <div key={log.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                              <div>
                                <span className="font-semibold text-[#3A2418] capitalize">
                                  {String(log.action || "").replace(/_/g, " ")}
                                </span>
                                {log.order_reference && (
                                  <span className="font-mono text-[#C65A28] ml-2">{log.order_reference}</span>
                                )}
                                <p className="text-[#5F5A54] mt-0.5">
                                  Actor: {log.actor_name || log.actor_role} ({log.actor_role})
                                </p>
                              </div>
                              <span className="font-mono text-[#8B857D] tabular-nums shrink-0">
                                {formatKenyaTime(log.created_at)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* TAB 5: COLLECTION AUDITS & SECURITY ATTEMPTS */}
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
                          <span className="font-semibold text-[#3A2418]">
                            {a.actual_collector_name || a.receiver_name} ({a.actual_collector_phone || a.masked_phone})
                          </span>
                          {a.collection_type === "authorized_representative" && (
                            <span className="text-[#5F5A54] ml-1.5">
                              · Representative for {a.original_buyer_name || "Original Buyer"}
                            </span>
                          )}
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
