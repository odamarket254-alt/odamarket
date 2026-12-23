import { Router } from "express";
import { getEmailDiagnostics, logEmailDiagnostics } from "../src/lib/emailDiagnostics.js";
import { buildBroadcastEmailHtml, buildPasswordResetEmailHtml, buildPasswordChangedEmailHtml } from "../emailService.js";
import { getPayHeroConfig, PAYHERO_BASE_URL } from "../routes/payheroService.js";

const router = Router();

router.get("/env", (req, res) => {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  res.json({
    supabaseUrl: {
      exists: !!url,
      length: url.length,
      startsWith: url.substring(0, 8),
      hasQuotes: url.startsWith('"') || url.endsWith('"')
    },
    anonKey: {
      exists: !!anonKey,
      length: anonKey.length,
      startsWith: anonKey.substring(0, 5),
      hasQuotes: anonKey.startsWith('"') || anonKey.endsWith('"')
    },
    serviceKey: {
      exists: !!serviceKey,
      length: serviceKey.length,
      startsWith: serviceKey.substring(0, 5),
      hasQuotes: serviceKey.startsWith('"') || serviceKey.endsWith('"')
    }
  });
});

/**
 * GET /api/debug/payhero
 * Safe PayHero config & optional ?live=true auth/channel check without exposing secrets.
 */
