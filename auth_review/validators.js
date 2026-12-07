// validators.js - server-side validation (the browser also validates, but the
// server must never trust the browser: anyone can send requests directly).

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_RE = /^[\p{L}][\p{L}\s.'-]{1,59}$/u;
// Nepali mobile numbers: 98XXXXXXXX or 97XXXXXXXX, optional +977 prefix.
const PHONE_RE = /^(\+977)?(97|98)\d{8}$/;
const IDENTIFIER_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$|^(\+977)?(97|98)\d{8}$/;

const clean = (v) => (typeof v === "string" ? v.trim() : "");

function normalizePhone(v) {
  return clean(v)
    .replace(/[\s-]/g, "")
    .replace(/^\+977/, "");
}

function checkEmail(email) {
  if (!email) return "Email address is required.";
  if (email.length > 254 || !EMAIL_RE.test(email))
    return "Enter a valid email address.";
  return null;
}

function checkPassword(password) {
  if (!password) return "Password is required.";
  if (password.length < 8) return "Password must be at least 8 characters.";
  // bcrypt only uses the first 72 bytes, so longer passwords are rejected.
  if (Buffer.byteLength(password) > 72)
    return "Password is too long (max 72 characters).";
  if (
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/\d/.test(password)
  ) {
    return "Use at least one uppercase letter, one lowercase letter and one number.";
  }
  return null;
}

function validateRegister(body = {}) {
  const rawPhone = clean(body.phone).replace(/[\s-]/g, "");
  const values = {
    fullName: clean(body.fullName).replace(/\s+/g, " "),
    email: clean(body.email).toLowerCase(),
    phone: normalizePhone(rawPhone),
    password: typeof body.password === "string" ? body.password : "",
    confirmPassword:
      typeof body.confirmPassword === "string" ? body.confirmPassword : "",
  };
  const errors = {};

  if (!values.fullName) errors.fullName = "Full name is required.";
  else if (!NAME_RE.test(values.fullName))
    errors.fullName = "Enter a valid name (2-60 letters).";

  const emailError = checkEmail(values.email);
  if (emailError) errors.email = emailError;

  if (!rawPhone) errors.phone = "Phone number is required.";
  else if (!PHONE_RE.test(rawPhone))
    errors.phone = "Enter a valid mobile number, e.g. 98XXXXXXXX.";

  const passwordError = checkPassword(values.password);
  if (passwordError) errors.password = passwordError;

  if (!values.confirmPassword)
    errors.confirmPassword = "Please confirm your password.";
  else if (values.password !== values.confirmPassword)
    errors.confirmPassword = "Passwords do not match.";

  return { errors, values };
}

function validateLogin(body = {}) {
  const values = {
    identifier: clean(body.identifier || body.email).toLowerCase(),
    password: typeof body.password === "string" ? body.password : "",
  };
  const errors = {};
  if (!values.identifier)
    errors.identifier = "Email or phone number is required.";
  else {
    const isEmail = values.identifier.includes("@");
    const stripped = isEmail
      ? values.identifier
      : values.identifier.replace(/[\s-]/g, "");
    if (!IDENTIFIER_RE.test(stripped))
      errors.identifier = "Enter a valid email or Nepali mobile number.";
    values.identifier = isEmail ? stripped : normalizePhone(stripped);
  }
  if (!values.password) errors.password = "Password is required.";
  return { errors, values };
}

const TX_ID_RE = /^[A-Za-z0-9._-]{4,80}$/;
const ALLOWED_PAYMENT_METHODS = [
  "esewa_qr",
  "esewa_gateway",
  "bank_qr",
  "cash_on_delivery",
];

function checkTransactionId(txId) {
  const cleaned = clean(txId);
  if (!cleaned) return "Transaction ID is required.";
  if (!TX_ID_RE.test(cleaned)) {
    return "Enter a valid Transaction ID (4-80 characters: letters, numbers, -, _, .).";
  }
  return null;
}

function validateOrder(body = {}) {
  const rawPhone = clean(body.customerPhone).replace(/[\s-]/g, "");
  let parsedItems = body.items;
  if (typeof parsedItems === "string") {
    try {
      parsedItems = JSON.parse(parsedItems);
    } catch {
      parsedItems = [];
    }
  }
  const rawRewardId = body.redeemRewardId;
  const redeemRewardId =
    rawRewardId !== undefined &&
    rawRewardId !== null &&
    String(rawRewardId).trim() !== ""
      ? Number(rawRewardId)
      : null;

  const values = {
    customerName: clean(body.customerName).replace(/\s+/g, " "),
    customerPhone: normalizePhone(rawPhone),
    deliveryAddress: clean(body.deliveryAddress).replace(/\s+/g, " "),
    deliveryNotes: clean(body.deliveryNotes).slice(0, 300),
    paymentMethod: clean(body.paymentMethod || "cash_on_delivery"),
    transactionId: clean(body.transactionId),
    redeemRewardId,
    items: Array.isArray(parsedItems) ? parsedItems : [],
  };
  const errors = {};

  if (!values.customerName) {
    errors.customerName = "Full name is required.";
  } else if (!NAME_RE.test(values.customerName)) {
    errors.customerName = "Enter a valid name (2-60 letters).";
  }

  if (!rawPhone) {
    errors.customerPhone = "Contact number is required.";
  } else if (!PHONE_RE.test(rawPhone)) {
    errors.customerPhone = "Enter a valid mobile number, e.g. 98XXXXXXXX.";
  }

  if (!values.deliveryAddress) {
    errors.deliveryAddress = "Delivery address is required.";
  } else if (values.deliveryAddress.length < 5) {
    errors.deliveryAddress =
      "Enter a complete delivery address (at least 5 characters).";
  } else if (values.deliveryAddress.length > 250) {
    errors.deliveryAddress = "Delivery address is too long (max 250 characters).";
  }

  if (!ALLOWED_PAYMENT_METHODS.includes(values.paymentMethod)) {
    errors.paymentMethod = "Choose a valid payment method.";
  }

  if (
    redeemRewardId !== null &&
    (!Number.isInteger(redeemRewardId) || redeemRewardId <= 0)
  ) {
    errors.redeemRewardId = "Invalid loyalty reward selection.";
  }

  if (values.transactionId) {
    const txErr = checkTransactionId(values.transactionId);
    if (txErr) errors.transactionId = txErr;
  }

  if (!values.items.length) {
    errors.items = "Your cart is empty.";
  } else {
    const normalizedItems = [];
    const seen = new Map();
    for (const entry of values.items) {
      const menuItemId = Number(entry && entry.menuItemId);
      const quantity = Number(entry && entry.quantity);
      if (
        !Number.isInteger(menuItemId) ||
        menuItemId <= 0 ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 50
      ) {
        errors.items = "Invalid item or quantity (1-50 per item).";
        break;
      }
      seen.set(
        menuItemId,
        Math.min(50, (seen.get(menuItemId) || 0) + quantity),
      );
    }
    if (!errors.items) {
      for (const [menuItemId, quantity] of seen.entries()) {
        normalizedItems.push({ menuItemId, quantity });
      }
      values.items = normalizedItems;
    }
  }

  return { errors, values };
}

module.exports = {
  checkEmail,
  checkPassword,
  checkTransactionId,
  ALLOWED_PAYMENT_METHODS,
  IDENTIFIER_RE,
  normalizePhone,
  validateRegister,
  validateLogin,
  validateOrder,
  clean,
};
