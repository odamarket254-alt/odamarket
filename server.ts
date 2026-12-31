import { sendOrderConfirmationEmail, sendOrderConfirmationEmailForOrder } from "./emailService.js";
import { handlePayHeroCallback } from "./routes/payheroCallback.js";
import express from "express";
import os from "os";
import fsModule from "fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import { Storage } from "@google-cloud/storage";
import multer from "multer";
import aiRoutes from "./routes/aiRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import checkoutRoutes from "./routes/checkoutRoutes.js";
import imageRoutes from "./routes/imageRoutes.js";
import webhookRoutes from "./routes/webhookRoutes.js";
import debugRoutes from "./api/debugRoutes.js";
import deliveryRoutes from "./routes/deliveryRoutes.js";
import notificationRoutes, { startAdminOrderRealtimeWatcher } from "./routes/notificationRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import seoRoutes, { injectSeoIntoHtml, startSitemapRealtimeWatcher } from "./routes/seoRoutes.js";
import rateLimit from "express-rate-limit";
import { apiErrorMiddleware, sendSafeApiError } from "./routes/apiErrorHandler.js";
import { CUSTOMER_MESSAGES } from "./src/lib/errorMapper.js";

const allowedMimeTypes = ["image/jpeg", "image/png", "image/webp", "image/avif", "application/pdf", "image/svg+xml"];
const allowedExtensions = /\.(jpg|jpeg|png|webp|avif|pdf|svg)$/i;

const upload = multer({
  dest: os.tmpdir(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    
    const isMimeValid = allowedMimeTypes.includes(file.mimetype);
    const isExtValid = allowedExtensions.test(path.extname(file.originalname).toLowerCase());

    if (isMimeValid && isExtValid) {
      cb(null, true);
    } else {
      cb(new Error("Invalid file type. Only JPEG, PNG, WebP, AVIF, SVG, and PDF are allowed."));
    }
  }
});

// Rate limiting setup
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600, // Generous quota for shared pickup hubs & realtime resyncs
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: CUSTOMER_MESSAGES.rateLimited, message: CUSTOMER_MESSAGES.rateLimited }
});

const authLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 100, // Increased limit to unblock users
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: CUSTOMER_MESSAGES.rateLimited, message: CUSTOMER_MESSAGES.rateLimited }
});

// Initialize Google Cloud Storage client lazily
let gcsClient: Storage | null = null;

