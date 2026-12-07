// requireAdmin.js - restricts admin endpoints to authenticated admin users.
const { pool } = require("./db");

function getAdminEmails() {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function isUserAdmin(user) {
  if (!user) return false;
  if (user.role === "admin") return true;
  const email = (user.email || "").toLowerCase();
  return Boolean(email && getAdminEmails().includes(email));
}

async function requireAdmin(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ message: "Please log in to continue." });
  }

  // Re-verify role from PostgreSQL so demoted/deleted users lose access immediately.
  const { rows } = await pool.query(
    "SELECT id, full_name, email, phone, role FROM users WHERE id = $1 LIMIT 1",
    [req.session.user.id],
  );
  const dbUser = rows[0];
  if (!dbUser) {
    req.session.user = null;
    return res.status(401).json({ message: "Please log in to continue." });
  }

  const freshUser = {
    id: dbUser.id,
    fullName: dbUser.full_name,
    email: dbUser.email,
    phone: dbUser.phone,
    role: isUserAdmin({ email: dbUser.email, role: dbUser.role })
      ? "admin"
      : "customer",
  };
  req.session.user = freshUser;

  if (freshUser.role !== "admin") {
    return res
      .status(403)
      .json({ message: "Admin authorization required." });
  }
  return next();
}

module.exports = requireAdmin;
module.exports.isUserAdmin = isUserAdmin;
