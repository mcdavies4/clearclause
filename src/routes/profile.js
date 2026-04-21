import express from "express";
import supabase from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

// GET /api/profile
// Returns current user tier, usage, and recent analyses
router.get("/", requireAuth, async (req, res) => {
  const userId = req.user.id;

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, email, tier, analyses_used, analyses_reset_at, subscription_status, created_at")
    .eq("id", userId)
    .single();

  if (error) {
    return res.status(500).json({ error: "Failed to fetch profile" });
  }

  // Recent analyses
  const { data: analyses } = await supabase
    .from("analyses")
    .select("id, doc_type, risk_level, created_at, text_preview")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(10);

  return res.json({
    profile,
    analyses: analyses || [],
    usage: {
      used: profile.analyses_used,
      limit: profile.tier === "pro" ? null : 3,
      tier: profile.tier,
      reset_at: profile.analyses_reset_at
    }
  });
});

export default router;
