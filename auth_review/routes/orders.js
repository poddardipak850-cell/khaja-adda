// routes/orders.js - checkout, loyalty discount redemption & order history
const path = require("path");
const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db");
const requireAuth = require("../requireAuth");
const { isUserAdmin } = require("../requireAdmin");
const { validateOrder, checkTransactionId } = require("../validators");
const {
  uploadProof,
  hasValidImageMagicBytes,
  safeRemoveFile,
} = require("../services/upload");
const esewa = require("../services/esewa");

const router = express.Router();

const DELIVERY_FEE_NPR = 50;
const FREE_DELIVERY_THRESHOLD_NPR = 1000;

function parseOrderPayload(req, res, next) {
  if (req.is("multipart/form-data")) {
    return uploadProof.single("proof")(req, res, next);
  }
  if (req.is("application/json")) {
    req.body = req.body || {};
    return next();
  }
  return res.status(415).json({ message: "Unsupported request type." });
}

function generateOrderNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randPart = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `KA-${datePart}-${randPart}`;
}

// POST /api/orders - create order + payment + optional QR proof & loyalty reward redemption
router.post("/", requireAuth, parseOrderPayload, async (req, res) => {
  const { errors, values } = validateOrder(req.body);
  if (Object.keys(errors).length) {
    safeRemoveFile(req.file && req.file.path);
    return res
      .status(422)
      .json({ message: "Please fix the highlighted fields.", errors });
  }

  if (values.paymentMethod === "esewa_gateway" && !esewa.isGatewayConfigured()) {
    safeRemoveFile(req.file && req.file.path);
    return res.status(400).json({
      message:
        "Official eSewa merchant gateway credentials are not configured in .env. Please select eSewa QR Payment.",
    });
  }

  const isQrMethod =
    values.paymentMethod === "esewa_qr" || values.paymentMethod === "bank_qr";
  if (req.file && !isQrMethod) {
    safeRemoveFile(req.file.path);
  }

  if (isQrMethod) {
    if (req.file && !values.transactionId) {
      safeRemoveFile(req.file.path);
      return res.status(422).json({
        message: "Transaction ID is required when uploading payment proof.",
        errors: {
          transactionId:
            checkTransactionId("") || "Transaction ID is required.",
        },
      });
    }
    if (values.transactionId && !req.file) {
      return res.status(422).json({
        message: "Please upload your payment proof screenshot.",
        errors: { proof: "Payment proof screenshot is required." },
      });
    }
    if (req.file && !hasValidImageMagicBytes(req.file.path)) {
      safeRemoveFile(req.file.path);
      return res.status(400).json({
        message: "Uploaded file is not a valid JPG, PNG, or WEBP image.",
        errors: { proof: "Invalid image file." },
      });
    }
  }

  const itemIds = values.items.map((i) => i.menuItemId);
  const { rows: dbItems } = await pool.query(
    `SELECT id, name, price_npr AS "priceNpr", is_available AS "isAvailable"
     FROM menu_items
     WHERE id = ANY($1::int[])`,
    [itemIds],
  );

  const itemMap = new Map(dbItems.map((row) => [row.id, row]));
  const resolvedItems = [];
  let subtotalNpr = 0;

  for (const requested of values.items) {
    const dbItem = itemMap.get(requested.menuItemId);
    if (!dbItem || !dbItem.isAvailable) {
      safeRemoveFile(req.file && req.file.path);
      return res.status(400).json({
        message: "One or more items in your cart are no longer available.",
        errors: { items: "Please refresh your cart and try again." },
      });
    }
    const lineTotalNpr = dbItem.priceNpr * requested.quantity;
    subtotalNpr += lineTotalNpr;
    resolvedItems.push({
      menuItemId: dbItem.id,
      itemName: dbItem.name,
      unitPriceNpr: dbItem.priceNpr,
      quantity: requested.quantity,
      lineTotalNpr,
    });
  }

  const deliveryFeeNpr =
    subtotalNpr >= FREE_DELIVERY_THRESHOLD_NPR ? 0 : DELIVERY_FEE_NPR;
  const originalAmountNpr = subtotalNpr + deliveryFeeNpr;
  const orderNumber = generateOrderNumber();

  const client = await pool.connect();
  let createdOrder;
  let createdPayment;
  let redeemedReward = null;

  try {
    await client.query("BEGIN");

    let discountAmountNpr = 0;
    let loyaltyRewardId = null;

    if (values.redeemRewardId !== null) {
      const { rows: rewardRows } = await client.query(
        `SELECT id, reward_code AS "rewardCode",
                discount_percent AS "discountPercent",
                status, expires_at AS "expiresAt"
         FROM loyalty_rewards
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [values.redeemRewardId, req.session.user.id],
      );
      const reward = rewardRows[0];
      if (!reward) {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file && req.file.path);
        return res.status(404).json({
          message: "Selected loyalty reward was not found for your account.",
          errors: { redeemRewardId: "Reward not found." },
        });
      }
      if (reward.status !== "available") {
        await client.query("ROLLBACK");
        safeRemoveFile(req.file && req.file.path);
        return res.status(409).json({
          message: "This loyalty reward has already been redeemed or is unavailable.",
          errors: { redeemRewardId: "Reward already used or unavailable." },
        });
      }
      if (reward.expiresAt && new Date(reward.expiresAt) < new Date()) {
        await client.query(
          `UPDATE loyalty_rewards SET status = 'expired' WHERE id = $1`,
          [reward.id],
        );
        await client.query("ROLLBACK");
        safeRemoveFile(req.file && req.file.path);
        return res.status(400).json({
          message: "This loyalty reward has expired.",
          errors: { redeemRewardId: "Reward expired." },
        });
      }

      discountAmountNpr = Math.min(
        subtotalNpr,
        Math.round((subtotalNpr * reward.discountPercent) / 100),
      );
      loyaltyRewardId = reward.id;
      redeemedReward = reward;
    }

    const totalNpr = Math.max(0, originalAmountNpr - discountAmountNpr);
    const hasInitialProof = Boolean(isQrMethod && req.file && values.transactionId);
    const initialPaymentStatus = hasInitialProof
      ? "Verification Pending"
      : "Pending";

    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (
         order_number, user_id, customer_name, customer_phone,
         delivery_address, delivery_notes, payment_method, payment_status,
         status, subtotal_npr, delivery_fee_npr, original_amount_npr,
         discount_amount_npr, total_npr, loyalty_reward_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', $9, $10, $11, $12, $13, $14)
       RETURNING id, order_number AS "orderNumber", customer_name AS "customerName",
                 customer_phone AS "customerPhone", delivery_address AS "deliveryAddress",
                 delivery_notes AS "deliveryNotes", payment_method AS "paymentMethod",
                 payment_status AS "paymentStatus", status,
                 subtotal_npr AS "subtotalNpr", delivery_fee_npr AS "deliveryFeeNpr",
                 original_amount_npr AS "originalAmountNpr",
                 discount_amount_npr AS "discountAmountNpr",
                 total_npr AS "totalNpr", loyalty_reward_id AS "loyaltyRewardId",
                 created_at AS "createdAt"`,
      [
        orderNumber,
        req.session.user.id,
        values.customerName,
        values.customerPhone,
        values.deliveryAddress,
        values.deliveryNotes,
        values.paymentMethod,
        initialPaymentStatus,
        subtotalNpr,
        deliveryFeeNpr,
        originalAmountNpr,
        discountAmountNpr,
        totalNpr,
        loyaltyRewardId,
      ],
    );
    createdOrder = orderRows[0];

    for (const item of resolvedItems) {
      await client.query(
        `INSERT INTO order_items (
           order_id, menu_item_id, item_name, unit_price_npr, quantity, line_total_npr
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          createdOrder.id,
          item.menuItemId,
          item.itemName,
          item.unitPriceNpr,
          item.quantity,
          item.lineTotalNpr,
        ],
      );
    }

    if (redeemedReward) {
      await client.query(
        `UPDATE loyalty_rewards
         SET status = 'redeemed', redeemed_at = NOW()
         WHERE id = $1`,
        [redeemedReward.id],
      );
      await client.query(
        `INSERT INTO reward_redemptions (
           reward_id, user_id, order_id, original_amount_npr,
           discount_amount_npr, final_amount_npr
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          redeemedReward.id,
          req.session.user.id,
          createdOrder.id,
          originalAmountNpr,
          discountAmountNpr,
          totalNpr,
        ],
      );
    }

    const { rows: paymentRows } = await client.query(
      `INSERT INTO payments (
         order_id, user_id, payment_method, status,
         original_amount_npr, discount_amount_npr, amount_npr, transaction_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, payment_method AS "paymentMethod", status,
                 original_amount_npr AS "originalAmountNpr",
                 discount_amount_npr AS "discountAmountNpr",
                 amount_npr AS "amountNpr", transaction_id AS "transactionId",
                 created_at AS "createdAt"`,
      [
        createdOrder.id,
        req.session.user.id,
        values.paymentMethod,
        initialPaymentStatus,
        originalAmountNpr,
        discountAmountNpr,
        totalNpr,
        hasInitialProof ? values.transactionId : null,
      ],
    );
    createdPayment = paymentRows[0];

    if (hasInitialProof) {
      await client.query(
        `INSERT INTO payment_proofs (
           payment_id, user_id, transaction_id, file_path,
           original_filename, mime_type, file_size
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          createdPayment.id,
          req.session.user.id,
          values.transactionId,
          path.basename(req.file.path),
          req.file.originalname || path.basename(req.file.path),
          req.file.mimetype,
          req.file.size,
        ],
      );
    }

    await client.query(
      `INSERT INTO payment_transactions (
         payment_id, order_id, actor_user_id, event_type,
         previous_status, new_status, amount_npr, reference_id, details
       ) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8)`,
      [
        createdPayment.id,
        createdOrder.id,
        req.session.user.id,
        hasInitialProof ? "order_created_with_proof" : "order_created",
        initialPaymentStatus,
        totalNpr,
        hasInitialProof ? values.transactionId : orderNumber,
        JSON.stringify({
          paymentMethod: values.paymentMethod,
          loyaltyRewardId,
          discountAmountNpr,
        }),
      ],
    );

    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    safeRemoveFile(req.file && req.file.path);
    if (err.code === "23505") {
      const msg = /transaction_id|uq_payments_method_txid/i.test(
        err.constraint || err.message || "",
      )
        ? "This Transaction ID has already been used for another order."
        : "This loyalty reward has already been redeemed.";
      return res.status(409).json({
        message: msg,
        errors: /transaction_id|uq_payments_method_txid/i.test(
          err.constraint || err.message || "",
        )
          ? { transactionId: msg }
          : { redeemRewardId: msg },
      });
    }
    throw err;
  } finally {
    client.release();
  }

  res.status(201).json({
    message: `Order ${createdOrder.orderNumber} confirmed!`,
    order: {
      ...createdOrder,
      paymentId: createdPayment.id,
      transactionId: createdPayment.transactionId,
      items: resolvedItems,
    },
    payment: createdPayment,
  });
});

// GET /api/orders - list logged-in user's order history with payment & loyalty status
router.get("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { rows: orders } = await pool.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.customer_name AS "customerName",
            o.customer_phone AS "customerPhone", o.delivery_address AS "deliveryAddress",
            o.delivery_notes AS "deliveryNotes", o.payment_method AS "paymentMethod",
            COALESCE(p.status, o.payment_status) AS "paymentStatus",
            o.status,
            o.subtotal_npr AS "subtotalNpr",
            o.delivery_fee_npr AS "deliveryFeeNpr",
            COALESCE(o.original_amount_npr, o.subtotal_npr + o.delivery_fee_npr) AS "originalAmountNpr",
            COALESCE(o.discount_amount_npr, 0) AS "discountAmountNpr",
            o.total_npr AS "totalNpr",
            o.created_at AS "createdAt",
            p.id AS "paymentId",
            p.transaction_id AS "transactionId",
            p.rejection_reason AS "rejectionReason",
            EXISTS (SELECT 1 FROM payment_proofs pp WHERE pp.payment_id = p.id) AS "hasProof",
            EXISTS (SELECT 1 FROM loyalty_tokens lt WHERE lt.order_id = o.id) AS "tokenEarned",
            lr.reward_code AS "redeemedRewardCode"
     FROM orders o
     LEFT JOIN payments p ON p.order_id = o.id
     LEFT JOIN loyalty_rewards lr ON lr.id = o.loyalty_reward_id
     WHERE o.user_id = $1
     ORDER BY o.created_at DESC, o.id DESC`,
    [req.session.user.id],
  );

  if (!orders.length) {
    return res.json({ orders: [] });
  }

  const orderIds = orders.map((o) => o.id);
  const { rows: items } = await pool.query(
    `SELECT order_id AS "orderId", menu_item_id AS "menuItemId",
            item_name AS "itemName", unit_price_npr AS "unitPriceNpr",
            quantity, line_total_npr AS "lineTotalNpr"
     FROM order_items
     WHERE order_id = ANY($1::int[])
     ORDER BY id ASC`,
    [orderIds],
  );

  const itemsByOrder = new Map();
  for (const item of items) {
    if (!itemsByOrder.has(item.orderId)) itemsByOrder.set(item.orderId, []);
    itemsByOrder.get(item.orderId).push(item);
  }

  res.json({
    orders: orders.map((order) => ({
      ...order,
      items: itemsByOrder.get(order.id) || [],
    })),
  });
});

// GET /api/orders/:id/receipt - detailed receipt (owner or admin only)
router.get("/:id/receipt", requireAuth, async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ message: "Invalid order id." });
  }

  const { rows: orderRows } = await pool.query(
    `SELECT o.id, o.user_id AS "userId", o.order_number AS "orderNumber",
            o.customer_name AS "customerName", o.customer_phone AS "customerPhone",
            o.delivery_address AS "deliveryAddress", o.delivery_notes AS "deliveryNotes",
            o.payment_method AS "paymentMethod",
            COALESCE(p.status, o.payment_status) AS "paymentStatus",
            o.status,
            o.subtotal_npr AS "subtotalNpr", o.delivery_fee_npr AS "deliveryFeeNpr",
            COALESCE(o.original_amount_npr, o.subtotal_npr + o.delivery_fee_npr) AS "originalAmountNpr",
            COALESCE(o.discount_amount_npr, 0) AS "discountAmountNpr",
            o.total_npr AS "totalNpr", o.created_at AS "createdAt",
            p.transaction_id AS "transactionId", p.verified_at AS "verifiedAt",
            lr.reward_code AS "redeemedRewardCode",
            EXISTS (SELECT 1 FROM loyalty_tokens lt WHERE lt.order_id = o.id) AS "tokenEarned"
     FROM orders o
     LEFT JOIN payments p ON p.order_id = o.id
     LEFT JOIN loyalty_rewards lr ON lr.id = o.loyalty_reward_id
     WHERE o.id = $1`,
    [orderId],
  );

  const order = orderRows[0];
  if (!order) return res.status(404).json({ message: "Order not found." });
  if (order.userId !== req.session.user.id && !isUserAdmin(req.session.user)) {
    return res.status(403).json({ message: "Access denied." });
  }

  const { rows: items } = await pool.query(
    `SELECT item_name AS "itemName", unit_price_npr AS "unitPriceNpr",
            quantity, line_total_npr AS "lineTotalNpr"
     FROM order_items
     WHERE order_id = $1
     ORDER BY id ASC`,
    [order.id],
  );

  res.json({ receipt: { ...order, items } });
});

module.exports = router;
