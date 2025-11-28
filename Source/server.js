// server.js

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const os = require('os');
const sqlite3 = require('sqlite3').verbose();
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));
const pdfParse = require('pdf-parse');
// Optional OCR for images. If you want OCR enabled, run `npm install tesseract.js`
let tesseractWorker = null;
let tesseractAvailable = false;
try {
  const { createWorker } = require('tesseract.js');
  // create a lazy initializer so we don't block startup
  async function ensureTesseract() {
    if (tesseractWorker) return tesseractWorker;
    tesseractWorker = createWorker();
    await tesseractWorker.load();
    await tesseractWorker.loadLanguage('eng');
    await tesseractWorker.initialize('eng');
    tesseractAvailable = true;
    return tesseractWorker;
  }
  global.__ensureTesseract = ensureTesseract;
} catch (e) {
  console.warn('tesseract.js not installed - image OCR will be disabled. Run `npm install tesseract.js` to enable.');
}

async function performOcr(buffer) {
  try {
    if (!global.__ensureTesseract) return '';
    const worker = await global.__ensureTesseract();
    const { data } = await worker.recognize(buffer);
    return data && data.text ? String(data.text || '').trim() : '';
  } catch (err) {
    console.warn('performOcr failed:', err);
    return '';
  }
}

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// -------------------------
// Configuration from .env
// -------------------------
const PORT = process.env.PORT || 4000 ;
const CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:3000';
let UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'changeme_admin_token';

// -------------------------
// CORS setup
// -------------------------
app.use(cors({
  origin: (origin, cb) => {
    console.log('🛰️ Incoming Origin:', origin);
    const allowedOrigins = [
      process.env.CORS_ORIGIN,
      'http://localhost:5173',
      'http://localhost:3000',
      'http://127.0.0.1:5500' // ✅ Live Server origin
    ];
    if (!origin || allowedOrigins.includes(origin)) cb(null, true);
    else cb(null, true); // dev fallback
  }
}));

// -------------------------
// Ensure upload dir exists (fall back if Program Files is not writable)
// -------------------------
try {
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
} catch (err) {
  console.warn(`⚠️ Unable to create configured UPLOAD_DIR at ${UPLOAD_DIR}:`, err && err.message);
  const fallback = path.join(os.homedir(), 'gcet_uploads');
  console.warn(`Using fallback upload directory: ${fallback}`);
  try {
    if (!fs.existsSync(fallback)) fs.mkdirSync(fallback, { recursive: true });
    UPLOAD_DIR = fallback;
  } catch (err2) {
    console.error('Failed to create fallback upload directory:', err2);
    // As last resort use OS temp dir
    const tmp = path.join(os.tmpdir(), 'gcet_uploads');
    if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
    UPLOAD_DIR = tmp;
  }
}

// -------------------------
// Multer setup
// -------------------------
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safe = Date.now() + '-' + file.originalname.replace(/\s+/g, '_');
    cb(null, safe);
  }
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } }); // 50MB

// -------------------------
// SQLite setup with safe fallback
// -------------------------
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'gcet.sqlite3');
let db;

// Thin wrappers that will call into the currently assigned `db` instance.
const dbRun = (sql, params = []) => new Promise((res, rej) => {
  if (!db) return rej(new Error('Database not initialized'));
  db.run(sql, params, function (err) { if (err) rej(err); else res(this); });
});
const dbGet = (sql, params = []) => new Promise((res, rej) => {
  if (!db) return rej(new Error('Database not initialized'));
  db.get(sql, params, (err, row) => err ? rej(err) : res(row));
});
const dbAll = (sql, params = []) => new Promise((res, rej) => {
  if (!db) return rej(new Error('Database not initialized'));
  db.all(sql, params, (err, rows) => err ? rej(err) : res(rows));
});

function openDatabaseAndInit() {
  // Try to open the file-backed DB first
  try {
    db = new sqlite3.Database(DB_PATH, (err) => {
      if (err) {
        console.error('❌ Database connection error (file DB):', err && err.message);
        console.warn('Falling back to in-memory SQLite database for demo/testing.');
        db = new sqlite3.Database(':memory:', (err2) => {
          if (err2) {
            console.error('❌ In-memory SQLite initialization failed:', err2);
            process.exit(1);
          }
          console.log('✅ Using in-memory SQLite database');
          // Initialize tables on the in-memory DB
          initDb();
        });
      } else {
        console.log('✅ Connected to SQLite database:', DB_PATH);
        initDb();
      }
    });
  } catch (e) {
    console.error('❌ Exception while opening SQLite DB:', e && e.message);
    console.warn('Attempting to use in-memory database instead.');
    db = new sqlite3.Database(':memory:', (err) => {
      if (err) {
        console.error('❌ In-memory SQLite initialization failed:', err);
        process.exit(1);
      }
      console.log('✅ Using in-memory SQLite database');
      initDb();
    });
  }
}

