export interface User {
  id: string;
  email: string;
  passwordHash: string;
  shopName: string;
  ownerName: string;
  merchantConfig: MerchantConfig;
  createdAt: Date;
  updatedAt: Date;
}

export interface MerchantConfig {
  companyNumber: string;
  currency: string;
  language: string;
}

export type PaymentMethod = 'card' | 'mtn_momo' | 'airtel_money' | 'mpesa' | 'mobile_money';
export type PaymentProvider = 'allpay' | 'mtn_momo' | 'airtel_money' | 'mpesa';

export interface Transaction {
  id: string;
  userId: string;
  amount: number;
  currency: string;
  paymentUrl: string;
  allpayTransactionId: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled' | 'refunded' | 'partially_refunded';
  paymentMethod: PaymentMethod;
  paymentProvider: PaymentProvider;
  providerReference?: string;
  providerMetadata?: Record<string, any>;
  description?: string;
  lineItems?: PublicLineItem[];
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
  customerIdNumber?: string;
  maxInstallments?: number;
  fixedInstallments?: boolean;
  expiresAt?: Date;
  preauthorize?: boolean;
  customField1?: string;
  customField2?: string;
  successUrl?: string;
  cancelUrl?: string;
  webhookUrl?: string;
  metadata?: Record<string, any>;
  apiKeyId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateUserData {
  email: string;
  password: string;
  shopName: string;
  ownerName: string;
  merchantConfig: MerchantConfig;
}

export interface CreateTransactionData {
  userId: string;
  amount: number;
  currency: string;
  paymentUrl: string;
  allpayTransactionId?: string;
  paymentMethod?: PaymentMethod;
  paymentProvider?: PaymentProvider;
  providerReference?: string;
  providerMetadata?: Record<string, any>;
  description?: string;
  lineItems?: PublicLineItem[];
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
  customerIdNumber?: string;
  maxInstallments?: number;
  fixedInstallments?: boolean;
  expiresAt?: Date;
  preauthorize?: boolean;
  customField1?: string;
  customField2?: string;
  successUrl?: string;
  cancelUrl?: string;
  webhookUrl?: string;
  metadata?: Record<string, any>;
  apiKeyId?: string;
}

export interface PaymentResponse {
  paymentUrl: string;
  transactionId: string;
  status: 'pending' | 'completed' | 'failed';
}

export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: any;
  };
  timestamp: string;
  requestId: string;
}

// AllPay API Types - Based on official AllPay API documentation
export interface AllPayItem {
  name: string;
  price: number; // Price in main currency units (e.g., shekels for ILS), NOT minor units
  qty: number;
  vat: number; // 0 = No VAT, 1 = 18% VAT, 3 = 0% VAT
}

export interface AllPayPaymentRequest {
  login: string;
  order_id: string;
  items: AllPayItem[];
  amount?: number; // Total amount in agorot (api8 only; api11 derives from items)
  currency: string; // ILS, USD, EUR
  currency_display?: string; // api11: display currency shown to the customer (e.g. UGX)
  lang?: string; // AUTO, AR, EN, HE, RU
  notifications_url?: string; // api8 webhook field
  webhook_url?: string; // api11 webhook field
  success_url?: string;
  backlink_url?: string;
  inst?: number; // Max installments (up to 12)
  inst_fixed?: number; // 0 = flexible, 1 = fixed
  allpay_token?: string;
  client_name?: string;
  client_tehudat?: string;
  client_email?: string;
  client_phone?: string;
  add_field_1?: string;
  add_field_2?: string;
  show_applepay?: boolean;
  show_bit?: boolean;
  expire?: number; // Unix timestamp
  preauthorize?: boolean;
  sign?: string; // SHA256 signature
}

export interface AllPayPaymentResponse {
  payment_url?: string;
  error?: string;
  [key: string]: any;
}

export interface AllPayWebhookPayload {
  order_id: string;
  transaction_id: string;
  status: string;
  amount: number;
  currency: string;
  client_name?: string;
  client_email?: string;
  client_phone?: string;
  add_field_1?: string;
  add_field_2?: string;
  sign?: string; // SHA256 signature
  [key: string]: any;
}

export interface AllPayApiError extends Error {
  code: string;
  statusCode?: number;
  response?: any;
}

export type ApiKeyPaymentMethod = 'card' | 'mobile_money';

