const API_BASE = 'https://pay.courtneytech.space/api';
const REQUEST_ID_RE = /^cyptech-[0-9a-f-]{36}$/;
const PHONE_RE = /^(?:0[17]\d{8}|\+254[17]\d{8})$/;

function json(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).json(body);
}

function getBody(req) {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) return req.body;
  if (typeof req.body === 'string') {
    try {
      const body = JSON.parse(req.body);
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
      return null;
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { error: 'Method not allowed.' });
  }

  if (process.env.PAYMENTS_ENABLED !== 'true') {
    return json(res, 503, { safeToRetry: true, error: 'M-Pesa payments are not enabled on this site yet.' });
  }
  const apiKey = process.env.B2CCOURTNEY_API_KEY;
  const apiSecret = process.env.B2CCOURTNEY_API_SECRET;
  if (!apiKey || !apiSecret) {
    return json(res, 503, { safeToRetry: true, error: 'Payment service configuration is incomplete.' });
  }
  const collectionMode = process.env.PAYMENT_COLLECTION_MODE;
  const paymentAccountIdRaw = process.env.B2CCOURTNEY_PAYMENT_ACCOUNT_ID;
  if (!['merchant_account', 'b2c_balance'].includes(collectionMode)) {
    return json(res, 503, { safeToRetry: true, error: 'The payment destination has not been configured.' });
  }
  if (collectionMode === 'merchant_account' && !/^\d+$/.test(paymentAccountIdRaw || '')) {
    return json(res, 503, { safeToRetry: true, error: 'The merchant PayBill/Till account ID is missing or invalid.' });
  }

  const body = getBody(req);
  if (!body) return json(res, 400, { safeToRetry: true, error: 'A JSON request body is required.' });

  const requestId = typeof body.request_id === 'string' ? body.request_id : '';
  if (!REQUEST_ID_RE.test(requestId)) {
    return json(res, 400, { safeToRetry: true, error: 'Invalid payment reference.' });
  }

  const rawPhone = typeof body.phone_number === 'string' ? body.phone_number.trim().replace(/[\s-]/g, '') : '';
  if (!PHONE_RE.test(rawPhone)) {
    return json(res, 400, { safeToRetry: true, error: 'Enter a valid Kenyan M-Pesa phone number.' });
  }
  const phoneNumber = rawPhone.startsWith('0') ? '+254' + rawPhone.slice(1) : rawPhone;

  const packageType = body.package_type;
  const days = packageType === 'daily' ? Number(body.days) : 1;
  if (!['hour', 'daily'].includes(packageType) || !Number.isInteger(days) || days < 1 || days > 365) {
    return json(res, 400, { safeToRetry: true, error: 'Choose a valid package and duration.' });
  }
  const amountKes = packageType === 'hour' ? 15 : days * 42;
  if (!Number.isInteger(amountKes) || amountKes < 1 || amountKes > 70000) {
    return json(res, 400, { safeToRetry: true, error: 'The calculated amount is outside the gateway limit.' });
  }

  const reference = 'CYP' + requestId.slice('cyptech-'.length).replace(/-/g, '').slice(0, 9).toUpperCase();
  const description = packageType === 'hour' ? 'WiFi 1h' : 'WiFi ' + days + 'd';
  const payload = {
    phone_number: phoneNumber,
    amount_kes: amountKes,
    reference,
    description,
  };
  if (collectionMode === 'merchant_account') {
    payload.payment_account_id = Number(paymentAccountIdRaw);
  }

  let upstream;
  try {
    upstream = await fetch(API_BASE + '/v2/b2c/stk', {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'X-API-Secret': apiSecret,
        'Idempotency-Key': requestId,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    // The request may have reached the provider. Preserve this idempotency key and
    // check it with the status endpoint; never generate a replacement automatically.
    return json(res, 202, {
      requestId,
      status: 'pending',
      paymentStatus: 'pending',
      dispatchStatus: 'unknown',
      outcomeUnknown: true,
      error: 'The gateway response was not received. Check this same payment reference before trying again.',
    });
  }

  let result;
  try {
    result = await upstream.json();
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid JSON');
  } catch {
    return json(res, 202, {
      requestId,
      status: 'pending',
      paymentStatus: 'pending',
      dispatchStatus: 'unknown',
      outcomeUnknown: true,
      error: 'The gateway returned an unreadable response. Check this same payment reference before trying again.',
    });
  }

  if (!upstream.ok) {
    const safeToRetry = upstream.status >= 400 && upstream.status < 500 && upstream.status !== 409;
    return json(res, upstream.status, {
      requestId,
      status: typeof result.status === 'string' ? result.status : 'unknown',
      safeToRetry,
      error: typeof result.message === 'string' ? result.message : 'The gateway did not accept the payment request.',
      code: typeof result.code === 'string' ? result.code : undefined,
    });
  }

  const status = typeof result.status === 'string' ? result.status : 'pending';
  return json(res, 200, {
    requestId,
    status,
    paymentStatus: typeof result.paymentStatus === 'string' ? result.paymentStatus : status,
    dispatchStatus: typeof result.dispatchStatus === 'string' ? result.dispatchStatus : 'unknown',
  });
};