// -------------------------
// Init DB tables
// -------------------------
async function initDb() {
  try {
    await dbRun(`CREATE TABLE IF NOT EXISTS profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, branch TEXT, semester INTEGER, batch TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
    await dbRun(`CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, role TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
    await dbRun(`CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY AUTOINCREMENT, filename TEXT, original_name TEXT, file_url TEXT, semester INTEGER, uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
    await dbRun(`CREATE TABLE IF NOT EXISTS faq (id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT, answer TEXT)`);
    await dbRun(`CREATE TABLE IF NOT EXISTS timetables (id INTEGER PRIMARY KEY AUTOINCREMENT, branch TEXT, semester INTEGER, batch TEXT, payload TEXT)`);
    await dbRun(`CREATE TABLE IF NOT EXISTS exams (id INTEGER PRIMARY KEY AUTOINCREMENT, branch TEXT, semester INTEGER, batch TEXT, payload TEXT)`);
    console.log('✅ Database tables initialized');
  } catch (err) {
    console.error('❌ Database initialization error:', err);
    process.exit(1);
  }
}

// Open DB and initialize tables (will fall back to in-memory DB if file DB can't be used)
openDatabaseAndInit();

app.use('/uploads', express.static(UPLOAD_DIR));

// -------------------------
// Helper functions
// -------------------------
function nowIso() {
  return (new Date()).toISOString();
}

// Format a reply to be user-friendly and ChatGPT-like.
// If GEMINI is available, use it to rewrite; otherwise apply simple local formatting.
async function formatReply(rawText, userContext = {}) {
  const clean = String(rawText || '').trim();
  if (!clean) return '';

  // If Gemini available, ask it to rewrite the text in a friendly ChatGPT style
  if (process.env.GEMINI_API_KEY) {
    try {
      const prompt = `Rewrite the following reply to be concise, friendly, and well-formatted like ChatGPT. Keep it short (2-4 sentences), use 1 emoji max, and add a short helpful closing question. Reply in plain text only.\n\n${clean}`;
      const rewritten = await callGeminiChat(prompt, { userName: userContext.userName || 'Student' }, []);
      if (rewritten && rewritten.trim()) return rewritten.trim();
    } catch (e) {
      console.warn('formatReply: Gemini rewrite failed, falling back to local formatting', e);
    }
  }

  // Local formatting fallback: ensure greeting, short paragraphs and final question.
  // Split into sentences and join into 2 short sentences per paragraph.
  const sentences = clean.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);
  const paragraphs = [];
  for (let i = 0; i < sentences.length; i += 2) {
    paragraphs.push((sentences[i] || '') + (sentences[i + 1] ? ' ' + sentences[i + 1] : ''));
  }
  let out = '';
  out += `Hey! 👋\n\n`;
  out += paragraphs.slice(0, 3).join('\n\n');
  out += `\n\nWant to know more about this?`;
  return out;
}

// ✅ Build system prompt with context
function buildSystemPrompt(userContext) {
  const { branch = 'Not specified', semester = 'Not specified', batch = 'Not specified', userName = 'Student' } = userContext;
  
  return `You are GCET Jammu Assistant - helpful buddy for students.

Student: ${userName} | ${branch} | Sem ${semester} | Batch ${batch}

GCET = Govt college in Chak Bhalwal, Jammu (J&K)
Branches: CSE, ECE, ME, CE, EE
Admission: JEE Main & JKCET

HOW TO TALK:
- Short answers (2-3 sentences)
- Talk like a human, not a robot
- Use simple, easy words
- 1 emoji max 😊
- Add blank lines between ideas

EXAMPLES:
Bad: "I am delighted to provide information..."
Good: "Sure! Here's what you need..."

Bad: Long paragraphs
Good: Short lines with spaces

FORMAT:
Hey! 👋

Quick answer here.

Extra details if needed.

Want to know more?

Now respond:`;
}

// ✅ Enhanced Gemini helper with conversation history
async function callGeminiChat(userMessage, userContext = {}, conversationHistory = []) {
  if (!process.env.GEMINI_API_KEY) {
    console.warn('Gemini API key not configured; skipping Gemini calls.');
    throw new Error('Gemini API key not configured');
  }

  // Simple in-process cooldown to avoid hammering the Gemini API after a quota error.
  if (global.__geminiCooldownUntil && Date.now() < global.__geminiCooldownUntil) {
    const wait = Math.ceil((global.__geminiCooldownUntil - Date.now()) / 1000);
    const msg = `Gemini temporarily disabled due to rate limits. Retry after ${wait}s.`;
    console.warn(msg);
    throw new Error(msg);
  }

  console.log("💬 Calling Gemini with message:", userMessage);
  console.log("➡️ Attempting to fetch from Gemini API...");

  const GEMINI_URL = process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1/models/gemini-2.5-flash:generateContent';

  // Build the full prompt with system context
  const systemPrompt = buildSystemPrompt(userContext);
  
  // Combine system prompt with conversation history
  const contents = [
    {
      role: "user",
      parts: [{ text: systemPrompt }]
    },
    {
      role: "model",
      parts: [{ text: "I understand. I'm GCET College Assistant, ready to help students with any questions about academics, college life, technical topics, or general conversation. How can I assist you today?" }]
    }
  ];

  // Add recent conversation history (last 5 messages for context)
  const recentHistory = conversationHistory.slice(-5);
  recentHistory.forEach(msg => {
    if (msg.role === 'user') {
      contents.push({
        role: "user",
        parts: [{ text: msg.content }]
      });
    } else if (msg.role === 'bot') {
      contents.push({
        role: "model",
        parts: [{ text: msg.content }]
      });
    }
  });

  // Add current user message
  contents.push({
    role: "user",
    parts: [{ text: userMessage }]
  });

  const payload = {
    contents: contents,
    generationConfig: {
      temperature: 0.7,
      topK: 40,
      topP: 0.95,
      maxOutputTokens: 1024,
    }
  };

  // Create an AbortController to handle timeouts manually
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000); // 15 second timeout

  try {
    const res = await fetch(`${GEMINI_URL}?key=${process.env.GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    console.log(`✅ Received response from Gemini with status: ${res.status}`);

    if (!res.ok) {
      // Try to parse JSON body to detect rate-limit RetryInfo
      let bodyText = await res.text();
      let parsed = null;
      try { parsed = JSON.parse(bodyText); } catch (e) { /* ignore */ }

      // If there's a RetryInfo detail, set cooldown
      try {
        const details = parsed?.error?.details || [];
        for (const d of details) {
          if (d['@type'] && d['@type'].includes('RetryInfo') && d.retryDelay) {
            // retryDelay might be a string like '35s' or an object { seconds: 35 }
            let seconds = 0;
            if (typeof d.retryDelay === 'string') {
              const m = d.retryDelay.match(/(\d+)(?:\.\d+)?s/);
              if (m) seconds = parseInt(m[1], 10);
            } else if (d.retryDelay && (d.retryDelay.seconds || d.retryDelay.seconds === 0)) {
              seconds = parseInt(d.retryDelay.seconds, 10) || 0;
            }
            if (seconds > 0) {
              global.__geminiCooldownUntil = Date.now() + (seconds * 1000);
              console.warn(`Gemini API rate limit detected. Cooling off for ${seconds}s.`);
            }
          }
        }
      } catch (ex) {
        console.warn('Failed to parse Gemini RetryInfo:', ex && ex.message);
      }

      // Finally throw with body for logging upstream
      throw new Error(`Gemini API error: ${res.status} ${bodyText}`);
    }

    const data = await res.json();
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'No valid response.';
    console.log("💡 Extracted Gemini reply:", reply);

    return reply.trim();
  } catch (networkError) {
    clearTimeout(timeoutId);
    if (networkError.name === 'AbortError') {
      console.error("❌ Gemini API request timed out after 15 seconds.");
    } else {
      console.error("❌ Network or fetch error connecting to Gemini:", networkError);
    }
    throw networkError;
  }
}


// -------------------------
// API Endpoints
// -------------------------
app.get('/api/health', (req, res) => res.json({ ok: true, now: nowIso() }));

app.post('/api/query', async (req, res) => {
  try {
    const { text = '', context = {}, userId = 'guest' } = req.body;
    const lower = text.toLowerCase().trim();

    // Validate input
    if (!text || text.trim() === '') {
      return res.status(400).json({ ok: false, message: 'Message text is required' });
    }

    // Save user message to database
    await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'user', ?)`, [userId, text]);

    // Get conversation history for context (last 10 messages)
    const history = await dbAll(
      `SELECT role, content FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 10`,
      [userId]
    );
    const conversationHistory = history.reverse(); // Oldest to newest

    // Enhanced parsing helper: extract branch and semester from user text (case-insensitive)
    function parseBranchSemester(inputText) {
      const b = inputText.match(/\b(cse|ece|me|ce|ee)\b/i);
      const semMatch = inputText.match(/\b(?:sem(?:ester)?\s*|s\.?\s*)([1-8])\b/i) || inputText.match(/\b([1-8])(?:st|nd|rd|th)?\s*semester\b/i) || inputText.match(/\bsem(?:ester)?\s*([1-8])\b/i);
      const branch = b ? b[1].toUpperCase() : null;
      const semester = semMatch ? parseInt(semMatch[1], 10) : null;
      return { branch, semester };
    }

    // Check for specific data queries first (timetables, exams)
    if (/timetable|schedule|class timing/i.test(text)) {
      const parsed = parseBranchSemester(text);
      const branch = parsed.branch || context.branch || 'CSE';
      const semester = parsed.semester || context.semester || 1;
      const batch = context.batch || '2025';
      const row = await dbGet(
        `SELECT payload FROM timetables WHERE branch = ? AND semester = ? AND batch = ?`,
        [branch, semester, batch]
      );
      
      if (row && row.payload) {
        const data = JSON.parse(row.payload);
        const rawMessage = `Here's the timetable for ${branch} Semester ${semester}, Batch ${batch}`;
        const message = await formatReply(rawMessage, context);
        await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, message]);
        return res.json({ ok: true, type: 'timetable', data, message });
      } else {
        // Try a more relaxed search: any timetable for branch+semester ignoring batch
        const alt = await dbGet(`SELECT payload FROM timetables WHERE branch = ? AND semester = ? ORDER BY id DESC LIMIT 1`, [branch, semester]);
        if (alt && alt.payload) {
          const data = JSON.parse(alt.payload);
          const rawMessage = `Here's a timetable I found for ${branch} Semester ${semester}`;
          const message = await formatReply(rawMessage, context);
          await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, message]);
          return res.json({ ok: true, type: 'timetable', data, message });
        }

        // No timetable in DB, let AI handle it
        const rawMessage = `I don't have the specific timetable data for ${branch} Semester ${semester} in my database yet. I can help with general schedule guidance or contact details for the college administration.`;
        const aiMessage = await formatReply(rawMessage, context);
        await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, aiMessage]);
        return res.json({ ok: true, message: aiMessage, type: 'text' });
      }
    }

    // Check for exam schedule queries
    if (/exam/i.test(text) && /(schedule|date|timing)/i.test(text)) {
      const parsed = parseBranchSemester(text);
      const branch = parsed.branch || context.branch || 'CSE';
      const semester = parsed.semester || context.semester || 1;
      const batch = context.batch || '2025';
      const row = await dbGet(
        `SELECT payload FROM exams WHERE branch = ? AND semester = ? AND batch = ?`,
        [branch, semester, batch]
      );
      
      if (row && row.payload) {
        const data = JSON.parse(row.payload);
        const rawMessage = `Here's the exam schedule for ${branch} Semester ${semester}, Batch ${batch}`;
        const message = await formatReply(rawMessage, context);
        await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, message]);
        return res.json({ ok: true, type: 'exam', data, message });
      } else {
        const alt = await dbGet(`SELECT payload FROM exams WHERE branch = ? AND semester = ? ORDER BY id DESC LIMIT 1`, [branch, semester]);
        if (alt && alt.payload) {
          const data = JSON.parse(alt.payload);
          const rawMessage = `Here's an exam schedule I found for ${branch} Semester ${semester}`;
          const message = await formatReply(rawMessage, context);
          await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, message]);
          return res.json({ ok: true, type: 'exam', data, message });
        }
      }
    }

    // Check FAQ database for quick answers
    const faqRow = await dbGet(
      `SELECT answer FROM faq WHERE LOWER(question) LIKE ?`,
      [`%${lower}%`]
    );
    
    if (faqRow && faqRow.answer) {
      const formatted = await formatReply(faqRow.answer, context);
      await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, formatted]);
      return res.json({ ok: true, message: formatted, type: 'text', source: 'faq' });
    }

    // ✅ Use enhanced Gemini AI with context and conversation history
    if (process.env.GEMINI_API_KEY) {
      try {
        const aiResp = await callGeminiChat(text, context, conversationHistory);
        const formatted = await formatReply(aiResp, context);
        await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, formatted]);
        return res.json({ ok: true, message: formatted, type: 'text' });
      } catch (err) {
        console.error('Gemini call failed:', err);
        const fallback = "I apologize, but I'm having trouble connecting to my AI service right now. Please try again in a moment, or feel free to ask a different question! 😊";
        const formatted = await formatReply(fallback, context);
        await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, formatted]);
        return res.json({ ok: true, message: formatted, type: 'text' });
      }
    } else {
      const help = "AI is not configured. Please contact the administrator to set up the GEMINI_API_KEY.";
      const formatted = await formatReply(help, context);
      await dbRun(`INSERT INTO messages (user_id, role, content) VALUES (?, 'bot', ?)`, [userId, formatted]);
      return res.json({ ok: true, message: formatted, type: 'text' });
    }

  } catch (err) {
    console.error('Query endpoint error:', err);
    res.status(500).json({ ok: false, message: 'Server error. Please try again later.' });
  }
});

