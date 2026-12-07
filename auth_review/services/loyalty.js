// services/loyalty.js - transactional loyalty token awarding & reward unlocking
const crypto = require("crypto");
const { pool } = require("../db");

async function getLoyaltySettings(dbClient = pool) {
  const { rows } = await dbClient.query(
    `SELECT id,
            min_order_amount_npr AS "minOrderAmountNpr",
            tokens_required_for_reward AS "tokensRequiredForReward",
            discount_percent AS "discountPercent",
            reward_validity_days AS "rewardValidityDays",
            is_active AS "isActive",
            updated_at AS "updatedAt"
     FROM loyalty_settings
     WHERE id = 1`,
  );
  return (
    rows[0] || {
      id: 1,
      minOrderAmountNpr: 5000,
      tokensRequiredForReward: 6,
      discountPercent: 80,
      rewardValidityDays: 90,
      isActive: true,
    }
  );
}

function generateRewardCode() {
  return "KA80-" + crypto.randomBytes(3).toString("hex").toUpperCase();
}

/**
 * Awards 1 loyalty token for an order ONLY if:
 *  - order.status === 'completed'
 *  - payment.status === 'Paid'
 *  - order.total_npr >= min_order_amount_npr (Rs. 5,000)
 *  - no token already exists for this order_id
 * Automatically unlocks an 80% reward when unlinked tokens reach tokens_required_for_reward (6).
 * Must be called inside an active database transaction.
 */
async function awardTokenIfEligible(client, orderId) {
  const settings = await getLoyaltySettings(client);
  if (!settings.isActive) {
    return { awarded: false, reason: "Loyalty program is paused." };
  }

  const { rows: orderRows } = await client.query(
    `SELECT id, order_number AS "orderNumber", user_id AS "userId",
            status, total_npr AS "totalNpr"
     FROM orders
     WHERE id = $1
     FOR UPDATE`,
    [orderId],
  );
  const order = orderRows[0];
  if (!order) return { awarded: false, reason: "Order not found." };
  if (order.status !== "completed") {
    return { awarded: false, reason: "Order is not completed yet." };
  }

  const { rows: payRows } = await client.query(
    `SELECT id, status FROM payments WHERE order_id = $1 FOR UPDATE`,
    [orderId],
  );
  const payment = payRows[0];
  if (!payment || payment.status !== "Paid") {
    return { awarded: false, reason: "Payment is not verified/paid yet." };
  }

  if (order.totalNpr < settings.minOrderAmountNpr) {
    return {
      awarded: false,
      reason: `Order total Rs. ${order.totalNpr} is below minimum Rs. ${settings.minOrderAmountNpr}.`,
    };
  }

  const { rows: existingToken } = await client.query(
    `SELECT id FROM loyalty_tokens WHERE order_id = $1`,
    [orderId],
  );
  if (existingToken.length) {
    return { awarded: false, reason: "Token already awarded for this order." };
  }

  const { rows: insertedTokenRows } = await client.query(
    `INSERT INTO loyalty_tokens (
       user_id, order_id, tokens_earned, eligible_amount_npr, note
     ) VALUES ($1, $2, 1, $3, $4)
     ON CONFLICT (order_id) DO NOTHING
     RETURNING id, user_id AS "userId", order_id AS "orderId",
               tokens_earned AS "tokensEarned", eligible_amount_npr AS "eligibleAmountNpr",
               created_at AS "createdAt"`,
    [
      order.userId,
      order.id,
      order.totalNpr,
      `Earned from completed order #${order.orderNumber}`,
    ],
  );

  if (!insertedTokenRows.length) {
    return { awarded: false, reason: "Duplicate token prevented." };
  }

  const token = insertedTokenRows[0];
  let unlockedReward = null;

  // Check if user now has enough unlinked tokens (6) to unlock a reward
  const { rows: unlinkedTokens } = await client.query(
    `SELECT id
     FROM loyalty_tokens
     WHERE user_id = $1 AND reward_id IS NULL
     ORDER BY created_at ASC, id ASC
     FOR UPDATE`,
    [order.userId],
  );

  if (unlinkedTokens.length >= settings.tokensRequiredForReward) {
    const batchIds = unlinkedTokens
      .slice(0, settings.tokensRequiredForReward)
      .map((t) => t.id);

    const { rows: rewardRows } = await client.query(
      `INSERT INTO loyalty_rewards (
         user_id, reward_code, discount_percent, tokens_used, status,
         expires_at
       ) VALUES (
         $1, $2, $3, $4, 'available',
         NOW() + make_interval(days => $5)
       )
       RETURNING id, reward_code AS "rewardCode", discount_percent AS "discountPercent",
                 tokens_used AS "tokensUsed", status,
                 unlocked_at AS "unlockedAt", expires_at AS "expiresAt"`,
      [
        order.userId,
        generateRewardCode(),
        settings.discountPercent,
        settings.tokensRequiredForReward,
        settings.rewardValidityDays,
      ],
    );
    unlockedReward = rewardRows[0];

    await client.query(
      `UPDATE loyalty_tokens SET reward_id = $1 WHERE id = ANY($2::int[])`,
      [unlockedReward.id, batchIds],
    );
  }

  return {
    awarded: true,
    token,
    unlockedReward,
  };
}

