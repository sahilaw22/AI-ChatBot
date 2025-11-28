// Demo /api/query - returns canned AI-like responses for demonstration
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed' });
  try {
    const body = req.body || {};
    const text = String(body.text || '').trim();

    if (!text) return res.status(400).json({ ok: false, message: 'Text required' });

    // Simple keyword routing for demo
    if (/timetable|schedule|class timing/i.test(text)) {
      const data = {
        branch: (body.context && body.context.branch) || 'CSE',
        semester: (body.context && body.context.semester) || 1,
        batch: (body.context && body.context.batch) || '2025',
        schedule: [
          { day: 'Monday', periods: [{ time: '09:00-10:00', subject: 'Web Technology' }] },
          { day: 'Tuesday', periods: [{ time: '10:00-11:00', subject: 'Data Structures' }] }
        ]
      };
      return res.json({ ok: true, type: 'timetable', data, message: 'Found a demo timetable.' });
    }

    if (/exam/i.test(text) && /(schedule|date|timing)/i.test(text)) {
      const data = { branch: 'CSE', semester: 3, batch: '2025', exams: [{ subject: 'DSA', date: new Date(Date.now()+7*86400000).toISOString() }] };
      return res.json({ ok: true, type: 'exam', data, message: 'Demo exam schedule provided.' });
    }

    // FAQ keyword
    if (/fee|admission|hostel/i.test(text)) {
      return res.json({ ok: true, message: 'For admissions and fee info, please contact the college administration. This is a demo response.' });
    }

    // Default: friendly canned reply
    const reply = `Sure — here is a short demo reply for: "${text.slice(0,120)}"`;
    return res.json({ ok: true, message: reply });
  } catch (err) {
    console.error('Demo query error', err);
    res.status(500).json({ ok: false, message: 'Demo server error' });
  }
};