// -------------------------
// Additional Helper Endpoints
// -------------------------

// Get conversation history for a user
app.get('/api/history/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const limit = parseInt(req.query.limit) || 50;
    
    const messages = await dbAll(
      `SELECT role, content, created_at FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?`,
      [userId, limit]
    );
    
    res.json({ ok: true, messages: messages.reverse() });
  } catch (err) {
    console.error('History fetch error:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch history' });
  }
});

// Clear conversation history for a user
app.delete('/api/history/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    await dbRun(`DELETE FROM messages WHERE user_id = ?`, [userId]);
    res.json({ ok: true, message: 'History cleared successfully' });
  } catch (err) {
    console.error('History clear error:', err);
    res.status(500).json({ ok: false, message: 'Failed to clear history' });
  }
});

// Add FAQ (requires admin token)
app.post('/api/admin/faq', async (req, res) => {
  try {
    const { question, answer } = req.body;
    const token = req.headers.authorization || req.query.token;
    
    if (token !== `Bearer ${ADMIN_TOKEN}` && token !== ADMIN_TOKEN) {
      return res.status(401).json({ ok: false, message: 'Unauthorized' });
    }
    
    if (!question || !answer) {
      return res.status(400).json({ ok: false, message: 'Question and answer are required' });
    }
    
    await dbRun(`INSERT INTO faq (question, answer) VALUES (?, ?)`, [question, answer]);
    res.json({ ok: true, message: 'FAQ added successfully' });
  } catch (err) {
    console.error('FAQ add error:', err);
    res.status(500).json({ ok: false, message: 'Failed to add FAQ' });
  }
});

