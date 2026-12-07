// routes/payments.js - payment config, customer payment history, proof upload & official eSewa v2
const path = require("path");
const express = require("express");
const { pool } = require("../db");
const requireAuth = require("../requireAuth");
const { isUserAdmin } = require("../requireAdmin");
const { checkTransactionId, clean } = require("../validators");
const {
  PROOF_DIR,
  uploadProof,
  hasValidImageMagicBytes,
  safeRemoveFile,
} = require("../services/upload");
const esewa = require("../services/esewa");
const {
  getLoyaltySettings,
  awardTokenIfEligible,
} = require("../services/loyalty");

const router = express.Router();

// GET /api/payments/config - public-safe merchant QR info & loyalty thresholds
router.get("/config", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const [qrRes, loyaltySettings] = await Promise.all([
    pool.query(
      `SELECT method,
              merchant_name AS "merchantName",
              account_label AS "accountLabel",
              bank_name AS "bankName",
              instructions,
              qr_image_path AS "qrImagePath",
              updated_at AS "updatedAt"
       FROM payment_qr_configs`,
    ),
    getLoyaltySettings(pool),
  ]);

  const qrMap = {};
  for (const row of qrRes.rows) {
    qrMap[row.method] = row;
  }

  res.json({
    esewaGatewayEnabled: esewa.isGatewayConfigured(),
    qrConfigs: qrMap,
    loyaltySettings,
  });
});

// GET /api/payments/me - customer payment history & proof/transaction metadata
router.get("/me", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { rows: payments } = await pool.query(
    `SELECT p.id,
            p.order_id AS "orderId",
            o.order_number AS "orderNumber",
            o.status AS "orderStatus",
            p.payment_method AS "paymentMethod",
            p.status,
            p.original_amount_npr AS "originalAmountNpr",
            p.discount_amount_npr AS "discountAmountNpr",
            p.amount_npr AS "amountNpr",
            p.transaction_id AS "transactionId",
            p.gateway_ref_id AS "gatewayRefId",
            p.rejection_reason AS "rejectionReason",
            p.verified_at AS "verifiedAt",
            p.created_at AS "createdAt",
            p.updated_at AS "updatedAt",
            (SELECT COUNT(*)::int FROM payment_proofs pp WHERE pp.payment_id = p.id) AS "proofCount"
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     WHERE p.user_id = $1
     ORDER BY p.created_at DESC, p.id DESC`,
    [req.session.user.id],
  );

  res.json({ payments });
});

// GET /api/payments/:id/proof - serve latest uploaded proof screenshot (owner or admin only)
router.get("/:id/proof", requireAuth, async (req, res) => {
  const paymentId = Number(req.params.id);
  if (!Number.isInteger(paymentId) || paymentId <= 0) {
    return res.status(400).json({ message: "Invalid payment id." });
  }

  const { rows } = await pool.query(
    `SELECT p.user_id AS "userId", pp.file_path AS "filePath", pp.mime_type AS "mimeType"
     FROM payments p
     LEFT JOIN LATERAL (
       SELECT file_path, mime_type
       FROM payment_proofs
       WHERE payment_id = p.id
       ORDER BY uploaded_at DESC, id DESC
       LIMIT 1
     ) pp ON TRUE
     WHERE p.id = $1`,
    [paymentId],
  );

  if (!rows.length) {
    return res.status(404).json({ message: "Payment record not found." });
  }
  const record = rows[0];
  const isOwner = record.userId === req.session.user.id;
  if (!isOwner && !isUserAdmin(req.session.user)) {
    return res.status(403).json({ message: "Access denied." });
  }
  if (!record.filePath) {
    return res.status(404).json({ message: "No payment proof uploaded yet." });
  }

  const resolvedPath = path.resolve(PROOF_DIR, path.basename(record.filePath));
  if (!resolvedPath.startsWith(path.resolve(PROOF_DIR))) {
    return res.status(403).json({ message: "Invalid proof path." });
  }

  res.setHeader("Cache-Control", "no-store");
  res.type(record.mimeType || "image/jpeg");
  res.sendFile(resolvedPath, (err) => {
    if (err && !res.headersSent) {
      res.status(404).json({ message: "Proof image file not found." });
    }
  });
});

