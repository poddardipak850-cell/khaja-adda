// routes/admin.js - admin payment verification, COD confirmation, loyalty & QR management
const path = require("path");
const express = require("express");
const { pool } = require("../db");
const requireAdmin = require("../requireAdmin");
const { clean } = require("../validators");
const {
  uploadQr,
  hasValidImageMagicBytes,
  safeRemoveFile,
} = require("../services/upload");
const {
  getLoyaltySettings,
  awardTokenIfEligible,
  expireStaleRewards,
} = require("../services/loyalty");
const esewa = require("../services/esewa");

const router = express.Router();

router.use(requireAdmin);

// GET /api/admin/summary
router.get("/summary", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const [summaryRes, breakdownRes] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM orders) AS "totalOrders",
        (SELECT COUNT(*)::int FROM orders WHERE status = 'completed') AS "completedOrders",
        (SELECT COALESCE(SUM(amount_npr), 0)::int FROM payments WHERE status = 'Paid') AS "paidRevenueNpr",
        (SELECT COALESCE(SUM(discount_amount_npr), 0)::int FROM payments WHERE status = 'Paid') AS "paidDiscountsNpr",
        (SELECT COALESCE(SUM(discount_amount_npr), 0)::int FROM payments WHERE discount_amount_npr > 0) AS "totalDiscountsClaimedNpr",
        (SELECT COUNT(*)::int FROM payments WHERE status = 'Verification Pending') AS "verificationPendingCount",
        (SELECT COUNT(*)::int FROM payments WHERE payment_method = 'cash_on_delivery' AND status = 'Pending') AS "codPendingCount",
        (SELECT COUNT(*)::int FROM payments WHERE status IN ('Failed', 'Rejected')) AS "failedRejectedCount",
        (SELECT COUNT(*)::int FROM loyalty_tokens) AS "totalTokensIssued",
        (SELECT COUNT(*)::int FROM loyalty_rewards WHERE status = 'available') AS "availableRewardsCount",
        (SELECT COUNT(*)::int FROM loyalty_rewards WHERE status = 'redeemed') AS "redeemedRewardsCount"
    `),
    pool.query(`
      SELECT payment_method AS "paymentMethod",
             COUNT(*)::int AS "totalCount",
             COUNT(*) FILTER (WHERE status = 'Paid')::int AS "paidCount",
             COUNT(*) FILTER (WHERE status = 'Verification Pending')::int AS "verificationPendingCount",
             COALESCE(SUM(amount_npr) FILTER (WHERE status = 'Paid'), 0)::int AS "paidAmountNpr"
      FROM payments
      GROUP BY payment_method
      ORDER BY payment_method ASC
    `),
  ]);

  const gw = esewa.getGatewayConfig();
  res.json({
    summary: summaryRes.rows[0],
    methodBreakdown: breakdownRes.rows,
    esewaGateway: {
      configured: gw.configured,
      env: gw.env,
    },
  });
});

// GET /api/admin/payments?method=&status=&dateFrom=&dateTo=&q=&discountOnly=
router.get("/payments", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const method = clean(req.query.method);
  const status = clean(req.query.status);
  const dateFrom = clean(req.query.dateFrom);
  const dateTo = clean(req.query.dateTo);
  const q = clean(req.query.q);
  const discountOnly = req.query.discountOnly === "true";

  const conditions = [];
  const params = [];

  if (method && method !== "all") {
    params.push(method);
    conditions.push(`p.payment_method = $${params.length}`);
  }
  if (status && status !== "all") {
    params.push(status);
    conditions.push(`p.status = $${params.length}`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    params.push(dateFrom);
    conditions.push(`p.created_at::date >= $${params.length}::date`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    params.push(dateTo);
    conditions.push(`p.created_at::date <= $${params.length}::date`);
  }
  if (discountOnly) {
    conditions.push(`p.discount_amount_npr > 0`);
  }
  if (q) {
    params.push(`%${q}%`);
    conditions.push(
      `(o.order_number ILIKE $${params.length}
        OR u.full_name ILIKE $${params.length}
        OR u.email ILIKE $${params.length}
        OR COALESCE(p.transaction_id, '') ILIKE $${params.length})`,
    );
  }

  const whereClause = conditions.length
    ? `WHERE ${conditions.join(" AND ")}`
    : "";

  const { rows: payments } = await pool.query(
    `SELECT p.id,
            p.order_id AS "orderId",
            o.order_number AS "orderNumber",
            o.status AS "orderStatus",
            o.delivery_address AS "deliveryAddress",
            p.user_id AS "userId",
            u.full_name AS "customerName",
            u.email AS "customerEmail",
            u.phone AS "customerPhone",
            p.payment_method AS "paymentMethod",
            p.status,
            p.original_amount_npr AS "originalAmountNpr",
            p.discount_amount_npr AS "discountAmountNpr",
            p.amount_npr AS "amountNpr",
            p.transaction_id AS "transactionId",
            p.gateway_ref_id AS "gatewayRefId",
            p.rejection_reason AS "rejectionReason",
            p.admin_note AS "adminNote",
            p.verified_at AS "verifiedAt",
            p.created_at AS "createdAt",
            lr.reward_code AS "redeemedRewardCode",
            EXISTS (SELECT 1 FROM payment_proofs pp WHERE pp.payment_id = p.id) AS "hasProof",
            EXISTS (SELECT 1 FROM loyalty_tokens lt WHERE lt.order_id = o.id) AS "tokenEarned"
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     INNER JOIN users u ON u.id = p.user_id
     LEFT JOIN loyalty_rewards lr ON lr.id = o.loyalty_reward_id
     ${whereClause}
     ORDER BY p.created_at DESC, p.id DESC`,
    params,
  );

  const { rows: txRows } = await pool.query(
    `SELECT pt.id, pt.payment_id AS "paymentId", o.order_number AS "orderNumber",
            pt.event_type AS "eventType", pt.previous_status AS "previousStatus",
            pt.new_status AS "newStatus", pt.amount_npr AS "amountNpr",
            pt.reference_id AS "referenceId", pt.created_at AS "createdAt",
            u.full_name AS "actorName"
     FROM payment_transactions pt
     INNER JOIN orders o ON o.id = pt.order_id
     LEFT JOIN users u ON u.id = pt.actor_user_id
     ORDER BY pt.created_at DESC, pt.id DESC
     LIMIT 60`,
  );

  res.json({ payments, transactions: txRows });
});

// POST /api/admin/payments/:id/verify - verify QR, confirm COD, reject, fail, or refund
router.post("/payments/:id/verify", async (req, res) => {
  const paymentId = Number(req.params.id);
  if (!Number.isInteger(paymentId) || paymentId <= 0) {
    return res.status(400).json({ message: "Invalid payment id." });
  }

  const action = clean(req.body && req.body.action);
  const reason = clean(req.body && req.body.reason).slice(0, 300);
  const note = clean(req.body && req.body.note).slice(0, 300);
  const completeOrder =
    req.body && req.body.completeOrder === false ? false : true;

  const allowedActions = ["verify", "confirm_cod", "reject", "fail", "refund"];
  if (!allowedActions.includes(action)) {
    return res.status(400).json({ message: "Invalid payment action." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT p.id, p.order_id AS "orderId", p.payment_method AS "paymentMethod",
              p.status, p.amount_npr AS "amountNpr", p.transaction_id AS "transactionId",
              o.status AS "orderStatus"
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

    let nextStatus;
    if (action === "verify") {
      if (
        payment.paymentMethod !== "esewa_qr" &&
        payment.paymentMethod !== "bank_qr"
      ) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: "Use Confirm COD for Cash on Delivery orders.",
        });
      }
      if (payment.status !== "Verification Pending") {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message:
            "QR payment can only be verified when status is Verification Pending.",
        });
      }
      nextStatus = "Paid";
    } else if (action === "confirm_cod") {
      if (payment.paymentMethod !== "cash_on_delivery") {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: "Confirm COD is only valid for Cash on Delivery orders.",
        });
      }
      if (payment.status !== "Pending") {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: `COD payment cannot be confirmed from status ${payment.status}.`,
        });
      }
      nextStatus = "Paid";
    } else if (action === "reject") {
      if (!reason) {
        await client.query("ROLLBACK");
        return res
          .status(422)
          .json({ message: "Rejection reason is required." });
      }
      if (payment.status === "Paid" || payment.status === "Refunded") {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: `Cannot reject a payment that is already ${payment.status}.`,
        });
      }
      nextStatus = "Rejected";
    } else if (action === "fail") {
      if (payment.status === "Paid" || payment.status === "Refunded") {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: `Cannot mark ${payment.status} payment as Failed.`,
        });
      }
      nextStatus = "Failed";
    } else if (action === "refund") {
      if (payment.status !== "Paid") {
        await client.query("ROLLBACK");
        return res
          .status(400)
          .json({ message: "Only Paid payments can be refunded." });
      }
      nextStatus = "Refunded";
    }

    await client.query(
      `UPDATE payments
       SET status = $1::varchar,
           verified_by = CASE WHEN $1::varchar = 'Paid' THEN $2::int ELSE verified_by END,
           verified_at = CASE WHEN $1::varchar = 'Paid' THEN NOW() ELSE verified_at END,
           rejection_reason = CASE WHEN $1::varchar IN ('Rejected', 'Failed') THEN $3::text ELSE '' END,
           admin_note = COALESCE(NULLIF($4::text, ''), admin_note),
           updated_at = NOW()
       WHERE id = $5::int`,
      [nextStatus, req.session.user.id, reason, note, payment.id],
    );

    await client.query(
      `UPDATE orders
       SET payment_status = $1::varchar,
           status = CASE
             WHEN $2::boolean = TRUE AND $1::varchar = 'Paid' THEN 'completed'
             WHEN $1::varchar IN ('Rejected', 'Failed') AND status = 'confirmed' THEN 'payment_issue'
             ELSE status
           END,
           delivery_confirmed_at = CASE
             WHEN $3::text = 'confirm_cod' AND $1::varchar = 'Paid' THEN NOW()
             ELSE delivery_confirmed_at
           END,
           completed_at = CASE
             WHEN $2::boolean = TRUE AND $1::varchar = 'Paid' THEN NOW()
             ELSE completed_at
           END
       WHERE id = $4::int`,
      [nextStatus, completeOrder, action, payment.orderId],
    );

    await client.query(
      `INSERT INTO payment_transactions (
         payment_id, order_id, actor_user_id, event_type,
         previous_status, new_status, amount_npr, reference_id, details
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        payment.id,
        payment.orderId,
        req.session.user.id,
        `admin_${action}`,
        payment.status,
        nextStatus,
        payment.amountNpr,
        payment.transactionId || "",
        JSON.stringify({ reason, note, completeOrder }),
      ],
    );

    let loyaltyResult = { awarded: false };
    if (nextStatus === "Paid") {
      loyaltyResult = await awardTokenIfEligible(client, payment.orderId);
    }

    await client.query("COMMIT");
    res.json({
      message: `Payment updated to ${nextStatus}.`,
      status: nextStatus,
      loyaltyResult,
    });
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }
});

