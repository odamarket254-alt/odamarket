import { createClient } from "@supabase/supabase-js";

// These should be set in .env or .env.local
// Because this is a preview environment, we fallback to dummy values if not provided,
// but acknowledge that the app won't fully function without REAL keys.
const env = (typeof import.meta !== 'undefined' && (import.meta as any)?.env)
  ? (import.meta as any).env
  : (typeof process !== 'undefined' && process.env ? process.env : {}) as any;

const PLACEHOLDER_URL = "https://placeholder-project.supabase.co";
const PLACEHOLDER_KEY = "placeholder-anon-key";

function normalizeEnvValue(val: unknown): string {
  if (typeof val !== "string") return "";
  const trimmed = val.trim().replace(/^["']|["']$/g, "").trim();
  if (!trimmed || trimmed === "undefined" || trimmed === "null") return "";
  return trimmed;
}

function resolveSafeSupabaseUrl(raw: string): string {
  if (!raw) return PLACEHOLDER_URL;
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch {
    // Fall back safely so module import never throws a blank page error
  }
  return PLACEHOLDER_URL;
}

const rawSupabaseUrl = normalizeEnvValue(env.VITE_SUPABASE_URL) || normalizeEnvValue(env.SUPABASE_URL);
const rawSupabaseAnonKey = normalizeEnvValue(env.VITE_SUPABASE_ANON_KEY) || normalizeEnvValue(env.SUPABASE_ANON_KEY);

const supabaseUrl = resolveSafeSupabaseUrl(rawSupabaseUrl);
const supabaseAnonKey = rawSupabaseAnonKey || PLACEHOLDER_KEY;

if (supabaseUrl === PLACEHOLDER_URL || supabaseAnonKey === PLACEHOLDER_KEY) {
  console.warn(
    "VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is missing or invalid. Please check your environment variables.",
  );
}

// Custom storage adapter that falls back to memory if localStorage is blocked (e.g. in iframe)
const memoryStorage = new Map<string, string>();
const safeStorage = {
  getItem: (key: string): string | null => {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return memoryStorage.get(key) || null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      window.localStorage.setItem(key, value);
    } catch (error) {
      memoryStorage.set(key, value);
    }
  },
  removeItem: (key: string): void => {
    try {
      window.localStorage.removeItem(key);
    } catch (error) {
      memoryStorage.delete(key);
    }
  },
};


const customFetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr = typeof url === 'string'
    ? url
    : (url instanceof URL ? url.href : (typeof Request !== 'undefined' && url instanceof Request ? url.url : String(url)));
  if (urlStr.includes("placeholder-project.supabase.co") || supabaseAnonKey === "placeholder-anon-key") {
    console.warn("Mocking Supabase fetch because VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is missing.");
    if (urlStr.includes('/auth/v1')) {
      return new Response(JSON.stringify({ user: null, session: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (init && init.method === 'GET') {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const res = await fetch(url, init);

  // Development-only diagnostic logging and GoTrue response normalization for /auth/v1/signup
  if (urlStr.includes('/auth/v1/signup')) {
    try {
      const clone = res.clone();
      const payload = await clone.json();

      if (import.meta.env.DEV) {
        console.groupCollapsed('[Supabase Auth Network Audit] /auth/v1/signup');
        console.log('HTTP Status:', res.status, res.statusText);
        console.log('Raw GoTrue Payload:', payload);
        console.log('confirmation_sent_at:', payload?.confirmation_sent_at || '(none)');
        console.log('email_confirmed_at:', payload?.email_confirmed_at || '(null - confirmation required)');
        console.log('User ID:', payload?.id || payload?.user?.id);
        console.groupEnd();
      }

      // If GoTrue returned user at root without 'user' wrapper (standard when email confirmation is pending)
      if (res.ok && payload && payload.id && !payload.user) {
        const normalized = {
          user: payload,
          session: null,
          ...payload,
        };
        return new Response(JSON.stringify(normalized), {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        });
      }
    } catch {
      // Fallback to original response on any parse error
    }
  }

  return res;
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: safeStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  },
  global: { fetch: customFetch },
});

