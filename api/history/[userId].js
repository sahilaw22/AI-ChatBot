// GET /api/history/:userId and DELETE
module.exports = (req, res) => {
  const { userId } = req.query || {};
  if (!userId) return res.status(400).json({ ok: false, message: 'userId required' });

  if (req.method === 'GET') {
    // Return demo conversation history
    const messages = [
      { role: 'user', content: 'Hi, show timetable', created_at: new Date().toISOString() },
      { role: 'bot', content: 'Here is a demo timetable for CSE Sem 3.', created_at: new Date().toISOString() }
    ];
    return res.json({ ok: true, messages });
  }

  if (req.method === 'DELETE') {
    return res.json({ ok: true, message: 'History cleared (demo)' });
  }

  return res.status(405).json({ ok: false, message: 'Method not allowed' });
};