// POST /api/admin/orders/:id/complete - mark order completed and award loyalty token if paid & eligible
router.post("/orders/:id/complete", async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ message: "Invalid order id." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT o.id, o.status, p.status AS "paymentStatus"
       FROM orders o
       INNER JOIN payments p ON p.order_id = o.id
       WHERE o.id = $1
       FOR UPDATE`,
      [orderId],
    );
    const order = rows[0];
    if (!order) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Order not found." });
    }
    if (order.paymentStatus !== "Paid") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        message: "Order can only be completed after payment is verified/paid.",
      });
    }

    await client.query(
      `UPDATE orders
       SET status = 'completed',
           completed_at = COALESCE(completed_at, NOW())
       WHERE id = $1`,
      [order.id],
    );

    const loyaltyResult = await awardTokenIfEligible(client, order.id);
    await client.query("COMMIT");

    res.json({
      message: "Order marked as completed.",
      loyaltyResult,
    });
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }
});

// GET /api/admin/loyalty - view settings, customer token progress, rewards & redemptions
router.get("/loyalty", async (req, res) => {
  res.set("Cache-Control", "no-store");
  await expireStaleRewards();

  const [settings, customersRes, rewardsRes, tokensRes, redemptionsRes] =
    await Promise.all([
      getLoyaltySettings(pool),
      pool.query(`
        SELECT u.id, u.full_name AS "fullName", u.email, u.phone,
               COUNT(lt.id)::int AS "totalTokens",
               COUNT(lt.id) FILTER (WHERE lt.reward_id IS NULL)::int AS "activeCycleTokens",
               (SELECT COUNT(*)::int FROM loyalty_rewards lr WHERE lr.user_id = u.id AND lr.status = 'available') AS "availableRewards",
               (SELECT COUNT(*)::int FROM loyalty_rewards lr WHERE lr.user_id = u.id AND lr.status = 'redeemed') AS "redeemedRewards"
        FROM users u
        LEFT JOIN loyalty_tokens lt ON lt.user_id = u.id
        GROUP BY u.id
        ORDER BY COUNT(lt.id) DESC, u.id ASC
      `),
      pool.query(`
        SELECT lr.id, lr.reward_code AS "rewardCode", lr.discount_percent AS "discountPercent",
               lr.tokens_used AS "tokensUsed", lr.status, lr.unlocked_at AS "unlockedAt",
               lr.expires_at AS "expiresAt", lr.redeemed_at AS "redeemedAt",
               u.full_name AS "customerName", u.email AS "customerEmail"
        FROM loyalty_rewards lr
        INNER JOIN users u ON u.id = lr.user_id
        ORDER BY lr.unlocked_at DESC, lr.id DESC
      `),
      pool.query(`
        SELECT lt.id, o.order_number AS "orderNumber", lt.eligible_amount_npr AS "eligibleAmountNpr",
               lt.note, lt.created_at AS "createdAt",
               u.full_name AS "customerName", u.email AS "customerEmail"
        FROM loyalty_tokens lt
        INNER JOIN orders o ON o.id = lt.order_id
        INNER JOIN users u ON u.id = lt.user_id
        ORDER BY lt.created_at DESC, lt.id DESC
        LIMIT 50
      `),
      pool.query(`
        SELECT rr.id, lr.reward_code AS "rewardCode", o.order_number AS "orderNumber",
               rr.original_amount_npr AS "originalAmountNpr",
               rr.discount_amount_npr AS "discountAmountNpr",
               rr.final_amount_npr AS "finalAmountNpr",
               rr.redeemed_at AS "redeemedAt",
               u.full_name AS "customerName"
        FROM reward_redemptions rr
        INNER JOIN loyalty_rewards lr ON lr.id = rr.reward_id
        INNER JOIN orders o ON o.id = rr.order_id
        INNER JOIN users u ON u.id = rr.user_id
        ORDER BY rr.redeemed_at DESC
        LIMIT 50
      `),
    ]);

  res.json({
    settings,
    customers: customersRes.rows,
    rewards: rewardsRes.rows,
    tokens: tokensRes.rows,
    redemptions: redemptionsRes.rows,
  });
});

// POST /api/admin/loyalty/settings - update loyalty rules
router.post("/loyalty/settings", async (req, res) => {
  const minOrderAmountNpr = Number(req.body && req.body.minOrderAmountNpr);
  const tokensRequiredForReward = Number(
    req.body && req.body.tokensRequiredForReward,
  );
  const discountPercent = Number(req.body && req.body.discountPercent);
  const rewardValidityDays = Number(req.body && req.body.rewardValidityDays);
  const isActive = Boolean(req.body && req.body.isActive);

  if (
    !Number.isInteger(minOrderAmountNpr) ||
    minOrderAmountNpr < 100 ||
    !Number.isInteger(tokensRequiredForReward) ||
    tokensRequiredForReward < 1 ||
    tokensRequiredForReward > 50 ||
    !Number.isInteger(discountPercent) ||
    discountPercent < 1 ||
    discountPercent > 100 ||
    !Number.isInteger(rewardValidityDays) ||
    rewardValidityDays < 1 ||
    rewardValidityDays > 3650
  ) {
    return res
      .status(422)
      .json({ message: "Please provide valid integer loyalty settings." });
  }

  const { rows } = await pool.query(
    `UPDATE loyalty_settings
     SET min_order_amount_npr = $1,
         tokens_required_for_reward = $2,
         discount_percent = $3,
         reward_validity_days = $4,
         is_active = $5,
         updated_at = NOW()
     WHERE id = 1
     RETURNING id,
               min_order_amount_npr AS "minOrderAmountNpr",
               tokens_required_for_reward AS "tokensRequiredForReward",
               discount_percent AS "discountPercent",
               reward_validity_days AS "rewardValidityDays",
               is_active AS "isActive",
               updated_at AS "updatedAt"`,
    [
      minOrderAmountNpr,
      tokensRequiredForReward,
      discountPercent,
      rewardValidityDays,
      isActive,
    ],
  );

  res.json({
    message: "Loyalty settings updated.",
    settings: rows[0],
  });
});

// POST /api/admin/loyalty/rewards/:id/revoke - revoke an available loyalty reward
router.post("/loyalty/rewards/:id/revoke", async (req, res) => {
  const rewardId = Number(req.params.id);
  if (!Number.isInteger(rewardId) || rewardId <= 0) {
    return res.status(400).json({ message: "Invalid reward id." });
  }
  const { rows } = await pool.query(
    `UPDATE loyalty_rewards
     SET status = 'revoked'
     WHERE id = $1 AND status = 'available'
     RETURNING id, reward_code AS "rewardCode", status`,
    [rewardId],
  );
  if (!rows.length) {
    return res
      .status(400)
      .json({ message: "Only available rewards can be revoked." });
  }
  res.json({ message: `Reward ${rows[0].rewardCode} revoked.`, reward: rows[0] });
});

// POST /api/admin/qr/:method - upload/replace eSewa QR or Bank QR image & merchant details
router.post("/qr/:method", uploadQr.single("qrImage"), async (req, res) => {
  const method = clean(req.params.method);
  if (method !== "esewa_qr" && method !== "bank_qr") {
    safeRemoveFile(req.file && req.file.path);
    return res.status(400).json({ message: "Invalid QR payment method." });
  }

  if (req.file && !hasValidImageMagicBytes(req.file.path)) {
    safeRemoveFile(req.file.path);
    return res.status(400).json({
      message: "Uploaded QR file is not a valid JPG, PNG, or WEBP image.",
    });
  }

  const merchantName = clean(req.body && req.body.merchantName).slice(0, 120);
  const accountLabel = clean(req.body && req.body.accountLabel).slice(0, 120);
  const bankName = clean(req.body && req.body.bankName).slice(0, 120);
  const instructions = clean(req.body && req.body.instructions).slice(0, 500);

  if (!merchantName) {
    safeRemoveFile(req.file && req.file.path);
    return res.status(422).json({ message: "Merchant name is required." });
  }

  const newQrUrl = req.file
    ? `/uploads/qr/${path.basename(req.file.path)}`
    : null;

  if (!newQrUrl) {
    const { rows: existingQr } = await pool.query(
      `SELECT qr_image_path FROM payment_qr_configs WHERE method = $1`,
      [method],
    );
    if (!existingQr.length) {
      return res
        .status(422)
        .json({ message: "Please upload a QR code image." });
    }
  }

  const { rows } = await pool.query(
    `INSERT INTO payment_qr_configs (
       method, merchant_name, account_label, bank_name, instructions, qr_image_path, updated_by, updated_at
     ) VALUES ($7, $1, $2, $3, $4, COALESCE($5, ''), $6, NOW())
     ON CONFLICT (method) DO UPDATE SET
       merchant_name = EXCLUDED.merchant_name,
       account_label = EXCLUDED.account_label,
       bank_name = EXCLUDED.bank_name,
       instructions = EXCLUDED.instructions,
       qr_image_path = COALESCE($5, payment_qr_configs.qr_image_path),
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING method,
               merchant_name AS "merchantName",
               account_label AS "accountLabel",
               bank_name AS "bankName",
               instructions,
               qr_image_path AS "qrImagePath",
               updated_at AS "updatedAt"`,
    [
      merchantName,
      accountLabel,
      bankName,
      instructions,
      newQrUrl,
      req.session.user.id,
      method,
    ],
  );

  res.json({
    message: `${method === "esewa_qr" ? "eSewa" : "Bank"} QR configuration updated.`,
    qrConfig: rows[0],
  });
});

module.exports = router;
