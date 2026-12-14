import { db } from './database.js';
import { currencyConverter } from './currencyConverter.js';
import type { Wallet, WalletTransaction, WalletTransactionType } from '../types/index.js';

/**
 * Create the user's wallet if it does not exist yet. Idempotent and safe under
 * concurrency (ON CONFLICT on the unique user_id). The wallet takes the
 * merchant's currency, and wallet_id comes from the database default
 * generate_wallet_id() (migration 011).
 *
 * New users already get a wallet from the users insert trigger (011); this is
 * the belt-and-braces path used everywhere a wallet is needed.
 */
const ENSURE_WALLET_SQL = `
  INSERT INTO wallets (user_id, currency)
  SELECT id, COALESCE(NULLIF(merchant_config->>'currency', ''), 'ILS')
  FROM users WHERE id = $1
  ON CONFLICT (user_id) DO NOTHING`;

class WalletService {
  /**
   * Get the user's wallet, creating it if needed. Every user has exactly one.
   */
  async getOrCreateWallet(userId: string): Promise<Wallet> {
    await db.query(ENSURE_WALLET_SQL, [userId]);

    const wallet = await db.queryOne<Wallet>(
      `SELECT id, wallet_id AS "walletId", user_id AS "userId", balance, currency, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM wallets WHERE user_id = $1`,
      [userId]
    );
    if (!wallet) throw new Error('User not found');

    wallet.balance = parseFloat(wallet.balance as any);
    return wallet;
  }

  /**
   * Look up a wallet by its public wallet ID.
   * Returns wallet owner info for transfer confirmation.
   */
  async lookupByWalletId(walletId: string): Promise<{ walletId: string; shopName: string; ownerName: string; currency: string } | null> {
    const result = await db.queryOne<{ walletId: string; shopName: string; ownerName: string; currency: string }>(
      `SELECT w.wallet_id AS "walletId", u.shop_name AS "shopName", u.owner_name AS "ownerName", w.currency
       FROM wallets w
       JOIN users u ON u.id = w.user_id
       WHERE w.wallet_id = $1`,
      [walletId.toUpperCase().trim()]
    );
    return result || null;
  }