async function expireStaleRewards(userId = null) {
  if (userId) {
    await pool.query(
      `UPDATE loyalty_rewards
       SET status = 'expired'
       WHERE user_id = $1 AND status = 'available'
         AND expires_at IS NOT NULL AND expires_at < NOW()`,
      [userId],
    );
  } else {
    await pool.query(
      `UPDATE loyalty_rewards
       SET status = 'expired'
       WHERE status = 'available'
         AND expires_at IS NOT NULL AND expires_at < NOW()`,
    );
  }
}

async function getUserLoyaltySummary(userId) {
  await expireStaleRewards(userId);
  const settings = await getLoyaltySettings(pool);

  const [tokensRes, rewardsRes, redemptionsRes] = await Promise.all([
    pool.query(
      `SELECT lt.id, lt.order_id AS "orderId", o.order_number AS "orderNumber",
              lt.tokens_earned AS "tokensEarned",
              lt.eligible_amount_npr AS "eligibleAmountNpr",
              lt.reward_id AS "rewardId", lt.note, lt.created_at AS "createdAt"
       FROM loyalty_tokens lt
       INNER JOIN orders o ON o.id = lt.order_id
       WHERE lt.user_id = $1
       ORDER BY lt.created_at DESC, lt.id DESC`,
      [userId],
    ),
    pool.query(
      `SELECT id, reward_code AS "rewardCode",
              discount_percent AS "discountPercent",
              tokens_used AS "tokensUsed", status,
              unlocked_at AS "unlockedAt",
              expires_at AS "expiresAt",
              redeemed_at AS "redeemedAt"
       FROM loyalty_rewards
       WHERE user_id = $1
       ORDER BY unlocked_at DESC, id DESC`,
      [userId],
    ),
    pool.query(
      `SELECT rr.id, rr.reward_id AS "rewardId", lr.reward_code AS "rewardCode",
              rr.order_id AS "orderId", o.order_number AS "orderNumber",
              rr.original_amount_npr AS "originalAmountNpr",
              rr.discount_amount_npr AS "discountAmountNpr",
              rr.final_amount_npr AS "finalAmountNpr",
              rr.redeemed_at AS "redeemedAt"
       FROM reward_redemptions rr
       INNER JOIN loyalty_rewards lr ON lr.id = rr.reward_id
       INNER JOIN orders o ON o.id = rr.order_id
       WHERE rr.user_id = $1
       ORDER BY rr.redeemed_at DESC`,
      [userId],
    ),
  ]);

  const tokenHistory = tokensRes.rows;
  const rewardHistory = rewardsRes.rows;
  const redemptionHistory = redemptionsRes.rows;

  const activeTokens = tokenHistory.filter((t) => t.rewardId === null).length;
  const availableRewards = rewardHistory.filter((r) => r.status === "available");
  const redeemedRewards = rewardHistory.filter((r) => r.status === "redeemed");

  const required = settings.tokensRequiredForReward;
  const progressDisplayCount =
    activeTokens === 0 && availableRewards.length > 0 ? required : activeTokens;
  const tokensNeeded = Math.max(0, required - activeTokens);

  return {
    settings,
    totalTokensEarned: tokenHistory.length,
    currentCycleTokens: activeTokens,
    progressDisplayCount,
    tokensRequired: required,
    tokensNeeded,
    availableRewards,
    redeemedRewardsCount: redeemedRewards.length,
    tokenHistory,
    rewardHistory,
    redemptionHistory,
  };
}

module.exports = {
  getLoyaltySettings,
  awardTokenIfEligible,
  expireStaleRewards,
  getUserLoyaltySummary,
};
