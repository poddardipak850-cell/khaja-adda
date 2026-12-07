// routes/auth.js - all authentication endpoints, mounted at /api/auth
const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { pool } = require("../db");
const { isUserAdmin } = require("../requireAdmin");
const {
  validateRegister,
  validateLogin,
  checkEmail,
  checkPassword,
  clean,
} = require("../validators");

const router = express.Router();

const BCRYPT_ROUNDS = 12;
const SESSION_COOKIE = "khaja.sid";
// A real hash compared against when the email is unknown, so "unknown email"
// and "wrong password" take the same time (prevents timing-based user discovery).
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

// CSRF defence (together with SameSite cookies): browsers cannot send
// cross-site "application/json" requests from a plain HTML form.
function requireJson(req, res, next) {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Unsupported request type." });
  }
  req.body = req.body || {};
  next();
}

// Tiny in-memory rate limiter (no extra dependency). For production with
// several servers, use a shared store such as Redis instead.
function createLimiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }, 60 * 1000).unref();

  return {
    isLocked(key) {
      const e = hits.get(key);
      if (!e) return false;
      if (Date.now() > e.reset) {
        hits.delete(key);
        return false;
      }
      return e.count >= max;
    },
    hit(key) {
      const e = hits.get(key);
      if (!e || Date.now() > e.reset)
        hits.set(key, { count: 1, reset: Date.now() + windowMs });
      else e.count += 1;
    },
    clear(key) {
      hits.delete(key);
    },
  };
}

const loginLimiter = createLimiter(5, 15 * 60 * 1000); // 5 failed logins / 15 min
const forgotLimiter = createLimiter(5, 15 * 60 * 1000); // 5 reset requests / 15 min

const regenerateSession = (req) =>
  new Promise((resolve, reject) =>
    req.session.regenerate((err) => (err ? reject(err) : resolve())),
  );
const saveSession = (req) =>
  new Promise((resolve, reject) =>
    req.session.save((err) => (err ? reject(err) : resolve())),
  );
const destroySession = (req) =>
  new Promise((resolve, reject) =>
    req.session.destroy((err) => (err ? reject(err) : resolve())),
  );

/* ------------------------------------------------------------------ */
/* POST /api/auth/register                                             */
/* ------------------------------------------------------------------ */
router.post("/register", requireJson, async (req, res) => {
  const { errors, values } = validateRegister(req.body);
  if (Object.keys(errors).length) {
    return res
      .status(422)
      .json({ message: "Please fix the highlighted fields.", errors });
  }

  // Friendly duplicate check (the UNIQUE index below is the real guarantee).
  const { rows: existing } = await pool.query(
    "SELECT id, email, phone FROM users WHERE email = $1 OR phone IN ($2, $3)",
    [values.email, values.phone, `+977${values.phone}`],
  );
  if (existing.length) {
    const dupEmail = existing.some((u) => u.email === values.email);
    const dupPhone = existing.some(
      (u) => u.phone === values.phone || u.phone === `+977${values.phone}`,
    );
    const dupErrors = {};
    if (dupEmail) dupErrors.email = "This email is already registered.";
    if (dupPhone) dupErrors.phone = "This phone number is already registered.";
    return res.status(409).json({
      message: "An account with this email or phone already exists.",
      errors: dupErrors,
    });
  }

  // bcrypt adds a random salt automatically and stores it inside the hash.
  const passwordHash = await bcrypt.hash(values.password, BCRYPT_ROUNDS);

  try {
    // Parameterised query ($1, $2, ...) = protection against SQL injection.
    await pool.query(
      "INSERT INTO users (full_name, email, phone, password_hash) VALUES ($1, $2, $3, $4)",
      [values.fullName, values.email, values.phone, passwordHash],
    );
  } catch (err) {
    if (err.code === "23505") {
      const isPhoneDup = /phone/i.test(
        err.constraint || err.detail || err.message || "",
      );
      return res.status(409).json({
        message: isPhoneDup
          ? "An account with this phone number already exists."
          : "An account with this email already exists.",
        errors: isPhoneDup
          ? { phone: "This phone number is already registered. Try logging in." }
          : { email: "This email is already registered. Try logging in." },
      });
    }
    throw err;
  }

  res
    .status(201)
    .json({ message: "Account created successfully! You can log in now." });
});

