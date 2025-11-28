// GET /api/files - return a demo list of uploaded files
module.exports = (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ ok: false, message: 'Method not allowed' });

  const demoFiles = [
    { id: 1, filename: 'web_notes_unit1.pdf', original_name: 'Web_Tech_Unit1.pdf', file_url: 'https://arxiv.org/pdf/1706.03762.pdf', semester: 3, uploaded_at: new Date().toISOString() },
    { id: 2, filename: 'dsa_questions.pdf', original_name: 'DSA_Questions_2024.pdf', file_url: 'https://arxiv.org/pdf/1807.01697.pdf', semester: 3, uploaded_at: new Date().toISOString() }
  ];

  res.json({ ok: true, files: demoFiles, count: demoFiles.length });
};
