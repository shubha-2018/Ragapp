export class ApiError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers ?? {});
  const isFormData =
    typeof FormData !== "undefined" && init?.body instanceof FormData;
  // Let `fetch` set multipart/form-data (with boundary) for FormData uploads.
  if (!isFormData && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");

  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers,
  });

  if (response.status === 204) return undefined as T;

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const errorBody = body?.error as
      { message?: string; code?: string } | undefined;
    throw new ApiError(errorBody?.message ?? "Request failed", errorBody?.code);
  }
  return body as T;
}

export function apiUpload<T>(path: string, form: FormData): Promise<T> {
  return apiFetch<T>(path, { method: "POST", body: form });
}
