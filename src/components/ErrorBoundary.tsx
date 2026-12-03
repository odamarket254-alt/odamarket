import React, { ErrorInfo, ReactNode } from "react";
import { AlertTriangle, Home, RefreshCw } from "lucide-react";
import { CUSTOMER_MESSAGES, logClientDeveloperError } from "../lib/errorHandling";

interface Props {
  children?: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  isAuthError: boolean;
}

export class ErrorBoundary extends React.Component<Props, State> {
  public state: State = {
    hasError: false,
    isAuthError: false,
  };

  public static getDerivedStateFromError(error: Error): State {
    const msg = String(error?.message || "");
    const isAuthError =
      msg.includes("Refresh Token") ||
      msg.includes("refresh_token") ||
      msg.includes("Invalid Refresh Token");
    return { hasError: true, isAuthError };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    logClientDeveloperError(error, {
      operation: this.state.isAuthError ? "session" : "general",
      extra: {
        componentStack: errorInfo?.componentStack?.slice(0, 600),
      },
    });

    if (this.state.isAuthError) {
      try {
        const keys = Object.keys(window.localStorage);
        for (const key of keys) {
          if (key.includes("supabase-auth")) {
            window.localStorage.removeItem(key);
          }
        }
      } catch {
        // Ignore storage errors
      }
      window.location.href = "/login?expired=true";
      return;
    }

    const msg = error?.message || "";
    const isChunkOrHookMismatch =
      msg.includes("reading 'useContext'") ||
      msg.includes("reading 'useState'") ||
      msg.includes("reading 'useEffect'") ||
      msg.includes("Invalid hook call") ||
      msg.includes("Failed to fetch dynamically imported module") ||
      msg.includes("Importing a module script failed");

    if (isChunkOrHookMismatch) {
      try {
        const reloadKey = "oda_chunk_reload_ts";
        const lastReload = Number(window.sessionStorage.getItem(reloadKey) || "0");
        const now = Date.now();
        if (!lastReload || now - lastReload > 10000) {
          window.sessionStorage.setItem(reloadKey, String(now));
          window.location.reload();
        }
      } catch {
        // Ignore session storage errors
      }
    }
  }

  private handleReset = () => {
    this.setState({ hasError: false, isAuthError: false });
    window.location.reload();
  };

  private handleGoHome = () => {
    this.setState({ hasError: false, isAuthError: false });
    window.location.href = "/";
  };

  public render() {
    if (this.state.hasError) {
      if (this.state.isAuthError) {
        return null;
      }
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div className="min-h-[70vh] w-full bg-[#FAF5EC] flex items-center justify-center px-4 py-12">
          <div className="max-w-md w-full bg-[#FFFDF8] border border-[#E8DCC9] rounded-[20px] p-8 text-center shadow-sm">
            <div className="w-14 h-14 rounded-full bg-orange-50 border border-orange-200 text-[#C65A28] flex items-center justify-center mx-auto mb-5">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <h2 className="text-[22px] font-bold text-[#3A2418] mb-2">
              We hit a quick snag
            </h2>
            <p className="text-[14px] text-[#5F5A54] leading-relaxed mb-6">
              {CUSTOMER_MESSAGES.general} Your cart and account are safe.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#C65A28] hover:bg-[#A0451C] text-white font-semibold text-sm transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                Try Again
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#FAF5EC] hover:bg-[#E8DCC9] text-[#3A2418] border border-[#E8DCC9] font-semibold text-sm transition-colors"
              >
                <Home className="w-4 h-4" />
                Return Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