router.get("/payhero", async (req, res) => {
  const rawUser = process.env.PAYHERO_API_USERNAME || "";
  const rawPass = process.env.PAYHERO_API_PASSWORD || "";
  const rawBasic = process.env.PAYHERO_BASIC_AUTH_TOKEN || process.env.PAYHERO_AUTH_TOKEN || "";
  const rawChannel = process.env.PAYHERO_CHANNEL_ID || "";
  const cfg = getPayHeroConfig();

  const report: Record<string, any> = {
    configOk: cfg.ok,
    configError: cfg.ok === false ? cfg.message : null,
    hasUsername: Boolean(rawUser.trim()),
    usernameLength: rawUser.trim().length,
    usernameHasWhitespaceOrQuotes: rawUser !== rawUser.trim() || /^["']|["']$/.test(rawUser.trim()),
    hasPassword: Boolean(rawPass.trim()),
    passwordLength: rawPass.trim().length,
    passwordHasWhitespaceOrQuotes: rawPass !== rawPass.trim() || /^["']|["']$/.test(rawPass.trim()),
    passwordStartsWithBasic: /^basic\s+/i.test(rawPass.trim()),
    hasBasicAuthToken: Boolean(rawBasic.trim()),
    channelIdRaw: rawChannel.trim() || null,
    channelIdParsed: cfg.ok ? cfg.config.channelId : null,
    callbackUrl: cfg.ok ? cfg.config.callbackUrl : null
  };

  const liveCheck = req.query.live === "true" || req.query.live === "1";
  if (liveCheck && cfg.ok) {
    try {
      const resp = await fetch(`${PAYHERO_BASE_URL}/api/v2/payment_channels`, {
        method: "GET",
        headers: {
          Authorization: cfg.config.basicAuthHeader,
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(12000)
      });
      const text = await resp.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { rawText: text.slice(0, 300) };
      }

      const channels = Array.isArray(parsed?.results)
        ? parsed.results
        : Array.isArray(parsed?.data)
        ? parsed.data
        : Array.isArray(parsed?.payment_channels)
        ? parsed.payment_channels
        : Array.isArray(parsed)
        ? parsed
        : [];
      const matchingChannel = channels.find(
        (c: any) => Number(c?.id || c?.channel_id) === cfg.config.channelId
      );

      // Also check service wallet balance (required by PayHero to send STK pushes)
      let serviceWallet: any = null;
      try {
        const wResp = await fetch(`${PAYHERO_BASE_URL}/api/v2/wallets?wallet_type=service_wallet`, {
          method: "GET",
          headers: {
            Authorization: cfg.config.basicAuthHeader,
            Accept: "application/json"
          },
          signal: AbortSignal.timeout(10000)
        });
        const wJson: any = await wResp.json().catch(() => null);
        serviceWallet = { httpStatus: wResp.status, body: wJson };
      } catch (we: any) {
        serviceWallet = { error: we?.message };
      }

      report.liveCheck = {
        authOk: resp.ok,
        httpStatus: resp.status,
        responseKeys: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : [],
        gatewayMessage: parsed?.error_message || parsed?.message || parsed?.error || null,
        channelsCount: channels.length,
        configuredChannelMatch: matchingChannel || null,
        allChannelsSummary: channels,
        serviceWallet
      };
    } catch (err: any) {
      report.liveCheck = {
        authOk: false,
        error: err?.message || "Network error contacting PayHero"
      };
    }
  }

  const orderIdParam = typeof req.query.orderId === "string" ? req.query.orderId.trim() : "";
  if (orderIdParam && /^[0-9a-f-]{36}$/i.test(orderIdParam)) {
    try {
      const { createClient } = await import("@supabase/supabase-js");
      const sbUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim();
      const sbKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
      if (sbUrl && sbKey) {
        const sb = createClient(sbUrl, sbKey);
        const { data: ord } = await sb
          .from("orders")
          .select("id, status, payment_status, total, payment_provider, payment_reference, payhero_reference")
          .eq("id", orderIdParam)
          .maybeSingle();
        const { data: txs } = await sb
          .from("payment_transactions")
          .select("id, payment_status, external_reference, payhero_reference, amount, result_code, result_description, raw_initiation_response, created_at")
          .eq("order_id", orderIdParam)
          .order("created_at", { ascending: false })
          .limit(5);
        report.orderDiagnostics = {
          order: ord
            ? {
                status: ord.status,
                payment_status: ord.payment_status,
                total: ord.total,
                payment_provider: ord.payment_provider,
                hasPaymentRef: Boolean(ord.payment_reference),
                hasPayheroRef: Boolean(ord.payhero_reference),
                payheroRefIsInternalOrd: String(ord.payhero_reference || "").startsWith("ord_")
              }
            : null,
          recentTransactions: txs || []
        };
      }
    } catch (oe: any) {
      report.orderDiagnosticsError = oe?.message;
    }
  }

  return res.status(200).json(report);
});

/**
 * GET /api/debug/email
 * Diagnostic endpoint for verifying Resend email credentials without exposing secrets.
 * Supports optional ?live=true query param to perform live domain verification check with Resend.
 */
router.get("/email", async (req, res) => {
  try {
    const liveCheck = req.query.live === "true" || req.query.live === "1";
    logEmailDiagnostics(`HTTP GET /api/debug/email (liveCheck=${liveCheck})`);
    const diagnostics = await getEmailDiagnostics(liveCheck);
    return res.status(200).json(diagnostics);
  } catch (err: any) {
    console.error("[Email Diagnostics] Error generating report:", err);
    return res.status(500).json({ error: err?.message || "Failed to generate email diagnostics" });
  }
});

/**
 * GET /api/debug/email/broadcast-preview
 * Renders the live HTML broadcast email template in the browser for testing and visual QA.
 */
router.get("/email/broadcast-preview", (req, res) => {
  try {
    const { html } = buildBroadcastEmailHtml();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(html);
  } catch (err: any) {
    console.error("[Email Diagnostics] Error rendering broadcast preview:", err);
    return res.status(500).send(`<pre>Error: ${err?.message}</pre>`);
  }
});

/**
 * GET /api/debug/email/password-reset-preview
 * Renders the branded ODA Market password reset email template for visual QA.
 */
router.get("/email/password-reset-preview", (req, res) => {
  try {
    const firstName = typeof req.query.name === "string" ? req.query.name.trim() : "Customer";
    const { html } = buildPasswordResetEmailHtml({
      resetUrl: "https://odamarket.co.ke/reset-password?preview=true",
      firstName,
      logoMode: "preview"
    });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(html);
  } catch (err: any) {
    console.error("[Email Diagnostics] Error rendering password reset preview:", err);
    return res.status(500).send(`<pre>Error: ${err?.message}</pre>`);
  }
});

/**
 * GET /api/debug/email/password-changed-preview
 * Renders the branded ODA Market password changed confirmation email template for visual QA.
 */
router.get("/email/password-changed-preview", (req, res) => {
  try {
    const firstName = typeof req.query.name === "string" ? req.query.name.trim() : "Customer";
    const { html } = buildPasswordChangedEmailHtml({
      email: "customer@example.com",
      revertUrl: "https://odamarket.co.ke/reset-password?security=revert&preview=true",
      firstName,
      logoMode: "preview"
    });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(html);
  } catch (err: any) {
    console.error("[Email Diagnostics] Error rendering password changed preview:", err);
    return res.status(500).send(`<pre>Error: ${err?.message}</pre>`);
  }
});

export default router;