// Get all FAQs
app.get('/api/faqs', async (req, res) => {
  try {
    const faqs = await dbAll(`SELECT id, question, answer FROM faq ORDER BY id DESC`);
    res.json({ ok: true, faqs });
  } catch (err) {
    console.error('FAQ fetch error:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch FAQs' });
  }
});

// Save user profile/context
app.post('/api/profile', async (req, res) => {
  try {
    const { userId, branch, semester, batch } = req.body;
    
    if (!userId) {
      return res.status(400).json({ ok: false, message: 'userId is required' });
    }
    
    // Check if profile exists
    const existing = await dbGet(`SELECT id FROM profiles WHERE user_id = ?`, [userId]);
    
    if (existing) {
      // Update existing profile
      await dbRun(
        `UPDATE profiles SET branch = ?, semester = ?, batch = ? WHERE user_id = ?`,
        [branch, semester, batch, userId]
      );
    } else {
      // Create new profile
      await dbRun(
        `INSERT INTO profiles (user_id, branch, semester, batch) VALUES (?, ?, ?, ?)`,
        [userId, branch, semester, batch]
      );
    }
    
    res.json({ ok: true, message: 'Profile saved successfully' });
  } catch (err) {
    console.error('Profile save error:', err);
    res.status(500).json({ ok: false, message: 'Failed to save profile' });
  }
});