function getGCS() {
  if (!gcsClient) {
    const projectId = process.env.GOOGLE_CLOUD_PROJECT_ID;
    const clientEmail = process.env.GOOGLE_CLOUD_CLIENT_EMAIL;
    const privateKey = process.env.GOOGLE_CLOUD_PRIVATE_KEY?.replace(/\\n/g, '\n');

    if (projectId && clientEmail && privateKey) {
      gcsClient = new Storage({
        projectId,
        credentials: {
          client_email: clientEmail,
          private_key: privateKey,
        },
      });
    } else {
      console.warn("Google Cloud Storage credentials are not fully configured in environment variables.");
    }
  }
  return gcsClient;
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "50mb" })); // Increase limit for file uploads

  // PayHero M-Pesa STK Push callback routes (mounted before rate limiter)
  app.post("/api/payhero/callback", handlePayHeroCallback);
  app.post("/api/webhooks/payhero", handlePayHeroCallback);
  app.post("/api/checkout/payhero-callback", handlePayHeroCallback);

  // Image optimization proxy - mounted before strict API rate limiting to prevent image loads exhausting API quota
  app.use("/api/image", imageRoutes);

  // Dynamic SEO routes (/sitemap.xml, /robots.txt, /api/sitemap.xml, /api/robots.txt) before rate limiters & static files
  app.use(seoRoutes);

  // Webhook Routes (PostgreSQL triggers, Supabase webhooks)
  app.use("/api/webhooks", webhookRoutes);

  // Apply rate limiter to all other API routes
  app.use("/api/", apiLimiter);

  // Auth Routes
  app.use("/api/auth", authRoutes);

  // Checkout Route
  app.use("/api/checkout", checkoutRoutes);

  // In-App Notification Routes
  app.use("/api/notifications", notificationRoutes);

  // Parcel Pickup & Delivery Personnel Routes
  app.use("/api/delivery", deliveryRoutes);

  // Admin Panel, Settings, Staff RBAC, Audit Logs, Finance, Marketing & Flash Sales Routes
  app.use("/api/admin", adminRoutes);

  // AI Routes
  app.use("/api/ai", aiRoutes);

  // Debug & Diagnostics Routes
  app.use("/api/debug", debugRoutes);

  // Edge Function / Notification Endpoint
  app.post("/api/notify-verification", async (req, res) => {
    try {
      const { email, verified, businessName, userId } = req.body;
      
      // Log the notification to standard output
      // In a real production system, you would integrate Resend, Postmark, or SendGrid here
      console.log(`\n[EMAIL EDGE FUNCTION] 🚀 Triggered verification alert for user ${userId}`);
      console.log(`[EMAIL EDGE FUNCTION] 📧 To: ${email || "User's Registered Address"}`);
      console.log(`[EMAIL EDGE FUNCTION] 📝 Subject: Account Verification Update`);
      console.log(`[EMAIL EDGE FUNCTION] ✉️ Body: Hello ${businessName || "Valued Member"},\n\nYour account has been officially ${verified ? "verified" : "unverified"} by the marketplace administrators.\n\nThank you for using ODA Market.`);

      res.status(200).json({ success: true, message: "Notification sent successfully." });
    } catch (error) {
      return sendSafeApiError(res, error, {
        operation: "notification",
        customerMessage: CUSTOMER_MESSAGES.general,
      });
    }
  });

  // Generate a Signed URL for direct client-side upload to GCS
  app.post("/api/gcs/generate-upload-url", async (req, res) => {
    try {
      const gcs = getGCS();
      const bucketName = process.env.GOOGLE_CLOUD_BUCKET_NAME;

      if (!gcs || !bucketName) {
        return sendSafeApiError(res, new Error("Google Cloud Storage is not fully configured."), {
          operation: "upload",
          httpStatus: 500,
          customerMessage: CUSTOMER_MESSAGES.uploadFailure,
        });
      }

      const { fileName, contentType } = req.body;
      if (!fileName || !contentType) {
        return res.status(400).json({
          success: false,
          error: CUSTOMER_MESSAGES.validation,
          message: CUSTOMER_MESSAGES.validation,
        });
      }

      // Prepend timestamp to ensure unique filename
      const uniqueFileName = `${Date.now()}-${fileName.replace(/[^a-zA-Z0-9.-]/g, "_")}`;
      const bucket = gcs.bucket(bucketName);
      const file = bucket.file(uniqueFileName);

      // Generate signed URL (expires in 15 minutes)
      const [url] = await file.getSignedUrl({
        version: "v4",
        action: "write",
        expires: Date.now() + 15 * 60 * 1000, // 15 minutes
        contentType,
      });

      // Provide the url for upload and the public url for accessing later
      const publicUrl = `https://storage.googleapis.com/${bucketName}/${uniqueFileName}`;

      res.status(200).json({ signedUrl: url, publicUrl, fileName: uniqueFileName });
    } catch (error) {
      return sendSafeApiError(res, error, {
        operation: "upload",
        customerMessage: CUSTOMER_MESSAGES.uploadFailure,
      });
    }
  });

  // Optional: Direct backend proxy upload via multer
  app.post("/api/gcs/upload", upload.single("file"), async (req, res) => {
    try {
      const gcs = getGCS();
      const bucketName = process.env.GOOGLE_CLOUD_BUCKET_NAME;

      if (!gcs || !bucketName) {
        if (req.file && req.file.path) fsModule.unlink(req.file.path, () => {});
        return sendSafeApiError(res, new Error("Google Cloud Storage is not fully configured."), {
          operation: "upload",
          httpStatus: 500,
          customerMessage: CUSTOMER_MESSAGES.uploadFailure,
        });
      }

      if (!req.file) {
        return res.status(400).json({
          success: false,
          error: "Please choose a file to upload.",
          message: "Please choose a file to upload.",
        });
      }

      const bucket = gcs.bucket(bucketName);
      const originalName = req.file.originalname;
      const uniqueFileName = `${Date.now()}-${originalName.replace(/[^a-zA-Z0-9.-]/g, "_")}`;
      const file = bucket.file(uniqueFileName);

      const stream = file.createWriteStream({
        resumable: false,
        contentType: req.file.mimetype,
      });

      stream.on("error", (err) => {
        if (req.file && req.file.path) fsModule.unlink(req.file.path, () => {});
        return sendSafeApiError(res, err, {
          operation: "upload",
          customerMessage: CUSTOMER_MESSAGES.uploadFailure,
        });
      });

      stream.on("finish", () => {
        if (req.file && req.file.path) fsModule.unlink(req.file.path, () => {});
        const publicUrl = `https://storage.googleapis.com/${bucketName}/${uniqueFileName}`;
        res.status(200).json({ success: true, url: publicUrl, fileName: uniqueFileName });
      });

      const readStream = fsModule.createReadStream(req.file.path);
      readStream.pipe(stream);
    } catch (error) {
      if (req.file && req.file.path) fsModule.unlink(req.file.path, () => {});
      return sendSafeApiError(res, error, {
        operation: "upload",
        customerMessage: CUSTOMER_MESSAGES.uploadFailure,
      });
    }
  });


  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false, // HMR is disabled in AI Studio preview environment
      },
      appType: "custom", // Lets custom '*' handler inject per-route SEO & JSON-LD before serving
    });
    app.use(vite.middlewares);

    // Explicit fallback for deep links in development with server-side SEO & JSON-LD injection
    app.get("*", async (req, res, next) => {
      if (req.originalUrl.startsWith("/api")) return next();
      
      try {
        const fs = await import("fs/promises");
        let template = await fs.readFile(path.join(process.cwd(), "index.html"), "utf-8");
        template = await vite.transformIndexHtml(req.originalUrl, template);
        const { html, robots } = await injectSeoIntoHtml(template, req.originalUrl);
        if (robots.includes("noindex")) {
          res.setHeader("X-Robots-Tag", robots);
        }
        res.status(200).set({ "Content-Type": "text/html" }).end(html);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  } else {
    // Production frontend serving (index: false lets '*' inject dynamic SEO head tags on '/')
    const distPath = path.join(process.cwd(), "dist");
    app.use("/assets", express.static(path.join(distPath, "assets"), {
      maxAge: "1y",
      immutable: true,
    }));
    app.use(express.static(distPath, { index: false }));
    app.get("*", async (req, res, next) => {
      if (req.originalUrl.startsWith("/api")) return next();
      const reqPath = (req.originalUrl || "/").split("?")[0];
      if (
        reqPath.startsWith("/assets/") ||
        /\.(?:js|mjs|css|map|png|jpg|jpeg|webp|avif|gif|svg|ico|woff|woff2|ttf|json|webmanifest)$/i.test(reqPath)
      ) {
        return res.status(404).type("text/plain").send("Not found");
      }
      try {
        const fs = await import("fs/promises");
        const template = await fs.readFile(path.join(distPath, "index.html"), "utf-8");
        const { html, robots } = await injectSeoIntoHtml(template, req.originalUrl);
        if (robots.includes("noindex")) {
          res.setHeader("X-Robots-Tag", robots);
        }
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        res.status(200).set({ "Content-Type": "text/html; charset=utf-8" }).end(html);
      } catch {
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        res.sendFile(path.join(distPath, "index.html"));
      }
    });
  }

  // Global Error Handler for API routes to prevent HTML responses or raw leaks
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof multer.MulterError) {
      const isTooLarge = err.code === "LIMIT_FILE_SIZE";
      return sendSafeApiError(res, err, {
        operation: "upload",
        httpStatus: isTooLarge ? 413 : 400,
        customerMessage: isTooLarge ? CUSTOMER_MESSAGES.uploadTooLarge : CUSTOMER_MESSAGES.uploadFailure,
      });
    }
    if (err?.message && err.message.includes("Invalid file type")) {
      return sendSafeApiError(res, err, {
        operation: "upload",
        httpStatus: 400,
        customerMessage: CUSTOMER_MESSAGES.uploadInvalidType,
      });
    }
    if (req.originalUrl.startsWith("/api")) {
      return apiErrorMiddleware(err, req, res, next);
    }
    return next(err);
  });

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
    startAdminOrderRealtimeWatcher();
    startSitemapRealtimeWatcher();
  });
}

startServer();
