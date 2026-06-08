// Vercel serverless function — proxies Anthropic Messages API.
// Endpoint: POST /api/claude
// Body: { model, max_tokens, messages, system? }
// Reads ANTHROPIC_API_KEY from env var (set in Vercel: Settings → Environment Variables).

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server missing ANTHROPIC_API_KEY env var. Set it in Vercel: Settings → Environment Variables.' });
  }

  const { model, max_tokens, messages, system } = req.body || {};
  if (!model || !messages) {
    return res.status(400).json({ error: 'Missing model or messages' });
  }

  const body = { model, max_tokens: max_tokens || 8192, messages };
  if (system) body.system = system;

  try {
    const r = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body)
    });
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return res.status(r.status).json(data);
  } catch (e) {
    return res.status(502).json({ error: `Upstream error: ${e.message}` });
  }
};
