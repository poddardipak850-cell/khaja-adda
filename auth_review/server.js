// server.js - Khaja Adda web server (static website + authentication API)
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const express = require("express");
const session = require("express-session");
const { initSchema } = require("./db");
const authRoutes = require("./routes/auth");
const menuRoutes = require("./routes/menu");
const orderRoutes = require("./routes/orders");
const newsletterRoutes = require("./routes/newsletter");
const loyaltyRoutes = require("./routes/loyalty");
const paymentRoutes = require("./routes/payments");
const adminRoutes = require("./routes/admin");
const { QR_DIR } = require("./services/upload");

if (!process.env.SESSION_SECRET) {
  console.error(
    "Missing SESSION_SECRET. Copy .env.example to .env and set it.",
  );
  process.exit(1);
}

const app = express();
const isProd = process.env.NODE_ENV === "production";
const PORT = process.env.PORT || 3000;

app.disable("x-powered-by");
if (isProd) app.set("trust proxy", 1); // needed behind Nginx/Render/etc. for secure cookies

// Basic security headers.
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  next();
});

// Allow local static dev servers (e.g. VS Code Live Server on :5501) to call the API with session cookies.
if (!isProd) {
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (
      origin &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
    ) {
      res.set({
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      if (req.method === "OPTIONS") return res.sendStatus(204);
    }
    next();
  });
}

app.use(express.json({ limit: "10kb" }));

// Sessions: the browser only holds a random session id in an HttpOnly cookie.
// The user's data stays on the server.
// NOTE: the default MemoryStore forgets sessions on restart and is not meant
// for production - switch to a PostgreSQL/Redis session store before deploying.
app.use(
  session({
    name: "khaja.sid",
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true, // JavaScript cannot read the cookie (limits XSS damage)
      sameSite: "lax", // blocks most cross-site request forgery
      secure: isProd, // HTTPS only in production
      maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    },
  }),
);

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/menu", menuRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/newsletter", newsletterRoutes);
app.use("/api/loyalty", loyaltyRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api", (req, res) => res.status(404).json({ message: "Not found." }));

// Public merchant QR images (only QR folder is exposed; payment proofs stay behind auth checks).
app.use(
  "/uploads/qr",
  express.static(QR_DIR, {
    etag: isProd,
    lastModified: isProd,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-store");
    },
  }),
);

// Website files. Only the "public" folder is exposed, so server.js,
// package.json and .env can never be downloaded by visitors.
app.use(
  express.static(path.join(__dirname, "public"), {
    etag: isProd,
    lastModified: isProd,
    setHeaders(res, filePath) {
      if (!isProd && /\.(html|css|js)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-store, must-revalidate");
      }
    },
  }),
);

// Central error handler (Express 5 forwards async errors here automatically).
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);

  if (err && err.name === "MulterError") {
    const msg =
      err.code === "LIMIT_FILE_SIZE"
        ? "Uploaded image is too large (max 5 MB)."
        : err.message || "File upload failed.";
    return res.status(400).json({ message: msg });
  }

  if (err && err.statusCode === 400) {
    return res.status(400).json({ message: err.message });
  }

  if (err && (err.code === "28P01" || err.code === "28000")) {
    return res.status(503).json({
      message:
        "PostgreSQL authentication failed. Check DB_USER and DB_PASSWORD in .env and restart the server.",
    });
  }

  if (
    err &&
    [
      "ECONNREFUSED",
      "ENOTFOUND",
      "ETIMEDOUT",
      "ECONNRESET",
      "57P01",
    ].includes(err.code)
  ) {
    return res.status(503).json({
      message:
        "Cannot connect to PostgreSQL. Check your PostgreSQL server and .env settings, then try again.",
    });
  }

  if (err && (err.code === "3D000" || err.code === "42P01")) {
    return res.status(503).json({
      message:
        "PostgreSQL database or tables are missing. Create the database and run schema.sql, then try again.",
    });
  }

  res
    .status(500)
    .json({ message: "Something went wrong on our side. Please try again." });
});

async function startServer() {
  try {
    await initSchema();
    console.log("PostgreSQL connected and schema ready.");
  } catch (err) {
    console.error(
      `PostgreSQL connection failed (${err.code || err.message || "unknown error"}). Verify PostgreSQL is running and .env is configured.`,
    );
  }

  const server = app.listen(PORT, () => {
    console.log(`Khaja Adda running at http://localhost:${PORT}`);
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `Port ${PORT} is already in use. Stop the existing server process before starting a new one.`,
      );
      process.exit(1);
    }
    throw err;
  });
}

startServer();
