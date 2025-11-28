// GET /api/files/[id]  and DELETE /api/files/[id] - demo handlers
module.exports = (req, res) => {
  const { id } = req.query || {};
  const demoFiles = {
    '1': { id: 1, filename: 'web_notes_unit1.pdf', original_name: 'Web_Tech_Unit1.pdf', file_url: 'https://arxiv.org/pdf/1706.03762.pdf', semester: 3 },
    '2': { id: 2, filename: 'dsa_questions.pdf', original_name: 'DSA_Questions_2024.pdf', file_url: 'https://arxiv.org/pdf/1807.01697.pdf', semester: 3 }
  };

  if (!id || !demoFiles[id]) return res.status(404).json({ ok: false, message: 'File not found (demo)' });

  if (req.method === 'GET') {
    return res.json({ ok: true, file: demoFiles[id] });
  }

  if (req.method === 'DELETE') {
    return res.json({ ok: true, message: 'File deleted (demo)' });
  }

  return res.status(405).json({ ok: false, message: 'Method not allowed' });
};
