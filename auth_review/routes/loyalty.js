// routes/loyalty.js - customer loyalty token & reward endpoints
const express = require("express");
const requireAuth = require("../requireAuth");
const { getUserLoyaltySummary } = require("../services/loyalty");

const router = express.Router();

// GET /api/loyalty/me - current user's tokens, progress (0/6 - 6/6), rewards & history
router.get("/me", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const summary = await getUserLoyaltySummary(req.session.user.id);
  res.json(summary);
});

module.exports = router;
