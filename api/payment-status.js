const API_BASE = 'https://pay.courtneytech.space/api';
const REQUEST_ID_RE = /^cyptech-[0-9a-f-]{36}$/;
const ALLOWED_STATUSES = new Set(['pending', 'completed', 'failed', 'cancelled']);

function json(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).json(body);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return json(res, 405, { error: 'Method not allowed.' });
  }

  const requestId = typeof req.query?.request_id === 'string' ? req.query.request_id : '';
  if (!REQUEST_ID_RE.test(requestId)) return json(res, 400, { error: 'Invalid payment reference.' });

  const apiKey = process.env.B2CCOURTNEY_API_KEY;
  const apiSecret = process.env.B2CCOURTNEY_API_SECRET;
  if (!apiKey || !apiSecret) return json(res, 503, { error: 'Payment status is not configured yet.' });

  let upstream;
  try {
    upstream = await fetch(API_BASE + '/v2/b2c/status?request_id=' + encodeURIComponent(requestId), {
      method: 'GET',
      headers: {
        'X-API-Key': apiKey,
        'X-API-Secret': apiSecret,
        'Accept': 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return json(res, 502, { error: 'Could not reach the payment status service. Try again shortly.' });
  }

  let result;
  try {
    result = await upstream.json();
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid JSON');
  } catch {
    return json(res, 502, { error: 'The payment status service returned an unreadable response.' });
  }

  if (!upstream.ok) {
    return json(res, upstream.status, {
      error: typeof result.message === 'string' ? result.message : 'Payment status is not available yet.',
      code: typeof result.code === 'string' ? result.code : undefined,
    });
  }

  const statusValue = String(result.status || result.paymentStatus || 'pending').toLowerCase();
  const status = ALLOWED_STATUSES.has(statusValue) ? statusValue : 'pending';
  return json(res, 200, {
    requestId,
    status,
    paymentStatus: ALLOWED_STATUSES.has(String(result.paymentStatus || '').toLowerCase())
      ? String(result.paymentStatus).toLowerCase()
      : status,
    dispatchStatus: typeof result.dispatchStatus === 'string' ? result.dispatchStatus : 'unknown',
    receipt: typeof result.receipt === 'string' ? result.receipt : null,
    updatedAt: typeof result.updatedAt === 'string' ? result.updatedAt : null,
  });
};
