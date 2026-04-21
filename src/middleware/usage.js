import supabase from "../lib/supabase.js";

const FREE_ANALYSES_LIMIT = 3;

/**
 * checkUsage middleware
 * Must run after requireAuth.
 * - Fetches user profile from DB
 * - Blocks free users who've hit the limit
 * - Allows pro users through
 */
export async function checkUsage(req, res, next) {
  const userId = req.user.id;

  // Get or create user profile
  let { data: profile, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .single();

  if (error && error.code === "PGRST116") {
    // Profile doesn't exist yet — create it
    const { data: newProfile, error: createError } = await supabase
      .from("profiles")
      .insert({
        id: userId,
        email: req.user.email,
        tier: "free",
        analyses_used: 0,
        analyses_reset_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      })
      .select()
      .single();

    if (createError) {
      return res.status(500).json({ error: "Failed to create user profile" });
    }
    profile = newProfile;
  } else if (error) {
    return res.status(500).json({ error: "Failed to fetch user profile" });
  }

  // Pro users — unlimited
  if (profile.tier === "pro") {
    req.profile = profile;
    return next();
  }

  // Free users — check monthly reset
  const resetAt = new Date(profile.analyses_reset_at);
  if (new Date() > resetAt) {
    // Reset monthly counter
    await supabase
      .from("profiles")
      .update({
        analyses_used: 0,
        analyses_reset_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      })
      .eq("id", userId);

    profile.analyses_used = 0;
  }

  // Check limit
  if (profile.analyses_used >= FREE_ANALYSES_LIMIT) {
    return res.status(402).json({
      error: "free_limit_reached",
      message: `Free plan allows ${FREE_ANALYSES_LIMIT} analyses per month. Upgrade to Pro for unlimited access.`,
      analyses_used: profile.analyses_used,
      limit: FREE_ANALYSES_LIMIT
    });
  }

  req.profile = profile;
  next();
}

/**
 * incrementUsage — call after successful analysis
 */
export async function incrementUsage(userId) {
  await supabase.rpc("increment_analyses_used", { user_id: userId });
}