// Get user profile
app.get('/api/profile/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const profile = await dbGet(
      `SELECT branch, semester, batch, created_at FROM profiles WHERE user_id = ?`,
      [userId]
    );
    
    if (profile) {
      res.json({ ok: true, profile });
    } else {
      res.json({ ok: true, profile: null });
    }
  } catch (err) {
    console.error('Profile fetch error:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch profile' });
  }
});

// -------------------------
// File Upload Endpoints
// -------------------------

// Upload single file
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ ok: false, message: 'No file uploaded' });
    }

    const { originalname, filename, mimetype, size, path: filePath } = req.file;
    const { semester, branch, description, userId } = req.body;

    // Generate file URL
    const fileUrl = `/uploads/${filename}`;

    // Save file metadata to database
    await dbRun(
      `INSERT INTO files (filename, original_name, file_url, semester, uploaded_at) VALUES (?, ?, ?, ?, ?)`,
      [filename, originalname, fileUrl, semester || null, nowIso()]
    );

    console.log(`✅ File uploaded: ${originalname} -> ${filename}`);

    res.json({
      ok: true,
      message: 'File uploaded successfully',
      file: {
        originalName: originalname,
        filename,
        fileUrl,
        mimetype,
        size,
        semester
      }
    });
  } catch (err) {
    console.error('File upload error:', err);
    res.status(500).json({ ok: false, message: 'File upload failed' });
  }
});

