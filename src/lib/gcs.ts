import {
  CUSTOMER_MESSAGES,
  safeFetchJson,
  validateUploadFile,
  logClientDeveloperError,
} from "./errorHandling";

/**
 * Uploads a file directly through our backend proxy using Multer.
 */
export async function uploadToGCSProxy(file: File): Promise<string> {
  const validation = validateUploadFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || CUSTOMER_MESSAGES.uploadFailure);
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error(CUSTOMER_MESSAGES.network);
  }

  const formData = new FormData();
  formData.append("file", file);

  try {
    const response = await fetch("/api/gcs/upload", {
      method: "POST",
      body: formData,
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.url) {
      const normalized = logClientDeveloperError(
        { message: data?.error || `HTTP ${response.status}`, status: response.status },
        { operation: "upload", httpStatus: response.status }
      );
      throw new Error(normalized.customerMessage);
    }

    return data.url;
  } catch (err: any) {
    const normalized = logClientDeveloperError(err, { operation: "upload" });
    throw new Error(normalized.customerMessage);
  }
}

/**
 * Uploads a file via Signed URL directly to Google Cloud Storage.
 */
export async function uploadToGCS(file: File): Promise<string> {
  const validation = validateUploadFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || CUSTOMER_MESSAGES.uploadFailure);
  }

  const { signedUrl, publicUrl } = await safeFetchJson<{ signedUrl: string; publicUrl: string }>(
    "/api/gcs/generate-upload-url",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: file.name,
        contentType: file.type,
      }),
    },
    { operation: "upload" }
  );

  try {
    const uploadRes = await fetch(signedUrl, {
      method: "PUT",
      headers: {
        "Content-Type": file.type,
      },
      body: file,
    });

    if (!uploadRes.ok) {
      const normalized = logClientDeveloperError(
        { message: `GCS PUT failed (${uploadRes.status})`, status: uploadRes.status },
        { operation: "upload", httpStatus: uploadRes.status }
      );
      throw new Error(normalized.customerMessage);
    }

    return publicUrl;
  } catch (err: any) {
    const normalized = logClientDeveloperError(err, { operation: "upload" });
    throw new Error(normalized.customerMessage);
  }
}
