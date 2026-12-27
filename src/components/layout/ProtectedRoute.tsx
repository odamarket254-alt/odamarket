import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuthStore } from "../../store/useAuthStore";
import { Loader2 } from "lucide-react";

interface ProtectedRouteProps {
  allowedRoles: Array<"customer" | "buyer" | "seller" | "admin" | "super_admin" | "manager" | "cashier" | "warehouse_staff" | "moderator" | "support_agent" | "content_manager" | "delivery_personnel">;
}

export default function ProtectedRoute({ allowedRoles }: ProtectedRouteProps) {
  const { user, profile, isLoading, pendingOtpChallenge } = useAuthStore();
  const location = useLocation();

  /*
   * Handle the loading state while the Session and Profile are being fetched.
   */
  if (isLoading || (!profile && user && !pendingOtpChallenge)) {
    return (
      <div className="flex h-[100dvh] w-full items-center justify-center bg-background text-[#C65A28] dark:text-[#C65A28]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  /*
   * Redirect users who are not signed in or who have an unverified OTP login challenge.
   */
  if (!user || !profile || pendingOtpChallenge) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  /*
   * Check if the user role is authorized to view this route
   */
  if (!allowedRoles.includes(profile.role)) {
    let fallbackDashboard = `/${profile.role}/dashboard`;
    if (profile.role === "customer" || profile.role === "buyer") {
      fallbackDashboard = "/buyer/dashboard";
    } else if (profile.role === "delivery_personnel") {
      fallbackDashboard = "/delivery/dashboard";
    } else if (["admin", "super_admin", "manager", "cashier", "warehouse_staff", "moderator", "support_agent", "content_manager"].includes(profile.role)) {
      fallbackDashboard = "/admin/dashboard";
    }
    return <Navigate to={fallbackDashboard} replace />;
  }

  return <Outlet />;
}
