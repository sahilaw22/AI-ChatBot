// POST /api/profile - demo save (no persistence)
module.exports = (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed' });
  res.json({ ok: true, message: 'Profile saved (demo)' });
};
