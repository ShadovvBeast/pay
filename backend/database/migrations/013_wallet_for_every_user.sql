-- Migration: 013_wallet_for_every_user
-- Description: Guarantee every user has exactly one wallet.
--
-- Before this, wallets were created lazily on first wallet-page visit, and the
-- fallback in walletService.credit() inserted a wallet without a wallet_id
-- (NOT NULL since 008), so a user's first completed payment could fail to
-- credit. From now on the database owns the guarantee:
--   1. wallet_id has a database default (no INSERT can omit it by mistake)
--   2. a trigger creates the wallet in the same transaction as the user
--   3. existing users without a wallet are backfilled
-- The wallet currency is the merchant's currency (merchant_config.currency).

-- 1. Public wallet ID generator (same alphabet as the app: no 0/O, 1/I/L)
CREATE OR REPLACE FUNCTION generate_wallet_id() RETURNS VARCHAR(20) AS $$
DECLARE
  chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  new_id VARCHAR(20);
  i INT;
BEGIN
  LOOP
    new_id := '';
    FOR i IN 1..20 LOOP
      new_id := new_id || substr(chars, floor(random() * length(chars) + 1)::int, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM wallets WHERE wallet_id = new_id);
  END LOOP;
  RETURN new_id;
END;
$$ LANGUAGE plpgsql VOLATILE;

ALTER TABLE wallets ALTER COLUMN wallet_id SET DEFAULT generate_wallet_id();

-- 2. Create the wallet together with the user
CREATE OR REPLACE FUNCTION create_wallet_for_new_user() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO wallets (user_id, currency)
  VALUES (NEW.id, COALESCE(NULLIF(NEW.merchant_config->>'currency', ''), 'ILS'))
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_create_wallet ON users;
CREATE TRIGGER trg_users_create_wallet
  AFTER INSERT ON users
  FOR EACH ROW EXECUTE PROCEDURE create_wallet_for_new_user(); -- PROCEDURE form works on PG 10+

-- 3. Backfill users who never got a wallet
INSERT INTO wallets (user_id, currency)
SELECT u.id, COALESCE(NULLIF(u.merchant_config->>'currency', ''), 'ILS')
FROM users u
LEFT JOIN wallets w ON w.user_id = u.id
WHERE w.id IS NULL
ON CONFLICT (user_id) DO NOTHING;

-- Rollback:
-- DROP TRIGGER IF EXISTS trg_users_create_wallet ON users;
-- DROP FUNCTION IF EXISTS create_wallet_for_new_user();
-- ALTER TABLE wallets ALTER COLUMN wallet_id DROP DEFAULT;
-- DROP FUNCTION IF EXISTS generate_wallet_id();