// POST /api/payments/:id/proof - customer submits transaction ID & screenshot for QR payment
router.post(
  "/:id/proof",
  requireAuth,
  uploadProof.single("proof"),
  async (req, res) => {
    const paymentId = Number(req.params.id);
    if (!Number.isInteger(paymentId) || paymentId <= 0) {
      safeRemoveFile(req.file && req.file.path);
      return res.status(400).json({ message: "Invalid payment id." });
    }

    const transactionId = clean(req.body && req.body.transactionId);
    const txErr = checkTransactionId(transactionId);
    if (txErr) {
      safeRemoveFile(req.file && req.file.path);
      return res
        .status(422)
        .json({ message: txErr, errors: { transactionId: txErr } });
    }

    if (!req.file) {
      return res.status(422).json({
        message: "Payment screenshot is required.",
        errors: { proof: "Please upload a JPG, PNG, or WEBP screenshot." },
      });
    }

    if (!hasValidImageMagicBytes(req.file.path)) {
      safeRemoveFile(req.file.path);
      return res.status(400).json({
        message: "Uploaded file is not a valid JPG, PNG, or WEBP image.",
        errors: { proof: "Invalid image file." },
      });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT id, order_id AS "orderId", user_id AS "userId",
                payment_method AS "paymentMethod", status,
                amount_npr AS "amountNpr"
         FROM payments
         WHERE id = $1
         FOR UPDATE`,
        [paymentId],
      );

      const payment = rows[0];
      if (!payment) {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file.path);
        return res.status(404).json({ message: "Payment not found." });
      }
      if (payment.userId !== req.session.user.id) {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file.path);
        return res.status(403).json({ message: "Access denied." });
      }
      if (
        payment.paymentMethod !== "esewa_qr" &&
        payment.paymentMethod !== "bank_qr"
      ) {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file.path);
        return res.status(400).json({
          message: "Proof upload is only required for eSewa QR or Bank QR.",
        });
      }
      if (payment.status === "Paid" || payment.status === "Refunded") {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file.path);
        return res
          .status(400)
          .json({ message: `Payment is already ${payment.status}.` });
      }
      if (payment.status === "Verification Pending") {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file.path);
        return res.status(409).json({
          message:
            "Payment proof is already submitted and awaiting admin verification.",
        });
      }

      const prevStatus = payment.status;
      await client.query(
        `UPDATE payments
         SET transaction_id = $1,
             status = 'Verification Pending',
             rejection_reason = '',
             updated_at = NOW()
         WHERE id = $2`,
        [transactionId, payment.id],
      );

      await client.query(
        `UPDATE orders
         SET payment_status = 'Verification Pending'
         WHERE id = $1`,
        [payment.orderId],
      );

      await client.query(
        `INSERT INTO payment_proofs (
           payment_id, user_id, transaction_id, file_path,
           original_filename, mime_type, file_size
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          payment.id,
          req.session.user.id,
          transactionId,
          path.basename(req.file.path),
          req.file.originalname || path.basename(req.file.path),
          req.file.mimetype,
          req.file.size,
        ],
      );

      await client.query(
        `INSERT INTO payment_transactions (
           payment_id, order_id, actor_user_id, event_type,
           previous_status, new_status, amount_npr, reference_id, details
         ) VALUES ($1, $2, $3, 'proof_submitted', $4, 'Verification Pending', $5, $6, $7)`,
        [
          payment.id,
          payment.orderId,
          req.session.user.id,
          prevStatus,
          payment.amountNpr,
          transactionId,
          JSON.stringify({ filename: req.file.originalname || "" }),
        ],
      );

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      safeRemoveFile(req.file && req.file.path);
      if (err.code === "23505") {
        return res.status(409).json({
          message: "This Transaction ID has already been used for another order.",
          errors: {
            transactionId: "Duplicate Transaction ID is not allowed.",
          },
        });
      }
      throw err;
    } finally {
      client.release();
    }

    res.json({
      message:
        "Payment proof submitted. Your order is now Verification Pending until an admin confirms it.",
    });
  },
);

