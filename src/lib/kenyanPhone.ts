export interface KenyanPhoneNormalizationResult {
  valid: boolean;
  normalized: string; // Canonical 2547XXXXXXXX or 2541XXXXXXXX
  localFormat: string; // 07XXXXXXXX or 01XXXXXXXX
  error?: string;
}

/**
 * Validates and normalizes Kenyan M-Pesa phone numbers into PayHero / Safaricom format (254XXXXXXXXX).
 * Supports:
 * - 07XXXXXXXX / 01XXXXXXXX
 * - +2547XXXXXXXX / +2541XXXXXXXX
 * - 2547XXXXXXXX / 2541XXXXXXXX
 * - 7XXXXXXXX / 1XXXXXXXX
 */
export function normalizeKenyanPhone(input: string | null | undefined): KenyanPhoneNormalizationResult {
  const raw = String(input || "").trim();
  if (!raw) {
    return {
      valid: false,
      normalized: "",
      localFormat: "",
      error: "Please enter your Safaricom M-Pesa phone number."
    };
  }

  // Strip spaces, dashes, parentheses, and leading '+'
  let digits = raw.replace(/[\s\-().+]/g, "");

  // Handle accidental 00254 prefix
  if (digits.startsWith("00254")) {
    digits = digits.slice(2);
  }

  // Convert local 07XXXXXXXX or 01XXXXXXXX -> 2547XXXXXXXX or 2541XXXXXXXX
  if (/^0[17]\d{8}$/.test(digits)) {
    digits = "254" + digits.slice(1);
  } else if (/^[17]\d{8}$/.test(digits)) {
    // 9-digit shorthand (7XXXXXXXX or 1XXXXXXXX)
    digits = "254" + digits;
  }

  if (!/^254[17]\d{8}$/.test(digits)) {
    return {
      valid: false,
      normalized: "",
      localFormat: "",
      error: "Enter a valid Kenyan M-Pesa phone number (e.g. 0712345678 or 254712345678)."
    };
  }

  return {
    valid: true,
    normalized: digits,
    localFormat: "0" + digits.slice(3)
  };
}
