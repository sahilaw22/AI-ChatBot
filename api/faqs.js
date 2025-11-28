// GET /api/faqs - demo FAQ list
module.exports = (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ ok: false, message: 'Method not allowed' });
  const faqs = [
    { id: 1, question: 'How to apply?', answer: 'Visit the admissions office or website. (Demo)' },
    { id: 2, question: 'Hostel facility?', answer: 'Hostels available for outstation students. (Demo)' }
  ];
  res.json({ ok: true, faqs });
};