// Upload multiple files
app.post('/api/upload-multiple', upload.array('files', 10), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ ok: false, message: 'No files uploaded' });
    }

    const { semester, branch } = req.body;
    const uploadedFiles = [];

    for (const file of req.files) {
      const { originalname, filename, mimetype, size } = file;
      const fileUrl = `/uploads/${filename}`;

      // Save to database
      await dbRun(
        `INSERT INTO files (filename, original_name, file_url, semester, uploaded_at) VALUES (?, ?, ?, ?, ?)`,
        [filename, originalname, fileUrl, semester || null, nowIso()]
      );

      uploadedFiles.push({
        originalName: originalname,
        filename,
        fileUrl,
        mimetype,
        size
      });
    }

    console.log(`✅ ${uploadedFiles.length} files uploaded successfully`);

    res.json({
      ok: true,
      message: `${uploadedFiles.length} files uploaded successfully`,
      files: uploadedFiles
    });
  } catch (err) {
    console.error('Multiple file upload error:', err);
    res.status(500).json({ ok: false, message: 'File upload failed' });
  }
});

// Get all uploaded files
app.get('/api/files', async (req, res) => {
  try {
    const { semester, limit = 50 } = req.query;
    
    let query = 'SELECT * FROM files';
    let params = [];
    
    if (semester) {
      query += ' WHERE semester = ?';
      params.push(semester);
    }
    
    query += ' ORDER BY id DESC LIMIT ?';
    params.push(parseInt(limit));
    
    const files = await dbAll(query, params);
    res.json({ ok: true, files });
  } catch (err) {
    console.error('Files fetch error:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch files' });
  }
});

// Get specific file info
app.get('/api/files/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const file = await dbGet('SELECT * FROM files WHERE id = ?', [id]);
    
    if (file) {
      res.json({ ok: true, file });
    } else {
      res.status(404).json({ ok: false, message: 'File not found' });
    }
  } catch (err) {
    console.error('File fetch error:', err);
    res.status(500).json({ ok: false, message: 'Failed to fetch file' });
  }
});

// Delete file
app.delete('/api/files/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const file = await dbGet('SELECT * FROM files WHERE id = ?', [id]);
    
    if (!file) {
      return res.status(404).json({ ok: false, message: 'File not found' });
    }

    // Delete physical file
    const filePath = path.join(UPLOAD_DIR, file.filename);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    // Delete from database
    await dbRun('DELETE FROM files WHERE id = ?', [id]);

    console.log(`✅ File deleted: ${file.original_name}`);
    res.json({ ok: true, message: 'File deleted successfully' });
  } catch (err) {
    console.error('File delete error:', err);
    res.status(500).json({ ok: false, message: 'Failed to delete file' });
  }
});

// -------------------------
// Transcription & File Processing (mock / lightweight)
// -------------------------