  /**
   * Transfer funds from one wallet to another.
   */
  async transfer(
    fromUserId: string,
    toWalletId: string,
    amount: number,
    description?: string
  ): Promise<{ senderTx: WalletTransaction; recipientTx: WalletTransaction }> {
    if (amount <= 0) throw new Error('Transfer amount must be positive');

    return await db.transaction(async (client) => {
      // Look up recipient wallet
      const recipientResult = await client.query(
        `SELECT w.id, w.wallet_id, w.user_id, w.balance, u.shop_name, u.owner_name
         FROM wallets w JOIN users u ON u.id = w.user_id
         WHERE w.wallet_id = $1 FOR UPDATE`,
        [toWalletId.toUpperCase().trim()]
      );

      if (recipientResult.rows.length === 0) {
        throw new Error('Recipient wallet not found');
      }

      const recipient = recipientResult.rows[0];

      // Lock sender wallet (created if this user never had one)
      await client.query(ENSURE_WALLET_SQL, [fromUserId]);
      const senderResult = await client.query(
        `SELECT id, wallet_id, balance FROM wallets WHERE user_id = $1 FOR UPDATE`,
        [fromUserId]
      );

      if (senderResult.rows.length === 0) {
        throw new Error('Sender wallet not found');
      }

      const sender = senderResult.rows[0];

      // Can't transfer to yourself
      if (sender.id === recipient.id) {
        throw new Error('Cannot transfer to your own wallet');
      }

      const senderBalance = parseFloat(sender.balance);
      if (senderBalance < amount) {
        throw new Error(`Insufficient balance. Available: ${senderBalance.toFixed(2)}, requested: ${amount.toFixed(2)}`);
      }

      const newSenderBalance = senderBalance - amount;
      const newRecipientBalance = parseFloat(recipient.balance) + amount;

      // Update sender balance
      await client.query(
        `UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2`,
        [newSenderBalance, sender.id]
      );

      // Update recipient balance
      await client.query(
        `UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2`,
        [newRecipientBalance, recipient.id]
      );

      const transferDesc = description || `Transfer to ${recipient.shop_name}`;
      const receiveDesc = `Transfer from wallet ${sender.wallet_id}`;

      // Record sender transaction
      const senderTxResult = await client.query(
        `INSERT INTO wallet_transactions (wallet_id, type, amount, balance_after, reference_type, reference_id, description)
         VALUES ($1, 'transfer_out', $2, $3, 'transfer', $4, $5)
         RETURNING id, wallet_id AS "walletId", type, amount, balance_after AS "balanceAfter",
                   reference_type AS "referenceType", reference_id AS "referenceId", description,
                   created_at AS "createdAt"`,
        [sender.id, amount, newSenderBalance, recipient.id, transferDesc]
      );

      // Record recipient transaction
      const recipientTxResult = await client.query(
        `INSERT INTO wallet_transactions (wallet_id, type, amount, balance_after, reference_type, reference_id, description)
         VALUES ($1, 'transfer_in', $2, $3, 'transfer', $4, $5)
         RETURNING id, wallet_id AS "walletId", type, amount, balance_after AS "balanceAfter",
                   reference_type AS "referenceType", reference_id AS "referenceId", description,
                   created_at AS "createdAt"`,
        [recipient.id, amount, newRecipientBalance, sender.id, receiveDesc]
      );

      const senderTx = senderTxResult.rows[0] as WalletTransaction;
      senderTx.amount = parseFloat(senderTx.amount as any);
      senderTx.balanceAfter = parseFloat(senderTx.balanceAfter as any);

      const recipientTx = recipientTxResult.rows[0] as WalletTransaction;
      recipientTx.amount = parseFloat(recipientTx.amount as any);
      recipientTx.balanceAfter = parseFloat(recipientTx.balanceAfter as any);

      return { senderTx, recipientTx };
    });
  }

  /**
   * Get wallet balance for a user.
   */
  async getBalance(userId: string): Promise<{ balance: number; currency: string }> {
    const wallet = await this.getOrCreateWallet(userId);
    return { balance: wallet.balance, currency: wallet.currency };
  }

  /**
   * Credit the wallet (deposit money).
   * Used when a payment is completed.
   * If sourceCurrency differs from the wallet currency, auto-converts at market rate.
   */
  async credit(
    userId: string,
    amount: number,
    referenceType?: string,
    referenceId?: string,
    description?: string,
    sourceCurrency?: string
  ): Promise<WalletTransaction> {
    if (amount <= 0) throw new Error('Credit amount must be positive');

    return await db.transaction(async (client) => {
      // Make sure the wallet exists, then lock it to prevent race conditions.
      await client.query(ENSURE_WALLET_SQL, [userId]);
      const walletResult = await client.query(
        `SELECT id, balance, currency FROM wallets WHERE user_id = $1 FOR UPDATE`,
        [userId]
      );
      if (walletResult.rows.length === 0) {
        throw new Error('User not found');
      }

      const walletId: string = walletResult.rows[0].id;
      const currentBalance = parseFloat(walletResult.rows[0].balance);
      const walletCurrency: string = walletResult.rows[0].currency;

      // Convert currency if needed
      let creditAmount = amount;
      let conversionNote = '';
      if (sourceCurrency && sourceCurrency.toUpperCase() !== walletCurrency.toUpperCase()) {
        const { convertedAmount, rate } = await currencyConverter.convert(amount, sourceCurrency, walletCurrency);
        creditAmount = convertedAmount;
        conversionNote = ` (converted from ${sourceCurrency} ${amount.toLocaleString()} at rate ${rate.toFixed(6)})`;
      }

      const newBalance = currentBalance + creditAmount;

      // Update wallet balance
      await client.query(
        `UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2`,
        [newBalance, walletId]
      );

      // Record the transaction
      const finalDescription = (description || '') + conversionNote;
      const txResult = await client.query(
        `INSERT INTO wallet_transactions (wallet_id, type, amount, balance_after, reference_type, reference_id, description)
         VALUES ($1, 'deposit', $2, $3, $4, $5, $6)
         RETURNING id, wallet_id AS "walletId", type, amount, balance_after AS "balanceAfter",
                   reference_type AS "referenceType", reference_id AS "referenceId", description,
                   created_at AS "createdAt"`,
        [walletId, creditAmount, newBalance, referenceType || null, referenceId || null, finalDescription || null]
      );

      const walletTx = txResult.rows[0] as WalletTransaction;
      walletTx.amount = parseFloat(walletTx.amount as any);
      walletTx.balanceAfter = parseFloat(walletTx.balanceAfter as any);
      return walletTx;
    });
  }

