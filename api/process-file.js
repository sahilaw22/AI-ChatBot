// POST /api/process-file - demo summarization / image describe
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed' });

  // Read incoming payload if any
  const { file_id, file_url, filename } = req.body || {};

  // Return a demo summary
  const summary = `Demo summary for ${filename || file_url || 'uploaded file'}: This document contains important course notes and examples. (Demo)`;
  return res.json({ ok: true, message: summary, type: 'text' });
};