// Simple transcription endpoint. Accepts JSON { url } or multipart form with 'file'.
// This is a lightweight/mock transcription service. Replace with a real STT provider
// (Whisper/OpenAI, Google Speech-to-Text, etc.) for production accuracy.
app.post('/api/transcribe', upload.single('file'), async (req, res) => {
  try {
    // If a URL was provided, return a mock transcript referencing the URL
    if (req.body && req.body.url) {
      const url = req.body.url;
      // For now return a mocked transcript. A production implementation should
      // fetch the file and call a speech-to-text service here.
      return res.json({ ok: true, transcript: `Transcription (mock) for ${url}` });
    }

    // If a file was uploaded, return a mock transcript for the uploaded file
    if (req.file) {
      const name = req.file.originalname || req.file.filename;
      return res.json({ ok: true, transcript: `Transcription (mock) for uploaded file ${name}` });
    }

    return res.status(400).json({ ok: false, message: 'No `url` or file provided for transcription' });
  } catch (err) {
    console.error('Transcribe endpoint error:', err);
    res.status(500).json({ ok: false, message: 'Transcription failed' });
  }
});

// Process uploaded file: extract text from known file types (PDF) and optionally
// call the AI to summarize or return structured data. This endpoint looks up
// files saved via /api/upload (by id or file_url) and returns a helpful response.
app.post('/api/process-file', async (req, res) => {
  try {
    const { file_id, file_url, filename } = req.body || {};

    // Helper to return a summarized response (mock or AI-driven)
    const summarizeText = async (text, meta = {}) => {
      // If Gemini is configured, ask the model for a short summary
      if (process.env.GEMINI_API_KEY) {
        try {
          const prompt = `Summarize the following document in 2-3 short sentences.\n\n${text.slice(0, 2000)}`;
          const aiResp = await callGeminiChat(prompt, { userName: 'FileProcessor' }, []);
          return { ok: true, message: aiResp, type: 'text' };
        } catch (e) {
          console.warn('AI summarization failed, returning raw text snippet', e);
        }
      }

      // Fallback: return a short snippet of the extracted text
      const snippet = (text || '').replace(/\s+/g, ' ').trim().slice(0, 800);
      const message = snippet ? `Extracted text (preview): ${snippet}...` : 'No text could be extracted from the file.';
      return { ok: true, message, type: 'text' };
    };

    // If client supplied a URL, try to fetch and process it
    if (file_url) {
      // If the url points to an internal upload, normalize
      let fullUrl = file_url;
      if (file_url.startsWith('/uploads/')) {
        fullUrl = `http://localhost:${PORT}${file_url}`;
      }

      // Try to fetch the resource
      const fetched = await fetch(fullUrl);
      if (!fetched.ok) return res.status(400).json({ ok: false, message: 'Failed to fetch remote file' });

      const contentType = fetched.headers.get('content-type') || '';
      const buffer = await fetched.arrayBuffer();
      const buf = Buffer.from(buffer);

      // If PDF, extract text
      if (contentType.includes('pdf') || (filename && filename.toLowerCase().endsWith('.pdf'))) {
        try {
          const data = await pdfParse(buf);
          return res.json(await summarizeText(data.text || '', { filename }));
        } catch (err) {
          console.error('PDF parse error for url:', err);
          return res.status(500).json({ ok: false, message: 'Failed to extract PDF text' });
        }
      }

      // If plain text, just summarize the text content
      if (contentType.includes('text') || (filename && filename.toLowerCase().endsWith('.txt'))) {
        try {
          const text = buf.toString('utf8');
          return res.json(await summarizeText(text || '', { filename }));
        } catch (err) {
          console.error('Text parse error for url:', err);
          return res.status(500).json({ ok: false, message: 'Failed to extract text' });
        }
      }

      // If image, attempt OCR -> summarize
      if (contentType.includes('image') || (filename && /\.(jpg|jpeg|png|webp|bmp|tiff|gif)$/i.test(filename))) {
        try {
          const ocrText = await performOcr(buf);
          if (ocrText && ocrText.length > 20) {
            return res.json(await summarizeText(ocrText, { filename }));
          }

          // If OCR returned nothing useful, and Gemini is available, ask AI to describe the image generically
          if (process.env.GEMINI_API_KEY) {
            try {
              const prompt = `Describe the contents of this image and extract any readable text. If no text, give a short description. (Image uploaded: ${filename || 'unknown'})`;
              const aiResp = await callGeminiChat(prompt, { userName: 'ImageProcessor' }, []);
              return res.json({ ok: true, message: aiResp, type: 'text' });
            } catch (e) {
              console.warn('Gemini image describe failed', e);
            }
          }

          // Fallback: return the OCR snippet even if small
          return res.json({ ok: true, message: ocrText ? `Image OCR: ${ocrText.slice(0, 800)}...` : 'No readable text found in image.', type: 'text' });
        } catch (err) {
          console.error('Image OCR error for url:', err);
          return res.status(500).json({ ok: false, message: 'Failed to process image' });
        }
      }

      // Unknown content type — respond with a generic message
      return res.json({ ok: true, message: 'File received but no specialized processor available.', type: 'text' });
    }

    // If file_id provided, look up DB record
    if (file_id) {
      const fileRow = await dbGet('SELECT * FROM files WHERE id = ?', [file_id]);
      if (!fileRow) return res.status(404).json({ ok: false, message: 'File not found' });

      const filePath = path.join(UPLOAD_DIR, fileRow.filename);
      if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, message: 'File not found on disk' });

      // If it's a PDF, parse it
      if (fileRow.original_name && fileRow.original_name.toLowerCase().endsWith('.pdf')) {
        try {
          const dataBuffer = fs.readFileSync(filePath);
          const data = await pdfParse(dataBuffer);
          return res.json(await summarizeText(data.text || '', { filename: fileRow.original_name }));
        } catch (err) {
          console.error('PDF parse error for file_id:', err);
          return res.status(500).json({ ok: false, message: 'Failed to extract PDF text' });
        }
      }

      // If image by extension, attempt OCR
      if (fileRow.original_name && /\.(jpg|jpeg|png|webp|bmp|tiff|gif)$/i.test(fileRow.original_name)) {
        try {
          const dataBuffer = fs.readFileSync(filePath);
          const ocrText = await performOcr(dataBuffer);
          if (ocrText && ocrText.length > 20) {
            return res.json(await summarizeText(ocrText || '', { filename: fileRow.original_name }));
          }

          if (process.env.GEMINI_API_KEY) {
            try {
              const prompt = `Describe the contents of this image and extract any readable text. If no text, give a short description. (Image file: ${fileRow.original_name})`;
              const aiResp = await callGeminiChat(prompt, { userName: 'ImageProcessor' }, []);
              return res.json({ ok: true, message: aiResp, type: 'text' });
            } catch (e) {
              console.warn('Gemini image describe failed', e);
            }
          }

          return res.json({ ok: true, message: ocrText ? `Image OCR: ${ocrText.slice(0, 800)}...` : `File ${fileRow.original_name} uploaded. No readable text found.`, type: 'text' });
        } catch (err) {
          console.error('Image OCR error for file_id:', err);
          return res.status(500).json({ ok: false, message: 'Failed to process image' });
        }
      }

      // Otherwise return basic metadata
      return res.json({ ok: true, message: `File ${fileRow.original_name} is available. No processor configured for this type.` });
    }

    return res.status(400).json({ ok: false, message: 'No file_id or file_url provided' });
  } catch (err) {
    console.error('process-file error:', err);
    res.status(500).json({ ok: false, message: 'Processing failed' });
  }
});

