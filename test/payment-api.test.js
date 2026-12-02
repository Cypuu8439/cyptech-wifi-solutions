const test = require('node:test');
const assert = require('node:assert/strict');
const stkHandler = require('../api/stk');
const statusHandler = require('../api/payment-status');

function responseRecorder() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

const savedEnv = {
  PAYMENTS_ENABLED: process.env.PAYMENTS_ENABLED,
  B2CCOURTNEY_API_KEY: process.env.B2CCOURTNEY_API_KEY,
  B2CCOURTNEY_API_SECRET: process.env.B2CCOURTNEY_API_SECRET,
  PAYMENT_COLLECTION_MODE: process.env.PAYMENT_COLLECTION_MODE,
  B2CCOURTNEY_PAYMENT_ACCOUNT_ID: process.env.B2CCOURTNEY_PAYMENT_ACCOUNT_ID,
};
const originalFetch = global.fetch;

test.after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  global.fetch = originalFetch;
});

function configure() {
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.B2CCOURTNEY_API_KEY = 'test-key';
  process.env.B2CCOURTNEY_API_SECRET = 'test-secret';
  process.env.PAYMENT_COLLECTION_MODE = 'b2c_balance';
}

function validRequest(overrides = {}) {
  return {
    method: 'POST',
    body: {
      request_id: 'cyptech-123e4567-e89b-42d3-a456-426614174000',
      phone_number: '0712345678',
      package_type: 'daily',
      days: 3,
      ...overrides,
    },
  };
}

test('payment route is disabled by default and makes no provider request', async () => {
  delete process.env.PAYMENTS_ENABLED;
  const previous = global.fetch;
  let called = false;
  global.fetch = async () => { called = true; throw new Error('must not call'); };
  const res = responseRecorder();
  await stkHandler(validRequest(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.safeToRetry, true);
  assert.equal(called, false);
  global.fetch = previous;
});

test('payment route recomputes daily amount and forwards credentials/idempotency only server-side', async () => {
  configure();
  let captured;
  global.fetch = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, json: async () => ({ requestId: 'accepted-ref', status: 'pending', dispatchStatus: 'sent' }) };
  };
  const res = responseRecorder();
  await stkHandler(validRequest(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(captured.url, 'https://pay.courtneytech.space/api/v2/b2c/stk');
  assert.equal(captured.options.headers['X-API-Key'], 'test-key');
  assert.equal(captured.options.headers['X-API-Secret'], 'test-secret');
  assert.equal(captured.options.headers['Idempotency-Key'], 'cyptech-123e4567-e89b-42d3-a456-426614174000');
  assert.deepEqual(JSON.parse(captured.options.body), {
    phone_number: '+254712345678',
    amount_kes: 126,
    reference: 'CYP123E4567E',
    description: 'WiFi 3d',
  });
  assert.equal(res.body.status, 'pending');
  assert.equal(res.body.requestId, 'cyptech-123e4567-e89b-42d3-a456-426614174000');
});


test('merchant collection attaches the configured account ID to the server-side request', async () => {
  configure();
  process.env.PAYMENT_COLLECTION_MODE = 'merchant_account';
  process.env.B2CCOURTNEY_PAYMENT_ACCOUNT_ID = '15';
  let capturedBody;
  global.fetch = async (_url, options) => {
    capturedBody = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => ({ status: 'pending', dispatchStatus: 'sent' }) };
  };
  const res = responseRecorder();
  await stkHandler(validRequest({ package_type: 'hour', days: 1 }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(capturedBody.payment_account_id, 15);
  assert.equal(capturedBody.amount_kes, 15);
});

test('invalid phone is rejected before contacting the payment provider', async () => {
  configure();
  let called = false;
  global.fetch = async () => { called = true; throw new Error('must not call'); };
  const res = responseRecorder();
  await stkHandler(validRequest({ phone_number: '1234' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});

test('status route validates the request reference and returns a sanitized completed result', async () => {
  configure();
  let captured;
  global.fetch = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, json: async () => ({ status: 'completed', paymentStatus: 'completed', receipt: 'ABC123', updatedAt: '2026-01-01T00:00:00Z', internalSecret: 'do-not-forward' }) };
  };
  const req = { method: 'GET', query: { request_id: 'cyptech-123e4567-e89b-42d3-a456-426614174000' } };
  const res = responseRecorder();
  await statusHandler(req, res);
  assert.equal(res.statusCode, 200);
  assert.match(captured.url, /\/v2\/b2c\/status\?request_id=cyptech-/);
  assert.equal(res.body.status, 'completed');
  assert.equal(res.body.receipt, 'ABC123');
  assert.equal(Object.hasOwn(res.body, 'internalSecret'), false);
});

test('status route rejects malformed references without a provider request', async () => {
  configure();
  let called = false;
  global.fetch = async () => { called = true; throw new Error('must not call'); };
  const req = { method: 'GET', query: { request_id: 'anything' } };
  const res = responseRecorder();
  await statusHandler(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});
