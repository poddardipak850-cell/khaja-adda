// routes/newsletter.js - newsletter subscription endpoint, mounted at /api/newsletter
const express = require("express");
const { pool } = require("../db");
const { checkEmail, clean } = require("../validators");

const router = express.Router();

function requireJson(req, res, next) {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Unsupported request type." });
  }
  req.body = req.body || {};
  next();
}

// POST /api/newsletter/subscribe
router.post("/subscribe", requireJson, async (req, res) => {
  const email = clean(req.body.email).toLowerCase();
  const emailError = checkEmail(email);
  if (emailError) {
    return res
      .status(422)
      .json({ message: emailError, errors: { email: emailError } });
  }

  const { rows: existing } = await pool.query(
    "SELECT id FROM newsletter_subscribers WHERE email = $1",
    [email],
  );
  if (existing.length) {
    return res.status(409).json({
      message: "This email is already subscribed to our newsletter.",
      errors: { email: "You are already subscribed." },
    });
  }

  try {
    await pool.query(
      "INSERT INTO newsletter_subscribers (email) VALUES ($1)",
      [email],
    );
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({
        message: "This email is already subscribed to our newsletter.",
        errors: { email: "You are already subscribed." },
      });
    }
    throw err;
  }

  res.status(201).json({
    message: "Thank you for subscribing to Khaja Adda updates!",
  });
});

module.exports = router;
