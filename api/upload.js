// POST /api/upload - demo: accept upload but return a mock file object
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed' });

  // In a serverless demo we won't parse multipart; just return a mock file response
  const demoFile = {
    ok: true,
    file: {
      id: Math.floor(Math.random() * 10000),
      originalName: 'demo_uploaded_file.pdf',
      filename: 'demo_uploaded_file.pdf',
      file_url: 'https://arxiv.org/pdf/1706.03762.pdf',
      mimetype: 'application/pdf',
      size: 123456
    }
  };

  res.json(demoFile);
};