/* ------------------------------------------------------------------ */
/* POST /api/auth/login                                                */
/* ------------------------------------------------------------------ */
router.post("/login", requireJson, async (req, res) => {
  const { errors, values } = validateLogin(req.body);
  if (Object.keys(errors).length) {
    return res
      .status(422)
      .json({ message: "Please fix the highlighted fields.", errors });
  }

  const limitKey = `${req.ip}|${values.identifier}`;
  if (loginLimiter.isLocked(limitKey)) {
    return res
      .status(429)
      .json({
        message: "Too many failed attempts. Please try again in 15 minutes.",
      });
  }

  const isEmail = values.identifier.includes("@");
  const { rows } = isEmail
    ? await pool.query(
        "SELECT id, full_name, email, phone, role, password_hash FROM users WHERE email = $1 LIMIT 1",
        [values.identifier],
      )
    : await pool.query(
        "SELECT id, full_name, email, phone, role, password_hash FROM users WHERE phone IN ($1, $2) LIMIT 1",
        [values.identifier, `+977${values.identifier}`],
      );
  const user = rows[0];

  // Always run bcrypt.compare, even for unknown emails (see DUMMY_HASH above).
  const passwordOk = await bcrypt.compare(
    values.password,
    user ? user.password_hash : DUMMY_HASH,
  );

  if (!user || !passwordOk) {
    loginLimiter.hit(limitKey);
    // Same message for both cases: do not reveal which part was wrong.
    return res
      .status(401)
      .json({ message: "Incorrect email/phone or password." });
  }

  loginLimiter.clear(limitKey);

  // New session id on login prevents "session fixation" attacks.
  await regenerateSession(req);
  const sessionUser = {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    phone: user.phone,
    role: user.role || "customer",
  };
  sessionUser.role = isUserAdmin(sessionUser) ? "admin" : "customer";
  req.session.user = sessionUser;
  await saveSession(req);

  const firstName = (user.full_name || "").trim().split(/\s+/)[0] || "there";
  res.json({
    message: `Welcome back, ${firstName}!`,
    user: req.session.user,
  });
});

/* ------------------------------------------------------------------ */
/* GET /api/auth/me  - used by the navbar to know who is logged in     */
/* ------------------------------------------------------------------ */
router.get("/me", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!req.session || !req.session.user) {
    return res.json({ user: null });
  }
  const { rows } = await pool.query(
    "SELECT id, full_name, email, phone, role FROM users WHERE id = $1 LIMIT 1",
    [req.session.user.id],
  );
  if (!rows.length) {
    req.session.user = null;
    return res.json({ user: null });
  }
  const u = rows[0];
  const freshUser = {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone,
    role: isUserAdmin({ email: u.email, role: u.role }) ? "admin" : "customer",
  };
  req.session.user = freshUser;
  res.json({ user: freshUser });
});

/* ------------------------------------------------------------------ */
/* POST /api/auth/logout                                               */
/* ------------------------------------------------------------------ */
router.post("/logout", requireJson, async (req, res) => {
  await destroySession(req);
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });
  res.json({ message: "You have been logged out." });
});

/* ------------------------------------------------------------------ */
/* POST /api/auth/forgot-password                                      */
/* ------------------------------------------------------------------ */
router.post("/forgot-password", requireJson, async (req, res) => {
  const email = clean(req.body.email).toLowerCase();
  const emailError = checkEmail(email);
  if (emailError) {
    return res
      .status(422)
      .json({ message: emailError, errors: { email: emailError } });
  }

  if (forgotLimiter.isLocked(req.ip)) {
    return res
      .status(429)
      .json({ message: "Too many requests. Please try again later." });
  }
  forgotLimiter.hit(req.ip);

  // Same response whether or not the email exists (no account discovery).
  const genericReply = {
    message:
      "If an account exists for that email, a password reset link has been sent.",
  };

  const { rows } = await pool.query("SELECT id FROM users WHERE email = $1", [
    email,
  ]);
  const user = rows[0];
  if (!user) return res.json(genericReply);

  const token = crypto.randomBytes(32).toString("hex"); // sent to the user
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex"); // stored in DB

  await pool.query("DELETE FROM password_resets WHERE user_id = $1", [user.id]);
  await pool.query(
    "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '30 minutes')",
    [user.id, tokenHash],
  );

  const link = `${req.protocol}://${req.get("host")}/forgot-password.html?token=${token}`;
  if (process.env.NODE_ENV === "production") {
    // TODO (production): email `link` to the user with a mail service
    // (e.g. Nodemailer + SMTP). Never log or return the link here.
    return res.json(genericReply);
  }

  // Development only: no email service is connected, so log and return a dev link.
  console.log(`\n[DEV] Password reset link for ${email}:\n${link}\n`);
  res.json({
    ...genericReply,
    devResetUrl: link,
  });
});

/* ------------------------------------------------------------------ */
/* POST /api/auth/reset-password                                       */
/* ------------------------------------------------------------------ */
router.post("/reset-password", requireJson, async (req, res) => {
  const token = clean(req.body.token);
  const password =
    typeof req.body.password === "string" ? req.body.password : "";
  const confirm =
    typeof req.body.confirmPassword === "string"
      ? req.body.confirmPassword
      : "";

  const errors = {};
  const passwordError = checkPassword(password);
  if (passwordError) errors.password = passwordError;
  if (!confirm) errors.confirmPassword = "Please confirm your password.";
  else if (password !== confirm)
    errors.confirmPassword = "Passwords do not match.";
  if (Object.keys(errors).length) {
    return res
      .status(422)
      .json({ message: "Please fix the highlighted fields.", errors });
  }

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "SELECT id, user_id FROM password_resets WHERE token_hash = $1 AND used = FALSE AND expires_at > NOW() FOR UPDATE",
      [tokenHash],
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        message:
          "This reset link is invalid or has expired. Please request a new one.",
      });
    }
    await client.query("UPDATE users SET password_hash = $1 WHERE id = $2", [
      passwordHash,
      rows[0].user_id,
    ]);
    await client.query("UPDATE password_resets SET used = TRUE WHERE id = $1", [
      rows[0].id,
    ]);
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }

  res.json({
    message: "Password updated. You can now log in with your new password.",
  });
});

module.exports = router;
