// services/esewa.js - official eSewa ePay v2 integration helper.
// Uses merchant credentials from .env when configured; never simulates payments.
const crypto = require("crypto");

function getGatewayConfig() {
  const productCode = (process.env.ESEWA_PRODUCT_CODE || "").trim();
  const secretKey = (process.env.ESEWA_SECRET_KEY || "").trim();
  const env = (process.env.ESEWA_ENV || "uat").trim().toLowerCase();
  const isProd = env === "production" || env === "prod";

  return {
    configured: Boolean(productCode && secretKey),
    env: isProd ? "production" : "uat",
    productCode,
    secretKey,
    formUrl: isProd
      ? "https://epay.esewa.com.np/api/epay/main/v2/form"
      : "https://rc-epay.esewa.com.np/api/epay/main/v2/form",
    statusUrl: isProd
      ? "https://epay.esewa.com.np/api/epay/transaction/status/"
      : "https://rc-epay.esewa.com.np/api/epay/transaction/status/",
  };
}

function isGatewayConfigured() {
  return getGatewayConfig().configured;
}

function generateSignature(secretKey, totalAmount, transactionUuid, productCode) {
  const message = `total_amount=${totalAmount},transaction_uuid=${transactionUuid},product_code=${productCode}`;
  return crypto
    .createHmac("sha256", secretKey)
    .update(message)
    .digest("base64");
}

function buildPaymentFormPayload({
  amountNpr,
  transactionUuid,
  successUrl,
  failureUrl,
}) {
  const cfg = getGatewayConfig();
  if (!cfg.configured) {
    throw new Error(
      "Official eSewa merchant credentials are not configured in .env.",
    );
  }
  const totalAmount = String(amountNpr);
  const signature = generateSignature(
    cfg.secretKey,
    totalAmount,
    transactionUuid,
    cfg.productCode,
  );

  return {
    formUrl: cfg.formUrl,
    fields: {
      amount: totalAmount,
      tax_amount: "0",
      total_amount: totalAmount,
      transaction_uuid: transactionUuid,
      product_service_charge: "0",
      product_delivery_charge: "0",
      product_code: cfg.productCode,
      success_url: successUrl,
      failure_url: failureUrl,
      signed_field_names: "total_amount,transaction_uuid,product_code",
      signature,
    },
  };
}

function parseEsewaAmount(raw) {
  const cleaned = String(raw ?? "")
    .replace(/,/g, "")
    .trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function verifyResponseSignature(decoded, secretKey) {
  if (!decoded || !decoded.signed_field_names || !decoded.signature) {
    return false;
  }
  const fields = String(decoded.signed_field_names)
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);
  const msg = fields.map((f) => `${f}=${decoded[f] ?? ""}`).join(",");
  const expected = crypto
    .createHmac("sha256", secretKey)
    .update(msg)
    .digest("base64");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(decoded.signature), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function verifyGatewayCallback(encodedData) {
  const cfg = getGatewayConfig();
  if (!cfg.configured) {
    return { verified: false, reason: "Gateway credentials not configured." };
  }

  let decoded;
  try {
    decoded = JSON.parse(
      Buffer.from(String(encodedData || ""), "base64").toString("utf8"),
    );
  } catch {
    return { verified: false, reason: "Invalid eSewa response payload." };
  }

  if (!verifyResponseSignature(decoded, cfg.secretKey)) {
    return { verified: false, reason: "Invalid eSewa signature." };
  }

  if (decoded.status && String(decoded.status).toUpperCase() !== "COMPLETE") {
    return {
      verified: false,
      status: String(decoded.status),
      transactionUuid: String(decoded.transaction_uuid || ""),
      reason: `eSewa payment returned status ${decoded.status}.`,
    };
  }

  const normalizedTotal = parseEsewaAmount(decoded.total_amount);
  const params = new URLSearchParams({
    product_code: cfg.productCode,
    total_amount: String(
      Number.isFinite(normalizedTotal) ? normalizedTotal : decoded.total_amount,
    ),
    transaction_uuid: String(decoded.transaction_uuid),
  });

  let statusResp;
  try {
    statusResp = await fetch(`${cfg.statusUrl}?${params.toString()}`, {
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    return {
      verified: false,
      transactionUuid: String(decoded.transaction_uuid || ""),
      reason: `Could not reach eSewa verification server: ${err.message || "network error"}`,
    };
  }

  if (!statusResp.ok) {
    return {
      verified: false,
      transactionUuid: String(decoded.transaction_uuid || ""),
      reason: `eSewa status check failed with HTTP ${statusResp.status}.`,
    };
  }

  const statusData = await statusResp.json();
  const isComplete =
    statusData && String(statusData.status || "").toUpperCase() === "COMPLETE";
  const verifiedAmount = parseEsewaAmount(
    statusData.total_amount ?? decoded.total_amount,
  );
  return {
    verified: isComplete && Number.isFinite(verifiedAmount),
    status: statusData.status || decoded.status || "UNKNOWN",
    refId: statusData.ref_id || decoded.transaction_code || "",
    transactionUuid: String(decoded.transaction_uuid),
    totalAmount: verifiedAmount,
    raw: statusData,
  };
}

module.exports = {
  getGatewayConfig,
  isGatewayConfigured,
  generateSignature,
  buildPaymentFormPayload,
  verifyGatewayCallback,
};
