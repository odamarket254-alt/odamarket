import express from "express";
import { Storage } from "@google-cloud/storage";
import aiRoutes from "../routes/aiRoutes.js";
import authRoutes from "../routes/authRoutes.js";
import checkoutRoutes from "../routes/checkoutRoutes.js";
import imageRoutes from "../routes/imageRoutes.js";
import webhookRoutes from "../routes/webhookRoutes.js";
import debugRoutes from "./debugRoutes.js";
import deliveryRoutes from "../routes/deliveryRoutes.js";
import notificationRoutes from "../routes/notificationRoutes.js";
import adminRoutes from "../routes/adminRoutes.js";
import seoRoutes, { generateSitemapData, buildRobotsTxt } from "../routes/seoRoutes.js";
import { handlePayHeroCallback } from "../routes/payheroCallback.js";
import rateLimit from "express-rate-limit";
import { apiErrorMiddleware, sendSafeApiError } from "../routes/apiErrorHandler.js";
import { CUSTOMER_MESSAGES } from "../src/lib/errorMapper.js";

const app = express();
app.set("trust proxy", 1);

app.use(express.json({ limit: "50mb" }));

// Support Vercel root /sitemap.xml and /robots.txt rewrites reliably
app.use(async (req, res, next) => {
  const seoRoute = req.query?.__seo_route;
  if (seoRoute === "sitemap") {
    try {
      const { xml } = await generateSitemapData();
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.status(200).send(xml);
    } catch (err: any) {
      return res.status(500).type("text/plain").send("Failed to generate sitemap");
    }
  }
  if (seoRoute === "robots") {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).send(buildRobotsTxt());
  }
  return next();
});

// Dynamic SEO routes (/api/sitemap.xml, /api/robots.txt, /sitemap.xml, /robots.txt)
app.use(seoRoutes);

// Mount PayHero callback routes before rate limiter
app.post("/api/payhero/callback", handlePayHeroCallback);
app.post("/api/webhooks/payhero", handlePayHeroCallback);
app.post("/api/checkout/payhero-callback", handlePayHeroCallback);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: CUSTOMER_MESSAGES.rateLimited, message: CUSTOMER_MESSAGES.rateLimited }
});

app.use("/api/image", imageRoutes);
app.use("/api/webhooks", webhookRoutes);
app.use("/api/", apiLimiter);
app.use("/api/auth", authRoutes);
app.use("/api/checkout", checkoutRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/delivery", deliveryRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/debug", debugRoutes);

let gcsClient: Storage | null = null;
function getGCS() {
  if (!gcsClient) {
    const projectId = process.env.GOOGLE_CLOUD_PROJECT_ID;
    const clientEmail = process.env.GOOGLE_CLOUD_CLIENT_EMAIL;
    const privateKey = process.env.GOOGLE_CLOUD_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (projectId && clientEmail && privateKey) {
      gcsClient = new Storage({
        projectId,
        credentials: { client_email: clientEmail, private_key: privateKey },
      });
    }
  }
  return gcsClient;
}

app.post("/api/notify-verification", async (req, res) => {
  try {
    res.status(200).json({ success: true, message: "Notification sent successfully." });
  } catch (error) {
    return sendSafeApiError(res, error, {
      operation: "notification",
      customerMessage: CUSTOMER_MESSAGES.general,
    });
  }
});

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
    const uniqueFileName = `${Date.now()}-${fileName.replace(/[^a-zA-Z0-9.-]/g, "_")}`;
    const bucket = gcs.bucket(bucketName);
    const file = bucket.file(uniqueFileName);
    const [url] = await file.getSignedUrl({
      version: "v4",
      action: "write",
      expires: Date.now() + 15 * 60 * 1000,
      contentType,
    });
    const publicUrl = `https://storage.googleapis.com/${bucketName}/${uniqueFileName}`;
    res.status(200).json({ signedUrl: url, publicUrl, fileName: uniqueFileName });
  } catch (error) {
    return sendSafeApiError(res, error, {
      operation: "upload",
      customerMessage: CUSTOMER_MESSAGES.uploadFailure,
    });
  }
});

app.use(apiErrorMiddleware);

export default app;
