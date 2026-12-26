import React, { useState, useEffect, useCallback, useRef } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { notify } from "../../lib/notify";
import type { DeliveryOutletContext } from "../../components/layout/delivery/DeliveryDashboardLayout";
import {
  ShieldCheck,
  Package,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  MapPin,
  Search,
  RefreshCw,
  ArrowRight,
  UserCheck,
  Phone,
  Calendar,
  Loader2,
  History,
  MailCheck,
  Send
} from "lucide-react";

const REPRESENTATIVE_ID_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "national_id", label: "National ID" },
  { value: "passport", label: "Passport" },
  { value: "driving_license", label: "Driving License" },
  { value: "alien_id", label: "Alien ID" },
  { value: "military_id", label: "Military ID" },
  { value: "student_id", label: "Student ID" },
  { value: "other", label: "Other Government ID" }
];

function formatIdTypeLabel(idType?: string | null): string {
  const found = REPRESENTATIVE_ID_TYPE_OPTIONS.find((opt) => opt.value === idType);
  return found ? found.label : (idType || "ID Document");
}

async function getAuthHeader(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
}

function formatKenyaDate(iso?: string | null): string {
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

// ============================================================================
// 1. DASHBOARD OVERVIEW
// ============================================================================
export function DeliveryOverviewView() {
  const {
    personnel,
    loadingPersonnel,
    overview,
    overviewError,
    isRefreshingBootstrap,
    refreshOverview
  } = useOutletContext<DeliveryOutletContext>();

  const stats = overview?.stats || {
    totalAssigned: 0,
    pendingCollections: 0,
    collectedParcels: 0,
    awaitingPickup: 0
  };
  const recentActivities = overview?.recentActivities || [];

  if (loadingPersonnel && !overview) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-7 h-7 animate-spin text-[#C65A28]" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            ODA Market · Parcel Pickup Operations
          </p>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight mt-0.5">
            {personnel?.pickupPoint?.name || "Pickup Point Overview"}
          </h1>
          {personnel?.pickupPoint && (
            <p className="text-sm text-[#5F5A54] mt-1">
              {personnel.pickupPoint.address} · {personnel.pickupPoint.operating_hours}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={refreshOverview}
            disabled={isRefreshingBootstrap}
            className="px-3.5 py-2.5 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-sm font-medium text-[#3A2418] hover:bg-[#FAF5EC] flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshingBootstrap ? "animate-spin text-[#C65A28]" : ""}`} />
            <span>{isRefreshingBootstrap ? "Syncing..." : "Refresh"}</span>
          </button>
          <Link
            to="/delivery/dashboard/verify"
            className="px-4 py-2.5 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] text-white text-sm font-semibold flex items-center gap-2 whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Verify Order / Parcel</span>
          </Link>
        </div>
      </div>

      {overviewError && (
        <div className="bg-[#FEF2F2] border border-[#FECACA] rounded-xl p-4 text-sm text-[#991B1B]">
          {overviewError}
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            Total Parcels Assigned
          </p>
          <p className="text-3xl font-bold text-[#3A2418] tabular-nums mt-2">{stats.totalAssigned}</p>
          <p className="text-xs text-[#5F5A54] mt-1">Active hub assignments</p>
        </div>

        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#C65A28]">
            Pending Collections
          </p>
          <p className="text-3xl font-bold text-[#C65A28] tabular-nums mt-2">{stats.pendingCollections}</p>
          <p className="text-xs text-[#5F5A54] mt-1">Paid &amp; ready for pickup</p>
        </div>

        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#15803D]">
            Successfully Collected
          </p>
          <p className="text-3xl font-bold text-[#166534] tabular-nums mt-2">{stats.collectedParcels}</p>
          <p className="text-xs text-[#5F5A54] mt-1">Verified &amp; handed over</p>
        </div>

        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            Awaiting Readiness
          </p>
          <p className="text-3xl font-bold text-[#3A2418] tabular-nums mt-2">{stats.awaitingPickup}</p>
          <p className="text-xs text-[#5F5A54] mt-1">Preparing or payment pending</p>
        </div>
      </div>

      {/* Quick Operational Callout */}
      <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-[#3A2418]">Customer at the Pickup Desk?</h2>
          <p className="text-sm text-[#5F5A54]">
            Verify the customer&apos;s Pickup Verification Code from their order confirmation email and confirm their identity before releasing any parcel.
          </p>
        </div>
        <Link
          to="/delivery/dashboard/verify"
          className="px-5 py-3 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shrink-0"
        >
          <span>Open Verification Desk</span>
          <ArrowRight className="w-4 h-4" />
        </Link>
      </div>

      {/* Recent Collection Activities */}
      <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E8DCC9] flex items-center justify-between">
          <h2 className="text-base font-bold text-[#3A2418]">Recent Collection Activities</h2>
          <Link to="/delivery/dashboard/history" className="text-xs font-semibold text-[#C65A28] hover:underline">
            View Full History
          </Link>
        </div>

        {recentActivities.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#5F5A54]">
            No parcels have been handed over at this pickup point yet.
          </div>
        ) : (
          <div className="divide-y divide-[#F0E6D8]">
            {recentActivities.map((act) => (
              <div key={act.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#3A2418]">
                    <span className="font-mono text-[#C65A28]">{act.order_reference}</span>
                    <span className="text-[#8B857D] mx-1.5">·</span>
                    <span>{act.actual_collector_name || act.receiver_name}</span>
                    {act.collection_type === "authorized_representative" && (
                      <span className="text-xs font-normal text-[#5F5A54] ml-1.5">
                        (Representative{act.original_buyer_name ? ` for ${act.original_buyer_name}` : ""})
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-[#5F5A54] mt-0.5 tabular-nums">
                    Phone {act.actual_collector_phone || act.masked_phone} · Verified by {act.attendant_name}
                  </p>
                </div>
                <div className="text-xs font-mono text-[#5F5A54] tabular-nums shrink-0">
                  {formatKenyaDate(act.collected_at)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 2. VERIFY ORDER / PARCEL + ORIGINAL BUYER OR AUTHORIZED REPRESENTATIVE FLOW
// ============================================================================
interface ActiveThirdPartyAuthSummary {
  id: string;
  orderId: string;
  orderReference: string;
  representativeFullName: string;
  representativePhoneMasked: string;
  representativeIdType: string;
  representativeIdMasked?: string | null;
  relationshipToBuyer?: string | null;
  authorizationStatus: "pending" | "approved" | "declined" | "expired" | "consumed" | "cancelled";
  requestedAt: string;
  respondedAt?: string | null;
  expiresAt: string;
  consumedAt?: string | null;
  attendantName: string;
}

interface VerifyResponseState {
  valid: boolean;
  outcome: string;
  reason: string;
  collectedAt?: string | null;
  activeAuthorization?: ActiveThirdPartyAuthSummary | null;
  parcel?: {
    orderId: string;
    orderNumber: string;
    customerName: string;
    maskedPhone: string;
    items: Array<{ name: string; quantity: number; image?: string | null }>;
    itemCount: number;
    pickupPointId: string;
    pickupPointName: string;
    pickupPointAddress: string;
    orderDate: string;
    collectionEligibility: string;
    parcelStatus: string;
  } | null;
}

export function DeliveryVerifyView() {
  const { personnel, liveVersion, notifyLiveUpdate } = useOutletContext<DeliveryOutletContext>();
  const [searchParams] = useSearchParams();
  const initialOrderRef = searchParams.get("orderRef") || "";

  const [pickupCode, setPickupCode] = useState("");
  const [orderReference, setOrderReference] = useState(initialOrderRef);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResponseState | null>(null);

  // Collection Type & Receiver Verification state
  const [collectionType, setCollectionType] = useState<"original_buyer" | "authorized_representative">("original_buyer");
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [handoverNotes, setHandoverNotes] = useState("");
  const [isHandingOver, setIsHandingOver] = useState(false);

  // Authorized Representative details
  const [repFullName, setRepFullName] = useState("");
  const [repPhone, setRepPhone] = useState("");
  const [repIdType, setRepIdType] = useState("national_id");
  const [repIdNumber, setRepIdNumber] = useState("");
  const [repRelationship, setRepRelationship] = useState("");
  const [activeAuth, setActiveAuth] = useState<ActiveThirdPartyAuthSummary | null>(null);
  const [sendingAuthRequest, setSendingAuthRequest] = useState(false);
  const [checkingAuthStatus, setCheckingAuthStatus] = useState(false);
  const lastLiveVersionRef = useRef<number>(liveVersion);

  const [completedHandover, setCompletedHandover] = useState<{
    orderNumber: string;
    message: string;
    collectedAt: string;
    collectionType: "original_buyer" | "authorized_representative";
    collectorName?: string;
    originalBuyerName?: string;
  } | null>(null);

  useEffect(() => {
    if (initialOrderRef) {
      setOrderReference(initialOrderRef);
    }
  }, [initialOrderRef]);

  const refreshAuthorizationStatus = useCallback(async (orderId: string, opts?: { manual?: boolean }) => {
    if (!orderId) return;
    if (opts?.manual) setCheckingAuthStatus(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch(
        `/api/delivery/third-party/authorization-status?orderId=${encodeURIComponent(orderId)}`,
        { headers, cache: "no-store" }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setActiveAuth(json.authorization || null);
      }
    } catch {
      if (opts?.manual) {
        notify.error("Could not refresh authorization status right now.");
      }
    } finally {
      if (opts?.manual) setCheckingAuthStatus(false);
    }
  }, []);

  // Instantly pull updated approval status when Realtime fires a hub update
  useEffect(() => {
    if (liveVersion > lastLiveVersionRef.current) {
      lastLiveVersionRef.current = liveVersion;
      if (verifyResult?.valid && verifyResult.parcel?.orderId) {
        void refreshAuthorizationStatus(verifyResult.parcel.orderId);
      }
    }
  }, [liveVersion, verifyResult?.valid, verifyResult?.parcel?.orderId, refreshAuthorizationStatus]);

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickupCode.trim()) {
      notify.error("Please enter the customer's Pickup Verification Code.");
      return;
    }

    setIsVerifying(true);
    setVerifyResult(null);
    setActiveAuth(null);
    setCollectionType("original_buyer");
    setIdentityConfirmed(false);
    setCompletedHandover(null);

    try {
      const headers = await getAuthHeader();
      const res = await fetch("/api/delivery/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers
        },
        body: JSON.stringify({
          pickupCode: pickupCode.trim(),
          orderReference: orderReference.trim() || undefined
        })
      });
      const json = await res.json().catch(() => null);
      if (!json || !json.outcome) {
        notify.error(json?.error || "Could not verify parcel code.");
      } else {
        setVerifyResult(json);
        if (json.activeAuthorization) {
          setActiveAuth(json.activeAuthorization);
          if (
            json.activeAuthorization.authorizationStatus === "pending" ||
            json.activeAuthorization.authorizationStatus === "approved"
          ) {
            setCollectionType("authorized_representative");
          }
        }
      }
    } catch {
      notify.error("Network error while verifying pickup code.");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleRequestBuyerAuthorization = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyResult?.valid || !verifyResult.parcel) return;

    if (!repFullName.trim() || repFullName.trim().length < 2) {
      notify.error("Please enter the representative's full legal name.");
      return;
    }
    if (!repPhone.trim() || repPhone.replace(/\D/g, "").length < 7) {
      notify.error("Please enter an active phone number for the representative.");
      return;
    }

    setSendingAuthRequest(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch("/api/delivery/third-party/request-authorization", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers
        },
        body: JSON.stringify({
          orderId: verifyResult.parcel.orderId,
          pickupCode: pickupCode.trim(),
          representativeFullName: repFullName.trim(),
          representativePhone: repPhone.trim(),
          representativeIdType: repIdType,
          representativeIdNumber: repIdNumber.trim() || undefined,
          relationshipToBuyer: repRelationship.trim() || undefined
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Could not send authorization request to buyer.");
        return;
      }
      setActiveAuth(json.authorization || null);
      setIdentityConfirmed(false);
      notify.success("Authorization email sent to the original buyer. Handover unlocks after buyer approval.");
    } catch {
      notify.error("Network error while sending buyer authorization email.");
    } finally {
      setSendingAuthRequest(false);
    }
  };

  const handleConfirmHandover = async () => {
    if (!verifyResult?.valid || !verifyResult.parcel) return;

    if (collectionType === "authorized_representative") {
      if (!activeAuth || activeAuth.authorizationStatus !== "approved") {
        notify.error("The original buyer must explicitly approve this representative via email before handover.");
        return;
      }
    }

    if (!identityConfirmed) {
      notify.error(
        collectionType === "authorized_representative"
          ? "Please confirm that you verified the authorized representative's identity before handover."
          : "Please confirm the original buyer's identity before releasing the parcel."
      );
      return;
    }

    setIsHandingOver(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch("/api/delivery/collect", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers
        },
        body: JSON.stringify({
          orderId: verifyResult.parcel.orderId,
          pickupCode: pickupCode.trim(),
          receiverIdentityConfirmed: true,
          handoverNotes: handoverNotes.trim() || undefined,
          collectionType,
          authorizationId:
            collectionType === "authorized_representative" ? activeAuth?.id : undefined
        })
      });

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.message || json?.error || "Handover failed.");
        if (json?.outcome && json.outcome !== "Invalid Order Code") {
          setVerifyResult({
            valid: false,
            outcome: json.outcome,
            reason: json.message || "Parcel status changed.",
            parcel: null
          });
        }
        return;
      }

      notify.success("Parcel handover completed and pickup code invalidated.");
      setCompletedHandover({
        orderNumber: verifyResult.parcel.orderNumber,
        message: json.message,
        collectedAt: json.auditRecord?.collected_at || new Date().toISOString(),
        collectionType,
        collectorName:
          collectionType === "authorized_representative"
            ? activeAuth?.representativeFullName
            : verifyResult.parcel.customerName,
        originalBuyerName: verifyResult.parcel.customerName
      });
      setVerifyResult(null);
      setActiveAuth(null);
      setPickupCode("");
      setOrderReference("");
      setHandoverNotes("");
      setIdentityConfirmed(false);
      setRepFullName("");
      setRepPhone("");
      setRepIdType("national_id");
      setRepIdNumber("");
      setRepRelationship("");
      setCollectionType("original_buyer");
      notifyLiveUpdate();
    } catch {
      notify.error("Network error completing handover.");
    } finally {
      setIsHandingOver(false);
    }
  };

  const resetForm = () => {
    setPickupCode("");
    setOrderReference("");
    setVerifyResult(null);
    setActiveAuth(null);
    setCollectionType("original_buyer");
    setIdentityConfirmed(false);
    setHandoverNotes("");
    setCompletedHandover(null);
    setRepFullName("");
    setRepPhone("");
    setRepIdType("national_id");
    setRepIdNumber("");
    setRepRelationship("");
  };

  const canReleaseHandover =
    collectionType === "original_buyer"
      ? identityConfirmed
      : activeAuth?.authorizationStatus === "approved" && identityConfirmed;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
          Receiver &amp; Code Verification
        </p>
        <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight mt-0.5">
          Verify Order / Parcel
        </h1>
        <p className="text-sm text-[#5F5A54] mt-1">
          Verify the Pickup Verification Code, select whether the original buyer or an authorized representative is collecting, and complete buyer email authorization before releasing any third-party parcel.
        </p>
      </div>

      {/* Verification Form */}
      <form
        onSubmit={handleVerifySubmit}
        className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5 sm:p-6 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="pickup-code-input" className="block text-xs font-semibold uppercase tracking-[0.04em] text-[#3A2418] mb-1.5">
              Pickup Verification Code *
            </label>
            <input
              id="pickup-code-input"
              type="text"
              value={pickupCode}
              onChange={(e) => setPickupCode(e.target.value.toUpperCase())}
              placeholder="PKP-XXXX-XXXX"
              autoComplete="off"
              className="w-full min-h-[46px] px-3.5 rounded-lg border border-[#D8CBB8] bg-white font-mono text-base font-semibold tracking-wider text-[#3A2418] focus:outline-none focus:ring-2 focus:ring-[#C65A28]/30 focus:border-[#C65A28]"
            />
          </div>

          <div>
            <label htmlFor="order-ref-input" className="block text-xs font-semibold uppercase tracking-[0.04em] text-[#3A2418] mb-1.5">
              Order Reference (Optional)
            </label>
            <input
              id="order-ref-input"
              type="text"
              value={orderReference}
              onChange={(e) => setOrderReference(e.target.value.toUpperCase())}
              placeholder="ODA-XXXXXXXX"
              autoComplete="off"
              className="w-full min-h-[46px] px-3.5 rounded-lg border border-[#D8CBB8] bg-white font-mono text-sm text-[#3A2418] focus:outline-none focus:ring-2 focus:ring-[#C65A28]/30 focus:border-[#C65A28]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={isVerifying}
            className="min-h-[46px] px-6 py-2.5 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2"
          >
            {isVerifying ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Checking Database...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                <span>Verify Order &amp; Code</span>
              </>
            )}
          </button>

          {(verifyResult || completedHandover || pickupCode || orderReference) && (
            <button
              type="button"
              onClick={resetForm}
              className="min-h-[46px] px-4 py-2.5 rounded-lg border border-[#E8DCC9] text-sm font-medium text-[#5F5A54] hover:text-[#3A2418]"
            >
              Clear Form
            </button>
          )}
        </div>
      </form>

      {/* Handover Completed State */}
      {completedHandover && (
        <div className="bg-[#F0FDF4] border border-[#BBF7D0] rounded-xl p-6 space-y-2.5">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-[#16A34A] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-lg font-bold text-[#166534]">Parcel Handed Over Successfully</h2>
              <p className="text-sm text-[#15803D] mt-1">{completedHandover.message}</p>
              <p className="text-xs text-[#166534] mt-2 tabular-nums">
                <span className="font-mono font-semibold">{completedHandover.orderNumber}</span>
                {" · "}
                {completedHandover.collectionType === "authorized_representative"
                  ? `Collected by Representative: ${completedHandover.collectorName} (Order remains owned by ${completedHandover.originalBuyerName})`
                  : `Collected by Original Buyer: ${completedHandover.originalBuyerName}`}
                {" · "}
                {formatKenyaDate(completedHandover.collectedAt)}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Invalid / Blocked Verification Outcome */}
      {verifyResult && !verifyResult.valid && (
        <div
          role="alert"
          className={
            verifyResult.outcome === "Payment Pending" || verifyResult.outcome === "Parcel Not Yet Ready"
              ? "bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-5"
              : "bg-[#FEF2F2] border border-[#FECACA] rounded-xl p-5"
          }
        >
          <div className="flex items-start gap-3">
            {verifyResult.outcome === "Payment Pending" || verifyResult.outcome === "Parcel Not Yet Ready" ? (
              <AlertTriangle className="w-6 h-6 text-[#D97706] shrink-0 mt-0.5" />
            ) : (
              <XCircle className="w-6 h-6 text-[#DC2626] shrink-0 mt-0.5" />
            )}
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.05em] text-[#5F5A54]">
                Verification Outcome
              </p>
              <h2 className="text-lg font-bold text-[#3A2418] mt-0.5">{verifyResult.outcome}</h2>
              <p className="text-sm text-[#5F5A54] mt-1">{verifyResult.reason}</p>
              {verifyResult.collectedAt && (
                <p className="text-xs font-mono text-[#5F5A54] mt-2 tabular-nums">
                  Previous collection timestamp: {formatKenyaDate(verifyResult.collectedAt)}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Valid Verification -> Collection Type Selection + Receiver Check + Handover Step */}
      {verifyResult?.valid && verifyResult.parcel && (
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
          <div className="bg-[#F0FDF4] border-b border-[#BBF7D0] px-5 py-4 flex items-center gap-3">
            <CheckCircle2 className="w-6 h-6 text-[#16A34A] shrink-0" />
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.05em] text-[#15803D]">
                Verification Passed
              </p>
              <h2 className="text-lg font-bold text-[#166534]">{verifyResult.outcome}</h2>
            </div>
          </div>

          <div className="p-5 sm:p-6 space-y-6">
            {/* Limited Parcel Summary (never exposes buyer email or full contact details) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[#FAF5EC]/70 border border-[#E8DCC9] rounded-xl p-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D] flex items-center gap-1">
                  <UserCheck className="w-3.5 h-3.5 text-[#C65A28]" /> Registered Original Buyer
                </p>
                <p className="text-base font-bold text-[#3A2418] mt-1">{verifyResult.parcel.customerName}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D] flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-[#C65A28]" /> Masked Buyer Phone
                </p>
                <p className="text-base font-mono font-bold text-[#3A2418] mt-1 tabular-nums">{verifyResult.parcel.maskedPhone}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D]">
                  Order Reference
                </p>
                <p className="text-sm font-mono font-bold text-[#C65A28] mt-1">{verifyResult.parcel.orderNumber}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D] flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-[#C65A28]" /> Order Date
                </p>
                <p className="text-sm font-medium text-[#3A2418] mt-1 tabular-nums">
                  {formatKenyaDate(verifyResult.parcel.orderDate)}
                </p>
              </div>

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D]">
                  Assigned Pickup Point
                </p>
                <p className="text-sm font-semibold text-[#3A2418] mt-1">{verifyResult.parcel.pickupPointName}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D]">
                  Eligibility &amp; Status
                </p>
                <p className="text-sm font-semibold text-[#166534] mt-1">
                  {verifyResult.parcel.collectionEligibility} · {verifyResult.parcel.parcelStatus}
                </p>
              </div>
            </div>

            {/* Parcel Contents Summary */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.05em] text-[#8B857D] mb-2">
                Parcel Items ({verifyResult.parcel.itemCount} {verifyResult.parcel.itemCount === 1 ? "unit" : "units"})
              </h3>
              <div className="border border-[#E8DCC9] rounded-lg divide-y divide-[#F0E6D8]">
                {verifyResult.parcel.items.length === 0 ? (
                  <p className="px-4 py-3 text-sm text-[#5F5A54]">Order item list unavailable.</p>
                ) : (
                  verifyResult.parcel.items.map((item, idx) => (
                    <div key={idx} className="px-4 py-2.5 flex items-center justify-between text-sm">
                      <span className="font-medium text-[#3A2418]">{item.name}</span>
                      <span className="font-mono font-semibold text-[#5F5A54] tabular-nums">x{item.quantity}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Step 1: Collection Type Selector */}
            <div className="border-t border-[#E8DCC9] pt-5 space-y-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[#3A2418]">
                  Collection Type *
                </p>
                <p className="text-xs text-[#5F5A54] mt-0.5">
                  Identify who is physically collecting the parcel at the desk.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-xl p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setCollectionType("original_buyer");
                    setIdentityConfirmed(false);
                  }}
                  className={`min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-semibold text-left transition whitespace-nowrap flex items-center justify-center gap-2 ${
                    collectionType === "original_buyer"
                      ? "bg-[#C65A28] text-white"
                      : "text-[#5F5A54] hover:text-[#3A2418]"
                  }`}
                >
                  <UserCheck className="w-4 h-4 shrink-0" />
                  <span>Original Buyer Collecting</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCollectionType("authorized_representative");
                    setIdentityConfirmed(false);
                  }}
                  className={`min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-semibold text-left transition whitespace-nowrap flex items-center justify-center gap-2 ${
                    collectionType === "authorized_representative"
                      ? "bg-[#C65A28] text-white"
                      : "text-[#5F5A54] hover:text-[#3A2418]"
                  }`}
                >
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Authorized Representative Collecting</span>
                </button>
              </div>
            </div>

            {/* Option A: Original Buyer Collecting */}
            {collectionType === "original_buyer" && (
              <div className="space-y-4">
                <label className="flex items-start gap-3 p-3.5 rounded-lg border border-[#E8DCC9] bg-[#FAF5EC]/50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={identityConfirmed}
                    onChange={(e) => setIdentityConfirmed(e.target.checked)}
                    className="mt-0.5 h-5 w-5 rounded border-[#C65A28] text-[#C65A28] focus:ring-[#C65A28]"
                  />
                  <span className="text-sm font-medium text-[#3A2418] leading-snug">
                    I have visually verified the customer&apos;s order confirmation email and confirmed the receiver&apos;s identity matches{" "}
                    <strong>{verifyResult.parcel.customerName}</strong> ({verifyResult.parcel.maskedPhone}).
                  </span>
                </label>

                <div>
                  <label htmlFor="handover-notes" className="block text-xs font-medium text-[#5F5A54] mb-1">
                    Handover Notes (Optional)
                  </label>
                  <input
                    id="handover-notes"
                    type="text"
                    value={handoverNotes}
                    onChange={(e) => setHandoverNotes(e.target.value)}
                    placeholder="e.g., Collected in person with ID check"
                    className="w-full min-h-[42px] px-3 rounded-lg border border-[#E8DCC9] bg-white text-sm text-[#3A2418]"
                  />
                </div>

                <button
                  type="button"
                  disabled={!canReleaseHandover || isHandingOver}
                  onClick={handleConfirmHandover}
                  className="w-full sm:w-auto min-h-[48px] px-6 py-3 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  {isHandingOver ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Recording Collection...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Confirm Parcel Handover</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Option B: Authorized Representative Collecting */}
            {collectionType === "authorized_representative" && (
              <div className="space-y-5">
                {/* Active Authorization Status Banner */}
                {activeAuth && (
                  <div
                    className={`rounded-xl border p-4 space-y-3 ${
                      activeAuth.authorizationStatus === "approved"
                        ? "bg-[#F0FDF4] border-[#BBF7D0]"
                        : activeAuth.authorizationStatus === "declined"
                          ? "bg-[#FEF2F2] border-[#FECACA]"
                          : "bg-[#FFFBEB] border-[#FDE68A]"
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-start gap-2.5">
                        {activeAuth.authorizationStatus === "approved" ? (
                          <CheckCircle2 className="w-5 h-5 text-[#16A34A] shrink-0 mt-0.5" />
                        ) : activeAuth.authorizationStatus === "declined" ? (
                          <XCircle className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
                        ) : (
                          <MailCheck className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
                        )}
                        <div>
                          <p className="text-sm font-bold text-[#3A2418]">
                            {activeAuth.authorizationStatus === "approved"
                              ? "Buyer Approved Representative Collection"
                              : activeAuth.authorizationStatus === "declined"
                                ? "Buyer Declined Representative Collection"
                                : activeAuth.authorizationStatus === "expired"
                                  ? "Authorization Link Expired"
                                  : "Awaiting Original Buyer Email Approval"}
                          </p>
                          <p className="text-xs text-[#5F5A54] mt-0.5 tabular-nums">
                            Collector: <strong>{activeAuth.representativeFullName}</strong> · {activeAuth.representativePhoneMasked}
                            {" · "}
                            {formatIdTypeLabel(activeAuth.representativeIdType)}
                            {activeAuth.representativeIdMasked ? ` (${activeAuth.representativeIdMasked})` : ""}
                            {activeAuth.relationshipToBuyer ? ` · ${activeAuth.relationshipToBuyer}` : ""}
                          </p>
                          <p className="text-xs text-[#5F5A54] mt-1 tabular-nums">
                            {activeAuth.respondedAt
                              ? `Buyer responded: ${formatKenyaDate(activeAuth.respondedAt)}`
                              : `Requested: ${formatKenyaDate(activeAuth.requestedAt)} · Expires: ${formatKenyaDate(activeAuth.expiresAt)}`}
                          </p>
                        </div>
                      </div>

                      {activeAuth.authorizationStatus === "pending" && (
                        <button
                          type="button"
                          disabled={checkingAuthStatus}
                          onClick={() => void refreshAuthorizationStatus(verifyResult.parcel!.orderId, { manual: true })}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#E8DCC9] bg-white text-xs font-semibold text-[#3A2418] hover:bg-[#FAF5EC] inline-flex items-center gap-1.5 shrink-0 self-start"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${checkingAuthStatus ? "animate-spin text-[#C65A28]" : ""}`} />
                          <span>{checkingAuthStatus ? "Checking..." : "Check Buyer Response"}</span>
                        </button>
                      )}
                    </div>

                    {activeAuth.authorizationStatus === "declined" && (
                      <p className="text-xs font-semibold text-[#991B1B]">
                        Handover is strictly blocked because the original buyer declined this request. Only the original buyer can collect or approve a new request.
                      </p>
                    )}
                  </div>
                )}

                {/* Representative Capture Form (shown when not yet approved, or to initiate / update request) */}
                {activeAuth?.authorizationStatus !== "approved" && (
                  <form onSubmit={handleRequestBuyerAuthorization} className="space-y-4 border border-[#E8DCC9] rounded-xl p-4 sm:p-5 bg-[#FAF5EC]/40">
                    <div>
                      <h3 className="text-sm font-bold text-[#3A2418]">
                        Representative Verification &amp; Buyer Email Authorization
                      </h3>
                      <p className="text-xs text-[#5F5A54] mt-0.5">
                        Knowing the pickup code alone is not enough. Capture the representative&apos;s details below and send a confirmation email to the original buyer for explicit approval.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label htmlFor="rep-full-name" className="block text-xs font-semibold text-[#3A2418] mb-1">
                          Representative&apos;s Full Legal Name *
                        </label>
                        <input
                          id="rep-full-name"
                          type="text"
                          required
                          value={repFullName}
                          onChange={(e) => setRepFullName(e.target.value)}
                          placeholder="e.g., Peter Kamau Njoroge"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418]"
                        />
                      </div>

                      <div>
                        <label htmlFor="rep-phone" className="block text-xs font-semibold text-[#3A2418] mb-1">
                          Active Phone Number *
                        </label>
                        <input
                          id="rep-phone"
                          type="tel"
                          required
                          value={repPhone}
                          onChange={(e) => setRepPhone(e.target.value)}
                          placeholder="07XX XXX XXX or +254..."
                          className="w-full min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418]"
                        />
                      </div>

                      <div>
                        <label htmlFor="rep-id-type" className="block text-xs font-semibold text-[#3A2418] mb-1">
                          Identification Document Type *
                        </label>
                        <select
                          id="rep-id-type"
                          value={repIdType}
                          onChange={(e) => setRepIdType(e.target.value)}
                          className="w-full min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418]"
                        >
                          {REPRESENTATIVE_ID_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="rep-id-number" className="block text-xs font-semibold text-[#3A2418] mb-1">
                          Identification Number (Only Where Necessary)
                        </label>
                        <input
                          id="rep-id-number"
                          type="text"
                          value={repIdNumber}
                          onChange={(e) => setRepIdNumber(e.target.value)}
                          placeholder="Optional — encrypted & never public"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] bg-white font-mono text-sm text-[#3A2418]"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor="rep-relationship" className="block text-xs font-semibold text-[#3A2418] mb-1">
                          Relationship to Original Buyer (Optional)
                        </label>
                        <input
                          id="rep-relationship"
                          type="text"
                          value={repRelationship}
                          onChange={(e) => setRepRelationship(e.target.value)}
                          placeholder="e.g., Spouse, Sibling, Colleague, Courier"
                          className="w-full min-h-[42px] px-3 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418]"
                        />
                      </div>
                    </div>

                    <p className="text-xs text-[#5F5A54] border-t border-[#E8DCC9] pt-3 tabular-nums">
                      Order: <span className="font-mono font-semibold text-[#3A2418]">{verifyResult.parcel.orderNumber}</span>
                      {" · "}
                      Attendant: <span className="font-semibold text-[#3A2418]">{personnel?.fullName || "Pickup Attendant"}</span>
                      {" · "}
                      Date/Time: <span className="font-semibold text-[#3A2418]">{formatKenyaDate(new Date().toISOString())}</span>
                    </p>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="submit"
                        disabled={sendingAuthRequest}
                        className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2"
                      >
                        {sendingAuthRequest ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Sending Email to Buyer...</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-4 h-4" />
                            <span>{activeAuth ? "Resend Buyer Email Authorization" : "Send Buyer Email Authorization"}</span>
                          </>
                        )}
                      </button>
                      <span className="text-xs text-[#5F5A54]">
                        Buyer&apos;s email remains private and is never shown here.
                      </span>
                    </div>
                  </form>
                )}

                {/* Final Handover Controls for Approved Representative */}
                <div className="space-y-4">
                  <label
                    className={`flex items-start gap-3 p-3.5 rounded-lg border ${
                      activeAuth?.authorizationStatus === "approved"
                        ? "border-[#BBF7D0] bg-[#F0FDF4]/60 cursor-pointer"
                        : "border-[#E8DCC9] bg-[#FAF5EC]/40 opacity-60 cursor-not-allowed"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={activeAuth?.authorizationStatus !== "approved"}
                      checked={identityConfirmed}
                      onChange={(e) => setIdentityConfirmed(e.target.checked)}
                      className="mt-0.5 h-5 w-5 rounded border-[#C65A28] text-[#C65A28] focus:ring-[#C65A28]"
                    />
                    <span className="text-sm font-medium text-[#3A2418] leading-snug">
                      I have inspected the representative&apos;s {activeAuth ? formatIdTypeLabel(activeAuth.representativeIdType) : "identification document"} and confirmed the person collecting is{" "}
                      <strong>{activeAuth?.representativeFullName || repFullName || "the buyer-approved representative"}</strong>.
                    </span>
                  </label>

                  <div>
                    <label htmlFor="rep-handover-notes" className="block text-xs font-medium text-[#5F5A54] mb-1">
                      Handover Notes (Optional)
                    </label>
                    <input
                      id="rep-handover-notes"
                      type="text"
                      value={handoverNotes}
                      onChange={(e) => setHandoverNotes(e.target.value)}
                      placeholder="e.g., Representative presented matching original ID"
                      className="w-full min-h-[42px] px-3 rounded-lg border border-[#E8DCC9] bg-white text-sm text-[#3A2418]"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={!canReleaseHandover || isHandingOver}
                    onClick={handleConfirmHandover}
                    className="w-full sm:w-auto min-h-[48px] px-6 py-3 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                  >
                    {isHandingOver ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Recording Representative Collection...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Confirm Representative Handover</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 3 & 4. PENDING COLLECTIONS & SUCCESSFULLY COLLECTED PARCELS
// ============================================================================
export function DeliveryOrdersListView({ mode }: { mode: "pending" | "collected" }) {
  const { personnel, loadingPersonnel, liveVersion, refreshOverview } = useOutletContext<DeliveryOutletContext>();
  const cacheKey = personnel?.pickupPointId ? `oda_delivery_orders_v1:${personnel.pickupPointId}:${mode}` : "";

  const readOrdersCache = (): any[] | null => {
    try {
      if (!cacheKey || typeof window === "undefined") return null;
      const raw = window.sessionStorage.getItem(cacheKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const [orders, setOrders] = useState<any[]>(() => readOrdersCache() || []);
  const [loading, setLoading] = useState<boolean>(() => !readOrdersCache());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const lastLiveVersionRef = useRef<number>(liveVersion);
  const lastOrdersSnapshotRef = useRef<string>(
    (() => {
      const cached = readOrdersCache();
      return cached ? JSON.stringify(cached) : "";
    })()
  );

  const fetchOrders = useCallback(async (opts?: { silent?: boolean; manual?: boolean }) => {
    if (!cacheKey) return;
    const cached = readOrdersCache();
    if (!cached && !opts?.silent) {
      setLoading(true);
    } else if (opts?.manual) {
      setIsRefreshing(true);
    }
    try {
      const headers = await getAuthHeader();
      const params = new URLSearchParams({ filter: mode });
      const res = await fetch(`/api/delivery/orders?${params.toString()}`, {
        headers,
        cache: "no-store"
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const list = json.orders || [];
        const snapshot = JSON.stringify(list);
        if (snapshot !== lastOrdersSnapshotRef.current) {
          lastOrdersSnapshotRef.current = snapshot;
          setOrders(list);
          try {
            if (typeof window !== "undefined") {
              window.sessionStorage.setItem(cacheKey, snapshot);
            }
          } catch {
            // Ignore quota errors
          }
        }
      } else if (!cached) {
        notify.error(json?.error || "Failed to load parcels.");
      }
    } catch {
      if (!cached) notify.error("Network error loading parcels.");
    } finally {
      setLoading(false);
      if (opts?.manual) {
        setIsRefreshing(false);
      }
    }
  }, [mode, cacheKey]);

  useEffect(() => {
    if (!loadingPersonnel && personnel?.pickupPointId) {
      const cached = readOrdersCache();
      if (cached) {
        const snapshot = JSON.stringify(cached);
        lastOrdersSnapshotRef.current = snapshot;
        setOrders(cached);
        setLoading(false);
      }
      void fetchOrders({ silent: Boolean(cached) });
    } else if (!loadingPersonnel) {
      setLoading(false);
    }
  }, [loadingPersonnel, personnel?.pickupPointId, mode, fetchOrders]);

  useEffect(() => {
    if (liveVersion > lastLiveVersionRef.current) {
      lastLiveVersionRef.current = liveVersion;
      if (!loadingPersonnel && personnel?.pickupPointId) {
        void fetchOrders({ silent: true });
      }
    }
  }, [liveVersion, loadingPersonnel, personnel?.pickupPointId, fetchOrders]);

  const queryNorm = search.trim().toLowerCase();
  const visibleOrders = queryNorm
    ? orders.filter(
        (row) =>
          String(row.orderNumber || "").toLowerCase().includes(queryNorm) ||
          String(row.customerName || "").toLowerCase().includes(queryNorm) ||
          String(row.maskedPhone || "").toLowerCase().includes(queryNorm)
      )
    : orders;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            {personnel?.pickupPoint?.name || "Pickup Hub"}
          </p>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight mt-0.5">
            {mode === "pending" ? "Pending Collections" : "Successfully Collected Parcels"}
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order # or customer..."
              className="w-full min-h-[42px] pl-9 pr-3 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-sm text-[#3A2418]"
            />
          </div>
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => {
              void fetchOrders({ silent: true, manual: true });
              void refreshOverview();
            }}
            className="min-h-[42px] px-3 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-[#3A2418] hover:bg-[#FAF5EC] disabled:opacity-60"
            aria-label="Refresh parcels"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin text-[#C65A28]" : ""}`} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="py-16 flex justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-[#C65A28]" />
        </div>
      ) : visibleOrders.length === 0 ? (
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-10 text-center">
          <Package className="w-8 h-8 text-[#8B857D] mx-auto mb-2" />
          <p className="text-sm font-semibold text-[#3A2418]">
            {queryNorm
              ? "No matching parcels found"
              : mode === "pending"
                ? "No parcels awaiting collection right now"
                : "No collected parcels recorded yet"}
          </p>
          <p className="text-xs text-[#5F5A54] mt-1">
            {queryNorm
              ? "Try a different order reference or customer name."
              : mode === "pending"
                ? "Paid orders marked Ready for Collection at this pickup point will appear here."
                : "Completed parcel handovers appear here with collection timestamps."}
          </p>
        </div>
      ) : (
        <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl divide-y divide-[#F0E6D8]">
          {visibleOrders.map((order) => (
            <div key={order.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-mono font-bold text-[#C65A28]">{order.orderNumber}</span>
                  <span className="text-[#8B857D]">·</span>
                  <span className="font-semibold text-[#3A2418]">{order.customerName}</span>
                  <span className="text-[#8B857D]">·</span>
                  <span className="font-mono text-xs text-[#5F5A54]">{order.maskedPhone}</span>
                </div>
                <p className="text-xs text-[#5F5A54]">
                  {(order.items || []).map((i: any) => `${i.name} (x${i.quantity})`).join(", ") || "Parcel items"}
                </p>
                <p className="text-xs text-[#8B857D] tabular-nums">
                  Order Date: {formatKenyaDate(order.orderDate)}
                  {order.collectedAt ? ` · Collected: ${formatKenyaDate(order.collectedAt)}` : ""}
                  {order.collectionType === "authorized_representative" && order.actualCollectorName
                    ? ` · Collected by Representative: ${order.actualCollectorName}`
                    : ""}
                </p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-semibold text-[#3A2418]">
                  {order.collectionStatus}
                  {order.collectionType === "authorized_representative" ? " · Third-Party" : ""}
                </span>
                {mode === "pending" && (
                  <Link
                    to={`/delivery/dashboard/verify?orderRef=${encodeURIComponent(order.orderNumber)}`}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Verify Code</span>
                  </Link>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 5. COLLECTION HISTORY & VERIFICATION LOGS
// ============================================================================
export function DeliveryHistoryView() {
  const { personnel, loadingPersonnel, liveVersion } = useOutletContext<DeliveryOutletContext>();
  const cacheKey = personnel?.pickupPointId ? `oda_delivery_history_v1:${personnel.pickupPointId}` : "";

  const readHistoryCache = (): { collections: any[]; attempts: any[] } | null => {
    try {
      if (!cacheKey || typeof window === "undefined") return null;
      const raw = window.sessionStorage.getItem(cacheKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const initialHistory = readHistoryCache();
  const [collections, setCollections] = useState<any[]>(initialHistory?.collections || []);
  const [attempts, setAttempts] = useState<any[]>(initialHistory?.attempts || []);
  const [loading, setLoading] = useState(!initialHistory);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const lastLiveVersionRef = useRef<number>(liveVersion);
  const lastHistorySnapshotRef = useRef<string>(initialHistory ? JSON.stringify(initialHistory) : "");

  const loadHistory = useCallback(async (opts?: { silent?: boolean; manual?: boolean }) => {
    if (!cacheKey) return;
    const cached = readHistoryCache();
    if (!cached && !opts?.silent) {
      setLoading(true);
    } else if (opts?.manual) {
      setIsRefreshing(true);
    }
    try {
      const headers = await getAuthHeader();
      const res = await fetch("/api/delivery/history", {
        headers,
        cache: "no-store"
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const nextCollections = json.collections || [];
        const nextAttempts = json.verificationAttempts || [];
        const snapshot = JSON.stringify({
          collections: nextCollections,
          attempts: nextAttempts
        });
        if (snapshot !== lastHistorySnapshotRef.current) {
          lastHistorySnapshotRef.current = snapshot;
          setCollections(nextCollections);
          setAttempts(nextAttempts);
          try {
            if (typeof window !== "undefined") {
              window.sessionStorage.setItem(cacheKey, snapshot);
            }
          } catch {
            // Ignore quota errors
          }
        }
      }
    } finally {
      setLoading(false);
      if (opts?.manual) {
        setIsRefreshing(false);
      }
    }
  }, [cacheKey]);

  useEffect(() => {
    if (!loadingPersonnel && personnel?.pickupPointId) {
      void loadHistory({ silent: Boolean(readHistoryCache()) });
    } else if (!loadingPersonnel) {
      setLoading(false);
    }
  }, [loadingPersonnel, personnel?.pickupPointId, loadHistory]);

  useEffect(() => {
    if (liveVersion > lastLiveVersionRef.current) {
      lastLiveVersionRef.current = liveVersion;
      if (!loadingPersonnel && personnel?.pickupPointId) {
        void loadHistory({ silent: true });
      }
    }
  }, [liveVersion, loadingPersonnel, personnel?.pickupPointId, loadHistory]);

  if (loading) {
    return (
      <div className="py-16 flex justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-[#C65A28]" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            Audit Log · {personnel?.pickupPoint?.name || "Pickup Point"}
          </p>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight mt-0.5">
            Collection History
          </h1>
        </div>
        <button
          type="button"
          disabled={isRefreshing}
          onClick={() => void loadHistory({ silent: true, manual: true })}
          className="px-3.5 py-2 rounded-lg border border-[#E8DCC9] bg-[#FFFDF8] text-sm font-medium text-[#3A2418] hover:bg-[#FAF5EC] inline-flex items-center gap-1.5 disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin text-[#C65A28]" : ""}`} />
          <span>{isRefreshing ? "Syncing..." : "Refresh"}</span>
        </button>
      </div>

      <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E8DCC9]">
          <h2 className="text-base font-bold text-[#3A2418]">Completed Handover Audits ({collections.length})</h2>
        </div>
        {collections.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#5F5A54]">
            No parcel collections logged yet.
          </div>
        ) : (
          <div className="divide-y divide-[#F0E6D8]">
            {collections.map((c) => (
              <div key={c.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-[#3A2418]">
                    <span className="font-mono text-[#C65A28]">{c.order_reference}</span>
                    <span className="text-[#8B857D] mx-1.5">·</span>
                    <span>{c.actual_collector_name || c.receiver_name} ({c.actual_collector_phone || c.masked_phone})</span>
                    {c.collection_type === "authorized_representative" && (
                      <span className="text-xs font-normal text-[#5F5A54] ml-1.5">
                        · Representative for {c.original_buyer_name || "Original Buyer"}
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-[#5F5A54] mt-0.5">
                    Method: {c.collection_type === "authorized_representative" ? "Buyer Email Auth + Pickup Code" : "Email Pickup Code"} · Attendant: {c.attendant_name}
                    {c.notes ? ` · Note: ${c.notes}` : ""}
                  </p>
                </div>
                <span className="text-xs font-mono text-[#5F5A54] tabular-nums shrink-0">
                  {formatKenyaDate(c.collected_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E8DCC9]">
          <h2 className="text-base font-bold text-[#3A2418]">Recent Verification Checks ({attempts.length})</h2>
        </div>
        {attempts.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#5F5A54]">
            No verification checks recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-[#F0E6D8]">
            {attempts.map((a) => (
              <div key={a.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-[#3A2418]">{a.outcome}</span>
                  {a.submitted_order_ref && (
                    <span className="font-mono text-[#C65A28] ml-2">{a.submitted_order_ref}</span>
                  )}
                  <p className="text-[#5F5A54] mt-0.5">{a.reason}</p>
                </div>
                <span className="font-mono text-[#8B857D] tabular-nums shrink-0">
                  {formatKenyaDate(a.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 6. PROFILE & ACCOUNT SETTINGS
// ============================================================================
export function DeliveryProfileView() {
  const { personnel, refreshPersonnel } = useOutletContext<DeliveryOutletContext>();
  const [fullName, setFullName] = useState(personnel?.fullName || "");
  const [phone, setPhone] = useState(personnel?.phone || "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setFullName(personnel?.fullName || "");
    setPhone(personnel?.phone || "");
  }, [personnel?.id, personnel?.fullName, personnel?.phone]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      notify.error("Full name is required.");
      return;
    }
    setSaving(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch("/api/delivery/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ fullName: fullName.trim(), phone: phone.trim() })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        notify.error(json?.error || "Could not update profile.");
      } else {
        notify.success("Profile settings updated.");
        await refreshPersonnel();
      }
    } catch {
      notify.error("Network error saving profile.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
          Attendant Credentials
        </p>
        <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight mt-0.5">
          Profile &amp; Account Settings
        </h1>
      </div>

      <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm border-b border-[#E8DCC9] pb-4">
          <div>
            <p className="text-xs text-[#8B857D]">Employee Code</p>
            <p className="font-mono font-bold text-[#3A2418] mt-0.5">{personnel?.employeeCode || "—"}</p>
          </div>
          <div>
            <p className="text-xs text-[#8B857D]">Account Status</p>
            <p className="font-semibold text-[#166534] capitalize mt-0.5">
              {personnel?.status || "Active"} · Approved
            </p>
          </div>
          <div>
            <p className="text-xs text-[#8B857D]">Registered Email</p>
            <p className="font-medium text-[#3A2418] mt-0.5">{personnel?.email}</p>
          </div>
          <div>
            <p className="text-xs text-[#8B857D]">Assigned Pickup Location</p>
            <p className="font-medium text-[#3A2418] mt-0.5">
              {personnel?.pickupPoint ? `${personnel.pickupPoint.name} (${personnel.pickupPoint.code})` : "Not assigned"}
            </p>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#3A2418] mb-1">Full Name</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#3A2418] mb-1">Phone Number</label>
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+254 7XX XXX XXX"
              className="w-full min-h-[44px] px-3.5 rounded-lg border border-[#D8CBB8] bg-white text-sm text-[#3A2418]"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-60 text-white text-sm font-semibold"
          >
            {saving ? "Saving..." : "Save Profile"}
          </button>
        </form>
      </div>
    </div>
  );
}
