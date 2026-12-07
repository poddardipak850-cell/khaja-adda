// db.js - shared PostgreSQL connection pool and safe schema bootstrap.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const { Pool, Client } = require("pg");

const useSsl = process.env.DB_SSL === "true";
const dbName = process.env.DB_NAME || "khaja_adda";

const baseConfig = process.env.DATABASE_URL
  ? {
      connectionString: process.env.DATABASE_URL,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    }
  : {
      host: process.env.DB_HOST || "localhost",
      port: Number(process.env.DB_PORT) || 5432,
      user: process.env.DB_USER || "postgres",
      password: process.env.DB_PASSWORD || "",
      database: dbName,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    };

const pool = new Pool({
  ...baseConfig,
  max: 10,
});

pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL pool error:", err);
});

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(254) NOT NULL UNIQUE,
    phone VARCHAR(20) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS password_resets (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL,
    used BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_password_resets_token_hash
    ON password_resets (token_hash);

  CREATE INDEX IF NOT EXISTS idx_password_resets_user_id
    ON password_resets (user_id);

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(80) NOT NULL,
    slug VARCHAR(80) NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
    name VARCHAR(120) NOT NULL,
    slug VARCHAR(120) NOT NULL UNIQUE,
    description TEXT NOT NULL,
    price_npr INTEGER NOT NULL CHECK (price_npr > 0),
    image_url VARCHAR(255) NOT NULL,
    is_popular BOOLEAN NOT NULL DEFAULT FALSE,
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_menu_items_category_id
    ON menu_items (category_id);

  CREATE INDEX IF NOT EXISTS idx_menu_items_popular
    ON menu_items (is_popular) WHERE is_popular = TRUE;

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_number VARCHAR(32) NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    customer_name VARCHAR(100) NOT NULL,
    customer_phone VARCHAR(20) NOT NULL,
    delivery_address TEXT NOT NULL,
    delivery_notes TEXT NOT NULL DEFAULT '',
    payment_method VARCHAR(40) NOT NULL CHECK (payment_method IN ('cash_on_delivery')),
    payment_status VARCHAR(30) NOT NULL DEFAULT 'pending_cod',
    status VARCHAR(30) NOT NULL DEFAULT 'confirmed',
    subtotal_npr INTEGER NOT NULL CHECK (subtotal_npr >= 0),
    delivery_fee_npr INTEGER NOT NULL CHECK (delivery_fee_npr >= 0),
    total_npr INTEGER NOT NULL CHECK (total_npr >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_orders_user_created
    ON orders (user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    menu_item_id INTEGER NOT NULL REFERENCES menu_items (id) ON DELETE RESTRICT,
    item_name VARCHAR(120) NOT NULL,
    unit_price_npr INTEGER NOT NULL CHECK (unit_price_npr > 0),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    line_total_npr INTEGER NOT NULL CHECK (line_total_npr > 0)
  );

  CREATE INDEX IF NOT EXISTS idx_order_items_order_id
    ON order_items (order_id);

  CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email VARCHAR(254) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS loyalty_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    min_order_amount_npr INTEGER NOT NULL DEFAULT 5000 CHECK (min_order_amount_npr > 0),
    tokens_required_for_reward INTEGER NOT NULL DEFAULT 6 CHECK (tokens_required_for_reward > 0),
    discount_percent INTEGER NOT NULL DEFAULT 80 CHECK (discount_percent BETWEEN 1 AND 100),
    reward_validity_days INTEGER NOT NULL DEFAULT 90 CHECK (reward_validity_days > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS loyalty_rewards (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    reward_code VARCHAR(32) NOT NULL UNIQUE,
    discount_percent INTEGER NOT NULL DEFAULT 80 CHECK (discount_percent BETWEEN 1 AND 100),
    tokens_used INTEGER NOT NULL DEFAULT 6 CHECK (tokens_used > 0),
    status VARCHAR(20) NOT NULL DEFAULT 'available'
      CHECK (status IN ('available', 'redeemed', 'expired', 'revoked')),
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    redeemed_at TIMESTAMPTZ
  );

  CREATE INDEX IF NOT EXISTS idx_loyalty_rewards_user_status
    ON loyalty_rewards (user_id, status);

  CREATE TABLE IF NOT EXISTS loyalty_tokens (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    order_id INTEGER NOT NULL UNIQUE REFERENCES orders (id) ON DELETE RESTRICT,
    tokens_earned INTEGER NOT NULL DEFAULT 1 CHECK (tokens_earned = 1),
    eligible_amount_npr INTEGER NOT NULL CHECK (eligible_amount_npr >= 0),
    reward_id INTEGER REFERENCES loyalty_rewards (id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_loyalty_tokens_user_created
    ON loyalty_tokens (user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS reward_redemptions (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reward_id INTEGER NOT NULL UNIQUE REFERENCES loyalty_rewards (id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    order_id INTEGER NOT NULL UNIQUE REFERENCES orders (id) ON DELETE RESTRICT,
    original_amount_npr INTEGER NOT NULL CHECK (original_amount_npr >= 0),
    discount_amount_npr INTEGER NOT NULL CHECK (discount_amount_npr >= 0),
    final_amount_npr INTEGER NOT NULL CHECK (final_amount_npr >= 0),
    redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_reward_redemptions_user
    ON reward_redemptions (user_id, redeemed_at DESC);

  CREATE TABLE IF NOT EXISTS payment_qr_configs (
    method VARCHAR(30) PRIMARY KEY CHECK (method IN ('esewa_qr', 'bank_qr')),
    merchant_name VARCHAR(120) NOT NULL,
    account_label VARCHAR(120) NOT NULL DEFAULT '',
    bank_name VARCHAR(120) NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    qr_image_path VARCHAR(255) NOT NULL,
    updated_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL UNIQUE REFERENCES orders (id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    payment_method VARCHAR(40) NOT NULL
      CHECK (payment_method IN ('esewa_qr', 'esewa_gateway', 'bank_qr', 'cash_on_delivery')),
    status VARCHAR(30) NOT NULL DEFAULT 'Pending'
      CHECK (status IN ('Pending', 'Verification Pending', 'Paid', 'Failed', 'Rejected', 'Refunded')),
    original_amount_npr INTEGER NOT NULL CHECK (original_amount_npr >= 0),
    discount_amount_npr INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount_npr >= 0),
    amount_npr INTEGER NOT NULL CHECK (amount_npr >= 0),
    transaction_id VARCHAR(120),
    gateway_ref_id VARCHAR(120),
    verified_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    verified_at TIMESTAMPTZ,
    rejection_reason TEXT NOT NULL DEFAULT '',
    admin_note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_payments_user_created
    ON payments (user_id, created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_payments_status_method
    ON payments (status, payment_method);

  CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_method_txid
    ON payments (payment_method, UPPER(TRIM(transaction_id)))
    WHERE transaction_id IS NOT NULL AND TRIM(transaction_id) <> '';

  CREATE TABLE IF NOT EXISTS payment_proofs (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id INTEGER NOT NULL REFERENCES payments (id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    transaction_id VARCHAR(120) NOT NULL,
    file_path VARCHAR(255) NOT NULL,
    original_filename VARCHAR(255) NOT NULL,
    mime_type VARCHAR(80) NOT NULL,
    file_size INTEGER NOT NULL CHECK (file_size > 0),
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_payment_proofs_payment_id
    ON payment_proofs (payment_id, uploaded_at DESC);

  CREATE TABLE IF NOT EXISTS payment_transactions (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id INTEGER NOT NULL REFERENCES payments (id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    actor_user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
    event_type VARCHAR(60) NOT NULL,
    previous_status VARCHAR(30),
    new_status VARCHAR(30) NOT NULL,
    amount_npr INTEGER NOT NULL CHECK (amount_npr >= 0),
    reference_id VARCHAR(120) NOT NULL DEFAULT '',
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_payment_transactions_payment
    ON payment_transactions (payment_id, created_at DESC);
`;

const MIGRATION_SQL = `
  ALTER TABLE users
    ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'customer';

  ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS original_amount_npr INTEGER;

  ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS discount_amount_npr INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS loyalty_reward_id INTEGER REFERENCES loyalty_rewards (id) ON DELETE SET NULL;

  ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS delivery_confirmed_at TIMESTAMPTZ;

  ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

  UPDATE orders
  SET original_amount_npr = subtotal_npr + delivery_fee_npr
  WHERE original_amount_npr IS NULL;

  UPDATE orders
  SET payment_status = 'Pending'
  WHERE payment_status = 'pending_cod';

  DO $$
  DECLARE
    c RECORD;
  BEGIN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'orders'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%payment_method%'
    LOOP
      EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', c.conname);
    END LOOP;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'orders'::regclass AND conname = 'orders_payment_method_allowed_chk'
    ) THEN
      ALTER TABLE orders
        ADD CONSTRAINT orders_payment_method_allowed_chk
        CHECK (payment_method IN ('esewa_qr', 'esewa_gateway', 'bank_qr', 'cash_on_delivery'));
    END IF;
  END $$;

  INSERT INTO payments (
    order_id, user_id, payment_method, status,
    original_amount_npr, discount_amount_npr, amount_npr, created_at
  )
  SELECT
    o.id,
    o.user_id,
    o.payment_method,
    CASE
      WHEN o.payment_status IN ('Pending', 'Verification Pending', 'Paid', 'Failed', 'Rejected', 'Refunded')
      THEN o.payment_status
      ELSE 'Pending'
    END,
    COALESCE(o.original_amount_npr, o.subtotal_npr + o.delivery_fee_npr),
    COALESCE(o.discount_amount_npr, 0),
    o.total_npr,
    o.created_at
  FROM orders o
  ON CONFLICT (order_id) DO NOTHING;
`;

const SEED_CATEGORIES = [
  {
    name: "Burgers",
    slug: "burgers",
    description: "Juicy flame-grilled burgers stacked with fresh toppings.",
    sortOrder: 1,
  },
  {
    name: "Pizza",
    slug: "pizza",
    description: "Hot hand-stretched crusts with bubbling mozzarella.",
    sortOrder: 2,
  },
  {
    name: "Chicken",
    slug: "chicken",
    description: "Crispy golden fried chicken and spiced wings.",
    sortOrder: 3,
  },
  {
    name: "Pasta & Rolls",
    slug: "pasta-rolls",
    description: "Comforting pasta bakes, kathi rolls, and club sandwiches.",
    sortOrder: 4,
  },
  {
    name: "Drinks",
    slug: "drinks",
    description: "Chilled lassi, lemonade, and refreshing iced tea.",
    sortOrder: 5,
  },
];

const SEED_MENU_ITEMS = [
  {
    categorySlug: "burgers",
    name: "Double Chicken Burger",
    slug: "double-chicken-burger",
    description:
      "Two crispy spiced chicken patties layered with melted cheddar, crisp lettuce, and house garlic mayo.",
    priceNpr: 320,
    imageUrl: "images/burger.png",
    isPopular: true,
  },
  {
    categorySlug: "burgers",
    name: "Classic Cheese Burger",
    slug: "classic-cheese-burger",
    description:
      "Juicy grilled patty, cheddar slice, pickled cucumber, caramelized onion, and smoky burger sauce.",
    priceNpr: 250,
    imageUrl: "images/burger.png",
    isPopular: true,
  },
  {
    categorySlug: "pizza",
    name: "Wood-Fired Margherita Pizza",
    slug: "wood-fired-margherita-pizza",
    description:
      "San Marzano style tomato base, fresh mozzarella, sweet basil, and extra-virgin olive oil drizzle.",
    priceNpr: 480,
    imageUrl: "images/pizza.png",
    isPopular: true,
  },
  {
    categorySlug: "pizza",
    name: "Smoky Chicken Feast Pizza",
    slug: "smoky-chicken-feast-pizza",
    description:
      "Charred tikka chicken, bell peppers, red onions, oregano, and double mozzarella on a crisp crust.",
    priceNpr: 590,
    imageUrl: "images/pizza.png",
    isPopular: false,
  },
  {
    categorySlug: "chicken",
    name: "Crispy Fried Chicken",
    slug: "crispy-fried-chicken",
    description:
      "Four pieces of buttermilk-marinated crunchy fried chicken served with spicy Nepali chili dip.",
    priceNpr: 360,
    imageUrl: "images/fried-chicken.png",
    isPopular: true,
  },
  {
    categorySlug: "chicken",
    name: "Herb & Chili Chicken Bucket",
    slug: "herb-chili-chicken-bucket",
    description:
      "Shareable platter of crunchy spiced drumsticks and tender strips tossed in roasted garlic herbs.",
    priceNpr: 640,
    imageUrl: "images/fried-chicken.png",
    isPopular: false,
  },
  {
    categorySlug: "pasta-rolls",
    name: "Chicken Kathi Roll",
    slug: "chicken-kathi-roll",
    description:
      "Warm flaky paratha wrapped around smoky grilled chicken, mint chutney, and pickled onions.",
    priceNpr: 220,
    imageUrl: "images/chicken-roll.png",
    isPopular: true,
  },
  {
    categorySlug: "pasta-rolls",
    name: "Crispy Veggie Spring Roll",
    slug: "crispy-veggie-spring-roll",
    description:
      "Golden fried rolls stuffed with seasoned cabbage, carrots, glass noodles, and sweet chili sauce.",
    priceNpr: 180,
    imageUrl: "images/spring-roll.png",
    isPopular: false,
  },
  {
    categorySlug: "pasta-rolls",
    name: "Creamy Chicken Lasagna",
    slug: "creamy-chicken-lasagna",
    description:
      "Oven-baked pasta sheets layered with minced spiced chicken, rich tomato ragu, and parmesan.",
    priceNpr: 420,
    imageUrl: "images/lasagna.png",
    isPopular: true,
  },
  {
    categorySlug: "pasta-rolls",
    name: "Classic Masala Spaghetti",
    slug: "classic-masala-spaghetti",
    description:
      "Al dente spaghetti tossed in herb tomato sauce, roasted garlic, olives, and grated cheese.",
    priceNpr: 280,
    imageUrl: "images/spaghetti.png",
    isPopular: false,
  },
  {
    categorySlug: "pasta-rolls",
    name: "Grilled Club Sandwich",
    slug: "grilled-club-sandwich",
    description:
      "Triple-decker toasted sandwich packed with roasted chicken, fried egg, lettuce, and mustard mayo.",
    priceNpr: 240,
    imageUrl: "images/sandwich.png",
    isPopular: true,
  },
  {
    categorySlug: "drinks",
    name: "Fresh Mint Lemonade",
    slug: "fresh-mint-lemonade",
    description:
      "Chilled hand-pressed lime juice muddled with garden mint leaves and a pinch of black salt.",
    priceNpr: 120,
    imageUrl: "images/mint-lemonade.svg",
    isPopular: false,
  },
  {
    categorySlug: "drinks",
    name: "Creamy Mango Lassi",
    slug: "creamy-mango-lassi",
    description:
      "Thick yogurt blended with sweet ripe mangoes and a hint of aromatic cardamom.",
    priceNpr: 160,
    imageUrl: "images/mango-lassi.svg",
    isPopular: true,
  },
  {
    categorySlug: "drinks",
    name: "Iced Peach Tea",
    slug: "iced-peach-tea",
    description:
      "Slow-brewed black tea poured over ice with ripe peach nectar and fresh lemon.",
    priceNpr: 140,
    imageUrl: "images/iced-tea.svg",
    isPopular: false,
  },
];

async function seedCatalog() {
  for (const cat of SEED_CATEGORIES) {
    await pool.query(
      `INSERT INTO categories (name, slug, description, sort_order)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (slug) DO NOTHING`,
      [cat.name, cat.slug, cat.description, cat.sortOrder],
    );
  }

  for (const item of SEED_MENU_ITEMS) {
    await pool.query(
      `INSERT INTO menu_items (category_id, name, slug, description, price_npr, image_url, is_popular)
       SELECT id, $2, $3, $4, $5, $6, $7
       FROM categories
       WHERE slug = $1
       ON CONFLICT (slug) DO NOTHING`,
      [
        item.categorySlug,
        item.name,
        item.slug,
        item.description,
        item.priceNpr,
        item.imageUrl,
        item.isPopular,
      ],
    );
  }
  await pool.query(`
    INSERT INTO loyalty_settings (
      id, min_order_amount_npr, tokens_required_for_reward, discount_percent, reward_validity_days, is_active
    ) VALUES (1, 5000, 6, 80, 90, TRUE)
    ON CONFLICT (id) DO NOTHING
  `);

  await pool.query(
    `INSERT INTO payment_qr_configs (
       method, merchant_name, account_label, bank_name, instructions, qr_image_path
     ) VALUES
       (
         'esewa_qr',
         'Deepak Poddar',
         '9805016259',
         'eSewa Wallet',
         'Scan the official eSewa QR code, pay the exact total amount in NPR, then enter your eSewa Transaction ID and upload your payment screenshot for admin verification.',
         '/uploads/qr/esewa-official.jpg'
       ),
       (
         'bank_qr',
         'Deepak Poddar',
         'Nabil Bank Merchant QR',
         'Nabil Bank',
         'Scan the official Nabil Bank QR code using mobile banking or Fonepay, transfer the exact total amount in NPR, then enter your Transaction ID and upload your receipt for admin verification.',
         '/uploads/qr/bank-official.jpg'
       )
     ON CONFLICT (method) DO NOTHING`,
  );

  // Ensure at least one admin exists without overwriting existing admin assignments.
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin') THEN
        UPDATE users
        SET role = 'admin'
        WHERE email = 'poddardipak850@gmail.com';
      END IF;
    END $$;
  `);
}

async function initSchema() {
  try {
    await pool.query(SCHEMA_SQL);
  } catch (err) {
    if (err.code === "3D000" && !process.env.DATABASE_URL) {
      const safeDb = dbName.replace(/"/g, '""');
      const adminClient = new Client({
        ...baseConfig,
        database: "postgres",
      });
      await adminClient.connect();
      try {
        await adminClient.query(`CREATE DATABASE "${safeDb}"`);
      } finally {
        await adminClient.end();
      }
      await pool.query(SCHEMA_SQL);
    } else {
      throw err;
    }
  }

  await pool.query(MIGRATION_SQL);
  await seedCatalog();
}

module.exports = { pool, initSchema };