  /**
   * Debit the wallet (withdraw money or refund debit).
   */
  async debit(
    userId: string,
    amount: number,
    type: 'withdrawal' | 'refund_debit' = 'withdrawal',
    referenceType?: string,
    referenceId?: string,
    description?: string
  ): Promise<WalletTransaction> {
    if (amount <= 0) throw new Error('Debit amount must be positive');

    return await db.transaction(async (client) => {
      // Make sure the wallet exists, then lock it
      await client.query(ENSURE_WALLET_SQL, [userId]);
      const walletResult = await client.query(
        `SELECT id, balance FROM wallets WHERE user_id = $1 FOR UPDATE`,
        [userId]
      );

      if (walletResult.rows.length === 0) {
        throw new Error('User not found');
      }

      const walletId = walletResult.rows[0].id;
      const currentBalance = parseFloat(walletResult.rows[0].balance);

      if (currentBalance < amount) {
        throw new Error(`Insufficient balance. Available: ${currentBalance.toFixed(2)}, requested: ${amount.toFixed(2)}`);
      }

      const newBalance = currentBalance - amount;

      // Update wallet balance
      await client.query(
        `UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2`,
        [newBalance, walletId]
      );

      // Record the transaction
      const txResult = await client.query(
        `INSERT INTO wallet_transactions (wallet_id, type, amount, balance_after, reference_type, reference_id, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, wallet_id AS "walletId", type, amount, balance_after AS "balanceAfter",
                   reference_type AS "referenceType", reference_id AS "referenceId", description,
                   created_at AS "createdAt"`,
        [walletId, type, amount, newBalance, referenceType || null, referenceId || null, description || null]
      );

      const walletTx = txResult.rows[0] as WalletTransaction;
      walletTx.amount = parseFloat(walletTx.amount as any);
      walletTx.balanceAfter = parseFloat(walletTx.balanceAfter as any);
      return walletTx;
    });
  }

  /**
   * Get wallet transaction history with pagination.
   */
  async getTransactions(
    userId: string,
    limit: number = 50,
    offset: number = 0
  ): Promise<{ transactions: WalletTransaction[]; total: number }> {
    const wallet = await this.getOrCreateWallet(userId);

    const countResult = await db.queryOne<{ count: string }>(
      `SELECT COUNT(*) as count FROM wallet_transactions WHERE wallet_id = $1`,
      [wallet.id]
    );
    const total = parseInt(countResult?.count || '0');

    const result = await db.query<WalletTransaction>(
      `SELECT id, wallet_id AS "walletId", type, amount, balance_after AS "balanceAfter",
              reference_type AS "referenceType", reference_id AS "referenceId", description,
              created_at AS "createdAt"
       FROM wallet_transactions
       WHERE wallet_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [wallet.id, limit, offset]
    );

    const transactions = result.rows.map((tx) => ({
      ...tx,
      amount: parseFloat(tx.amount as any),
      balanceAfter: parseFloat(tx.balanceAfter as any),
    }));

    return { transactions, total };
  }
}

export const walletService = new WalletService();