// API Key Management Types
export interface ApiKey {
  id: string;
  userId: string;
  name: string;
  keyHash: string;
  prefix: string; // First 8 chars for identification (e.g., "sb0_live_")
  permissions: ApiKeyPermission[];
  paymentMethod: ApiKeyPaymentMethod;
  // When true, the key may ONLY create fixed-price Galaxy checkout sessions
  // (set for the SB0S publishable browser key). All other permissions are ignored.
  publicCheckoutOnly?: boolean;
  isActive: boolean;
  lastUsedAt?: Date;
  expiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateApiKeyData {
  userId: string;
  name: string;
  permissions: ApiKeyPermission[];
  paymentMethod: ApiKeyPaymentMethod;
  expiresAt?: Date;
}

export interface ApiKeyPermission {
  resource: 'payments' | 'transactions' | 'webhooks' | 'profile' | 'galaxy';
  actions: ('create' | 'read' | 'update' | 'delete' | 'checkout')[];
}

export interface ApiKeyResponse {
  id: string;
  name: string;
  key: string; // Only returned on creation
  prefix: string;
  permissions: ApiKeyPermission[];
  paymentMethod: ApiKeyPaymentMethod;
  isActive: boolean;
  lastUsedAt?: Date;
  expiresAt?: Date;
  createdAt: Date;
}

export interface ApiKeyListResponse {
  id: string;
  name: string;
  prefix: string;
  permissions: ApiKeyPermission[];
  paymentMethod: ApiKeyPaymentMethod;
  isActive: boolean;
  lastUsedAt?: Date;
  expiresAt?: Date;
  createdAt: Date;
}

// Public API Request/Response Types
export interface PublicLineItem {
  name: string;
  price: number;
  quantity: number;
  includesVat?: boolean; // true = 18% VAT included, false = 0% VAT
}

export interface PublicCreatePaymentRequest {
  amount: number;
  currency?: string;
  customerCountry?: string; // ISO 3166-1 alpha-2; when set, drives regional currency routing
  checkoutConsent?: import('../services/checkoutAgreement').CheckoutConsent; // server-stamped pre-order consent snapshot
  language?: string; // Payment page language: 'he', 'en', 'ar', 'ru', or 'auto'
  description?: string;
  paymentMethod?: 'card' | 'mobile_money' | 'auto'; // 'auto' routes by phone number
  lineItems?: PublicLineItem[]; // Optional line items for itemized payments
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
  customerIdNumber?: string; // Israeli ID number (tehudat zehut)
  maxInstallments?: number; // Maximum number of installments (1-12)
  fixedInstallments?: boolean; // If true, only allow exact installment count
  expiresAt?: string; // ISO 8601 timestamp for payment expiration
  preauthorize?: boolean; // If true, only authorize without capturing
  showApplePay?: boolean; // Show Apple Pay option
  showBit?: boolean; // Show Bit payment option
  customField1?: string; // Custom field for merchant use
  customField2?: string; // Custom field for merchant use
  successUrl?: string;
  cancelUrl?: string;
  webhookUrl?: string;
  metadata?: Record<string, any>;
}

export interface PublicPaymentResponse {
  id: string;
  amount: number;
  currency: string;
  status: string;
  paymentUrl: string;
  qrCodeDataUrl?: string;
  paymentMethod?: string;
  paymentProvider?: string;
  description?: string;
  lineItems?: PublicLineItem[];
  expiresAt?: string;
  metadata?: Record<string, any>;
  createdAt: string;
}

export interface PublicTransactionResponse {
  id: string;
  amount: number;
  currency: string;
  status: string;
  description?: string;
  metadata?: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface PublicErrorResponse {
  error: {
    code: string;
    message: string;
    type: 'authentication_error' | 'invalid_request' | 'api_error' | 'rate_limit_error';
  };
  timestamp: string;
  requestId: string;
}

// Wallet Types
export type WalletTransactionType = 'deposit' | 'withdrawal' | 'refund_debit' | 'adjustment' | 'transfer_in' | 'transfer_out' | 'swap_in' | 'swap_out';

export type AssetType = 'fiat' | 'crypto';

export interface SupportedAsset {
  code: string;
  name: string;
  symbol: string;
  assetType: AssetType;
  network: string;
  decimals: number;
  isSwappable: boolean;
  isActive: boolean;
  iconUrl?: string;
}

export interface WalletBalance {
  id: string;
  walletId: string;
  assetCode: string;
  balance: number;
  depositAddress?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AssetPrice {
  assetCode: string;
  priceUsd: number;
  updatedAt: Date;
}

export interface Wallet {
  id: string;
  walletId: string; // 20-character public wallet ID for transfers
  userId: string;
  balance: number; // Legacy single balance (kept for backward compat)
  currency: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface WalletTransaction {
  id: string;
  walletId: string;
  type: WalletTransactionType;
  amount: number;
  balanceAfter: number;
  assetCode?: string;
  network?: string;
  referenceType?: string;
  referenceId?: string;
  description?: string;
  createdAt: Date;
}
