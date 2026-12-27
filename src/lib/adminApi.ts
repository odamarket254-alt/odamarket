import { supabase } from './supabase';

export class AdminApiError extends Error {
  status: number;
  errorCode?: string;
  constructor(message: string, status: number, errorCode?: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.errorCode = errorCode;
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) {
    throw new AdminApiError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED');
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function request<T = any>(
  path: string,
  options: { method?: string; body?: any; publicEndpoint?: boolean } = {}
): Promise<T> {
  const headers = options.publicEndpoint
    ? { 'Content-Type': 'application/json' }
    : await getAuthHeaders();

  const res = await fetch(`/api/admin${path}`, {
    method: options.method || 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const message =
      payload?.error ||
      payload?.message ||
      (res.status === 403
        ? 'You do not have permission to perform this action.'
        : 'Unable to complete the request right now.');
    throw new AdminApiError(message, res.status, payload?.errorCode);
  }

  return payload as T;
}

export const adminApi = {
  get: <T = any>(path: string) => request<T>(path, { method: 'GET' }),
  post: <T = any>(path: string, body?: any) => request<T>(path, { method: 'POST', body }),
  patch: <T = any>(path: string, body?: any) => request<T>(path, { method: 'PATCH', body }),
  del: <T = any>(path: string) => request<T>(path, { method: 'DELETE' }),
  publicGet: <T = any>(path: string) => request<T>(path, { method: 'GET', publicEndpoint: true }),
  publicPost: <T = any>(path: string, body?: any) =>
    request<T>(path, { method: 'POST', body, publicEndpoint: true }),
};
