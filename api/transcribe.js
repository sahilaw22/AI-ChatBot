// POST /api/transcribe - demo transcription
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed' });

  // For demo, return a canned transcript
  const transcript = 'This is a demo transcription of the audio. (Demo)';
  res.json({ ok: true, transcript });
};
