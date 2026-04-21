import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { requireAuth } from "../middleware/auth.js";
import { checkUsage, incrementUsage } from "../middleware/usage.js";

const router = express.Router();
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const SYSTEM_PROMPT = `You are a legal document analyst specialising in UK law and consumer rights. 
Analyse the provided document and return ONLY valid JSON — no preamble, no markdown fences, no explanation.

Return this exact structure:
{
  "doc_type": "string (e.g. Employment Contract, Tenancy Agreement, Terms of Service)",
  "risk_level": "Low" | "Medium" | "High",
  "risk_summary": "one sentence explaining the overall risk level",
  "summary": "2-3 sentence plain English summary of what this document is and what the person is agreeing to",
  "clauses": [
    {
      "name": "clause name",
      "severity": "safe" | "caution" | "danger",
      "plain_english": "plain English explanation of what this clause means for the reader"
    }
  ],
  "red_flags": ["array of specific concerning things the reader should know about, in plain English"],
  "actions": ["array of 3-4 concrete things the reader should do or consider before signing"]
}

Focus on: what the person is giving up, unusual restrictions, data/privacy clauses, termination rights, 
IP ownership, non-compete clauses, automatic renewal terms, hidden fees. 
Be direct and practical. Write for a non-lawyer UK resident. Identify 4-7 key clauses minimum.`;

// POST /api/analyse
// Body: { text: string } OR { pdf_base64: string }
router.post("/", requireAuth, checkUsage, async (req, res) => {
  const { text, pdf_base64 } = req.body;

  if (!text && !pdf_base64) {
    return res.status(400).json({ error: "Provide either text or pdf_base64" });
  }

  if (text && text.trim().length < 50) {
    return res.status(400).json({ error: "Document text is too short to analyse" });
  }

  try {
    let messageContent;

    if (pdf_base64) {
      messageContent = [
        {
          type: "document",
          source: { type: "base64", media_type: "application/pdf", data: pdf_base64 }
        },
        { type: "text", text: "Analyse this document and return the JSON as instructed." }
      ];
    } else {
      messageContent = `Analyse this document and return the JSON as instructed.\n\nDOCUMENT:\n${text}`;
    }

    const response = await anthropic.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 2000,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: messageContent }]
    });

    const raw = response.content.map(b => b.text || "").join("").trim();
    const clean = raw.replace(/```json|```/g, "").trim();
    const result = JSON.parse(clean);

    // Increment usage counter (non-blocking)
    incrementUsage(req.user.id).catch(console.error);

    // Save to analysis history (non-blocking)
    saveAnalysis(req.user.id, result, text?.substring(0, 200)).catch(console.error);

    return res.json({
      success: true,
      result,
      usage: {
        analyses_used: req.profile.analyses_used + 1,
        tier: req.profile.tier,
        limit: req.profile.tier === "pro" ? null : 3
      }
    });

  } catch (err) {
    console.error("Analysis error:", err);
    if (err instanceof SyntaxError) {
      return res.status(500).json({ error: "Failed to parse AI response. Please try again." });
    }
    return res.status(500).json({ error: "Analysis failed. Please try again." });
  }
});

async function saveAnalysis(userId, result, textPreview) {
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  await supabase.from("analyses").insert({
    user_id: userId,
    doc_type: result.doc_type,
    risk_level: result.risk_level,
    result_json: result,
    text_preview: textPreview || null
  });
}

export default router;
