// routes/menu.js - public menu & category endpoints, mounted at /api/menu
const express = require("express");
const { pool } = require("../db");
const { clean } = require("../validators");

const router = express.Router();

// GET /api/menu/categories
router.get("/categories", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.slug, c.description, c.sort_order AS "sortOrder",
            COUNT(m.id)::int AS "itemCount"
     FROM categories c
     LEFT JOIN menu_items m ON m.category_id = c.id AND m.is_available = TRUE
     GROUP BY c.id
     ORDER BY c.sort_order ASC, c.id ASC`,
  );
  res.json({ categories: rows });
});

// GET /api/menu/items?category=burgers&q=cheese&popular=true
router.get("/items", async (req, res) => {
  const category = clean(req.query.category).toLowerCase();
  const q = clean(req.query.q);
  const popularOnly = req.query.popular === "true";

  const conditions = ["m.is_available = TRUE"];
  const params = [];

  if (category && category !== "all") {
    params.push(category);
    conditions.push(`c.slug = $${params.length}`);
  }

  if (popularOnly) {
    conditions.push("m.is_popular = TRUE");
  }

  if (q) {
    params.push(`%${q}%`);
    conditions.push(
      `(m.name ILIKE $${params.length} OR m.description ILIKE $${params.length} OR c.name ILIKE $${params.length})`,
    );
  }

  const sql = `
    SELECT m.id,
           m.name,
           m.slug,
           m.description,
           m.price_npr AS "priceNpr",
           m.image_url AS "imageUrl",
           m.is_popular AS "isPopular",
           c.id AS "categoryId",
           c.name AS "categoryName",
           c.slug AS "categorySlug"
    FROM menu_items m
    INNER JOIN categories c ON c.id = m.category_id
    WHERE ${conditions.join(" AND ")}
    ORDER BY c.sort_order ASC, m.is_popular DESC, m.id ASC
  `;

  const { rows } = await pool.query(sql, params);
  res.json({ items: rows });
});

module.exports = router;