// POST /api/payments/:id/esewa/initiate - official eSewa ePay v2 form payload (only when configured)
router.post("/:id/esewa/initiate", requireAuth, async (req, res) => {
  if (!esewa.isGatewayConfigured()) {
    return res.status(400).json({
      message:
        "Official eSewa merchant gateway credentials are not configured in .env. Please use eSewa QR payment.",
    });
  }

  const paymentId = Number(req.params.id);
  if (!Number.isInteger(paymentId) || paymentId <= 0) {
    return res.status(400).json({ message: "Invalid payment id." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT p.id, p.order_id AS "orderId", p.user_id AS "userId",
              p.payment_method AS "paymentMethod", p.status,
              p.amount_npr AS "amountNpr", o.order_number AS "orderNumber"
       FROM payments p
       INNER JOIN orders o ON o.id = p.order_id
       WHERE p.id = $1
       FOR UPDATE`,
      [paymentId],
    );
    const payment = rows[0];
    if (!payment) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Payment not found." });
    }
    if (payment.userId !== req.session.user.id) {
      await client.query("ROLLBACK");
      return res.status(403).json({ message: "Access denied." });
    }
    if (payment.paymentMethod !== "esewa_gateway") {
      await client.query("ROLLBACK");
      return res
        .status(400)
        .json({ message: "Payment method is not eSewa Gateway." });
    }
    if (payment.status !== "Pending" && payment.status !== "Failed") {
      await client.query("ROLLBACK");
      return res
        .status(400)
        .json({ message: `Payment is already ${payment.status}.` });
    }

    const txUuid = `${payment.orderNumber}-${Date.now()}`;
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    const payload = esewa.buildPaymentFormPayload({
      amountNpr: payment.amountNpr,
      transactionUuid: txUuid,
      successUrl: `${baseUrl}/api/payments/esewa/callback?outcome=success`,
      failureUrl: `${baseUrl}/api/payments/esewa/callback?outcome=failure&tx=${encodeURIComponent(txUuid)}`,
    });

    await client.query(
      `UPDATE payments SET transaction_id = $1, status = 'Pending', updated_at = NOW() WHERE id = $2`,
      [txUuid, payment.id],
    );
    await client.query(
      `INSERT INTO payment_transactions (
         payment_id, order_id, actor_user_id, event_type,
         previous_status, new_status, amount_npr, reference_id
       ) VALUES ($1, $2, $3, 'esewa_gateway_initiated', $4, 'Pending', $5, $6)`,
      [
        payment.id,
        payment.orderId,
        req.session.user.id,
        payment.status,
        payment.amountNpr,
        txUuid,
      ],
    );
    await client.query("COMMIT");

    res.json(payload);
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }
});

// Helper to record failed eSewa gateway attempt cleanly across payments, orders, and audit log
async function markEsewaGatewayFailed(transactionUuid, reason, rawDetails = {}) {
  if (!transactionUuid) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, order_id AS "orderId", status, amount_npr AS "amountNpr"
       FROM payments
       WHERE transaction_id = $1 AND payment_method = 'esewa_gateway' AND status = 'Pending'
       FOR UPDATE`,
      [transactionUuid],
    );
    const payment = rows[0];
    if (payment) {
      await client.query(
        `UPDATE payments
         SET status = 'Failed', rejection_reason = $1, updated_at = NOW()
         WHERE id = $2`,
        [String(reason || "eSewa payment failed or cancelled.").slice(0, 300), payment.id],
      );
      await client.query(
        `UPDATE orders SET payment_status = 'Failed' WHERE id = $1`,
        [payment.orderId],
      );
      await client.query(
        `INSERT INTO payment_transactions (
           payment_id, order_id, event_type, previous_status, new_status,
           amount_npr, reference_id, details
         ) VALUES ($1, $2, 'esewa_gateway_failed', $3, 'Failed', $4, $5, $6)`,
        [
          payment.id,
          payment.orderId,
          payment.status,
          payment.amountNpr,
          transactionUuid,
          JSON.stringify(rawDetails),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }
}

// GET /api/payments/esewa/callback - official eSewa ePay v2 verification callback
router.get("/esewa/callback", async (req, res) => {
  if (req.query.outcome === "failure" || !req.query.data) {
    const tx = clean(req.query.tx);
    await markEsewaGatewayFailed(tx, "Customer cancelled or eSewa payment failed.");
    return res.redirect("/orders.html?payment=failed");
  }

  const verification = await esewa.verifyGatewayCallback(req.query.data);
  if (!verification.verified) {
    await markEsewaGatewayFailed(
      verification.transactionUuid,
      verification.reason || "eSewa verification failed.",
      verification.raw || {},
    );
    return res.redirect("/orders.html?payment=failed");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, order_id AS "orderId", status, amount_npr AS "amountNpr"
       FROM payments
       WHERE transaction_id = $1 AND payment_method = 'esewa_gateway'
       FOR UPDATE`,
      [verification.transactionUuid],
    );
    const payment = rows[0];
    if (
      !payment ||
      !Number.isFinite(verification.totalAmount) ||
      payment.amountNpr !== Math.round(verification.totalAmount)
    ) {
      await client.query("ROLLBACK");
      return res.redirect("/orders.html?payment=failed");
    }

    if (payment.status !== "Paid") {
      await client.query(
        `UPDATE payments
         SET status = 'Paid', gateway_ref_id = $1, verified_at = NOW(), updated_at = NOW()
         WHERE id = $2`,
        [verification.refId, payment.id],
      );
      await client.query(
        `UPDATE orders SET payment_status = 'Paid' WHERE id = $1`,
        [payment.orderId],
      );
      await client.query(
        `INSERT INTO payment_transactions (
           payment_id, order_id, event_type, previous_status, new_status,
           amount_npr, reference_id, details
         ) VALUES ($1, $2, 'esewa_gateway_verified', $3, 'Paid', $4, $5, $6)`,
        [
          payment.id,
          payment.orderId,
          payment.status,
          payment.amountNpr,
          verification.refId,
          JSON.stringify(verification.raw || {}),
        ],
      );
      await awardTokenIfEligible(client, payment.orderId);
    }
    await client.query("COMMIT");
    return res.redirect("/orders.html?payment=paid");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }
});

module.exports = router;
