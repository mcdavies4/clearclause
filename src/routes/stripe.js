import express from "express";
import Stripe from "stripe";
import supabase from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// POST /api/stripe/checkout
// Creates a Stripe Checkout session for Pro subscription
router.post("/checkout", requireAuth, async (req, res) => {
  const userId = req.user.id;
  const userEmail = req.user.email;

  try {
    // Check if customer already exists
    let { data: profile } = await supabase
      .from("profiles")
      .select("stripe_customer_id")
      .eq("id", userId)
      .single();

    let customerId = profile?.stripe_customer_id;

    // Create Stripe customer if doesn't exist
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: userEmail,
        metadata: { supabase_user_id: userId }
      });
      customerId = customer.id;

      await supabase
        .from("profiles")
        .update({ stripe_customer_id: customerId })
        .eq("id", userId);
    }

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      payment_method_types: ["card"],
      line_items: [{
        price: process.env.STRIPE_PRO_PRICE_ID,
        quantity: 1
      }],
      mode: "subscription",
      success_url: `${process.env.FRONTEND_URL}/dashboard?upgraded=true`,
      cancel_url: `${process.env.FRONTEND_URL}/pricing?cancelled=true`,
      metadata: { supabase_user_id: userId },
      subscription_data: {
        metadata: { supabase_user_id: userId }
      },
      allow_promotion_codes: true,
      billing_address_collection: "auto"
    });

    return res.json({ url: session.url });

  } catch (err) {
    console.error("Checkout error:", err);
    return res.status(500).json({ error: "Failed to create checkout session" });
  }
});

// POST /api/stripe/portal
// Opens Stripe Customer Portal for subscription management
router.post("/portal", requireAuth, async (req, res) => {
  const userId = req.user.id;

  const { data: profile } = await supabase
    .from("profiles")
    .select("stripe_customer_id")
    .eq("id", userId)
    .single();

  if (!profile?.stripe_customer_id) {
    return res.status(400).json({ error: "No active subscription found" });
  }

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: profile.stripe_customer_id,
      return_url: `${process.env.FRONTEND_URL}/dashboard`
    });

    return res.json({ url: session.url });
  } catch (err) {
    console.error("Portal error:", err);
    return res.status(500).json({ error: "Failed to open billing portal" });
  }
});

// POST /api/stripe/webhook
// Stripe sends events here — update DB on subscription changes
// NOTE: This route needs raw body — handled in index.js
router.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const sig = req.headers["stripe-signature"];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Webhook signature error:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  const userId = event.data.object?.metadata?.supabase_user_id
    || event.data.object?.subscription_data?.metadata?.supabase_user_id;

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const uid = session.metadata?.supabase_user_id;
      if (uid) {
        await supabase
          .from("profiles")
          .update({
            tier: "pro",
            stripe_subscription_id: session.subscription,
            subscription_status: "active"
          })
          .eq("id", uid);
        console.log(`✅ User ${uid} upgraded to Pro`);
      }
      break;
    }

    case "customer.subscription.updated": {
      const sub = event.data.object;
      const uid = sub.metadata?.supabase_user_id;
      if (uid) {
        const isActive = ["active", "trialing"].includes(sub.status);
        await supabase
          .from("profiles")
          .update({
            tier: isActive ? "pro" : "free",
            subscription_status: sub.status
          })
          .eq("id", uid);
      }
      break;
    }

    case "customer.subscription.deleted": {
      const sub = event.data.object;
      const uid = sub.metadata?.supabase_user_id;
      if (uid) {
        await supabase
          .from("profiles")
          .update({
            tier: "free",
            stripe_subscription_id: null,
            subscription_status: "cancelled"
          })
          .eq("id", uid);
        console.log(`⚠️ User ${uid} subscription cancelled`);
      }
      break;
    }

    case "invoice.payment_failed": {
      const invoice = event.data.object;
      // Could send email here — log for now
      console.log(`❌ Payment failed for customer ${invoice.customer}`);
      break;
    }
  }

  res.json({ received: true });
});

export default router;
