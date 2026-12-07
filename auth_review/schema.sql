-- schema.sql - PostgreSQL schema for Khaja Adda
-- Safe, non-destructive schema (uses IF NOT EXISTS).
-- server.js runs initSchema() automatically on startup.

CREATE TABLE IF NOT EXISTS users (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  phone VARCHAR(20) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'customer',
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

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_number VARCHAR(32) NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  customer_name VARCHAR(100) NOT NULL,
  customer_phone VARCHAR(20) NOT NULL,
  delivery_address TEXT NOT NULL,
  delivery_notes TEXT NOT NULL DEFAULT '',
  payment_method VARCHAR(40) NOT NULL
    CHECK (payment_method IN ('esewa_qr', 'esewa_gateway', 'bank_qr', 'cash_on_delivery')),
  payment_status VARCHAR(30) NOT NULL DEFAULT 'Pending',
  status VARCHAR(30) NOT NULL DEFAULT 'confirmed',
  subtotal_npr INTEGER NOT NULL CHECK (subtotal_npr >= 0),
  delivery_fee_npr INTEGER NOT NULL CHECK (delivery_fee_npr >= 0),
  original_amount_npr INTEGER,
  discount_amount_npr INTEGER NOT NULL DEFAULT 0,
  total_npr INTEGER NOT NULL CHECK (total_npr >= 0),
  loyalty_reward_id INTEGER REFERENCES loyalty_rewards (id) ON DELETE SET NULL,
  delivery_confirmed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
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

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