// Search files by name
app.get('/api/files/search/:query', async (req, res) => {
  try {
    const { query } = req.params;
    const files = await dbAll(
      'SELECT * FROM files WHERE original_name LIKE ? ORDER BY id DESC LIMIT 50',
      [`%${query}%`]
    );
    
    res.json({ ok: true, files, count: files.length });
  } catch (err) {
    console.error('File search error:', err);
    res.status(500).json({ ok: false, message: 'File search failed' });
  }
});

// -------------------------
// Error Handlers
// -------------------------
process.on('uncaughtException', (err) => {
  console.error('❌ Uncaught Exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
  // Keep the process alive. Exiting on unhandled rejections caused the
  // server to shut down when external AI endpoints were temporarily
  // unreachable (DNS/network errors). Log the error so operators can
  // investigate and fix the root cause, but don't exit the process.
});

// Keep the process alive
process.stdin.resume();

// -------------------------
// Start server
// -------------------------
const server = app.listen(PORT, () => {
  console.log(`✅ GCET backend listening on http://localhost:${PORT}`);
  console.log(`CORS_ORIGIN: ${CORS_ORIGIN}`);
  if (!process.env.GEMINI_API_KEY) console.log('⚠️  Gemini not configured. Set GEMINI_API_KEY in .env to enable AI.');
});

server.on('error', (err) => {
  console.error('❌ Server error:', err);
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Please stop the other process or change the PORT in .env`);
    process.exit(1);
  }
});
