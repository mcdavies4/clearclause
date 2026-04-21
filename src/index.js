import "dotenv/config";
import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";

import analyseRouter from "./routes/analyse.js";
import stripeRouter from "./routes/stripe.js";
import profileRouter from "./routes/profile.js";

const app = express();
const PORT = process.env.PORT || 3000;

// ── CORS ──────────────────────────────────────────────────────────
app.use(cors({
  origin: [
    process.env.FRONTEND_URL,
    "http://localhost:5173",
    "http://localhost:3001"
  ],
  credentials: true
}));

// ── Stripe webhook needs raw body — mount BEFORE json middleware ──
app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));

// ── Body parsing ──────────────────────────────────────────────────
app.use(express.json({ limit: "15mb" })); // 15mb for PDF base64

// ── Rate limiting ─────────────────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please slow down." }
});

const analyseLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 20, // max 20 analyses/hour per IP (DB tier limits enforced separately)
  message: { error: "Analysis rate limit reached. Try again in an hour." }
});

app.use(globalLimiter);

// ── Health check ──────────────────────────────────────────────────
app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "clearclause-api", ts: new Date().toISOString() });
});

// ── Routes ────────────────────────────────────────────────────────
app.use("/api/analyse", analyseLimiter, analyseRouter);
app.use("/api/stripe", stripeRouter);
app.use("/api/profile", profileRouter);

// ── 404 ───────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// ── Error handler ─────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`🚀 ClearClause API running on port ${PORT}`);
  console.log(`   Environment: ${process.env.NODE_ENV || "development"}`);
});
