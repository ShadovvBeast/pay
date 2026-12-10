import { describe, it, expect, afterEach } from 'bun:test';
import { routeToProvider, parseCountryList, hasValidLength } from '../phoneRouter';
import { providerRegistry, MobileMoneyError } from '../providerRegistry';
import { MtnMomoClient } from '../mtnMomo';
import { AirtelMoneyClient } from '../airtelMoney';
import { MpesaClient } from '../mpesa';

describe('phoneRouter', () => {
  it('routes Ugandan numbers by network', () => {
    expect(routeToProvider('+256 772 123 456')).toMatchObject({ provider: 'mtn_momo', country: 'UG', currency: 'UGX', normalizedPhone: '+256772123456' });
    expect(routeToProvider('256701234567')).toMatchObject({ provider: 'airtel_money', country: 'UG' });
  });

  it('routes local numbers when a country code is given', () => {
    expect(routeToProvider('0772123456', '256')).toMatchObject({ provider: 'mtn_momo', normalizedPhone: '+256772123456' });
  });

  it('routes Safaricom Kenya to M-Pesa and Airtel Kenya to Airtel', () => {
    expect(routeToProvider('+254712345678')).toMatchObject({ provider: 'mpesa', country: 'KE', currency: 'KES' });
    expect(routeToProvider('+254733123456')).toMatchObject({ provider: 'airtel_money', country: 'KE' });
  });

  it('does not route networks none of the integrated APIs can charge', () => {
    expect(routeToProvider('+919812345678')).toBeNull();   // India
    expect(routeToProvider('+201012345678')).toBeNull();   // Egypt Vodafone Cash
    expect(routeToProvider('+233201234567')).toBeNull();   // Ghana Telecel
    expect(routeToProvider('+972501234567')).toBeNull();   // Israel
  });

  it('checks Ugandan number length', () => {
    expect(hasValidLength(routeToProvider('0772123456', '256')!)).toBe(true);
    expect(hasValidLength(routeToProvider('+25677212345')!)).toBe(false);   // one digit short
    expect(hasValidLength(routeToProvider('+2567721234567')!)).toBe(false); // one digit long
  });

  it('parses country lists from env', () => {
    expect([...parseCountryList(' ug, rw ,', ['KE'])]).toEqual(['UG', 'RW']);
    expect([...parseCountryList(undefined, ['KE'])]).toEqual(['KE']);
  });
});

describe('providerRegistry.resolve', () => {
  const original = process.env.MOBILE_MONEY_ENABLED;
  afterEach(() => {
    if (original === undefined) delete process.env.MOBILE_MONEY_ENABLED;
    else process.env.MOBILE_MONEY_ENABLED = original;
  });

  it('refuses everything while the feature switch is off', () => {
    delete process.env.MOBILE_MONEY_ENABLED;
    const r = providerRegistry.resolve('+256772123456');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('MOBILE_MONEY_DISABLED');
    expect(providerRegistry.getSupportedCountries()).toEqual([]);
  });

  it('refuses unknown networks when enabled', () => {
    process.env.MOBILE_MONEY_ENABLED = 'true';
    const r = providerRegistry.resolve('+972501234567');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('NO_PROVIDER_FOUND');
  });

  it('reads local numbers as Ugandan and rejects malformed ones', () => {
    process.env.MOBILE_MONEY_ENABLED = 'true';
    const short = providerRegistry.resolve('077212345');
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.code).toBe('INVALID_PHONE');
    const local = providerRegistry.resolve('0772 123 456');
    if (!local.ok) expect(local.code).not.toBe('NO_PROVIDER_FOUND');
  });

  it('launches with Uganda only: M-Pesa serves no country by default', () => {
    if (process.env.MPESA_COUNTRIES) return;
    expect(providerRegistry.getProvider('mpesa')!.supportedCountries.size).toBe(0);
    expect([...providerRegistry.getProvider('mtn_momo')!.supportedCountries]).toEqual(['UG']);
    expect([...providerRegistry.getProvider('airtel_money')!.supportedCountries]).toEqual(['UG']);
  });

  it('refuses providers without credentials', () => {
    process.env.MOBILE_MONEY_ENABLED = 'true';
    const mtn = providerRegistry.getProvider('mtn_momo')!;
    if (mtn.isAvailable()) return; // credentials present in this environment
    const r = providerRegistry.resolve('+256772123456');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('PROVIDER_NOT_CONFIGURED');
  });

  it('maps refusals to client errors and provider rejections to 502', () => {
    expect(new MobileMoneyError('COUNTRY_NOT_SUPPORTED', 'x').httpStatus).toBe(422);
    expect(new MobileMoneyError('PROVIDER_REJECTED', 'x').httpStatus).toBe(502);
  });
});

describe('provider status mapping', () => {
  it('MTN: unknown statuses stay pending, never failed', () => {
    const mtn = new MtnMomoClient() as any;
    expect(mtn.mapMtnStatus('SUCCESSFUL')).toBe('completed');
    expect(mtn.mapMtnStatus('REJECTED')).toBe('cancelled');
    expect(mtn.mapMtnStatus('ONGOING')).toBe('pending');
  });

  it('Airtel: reads the outcome from transaction.status_code in callbacks', () => {
    const airtel = new AirtelMoneyClient();
    const ok = airtel.parseCallback({ transaction: { id: 'SB0-1-abc', status_code: 'TS', airtel_money_id: 'MP1' } });
    expect(ok).toMatchObject({ provider: 'airtel_money', externalId: 'SB0-1-abc', status: 'completed', financialTransactionId: 'MP1' });
    const failed = airtel.parseCallback({ transaction: { id: 'SB0-1-abc', status_code: 'TF' } });
    expect(failed?.status).toBe('failed');
  });

  it('M-Pesa: no result code yet is pending; insufficient funds is not collapsed', () => {
    const mpesa = new MpesaClient() as any;
    expect(mpesa.mapMpesaResultCode('')).toBe('pending');
    expect(mpesa.mapMpesaResultCode('0')).toBe('completed');
    expect(mpesa.mapMpesaResultCode('1')).toBe('insufficient_funds');
    expect(mpesa.mapMpesaResultCode('1032')).toBe('cancelled');
    expect(mpesa.mapMpesaResultCode('9999')).toBe('failed');
  });

  it('M-Pesa: timestamps are in Kenyan time (UTC+3)', () => {
    const mpesa = new MpesaClient() as any;
    const ts: string = mpesa.getTimestamp();
    expect(ts).toMatch(/^\d{14}$/);
    const eatHour = (new Date().getUTCHours() + 3) % 24;
    // allow for the hour ticking over between the two reads
    expect([eatHour, (eatHour + 1) % 24]).toContain(Number(ts.slice(8, 10)));
  });

  it('M-Pesa: refuses fractional amounts instead of rounding the charge', async () => {
    const mpesa = new MpesaClient() as any;
    mpesa.config = { ...mpesa.config, consumerKey: 'k', consumerSecret: 's', businessShortCode: '1', passkey: 'p' };
    const res = await mpesa.requestPayment({
      amount: 100.5, currency: 'KES', customerPhone: '+254712345678', externalId: 'SB0-1', callbackUrl: 'https://x',
    });
    expect(res).toMatchObject({ success: false, errorCode: 'INVALID_AMOUNT' });
  });
});
