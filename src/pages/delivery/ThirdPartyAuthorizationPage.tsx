import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Logo } from "../../components/ui/Logo";
import {
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Clock,
  MapPin,
  UserCheck,
  Loader2,
  AlertTriangle
} from "lucide-react";

interface PublicAuthorizationDetails {
  id: string;
  orderReference: string;
  pickupPointName: string;
  pickupPointLocation?: string;
  representativeFullName: string;
  representativePhoneMasked: string;
  representativeIdType: string;
  relationshipToBuyer?: string | null;
  attendantName: string;
  authorizationStatus: "pending" | "approved" | "declined" | "expired" | "consumed" | "cancelled";
  requestedAt: string;
  expiresAt: string;
  respondedAt?: string | null;
  consumedAt?: string | null;
}

const ID_TYPE_LABELS: Record<string, string> = {
  national_id: "National ID",
  passport: "Passport",
  driving_license: "Driving License",
  alien_id: "Alien ID",
  military_id: "Military ID",
  student_id: "Student ID",
  other: "Government ID"
};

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

export default function ThirdPartyAuthorizationPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") || "";
  const intent = (searchParams.get("intent") || "").toLowerCase();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authData, setAuthData] = useState<PublicAuthorizationDetails | null>(null);
  const [submittingDecision, setSubmittingDecision] = useState<"approve" | "decline" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadDetails() {
      if (!token.trim()) {
        setError("Missing authorization token. Please use the full confirmation link from your ODA Market email.");
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/delivery/public/third-party-authorization?token=${encodeURIComponent(token.trim())}`,
          { cache: "no-store" }
        );
        const json = await res.json().catch(() => null);
        if (!cancelled) {
          if (!res.ok || !json?.success || !json.authorization) {
            setError(json?.error || "Authorization link not found or expired.");
          } else {
            setAuthData(json.authorization);
          }
        }
      } catch {
        if (!cancelled) {
          setError("Could not reach ODA Market servers. Please check your connection and try again.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadDetails();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleDecision = async (decision: "approve" | "decline") => {
    if (!token.trim() || submittingDecision) return;
    setSubmittingDecision(decision);
    setActionError(null);
    try {
      const res = await fetch("/api/delivery/public/third-party-authorization/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim(), decision })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.error || "Could not record your response. Please refresh and try again.");
        if (json?.authorization) {
          setAuthData(json.authorization);
        }
      } else if (json.authorization) {
        setAuthData(json.authorization);
      }
    } catch {
      setActionError("Network error while recording your authorization decision.");
    } finally {
      setSubmittingDecision(null);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#FAF5EC] text-[#3A2418] flex flex-col">
      <header className="border-b border-[#E8DCC9] bg-[#FFFDF8]">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
            <Logo className="w-[120px]" />
          </Link>
          <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#8B857D]">
            Parcel Collection Authorization
          </span>
        </div>
      </header>

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {loading ? (
          <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-[#C65A28]" />
            <p className="text-sm font-medium text-[#5F5A54]">Verifying authorization request...</p>
          </div>
        ) : error ? (
          <div className="bg-[#FFFDF8] border border-[#FECACA] rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="flex items-start gap-3">
              <XCircle className="w-6 h-6 text-[#DC2626] shrink-0 mt-0.5" />
              <div>
                <h1 className="text-lg font-bold text-[#3A2418]">Authorization Link Unavailable</h1>
                <p className="text-sm text-[#5F5A54] mt-1">{error}</p>
              </div>
            </div>
            <Link
              to="/"
              className="inline-flex items-center px-4 py-2.5 rounded-lg bg-[#C65A28] text-white text-sm font-semibold hover:bg-[#B24E20]"
            >
              Return to ODA Market
            </Link>
          </div>
        ) : authData ? (
          <div className="bg-[#FFFDF8] border border-[#E8DCC9] rounded-2xl overflow-hidden">
            {/* Status Header */}
            <div
              className={`px-6 py-5 border-b ${
                authData.authorizationStatus === "approved"
                  ? "bg-[#F0FDF4] border-[#BBF7D0]"
                  : authData.authorizationStatus === "declined"
                    ? "bg-[#FEF2F2] border-[#FECACA]"
                    : authData.authorizationStatus === "pending"
                      ? "bg-[#FAF5EC] border-[#E8DCC9]"
                      : "bg-[#FFFBEB] border-[#FDE68A]"
              }`}
            >
              <div className="flex items-start gap-3">
                {authData.authorizationStatus === "approved" || authData.authorizationStatus === "consumed" ? (
                  <CheckCircle2 className="w-6 h-6 text-[#16A34A] shrink-0 mt-0.5" />
                ) : authData.authorizationStatus === "declined" ? (
                  <XCircle className="w-6 h-6 text-[#DC2626] shrink-0 mt-0.5" />
                ) : authData.authorizationStatus === "expired" || authData.authorizationStatus === "cancelled" ? (
                  <AlertTriangle className="w-6 h-6 text-[#D97706] shrink-0 mt-0.5" />
                ) : (
                  <ShieldCheck className="w-6 h-6 text-[#C65A28] shrink-0 mt-0.5" />
                )}
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5F5A54]">
                    Third-Party Collection Confirmation
                  </p>
                  <h1 className="text-xl font-bold text-[#3A2418] mt-0.5">
                    {authData.authorizationStatus === "approved"
                      ? "Representative Collection Approved"
                      : authData.authorizationStatus === "consumed"
                        ? "Parcel Collected by Authorized Representative"
                        : authData.authorizationStatus === "declined"
                          ? "Collection Request Declined"
                          : authData.authorizationStatus === "expired"
                            ? "Authorization Request Expired"
                            : authData.authorizationStatus === "cancelled"
                              ? "Authorization Request Superseded"
                              : `Authorize ${authData.representativeFullName} to Collect Order ${authData.orderReference}?`}
                  </h1>
                </div>
              </div>
            </div>

            {/* Body Details */}
            <div className="p-6 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[#FAF5EC]/70 border border-[#E8DCC9] rounded-xl p-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D]">
                    Order Reference
                  </p>
                  <p className="text-base font-mono font-bold text-[#C65A28] mt-1">{authData.orderReference}</p>
                </div>

                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D] flex items-center gap-1">
                    <UserCheck className="w-3.5 h-3.5 text-[#C65A28]" /> Representative Name
                  </p>
                  <p className="text-base font-bold text-[#3A2418] mt-1">{authData.representativeFullName}</p>
                </div>

                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D]">
                    Representative Phone (Masked)
                  </p>
                  <p className="text-sm font-mono font-semibold text-[#3A2418] mt-1 tabular-nums">
                    {authData.representativePhoneMasked}
                  </p>
                </div>

                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D]">
                    ID Document Type
                  </p>
                  <p className="text-sm font-semibold text-[#3A2418] mt-1">
                    {ID_TYPE_LABELS[authData.representativeIdType] || authData.representativeIdType}
                    {authData.relationshipToBuyer ? ` · ${authData.relationshipToBuyer}` : ""}
                  </p>
                </div>

                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D] flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-[#C65A28]" /> Pickup Point
                  </p>
                  <p className="text-sm font-semibold text-[#3A2418] mt-1">{authData.pickupPointName}</p>
                  {authData.pickupPointLocation && (
                    <p className="text-xs text-[#5F5A54] mt-0.5">{authData.pickupPointLocation}</p>
                  )}
                </div>

                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8B857D] flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-[#C65A28]" /> Desk Attendant &amp; Validity
                  </p>
                  <p className="text-sm font-medium text-[#3A2418] mt-1">{authData.attendantName}</p>
                  <p className="text-xs text-[#5F5A54] mt-0.5 tabular-nums">
                    Expires: {formatKenyaTime(authData.expiresAt)}
                  </p>
                </div>
              </div>

              <div className="border border-[#E8DCC9] rounded-xl p-4 bg-[#FAF5EC]/40 text-xs text-[#5F5A54] leading-relaxed">
                <strong className="text-[#3A2418]">Important Ownership Notice:</strong> Only approve if you personally instructed{" "}
                <strong className="text-[#3A2418]">{authData.representativeFullName}</strong> to collect this parcel on your behalf. Your order remains registered under your ODA Market buyer account, and the representative will be recorded solely as the physical collector.
              </div>

              {actionError && (
                <div role="alert" className="bg-[#FEF2F2] border border-[#FECACA] rounded-xl p-4 text-sm text-[#991B1B]">
                  {actionError}
                </div>
              )}

              {authData.authorizationStatus === "pending" ? (
                <div className="space-y-3">
                  {intent === "decline" && (
                    <p className="text-xs font-semibold text-[#B91C1C]">
                      You selected Decline from your email. Confirm below to block release of this parcel.
                    </p>
                  )}
                  {intent === "approve" && (
                    <p className="text-xs font-semibold text-[#15803D]">
                      Click Approve Representative Collection below to allow parcel handover at {authData.pickupPointName}.
                    </p>
                  )}
                  <div className="flex flex-col sm:flex-row gap-3">
                    <button
                      type="button"
                      disabled={Boolean(submittingDecision)}
                      onClick={() => void handleDecision("approve")}
                      className={`flex-1 min-h-[48px] px-5 py-3 rounded-xl bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 ${
                        intent === "approve" ? "ring-2 ring-offset-2 ring-[#16A34A]" : ""
                      }`}
                    >
                      {submittingDecision === "approve" ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      <span>Approve Representative Collection</span>
                    </button>

                    <button
                      type="button"
                      disabled={Boolean(submittingDecision)}
                      onClick={() => void handleDecision("decline")}
                      className={`min-h-[48px] px-5 py-3 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] hover:bg-[#FEE2E2] disabled:opacity-60 text-[#B91C1C] text-sm font-semibold inline-flex items-center justify-center gap-2 ${
                        intent === "decline" ? "ring-2 ring-offset-2 ring-[#DC2626]" : ""
                      }`}
                    >
                      {submittingDecision === "decline" ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <XCircle className="w-4 h-4" />
                      )}
                      <span>Decline Request</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 border-t border-[#E8DCC9] pt-4">
                  <p className="text-sm text-[#3A2418] tabular-nums">
                    {authData.respondedAt
                      ? `Decision recorded on ${formatKenyaTime(authData.respondedAt)}.`
                      : "This authorization request is no longer active."}
                    {authData.consumedAt
                      ? ` Parcel handed over on ${formatKenyaTime(authData.consumedAt)}.`
                      : ""}
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Link
                      to="/track-order"
                      className="px-4 py-2.5 rounded-lg bg-[#C65A28] hover:bg-[#B24E20] text-white text-sm font-semibold"
                    >
                      Track My Orders
                    </Link>
                    <Link
                      to="/"
                      className="px-4 py-2.5 rounded-lg border border-[#E8DCC9] text-sm font-medium text-[#3A2418] hover:bg-[#FAF5EC]"
                    >
                      Return Home
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
