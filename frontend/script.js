// ============================================================================
// GCET College Assistant - Main JavaScript
// ============================================================================
// This file handles all the chatbot interactions, UI updates, and data storage
// for the GCET College Assistant app.

// ----------------------------------------------------------------------------
// Configuration & Constants
// ----------------------------------------------------------------------------

// Backend API endpoint (runtime-configurable).
// In Vercel (or when hosting frontend and serverless functions together) we
// use same-origin `/api` by default. If you want to point to an external
// backend, set `window.__API_BASE__` to its root (no trailing slash).
let API_ROOT = (typeof window !== 'undefined' && typeof window.__API_BASE__ !== 'undefined')
  ? String(window.__API_BASE__).replace(/\/$/, '')
  : '';
let API_BASE = (API_ROOT ? API_ROOT : '') + '/api';

// Resolve the best API base at runtime. This helps when the frontend is
// served from a static server (different origin) but the backend runs on
// localhost:4000 during development. We probe `/api/health` and fall back to
// common local backend addresses if needed.
async function resolveApiBase() {
  const candidates = [];
  // Prefer same-origin `/api` when no explicit API_ROOT provided
  if (!API_ROOT) candidates.push('/api');
  // Allow explicit runtime override
  if (API_ROOT) candidates.push(API_ROOT + '/api');
  // Common local dev fallbacks
  candidates.push('http://localhost:4000/api');
  candidates.push('http://127.0.0.1:4000/api');

  const timeoutMs = 2500;
  for (const c of candidates) {
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(c.replace(/\/$/, '') + '/health', { signal: controller.signal });
      clearTimeout(id);
      if (res && res.ok) {
        API_BASE = c.replace(/\/$/, '');
        // ensure API_BASE ends with '/api'
        if (!API_BASE.endsWith('/api')) API_BASE = API_BASE.replace(/\/$/, '') + '/api';
        API_ROOT = API_BASE.replace(/\/api\/?$/, '');
        console.info('Resolved API base to', API_BASE);
        return API_BASE;
      }
    } catch (e) {
      // ignore and try next candidate
    }
  }
  // If none responded, keep default same-origin '/api'
  API_BASE = (API_ROOT ? API_ROOT : '') + '/api';
  console.warn('Could not reach API health; using', API_BASE);
  return API_BASE;
}

// Key used to save/load theme preference from browser storage
const THEME_KEY = 'gcet_theme';

// SVG icons for light/dark mode toggle button
// We store these as strings so we can easily swap them when theme changes
const MODE_ICONS = {
  // Moon icon shows in light mode (click to switch to dark)
  light: `
    <svg class="mode-sketch mode-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M13.6 4.2a7.2 7.2 0 1 0 6.2 10.7 5.6 5.6 0 0 1-6.2-10.7z"></path>
      <path d="M9.2 4.8c.5 1.4 1.3 2 2.7 2.6"></path>
      <path d="M10.1 18.4c-.9.3-1.6.2-2.4-.2"></path>
    </svg>
  `,
  // Sun icon shows in dark mode (click to switch to light)
  dark: `
    <svg class="mode-sketch mode-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4.2"></circle>
      <path d="M12 3.3v2.3M12 18.4v2.3M4.8 4.8l1.7 1.7M17.5 17.5l1.7 1.7M3.3 12h2.3M18.4 12h2.3M4.8 19.2l1.7-1.7M17.5 6.5l1.7-1.7"></path>
    </svg>
  `
};

// ----------------------------------------------------------------------------
// Global State Variables
// ----------------------------------------------------------------------------
// These variables track the current state of the app

let userContext = {};         // Stores student info: branch, semester, batch
let chatHistory = [];         // Array of all chat messages (saved to localStorage)
let pendingQueries = [];      // Queue of user queries made while offline
let recognition = null;       // Web Speech API object for voice input
let isListening = false;      // True when microphone is actively listening
let voiceHideTimeout = null;  // Timer to auto-hide voice status popup
let typingNode = null;        // Reference to the "bot is typing..." animation element
let uploadedDoc = null;       // Currently uploaded PDF file (if any)
let isSheetCollapsed = false; // True when bottom sheet is minimized

// ----------------------------------------------------------------------------
// Lightweight in-memory response cache (avoid repeated identical prompts)
// Entries: key -> { ts: Number, payload: Object }
// Key is computed from text + simple context (branch/semester/userId) to reduce collisions.
const RESPONSE_CACHE = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const CACHE_MAX_ENTRIES = 200;

function makeCacheKey(text, context = {}) {
  try {
    const k = `${(text || '').trim()}|${context.branch||''}|${context.semester||''}|${getUserId()}`;
    return k;
  } catch (e) { return String(text || ''); }
}

function cacheSet(key, payload) {
  // simple LRU-ish eviction: if over limit, remove oldest
  if (RESPONSE_CACHE.size >= CACHE_MAX_ENTRIES) {
    const first = RESPONSE_CACHE.keys().next().value;
    if (first) RESPONSE_CACHE.delete(first);
  }
  RESPONSE_CACHE.set(key, { ts: Date.now(), payload });
}

function cacheGet(key) {
  const e = RESPONSE_CACHE.get(key);
  if (!e) return null;
  if ((Date.now() - e.ts) > CACHE_TTL_MS) {
    RESPONSE_CACHE.delete(key);
    return null;
  }
  return e.payload;
}

// ----------------------------------------------------------------------------
// App Initialization
// ----------------------------------------------------------------------------
// This runs automatically when the page finishes loading

document.addEventListener('DOMContentLoaded', initApp);

async function initApp() {
  // Resolve API base (attempt same-origin, then localhost fallbacks)
  await resolveApiBase();

  // Step 1: Apply saved theme (light or dark mode)
  const savedTheme = localStorage.getItem(THEME_KEY) || 'light';
  applyTheme(savedTheme);
  
  // Step 2: Set up theme toggle button
  const modeToggle = document.getElementById('modeToggle');
  if (modeToggle) {
    modeToggle.addEventListener('click', toggleTheme);
  }
  
  // Step 3: Load user's profile (branch, semester, batch)
  const savedContext = localStorage.getItem('userContext');
  if (savedContext) {
    try {
      userContext = JSON.parse(savedContext);
    } catch (error) {
      userContext = {};
    }
  } else {
    // If no profile exists, show the setup modal
    openContextModal();
  }

  // Step 4: Restore previous chat messages from storage
  const savedHistory = localStorage.getItem('chatHistory');
  if (savedHistory) {
    try {
      chatHistory = JSON.parse(savedHistory) || [];
    } catch (error) {
      chatHistory = [];
    }
    renderChatHistory();
  }

  // Step 4b: Load demo data from serverless API (if available) to populate quick chips and demo history
  try {
    const demoResp = await fetch(`${API_BASE.replace(/\/api\/?$/, '')}/api/demo-data`);
    if (demoResp && demoResp.ok) {
      const demo = await demoResp.json();
      if (demo.quickMessages && Array.isArray(demo.quickMessages)) populateQuickChips(demo.quickMessages);
      if (demo.chatHistory && Array.isArray(demo.chatHistory) && demo.chatHistory.length > 0) {
        chatHistory = demo.chatHistory.map(m => ({ role: m.role, content: m.content, timestamp: new Date().toISOString() }));
        saveChatHistory();
        renderChatHistory();
      }
    }
  } catch (e) {
    // ignore demo-data failure — continue with local data
  }

  // Step 5: Show welcome message if this is first visit and no demo/chat history exists
  if (!chatHistory.length) {
    const welcomeName = userContext.name ? `, ${userContext.name}` : '';
    addBotMessage(`Hi${welcomeName}! I'm your GCET Jammu College Assistant. I can help with academic information, placement guidance, technical queries, and more. What would you like to know? 😊`);
  }


  // Step 6: Initialize UI components
  updateDocStatus();           // Update PDF upload status text
  initSheetGestures();         // Enable swipe gestures on bottom sheet
  attachFocusAndClickToggles(); // Auto-expand sheet when user clicks input
  initVoiceSendToggle();       // Initialize voice/send button toggle

  // Load pending queries queue and try to process them when backend becomes available
  pendingQueries = loadPendingQueue();
  processPendingQueries();
  // Poll periodically to check if backend is back
  setInterval(processPendingQueries, 30000);
}

// ----------------------------------------------------------------------------
// Chat History Management
// ----------------------------------------------------------------------------
// These functions handle displaying and saving chat messages

function renderChatHistory() {
  // Display all saved messages in the chat area
  const chatArea = document.getElementById('chatArea');
  if (!chatArea) return;
  
  // Clear existing messages
  chatArea.innerHTML = '';
  
  // Append each message to the chat (build nodes efficiently)
  const frag = document.createDocumentFragment();
  chatHistory.forEach(msg => {
    const node = createMessageElement(msg);
    frag.appendChild(node);
  });
  chatArea.appendChild(frag);
  
  scrollToBottom();
}

function saveChatHistory() {
  // Save all messages to browser storage so they persist across page reloads
  localStorage.setItem('chatHistory', JSON.stringify(chatHistory));
}

function createMessageElement(msg) {
  const wrapper = document.createElement('div');
  const isRecent = msg.timestamp && (Date.now() - new Date(msg.timestamp).getTime() < 2000);
  wrapper.className = `message ${msg.role}` + (isRecent ? ' recent' : '');

  // Attach pendingId for later replacement if present
  if (msg.pendingId) wrapper.dataset.pendingId = msg.pendingId;

  const text = msg.content || msg.text || '';
  if (msg.isHtml) {
    const inner = document.createElement('div');
    inner.className = 'message-bubble';
    inner.innerHTML = text;
    wrapper.appendChild(inner);
  } else {
    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = text;
    wrapper.appendChild(bubble);
  }
  return wrapper;
}

function appendMessageToChat(msg) {
  const chatArea = document.getElementById('chatArea');
  if (!chatArea) return;
  const node = createMessageElement(msg);
  chatArea.appendChild(node);
  // small animation kick
  requestAnimationFrame(() => {
    node.classList.add('recent');
    setTimeout(() => node.classList.remove('recent'), 900);
    scrollToBottom();
  });
}

function addUserMessage(text) {
  // Add a new user message to the chat
  const msg = { role: 'user', content: text, timestamp: new Date().toISOString() };
  chatHistory.push(msg);
  saveChatHistory();
  appendMessageToChat(msg);
}

function addBotMessage(text, isHtml = false) {
  // Add a new bot response to the chat
  // isHtml = true for timetables, PDFs, etc.
  const msg = { role: 'bot', content: text, isHtml, timestamp: new Date().toISOString() };
  chatHistory.push(msg);
  saveChatHistory();
  appendMessageToChat(msg);
}

// ----------------------------------------------------------------------------
// Message Sending & Input Handling
// ----------------------------------------------------------------------------

function handleKeyPress(event) {
  // Send message when user presses Enter key
  if (event.key === 'Enter') {
    event.preventDefault();
    sendMessage();
  }
}

function sendQuickMessage(text) {
  // When user clicks a quick action chip, fill input and send
  const input = document.getElementById('messageInput');
  if (!input) return;
  input.value = text;
  sendMessage();
}

function populateQuickChips(messages) {
  const row = document.querySelector('.chip-row');
  if (!row) return;
  row.innerHTML = '';
  messages.forEach(msg => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = msg;
    btn.addEventListener('click', () => sendQuickMessage(msg));
    row.appendChild(btn);
  });
}

function showTypingIndicator() {
  // Show animated "..." while bot is thinking
  hideTypingIndicator(); // Remove old indicator if any
  
  const chatArea = document.getElementById('chatArea');
  if (!chatArea) return;
  
  typingNode = document.createElement('div');
  typingNode.className = 'message bot';
  typingNode.id = 'typingIndicator';
  typingNode.innerHTML = '<div class="message-bubble"><div class="typing-indicator"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div></div>';
  
  chatArea.appendChild(typingNode);
  scrollToBottom();
}

function hideTypingIndicator() {
  // Remove the typing animation
  if (typingNode) {
    typingNode.remove();
    typingNode = null;
  }
}

async function sendMessage() {
  // Main function to send user's message and get bot response
  
  const input = document.getElementById('messageInput');
  if (!input) return;
  
  const text = input.value.trim();
  if (!text) return; // Don't send empty messages
  
  // Add user's message to chat
  addUserMessage(text);
  input.value = ''; // Clear input field
  autoResizeMessageInput(input);
  handleInputChange();
  showTypingIndicator();
  // Use cache first if available
  const cacheKey = makeCacheKey(text, userContext);
  const cached = cacheGet(cacheKey);
  if (cached) {
    // Use cached payload immediately
    hideTypingIndicator();
    if (cached.ok) {
      handleStructuredResponse(cached);
    } else {
      addBotMessage(cached.message || 'How else can I assist you?');
    }
    return;
  }

  try {
    // Try to send message to backend server
    const res = await fetch(`${API_BASE}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        text: text,
        userId: getUserId(),
        context: {
          ...userContext,
          userName: userContext.name || 'Student'
        }
      })
    });

    if (!res.ok) throw new Error('Server error');

    const payload = await res.json();
    hideTypingIndicator();

    if (payload.ok) {
      // cache the response for identical queries
      try { cacheSet(cacheKey, payload); } catch (e) {}
      handleStructuredResponse(payload);
    } else {
      addBotMessage(payload.message || 'I ran into a snag. Want to try again?');
    }

  } catch (error) {
    // If backend is not available, enqueue the query for retry and keep the typing indicator
    // Do NOT add a noisy placeholder message; show the typing animation until the server responds.
    const pendingId = generatePendingId();
    enqueuePendingQuery({ id: pendingId, text, timestamp: new Date().toISOString() });
    savePendingQueue();
    showToast('Saved offline — will send when the server is available', 2500);
    // Keep typing indicator visible so UI shows the bot is still processing
    // (processPendingQueries will hide it when a reply is received)
  }
}

// ----------------------------------------------------------------------------
// Response Handlers
// ----------------------------------------------------------------------------

function handleStructuredResponse(payload) {
  // Process different types of responses from backend
  switch (payload.type) {
    case 'timetable':
      return displayTimetable(payload.data);
    case 'exam':
      return displayExams(payload.data);
    case 'pdfs':
      return displayPDFs(payload.data || []);
    default:
      return addBotMessage(payload.message || 'How else can I assist you?');
  }
}

function handleOfflineResponse(text) {
  // When backend is not available, show mock/demo data
  // This lets users try the app even without a server
  
  if (/timetable/i.test(text)) {
    displayTimetable(mockTimetable());
    return;
  }
  
  if (/exam/i.test(text)) {
    displayExams(mockExams());
    return;
  }
  
  if (/(pdf|material|question|note)/i.test(text)) {
    displayPDFs(mockPDFs());
    return;
  }
  
  addBotMessage(mockFallback(text));
}

// -------------------------
// Pending queries helpers
// -------------------------

function generatePendingId() {
  return 'pending_' + Date.now() + '_' + Math.random().toString(36).slice(2,8);
}

function addBotPlaceholder(text, pendingId) {
  const msg = { role: 'bot', content: text, isHtml: false, pending: true, pendingId, timestamp: new Date().toISOString() };
  chatHistory.push(msg);
  saveChatHistory();
  appendMessageToChat(msg);
}

function enqueuePendingQuery(item) {
  pendingQueries = pendingQueries || [];
  pendingQueries.push(item);
  localStorage.setItem('pendingQueries', JSON.stringify(pendingQueries));
}

function loadPendingQueue() {
  try {
    const raw = localStorage.getItem('pendingQueries');
    return raw ? JSON.parse(raw) : [];
  } catch (e) { return []; }
}

function savePendingQueue() {
  try { localStorage.setItem('pendingQueries', JSON.stringify(pendingQueries || [])); } catch (e) {}
}

function replaceBotMessageByPendingId(pendingId, newText, isHtml = false) {
  const idx = chatHistory.findIndex(m => m.role === 'bot' && m.pendingId === pendingId);
  if (idx === -1) return false;
  // Update in memory
  chatHistory[idx].content = newText;
  chatHistory[idx].isHtml = !!isHtml;
  chatHistory[idx].pending = false;
  delete chatHistory[idx].pendingId;
  saveChatHistory();

  // Update DOM node if present
  const chatArea = document.getElementById('chatArea');
  if (chatArea) {
    const node = chatArea.querySelector(`[data-pending-id="${pendingId}"]`);
    if (node) {
      // replace inner bubble
      const bubble = node.querySelector('.message-bubble');
      if (bubble) {
        if (isHtml) bubble.innerHTML = newText;
        else bubble.textContent = newText;
      }
      node.removeAttribute('data-pending-id');
      return true;
    }
  }

  // Fallback: re-render everything if DOM node not found
  // Fallback: DOM node not found (maybe scrolled out). Append the updated
  // message node instead of re-rendering the entire chat to avoid flicker.
  appendMessageToChat(chatHistory[idx]);
  return true;
}

async function processPendingQueries() {
  // If no pending, nothing to do
  pendingQueries = pendingQueries || loadPendingQueue();
  if (!pendingQueries || pendingQueries.length === 0) return;

  // Show typing indicator while attempting to reach the backend
  showTypingIndicator();

  // Check server health first
  try {
    const h = await fetch(`${API_BASE}/health`);
    if (!h.ok) {
      // Keep pending queries for later
      return;
    }
  } catch (e) {
    // Server unreachable — keep pending
    return;
  }

  // Try to process each pending query sequentially
  const remaining = [];
  for (const item of pendingQueries) {
    try {
      // Try cache first for pending item
      const cacheKey = makeCacheKey(item.text, userContext);
      const cached = cacheGet(cacheKey);
      if (cached) {
        // Use cached reply instead of calling backend
        if (cached.ok && cached.type && cached.type !== 'text') {
          handleStructuredResponse(cached);
        } else if (cached.ok && cached.message) {
          addBotMessage(cached.message, !!cached.isHtml);
        }
        // skip network call for this pending item
        continue;
      }

      const res = await fetch(`${API_BASE}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: item.text, userId: getUserId(), context: { ...userContext, userName: userContext.name || 'Student' } })
      });

      if (!res.ok) { remaining.push(item); continue; }
      const payload = await res.json();

      // cache successful payloads
      try { cacheSet(cacheKey, payload); } catch (e) {}

      // Hide typing indicator once we have a response for this pending item
      hideTypingIndicator();

      // If structured (timetable/exam/pdf) then render structured
      if (payload.ok && payload.type && payload.type !== 'text') {
        handleStructuredResponse(payload);
      } else if (payload.ok && payload.message) {
        // If there was a placeholder previously it would have been replaced;
        // otherwise just add the message now (no noisy placeholder was added earlier)
        addBotMessage(payload.message, false);
      } else {
        // fallback: keep item for retry later
        remaining.push(item);
      }
    } catch (err) {
      remaining.push(item);
    }
  }

  pendingQueries = remaining;
  savePendingQueue();
  // If there are still remaining pending items, leave typing indicator visible (we'll retry later)
  if (!pendingQueries || pendingQueries.length === 0) hideTypingIndicator();
}

// ----------------------------------------------------------------------------
// Display Functions - Format and show different types of data
// ----------------------------------------------------------------------------

function displayTimetable(data) {
  // Show class schedule in a nice formatted card
  
  if (!data) {
    addBotMessage('No timetable found for your context.');
    return;
  }
  
  // Start building HTML for the timetable card
  let html = '<div class="message-bubble">';
  html += `<div class="timetable-card"><h3>📅 Timetable - ${data.branch} Sem ${data.semester} • Batch ${data.batch}</h3>`;
  
  // Add each day's schedule
  (data.schedule || []).forEach((day, index) => {
    const sectionId = `day-${Date.now()}-${index}`; // Unique ID for toggling
    
    html += `<div class="day-section">`;
    html += `<div class="day-header" onclick="toggleDay('${sectionId}')">${day.day}<span class="chevron">▾</span></div>`;
    html += `<div id="${sectionId}" class="day-body">`;
    
    // Add each class period for this day
    (day.periods || []).forEach(period => {
      html += `<div class="period">`;
      html += `<div class="period-time">${period.time}</div>`;
      html += `<div><strong>${period.subject}</strong></div>`;
      html += `<div style="font-size:12px;color:#666;">${period.teacher || ''}${period.room ? ` • ${period.room}` : ''}</div>`;
      html += `</div>`;
    });
    
    html += `</div></div>`;
  });
  
  html += `</div></div>`;
  addBotMessage(html, true); // true = this is HTML content
}

function displayExams(data) {
  // Show upcoming exam schedule with countdown
  
  if (!data) {
    addBotMessage('No exam schedule found for your context.');
    return;
  }
  
  // Sort exams by date (earliest first)
  const exams = (data.exams || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date));
  
  let html = '<div class="message-bubble">';
  html += `<div class="exam-card"><h3>📝 Exams - ${data.branch} Sem ${data.semester} • Batch ${data.batch}</h3>`;
  
  exams.forEach(exam => {
    const when = formatExamCountdown(exam.date); // e.g., "in 5 days"
    html += `<div class="exam-item">`;
    html += `<div class="exam-date">${when}</div>`;
    html += `<div><strong>${exam.subject}</strong>${exam.venue ? ` • ${exam.venue}` : ''}</div>`;
    html += `</div>`;
  });
  
  html += `</div></div>`;
  addBotMessage(html, true);
}

function displayPDFs(items) {
  // Show list of study materials / PDFs with view and download buttons
  
  let html = '<div class="message-bubble">';
  
  if (!items || !items.length) {
    html += 'No study materials found for your query.';
  } else {
    items.forEach(pdf => {
      html += `<div class="pdf-item">`;
      html += `<div class="pdf-info">`;
      html += `<div class="pdf-title">${pdf.title || pdf.filename}</div>`;
      html += `<div class="pdf-meta">${pdf.subject || ''} • Sem ${pdf.semester || ''} ${pdf.uploaded_at ? `• ${new Date(pdf.uploaded_at).toLocaleDateString()}` : ''}</div>`;
      html += `</div>`;
      html += `<div class="pdf-actions">`;
      
      if (pdf.file_url) {
        // Show view and download buttons if we have a URL
        html += `<button class="btn-small" onclick="openPreview('${pdf.file_url}')">View</button>`;
        html += `<a class="btn-small" href="${pdf.file_url}" download>Download</a>`;
      } else {
        html += `<button class="btn-small" onclick="alert('Connect the backend to enable downloads.')">Download</button>`;
      }
      
      html += `</div></div>`;
    });
  }
  
  html += `</div>`;
  addBotMessage(html, true);
}

function formatExamCountdown(dateString) {
  const examDate = new Date(dateString);
  const now = new Date();
  const diff = Math.ceil((examDate - now) / (1000 * 60 * 60 * 24));
  const dateLabel = examDate.toDateString();
  if (diff > 0) return `${dateLabel} • in ${diff} day${diff === 1 ? '' : 's'}`;
  if (diff === 0) return `${dateLabel} • Today`;
  return `${dateLabel} • Completed`;
}

function toggleDay(id) {
  const body = document.getElementById(id);
  if (!body) return;
  body.classList.toggle('hidden');
}

function openPreview(url) {
  const frame = document.getElementById('previewFrame');
  const modal = document.getElementById('previewModal');
  if (frame) frame.src = url;
  if (modal) modal.classList.remove('hidden');
}

function closePreview() {
  const frame = document.getElementById('previewFrame');
  const modal = document.getElementById('previewModal');
  if (frame) frame.src = 'about:blank';
  if (modal) modal.classList.add('hidden');
}

// ----------------------------------------------------------------------------
// Voice Input (Speech Recognition)
// ----------------------------------------------------------------------------

function toggleVoice() {
  // Start or stop voice recording
  
  // Check if browser supports speech recognition
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    alert('Voice input is not supported on this browser.');
    return;
  }
  
  // Initialize speech recognition on first use
  if (!recognition) {
    recognition = new SpeechRecognition();
    recognition.interimResults = false; // Only give final results
    recognition.lang = 'en-IN'; // Indian English
    
    // Set up event handlers
    recognition.onstart = () => updateVoiceUI(true);
    recognition.onend = () => updateVoiceUI(false);
    recognition.onerror = () => updateVoiceUI(false);
    
    recognition.onresult = (event) => {
      // When speech is recognized, put it in the input field
      const transcript = event.results[0][0].transcript;
      document.getElementById('messageInput').value = transcript.trim();
    };
  }
  
  // Toggle microphone on/off
  if (isListening) {
    recognition.stop();
  } else {
    recognition.start();
  }
}

function updateVoiceUI(active) {
  // Update UI to show voice recording status
  
  isListening = active;
  const voiceBox = document.getElementById('voiceStatusBox');
  const statusLabel = document.getElementById('voiceStatus');
  const micBtn = document.getElementById('micBtn');
  
  // Highlight microphone button when listening
  if (micBtn) {
    micBtn.classList.toggle('listening', active);
  }
  
  // Update status text
  if (statusLabel) {
    statusLabel.textContent = active ? 'Listening…' : 'Inactive';
  }
  
  if (!voiceBox) return;
  
  // Show voice status popup
  voiceBox.classList.remove('hidden');
  
  // Auto-hide popup after recording stops
  if (voiceHideTimeout) clearTimeout(voiceHideTimeout);
  if (!active) {
    voiceHideTimeout = setTimeout(() => {
      voiceBox.classList.add('hidden');
    }, 1200);
  }
}

function handleDocUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  // Upload file to backend quietly and then ask the AI to process it.
  (async () => {
    const res = await uploadFileToBackend(file, { quiet: true });
    if (res && res.ok && res.file) {
      // silently send file to AI for processing and show bot reply when ready
      processUploadedFile(res.file).catch(err => {
        console.error('Processing uploaded file failed', err);
      });
    } else if (res && res.local) {
      // offline: saved locally — show a small toast but do not insert chat text
      showToast('Saved locally (offline)');
    } else {
      showToast('Upload failed');
    }
  })();
  event.target.value = '';
}

function handlePhotoUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  // For images, upload quietly and then ask the AI to process it.
  (async () => {
    const res = await uploadFileToBackend(file, { quiet: true });
    if (res && res.ok && res.file) {
      processUploadedFile(res.file).catch(err => console.error('Processing uploaded photo failed', err));
    } else if (res && res.local) {
      showToast('Saved locally (offline)');
    } else {
      showToast('Photo upload failed');
    }
  })();
  event.target.value = '';
}

async function processUploadedFile(fileInfo) {
  // fileInfo expected to include file_url or id and filename
  try {
    const payload = {
      file_id: fileInfo.id || null,
      file_url: fileInfo.file_url || fileInfo.fileUrl || null,
      filename: fileInfo.originalName || fileInfo.original_name || fileInfo.name || ''
    };

    // show bot typing indicator while processing
    showTypingIndicator();

    const res = await fetch(`${API_BASE}/process-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    hideTypingIndicator();

    if (!res.ok) {
      // try alternative endpoint
      const res2 = await fetch(`${API_BASE}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res2.ok) throw new Error('Processing failed');
      const json2 = await res2.json();
      if (json2.ok) {
        if (json2.type) return handleStructuredResponse(json2);
        if (json2.message) return addBotMessage(json2.message, !!json2.isHtml);
      }
      throw new Error('Processing returned no usable response');
    }

    const json = await res.json();
    if (json.ok) {
      if (json.type) return handleStructuredResponse(json);
      if (json.message) return addBotMessage(json.message, !!json.isHtml);
    } else {
      throw new Error(json.message || 'Processing failed');
    }
  } catch (error) {
    hideTypingIndicator();
    console.error('processUploadedFile error:', error);
    // Do not add noisy chat messages; show a subtle toast instead
    showToast('Could not process file (offline or server error)');
  }
}

// Simple toast helper (non-chat)
function showToast(message, timeout = 3000) {
  const el = document.getElementById('appToast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(el._toastTimer);
  el._toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, timeout);
}

async function uploadFileToBackend(file, options = {}) {
  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('semester', userContext.semester || '');
    formData.append('branch', userContext.branch || '');
    formData.append('userId', getUserId());

    if (!options.quiet) {
      showTypingIndicator();
      addBotMessage('Uploading file...', true);
    }

    const res = await fetch(`${API_BASE}/upload`, {
      method: 'POST',
      body: formData
    });

    if (!options.quiet) hideTypingIndicator();

    if (!res.ok) {
      throw new Error('Upload failed');
    }

    const result = await res.json();
    
    if (result.ok) {
      uploadedDoc = result.file;
      updateDocStatus();
      if (!options.quiet) addBotMessage(`✅ File uploaded successfully: <strong>${escapeHtml(result.file.originalName || result.file.original_name || file.name)}</strong> (${formatFileSize(result.file.size || file.size)}). You can now access it anytime!`, true);
      return result;
    } else {
      if (!options.quiet) addBotMessage('❌ Upload failed. Please try again.', true);
      return result;
    }
  } catch (error) {
    if (!options.quiet) hideTypingIndicator();
    console.error('Upload error:', error);
    
    // Fallback to local storage
    uploadedDoc = file;
    expandSheetTools();
    updateDocStatus();
    const safeName = escapeHtml(file.name);
    if (!options.quiet) addBotMessage(`Document <strong>${safeName}</strong> saved locally. (Backend not available)`, true);
    return { ok: false, local: true, file };
  }
}

function getApiRoot() {
  return API_BASE.replace(/\/api\/?$/, '');
}

// Voice audio will not be inserted into the chat. We transcribe and send text only.

async function transcribeVoice({ audioUrl, filename }) {
  // Returns transcript string or null
  try {
    showTypingIndicator();
    const transcribeUrl = `${API_BASE}/transcribe`;
    let payload = null;

    // Try URL-based transcription first
    try {
      const res = await fetch(transcribeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: audioUrl, filename })
      });
      if (res.ok) payload = await res.json();
    } catch (err) {
      payload = null;
    }

    // Fallback to sending file multipart
    if (!payload || !payload.ok) {
      try {
        const audioResp = await fetch(audioUrl);
        const audioBlob = await audioResp.blob();
        const fd = new FormData();
        fd.append('file', audioBlob, filename);
        const res2 = await fetch(transcribeUrl, { method: 'POST', body: fd });
        if (res2.ok) payload = await res2.json();
      } catch (err) {
        payload = null;
      }
    }

    hideTypingIndicator();

    if (payload && payload.ok && payload.transcript) {
      return payload.transcript;
    }
    return null;
  } catch (error) {
    hideTypingIndicator();
    console.error('Transcription error:', error);
    return null;
  }
}

async function sendTranscribedText(text) {
  if (!text || !text.trim()) return;
  addUserMessage(text);
  showTypingIndicator();

  try {
    const res = await fetch(`${API_BASE}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        text: text,
        userId: getUserId(),
        context: { ...userContext, userName: userContext.name || 'Student' }
      })
    });

    hideTypingIndicator();

    if (!res.ok) throw new Error('Server error');
    const payload = await res.json();
    if (payload.ok) {
      handleStructuredResponse(payload);
    } else {
      addBotMessage(payload.message || 'I ran into a snag. Want to try again?');
    }
  } catch (err) {
    hideTypingIndicator();
    console.error('Error sending transcribed text:', err);
    addBotMessage('Sorry, I could not process the voice note right now.', true);
  }
}

async function showUploadedFiles() {
  try {
    showTypingIndicator();
    
    const semester = userContext.semester || '';
    const url = semester ? `${API_BASE}/files?semester=${semester}` : `${API_BASE}/files`;
    
    const res = await fetch(url);
    
    hideTypingIndicator();
    
    if (!res.ok) throw new Error('Failed to fetch files');
    
    const result = await res.json();
    
    if (result.ok && result.files && result.files.length > 0) {
      displayUploadedFiles(result.files);
    } else {
      addBotMessage('No uploaded files found. Upload some files to get started! 📁', true);
    }
  } catch (error) {
    hideTypingIndicator();
    console.error('Error fetching files:', error);
    addBotMessage('Could not fetch uploaded files. Make sure the backend is running.', true);
  }
}

function displayUploadedFiles(files) {
  const filesHtml = files.map(file => {
    const fileUrl = `${API_ROOT}${file.file_url}`;
    const uploadDate = new Date(file.uploaded_at).toLocaleDateString();
    const fileIcon = getFileIcon(file.original_name);
    
    return `
      <div style="background: #f8f9fa; padding: 12px; border-radius: 8px; margin: 8px 0; border-left: 3px solid #7b3ff2;">
        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
          <span style="font-size: 20px;">${fileIcon}</span>
          <strong style="flex: 1; font-size: 14px;">${escapeHtml(file.original_name)}</strong>
        </div>
        <div style="font-size: 12px; color: #666; margin-bottom: 8px;">
          ${file.semester ? `Semester ${file.semester} • ` : ''}Uploaded: ${uploadDate}
        </div>
        <div style="display: flex; gap: 8px;">
          <button onclick="window.open('${fileUrl}', '_blank')" style="background: #7b3ff2; color: white; border: none; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer;">
            📥 Download
          </button>
          <button onclick="deleteFile(${file.id})" style="background: #dc3545; color: white; border: none; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer;">
            🗑️ Delete
          </button>
        </div>
      </div>
    `;
  }).join('');
  
  const message = `
    <div style="max-height: 400px; overflow-y: auto;">
      <h4 style="margin-top: 0;">📁 Uploaded Files (${files.length})</h4>
      ${filesHtml}
    </div>
  `;
  
  addBotMessage(message, true);
}

async function deleteFile(fileId) {
  if (!confirm('Are you sure you want to delete this file?')) return;
  
  try {
    showTypingIndicator();
    
    const res = await fetch(`${API_BASE}/files/${fileId}`, {
      method: 'DELETE'
    });
    
    hideTypingIndicator();
    
    if (!res.ok) throw new Error('Delete failed');
    
    const result = await res.json();
    
    if (result.ok) {
      addBotMessage('✅ File deleted successfully!', true);
      // Refresh the file list
      setTimeout(() => showUploadedFiles(), 500);
    } else {
      addBotMessage('❌ Failed to delete file.', true);
    }
  } catch (error) {
    hideTypingIndicator();
    console.error('Delete error:', error);
    addBotMessage('❌ Error deleting file. Please try again.', true);
  }
}

function getFileIcon(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  const icons = {
    'pdf': '📄',
    'doc': '📝',
    'docx': '📝',
    'ppt': '📊',
    'pptx': '📊',
    'txt': '📃',
    'xls': '📗',
    'xlsx': '📗',
    'zip': '🗜️',
    'rar': '🗜️'
  };
  return icons[ext] || '📎';
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function getUserId() {
  let userId = localStorage.getItem('userId');
  if (!userId) {
    userId = 'user_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    localStorage.setItem('userId', userId);
  }
  return userId;
}

function updateDocStatus() {
  const status = document.getElementById('docStatus');
  if (!status) return;
  if (!uploadedDoc) {
    status.textContent = 'No document uploaded yet.';
    status.classList.remove('active');
    return;
  }
  const sizeKb = Math.max(1, Math.round(uploadedDoc.size / 1024));
  status.textContent = `${uploadedDoc.name} • ${sizeKb} KB ready to summarise.`;
  status.classList.add('active');
}

// ----------------------------------------------------------------------------
// Bottom Sheet Gestures (Swipe to expand/collapse)
// ----------------------------------------------------------------------------

function initSheetGestures() {
  // Enable touch/mouse gestures to collapse and expand the bottom sheet
  
  const sheet = document.getElementById('bottomSheet');
  if (!sheet) return;
  
  const tools = document.getElementById('sheetTools');
  
  // Check if sheet starts collapsed
  isSheetCollapsed = !!((sheet && sheet.classList.contains('collapsed')) || 
                        (tools && tools.classList.contains('collapsed')));
  
  // Track touch/pointer movement
  const pointerState = { 
    id: null,       // Which pointer (finger/mouse) we're tracking
    startY: 0,      // Where the drag started
    handled: false  // Whether we've already triggered an action
  };

  const beginPointerTracking = (event) => {
    // Start tracking when user touches/clicks on the sheet
    
    // Ignore if not the primary pointer or not left mouse button
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    
    // Don't handle gestures on the input field
    if (event.target.closest('.input-row')) return;
    
    // Only handle gestures on specific areas
    if (!event.target.closest('.drag-handle, .sheet-tools, .sheet-header')) return;
    
    pointerState.id = event.pointerId;
    pointerState.startY = event.clientY;
    pointerState.handled = false;
  };

  const maybeHandleSwipe = (event) => {
    // Check if user has swiped up or down enough to trigger action
    
    if (pointerState.id === null || event.pointerId !== pointerState.id) return;
    
    const delta = event.clientY - pointerState.startY; // How far user moved
    const threshold = 24; // Minimum movement to trigger action

    if (!pointerState.handled && Math.abs(delta) > threshold) {
      pointerState.handled = true;
      try { sheet.setPointerCapture(event.pointerId); } catch (_) {}
      
      if (delta > 0) {
        // Swiped down = collapse
        collapseSheetTools();
      } else {
        // Swiped up = expand
        expandSheetTools();
      }
    }

    if (pointerState.handled) {
      event.preventDefault(); // Don't scroll the page
    }
  };

  const endPointerTracking = (event) => {
    // Clean up when user stops touching/clicking
    
    if (pointerState.id === null || event.pointerId !== pointerState.id) return;
    try { sheet.releasePointerCapture(event.pointerId); } catch (_) {}
    
    pointerState.id = null;
    pointerState.startY = 0;
    pointerState.handled = false;
  };

  // Set up event listeners for pointer events
  sheet.addEventListener('pointerdown', beginPointerTracking);
  sheet.addEventListener('pointermove', maybeHandleSwipe);
  sheet.addEventListener('pointerup', endPointerTracking);
  sheet.addEventListener('pointercancel', endPointerTracking);
  sheet.addEventListener('lostpointercapture', endPointerTracking);

  // Also handle mouse wheel scrolling
  sheet.addEventListener('wheel', (event) => {
    if (event.deltaY > 10) {
      collapseSheetTools(); // Scroll down = collapse
    } else if (event.deltaY < -10) {
      expandSheetTools(); // Scroll up = expand
    }
  }, { passive: true });

  // Click on drag handle to toggle
  const handle = sheet.querySelector('.drag-handle');
  if (handle) {
    handle.addEventListener('click', () => {
      if (isSheetCollapsed) {
        expandSheetTools();
      } else {
        collapseSheetTools();
      }
    });
  }
}

function attachFocusAndClickToggles() {
  // Auto-expand or collapse bottom sheet based on where user clicks
  
  const chatArea = document.getElementById('chatArea');
  const messageInput = document.getElementById('messageInput');
  const inputWrapper = document.querySelector('.input-wrapper');

  // Clicking on chat area collapses the sheet (to see more messages)
  if (chatArea) {
    chatArea.addEventListener('click', () => {
      collapseSheetTools();
    });
  }

  const expandOnEvent = () => { 
    expandSheetTools(); 
  };

  // Focusing or clicking input expands the sheet (to show options)
  if (messageInput) {
    messageInput.addEventListener('focus', expandOnEvent);
    messageInput.addEventListener('click', expandOnEvent);
  }

  if (inputWrapper) {
    inputWrapper.addEventListener('click', expandOnEvent);
  }
}

function collapseSheetTools() {
  // Minimize the bottom sheet to show only input field
  
  const tools = document.getElementById('sheetTools');
  const sheet = document.getElementById('bottomSheet');
  
  if (tools) {
    tools.classList.add('collapsed');
  }
  if (sheet) {
    sheet.classList.add('collapsed');
  }
  
  isSheetCollapsed = true;
  closeHistoryDrawer(); // Also close history if open
}

function expandSheetTools() {
  // Expand the bottom sheet to show all options
  
  const tools = document.getElementById('sheetTools');
  const sheet = document.getElementById('bottomSheet');
  
  if (tools) {
    tools.classList.remove('collapsed');
  }
  if (sheet) {
    sheet.classList.remove('collapsed');
  }
  
  isSheetCollapsed = false;
}

function summariseDocument() {
  if (!uploadedDoc) {
    addBotMessage('Please upload a document first.');
    return;
  }
  expandSheetTools();
  const btn = document.getElementById('summariseBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Summarising…';
  }
  const safeName = escapeHtml(uploadedDoc.name);
  addBotMessage(`Summarising <strong>${safeName}</strong>…`, true);
  setTimeout(() => {
    addBotMessage(`<strong>Summary preview:</strong><br/>This is a placeholder summary for <em>${safeName}</em>. Connect the backend to generate real insights.`, true);
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Summarise';
    }
  }, 1200);
}

function saveContext() {
  const nameInput = document.getElementById('nameInput');
  const name = nameInput ? nameInput.value.trim() : '';
  
  userContext = {
    name: name || 'Student',
    branch: document.getElementById('branchSelect').value,
    semester: parseInt(document.getElementById('semesterSelect').value, 10) || 1,
    batch: document.getElementById('batchSelect').value
  };
  
  localStorage.setItem('userContext', JSON.stringify(userContext));
  
  // Save profile to backend
  saveProfileToBackend(userContext);
  
  const modal = document.getElementById('contextModal');
  if (modal) modal.classList.add('hidden');
  
  const greeting = name ? `Great, ${name}!` : 'Great!';
  addBotMessage(`${greeting} I'll remember you're in ${userContext.branch} Semester ${userContext.semester}, Batch ${userContext.batch}. How can I help you today? 😊`);
}

async function saveProfileToBackend(context) {
  try {
    await fetch(`${API_BASE}/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: getUserId(),
        branch: context.branch,
        semester: context.semester,
        batch: context.batch
      })
    });
  } catch (error) {
    console.log('Could not save profile to backend:', error);
  }
}

function openContextModal() {
  const modal = document.getElementById('contextModal');
  if (modal) modal.classList.remove('hidden');
  
  // Pre-fill form with saved values
  if (userContext.name) {
    const nameInput = document.getElementById('nameInput');
    if (nameInput) nameInput.value = userContext.name;
  }
  if (userContext.branch) {
    const branchSelect = document.getElementById('branchSelect');
    if (branchSelect) branchSelect.value = userContext.branch;
  }
  if (userContext.semester) {
    const semesterSelect = document.getElementById('semesterSelect');
    if (semesterSelect) semesterSelect.value = userContext.semester;
  }
  if (userContext.batch) {
    const batchSelect = document.getElementById('batchSelect');
    if (batchSelect) batchSelect.value = userContext.batch;
  }
}

function showTyping() { showTypingIndicator(); }
function hideTyping() { hideTypingIndicator(); }

function scrollToBottom() {
  const chatArea = document.getElementById('chatArea');
  if (!chatArea) return;
  requestAnimationFrame(() => {
    chatArea.scrollTop = chatArea.scrollHeight;
  });
}

// ----------------------------------------------------------------------------
// Theme Management (Light / Dark Mode)
// ----------------------------------------------------------------------------

function toggleTheme() {
  // Switch between light and dark mode
  const isDark = document.body.classList.contains('dark-mode');
  const next = isDark ? 'light' : 'dark';
  applyTheme(next);
  localStorage.setItem(THEME_KEY, next); // Remember user's choice
}

function applyTheme(theme) {
  // Apply light or dark theme to the page
  const body = document.body;
  const toggle = document.getElementById('modeToggle');
  
  // Add or remove dark-mode class
  if (theme === 'dark') {
    body.classList.add('dark-mode');
  } else {
    body.classList.remove('dark-mode');
  }
  
  if (!toggle) return;
  
  // Update toggle button appearance
  toggle.classList.toggle('active', theme === 'dark');
  
  // Swap icon (moon for light mode, sun for dark mode)
  const icon = toggle.querySelector('.mode-icon');
  if (icon) {
    icon.innerHTML = MODE_ICONS[theme] || '';
  }
  
  // Update accessibility labels
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  toggle.setAttribute('aria-label', label);
  toggle.setAttribute('title', label);
}

function escapeHtml(value = '') {
  // Prevent XSS attacks by converting special characters to HTML entities
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char] || char));
}

// ----------------------------------------------------------------------------
// Mock Data Functions (Demo data when backend is not available)
// ----------------------------------------------------------------------------
// These functions generate fake data so you can test the app without a server

function mockTimetable() {
  // Generate sample timetable data
  return {
    branch: userContext.branch || 'CSE',
    semester: userContext.semester || 3,
    batch: userContext.batch || '2025',
    schedule: [
      { 
        day: 'Monday', 
        periods: [
          { time: '09:00 - 10:00', subject: 'Web Technology', room: 'B201', teacher: 'Prof. Gupta' },
          { time: '10:00 - 11:00', subject: 'DSA', room: 'B202', teacher: 'Prof. Rao' }
        ]
      },
      { 
        day: 'Tuesday', 
        periods: [
          { time: '09:00 - 10:00', subject: 'Operating Systems', room: 'C101', teacher: 'Prof. Jain' }
        ]
      }
    ]
  };
}

function mockExams() {
  // Generate sample exam schedule
  return {
    branch: userContext.branch || 'CSE',
    semester: userContext.semester || 3,
    batch: userContext.batch || '2025',
    exams: [
      { 
        subject: 'Web Technology', 
        date: new Date(Date.now() + 7 * 86400000).toISOString(), // 7 days from now
        venue: 'Main Hall' 
      },
      { 
        subject: 'DSA', 
        date: new Date(Date.now() + 10 * 86400000).toISOString(), // 10 days from now
        venue: 'Seminar Room' 
      }
    ]
  };
}

function mockPDFs() {
  // Generate sample study materials
  return [
    { 
      title: 'Web Technology Notes - Unit 1', 
      subject: 'Web Technology', 
      semester: userContext.semester || 3, 
      file_url: 'https://arxiv.org/pdf/1706.03762.pdf', 
      uploaded_at: new Date().toISOString() 
    },
    { 
      title: 'DSA Question Paper 2024', 
      subject: 'DSA', 
      semester: userContext.semester || 3, 
      file_url: 'https://arxiv.org/pdf/1807.01697.pdf', 
      uploaded_at: new Date().toISOString() 
    }
  ];
}

function mockFallback(text) {
  // Generic response when we can't match user's query
  return `Got it! I noted "${text}". Once the backend is connected I'll fetch the exact answer.`;
}

// ----------------------------------------------------------------------------
// Chat History Drawer (Side panel showing past conversations)
// ----------------------------------------------------------------------------

function toggleHistoryDrawer() {
  // Open or close the history side panel
  
  const drawer = document.getElementById('historyDrawer');
  if (drawer.classList.contains('hidden')) {
    expandSheetTools();
    loadHistoryDrawer();
    drawer.classList.remove('hidden');
  } else {
    drawer.classList.add('hidden');
  }
}

function closeHistoryDrawer() {
  // Close the history drawer
  
  const drawer = document.getElementById('historyDrawer');
  if (drawer && !drawer.classList.contains('hidden')) {
    drawer.classList.add('hidden');
  }
}

function closeHistoryOnBackdrop(event) {
  // Close drawer when user clicks outside of it
  
  if (event.target === event.currentTarget) {
    closeHistoryDrawer();
  }
}

function loadHistoryDrawer() {
  // Load and display chat history grouped by conversation sessions
  
  const historyContent = document.getElementById('historyContent');
  
  if (!chatHistory || chatHistory.length === 0) {
    historyContent.innerHTML = '<p class="history-empty">No chat history yet</p>';
    return;
  }
  
  // Group messages into sessions (separated by 30-minute gaps)
  const sessions = [];
  let currentSession = [];
  
  chatHistory.forEach((msg, index) => {
    currentSession.push(msg);
    
    // Start new session if:
    // 1. This is the last message, OR
    // 2. Next message is more than 30 minutes later
    const isLastMessage = index === chatHistory.length - 1;
    const nextMsg = chatHistory[index + 1];
    const bigGap = nextMsg && 
                   (new Date(nextMsg.timestamp) - new Date(msg.timestamp)) > 30 * 60 * 1000;
    
    if (isLastMessage || bigGap) {
      sessions.push([...currentSession]);
      currentSession = [];
    }
  });
  
  // Build HTML for each session
  historyContent.innerHTML = sessions.map((session, sessionIndex) => {
    const firstUserMsg = session.find(msg => msg.role === 'user');
    const preview = firstUserMsg ? firstUserMsg.content : 'Chat session';
    const timestamp = new Date(session[0].timestamp).toLocaleString();
    
    return `
      <div class="history-item" onclick="loadHistorySession(${sessionIndex})">
        <div class="history-item-title">Session ${sessions.length - sessionIndex}</div>
        <div class="history-item-preview">${preview.substring(0, 60)}${preview.length > 60 ? '...' : ''}</div>
        <div class="history-item-time">${timestamp}</div>
      </div>
    `;
  }).join('');
}

function loadHistorySession(sessionIndex) {
  // Future feature: Load a specific session back into the chat
  // For now, just closes the drawer
  
  toggleHistoryDrawer();
}

function clearChatHistory() {
  // Delete all chat history (with confirmation)
  
  if (confirm('Are you sure you want to clear all chat history? This cannot be undone.')) {
    chatHistory = [];
    localStorage.removeItem('chatHistory');
    loadHistoryDrawer();
    
    // Reset chat area to show only welcome message
    const chatArea = document.getElementById('chatArea');
    chatArea.innerHTML = `
      <div class="message bot">
        <div class="message-bubble">
          Hi! I'm your GCET College Assistant. I can help with timetables, exam schedules, and study materials. What would you like to know?
        </div>
      </div>
    `;

    closeHistoryDrawer();
  }
}

// ============================================================================
// New UI Functions for Updated Layout
// ============================================================================

// Toggle menu dropdown
function toggleMenu() {
  const menu = document.getElementById('menuDropdown');
  if (menu) {
    menu.classList.toggle('hidden');
  }
}

// Close menu when clicking outside
document.addEventListener('click', (e) => {
  const menu = document.getElementById('menuDropdown');
  const menuBtn = document.querySelector('.menu-btn');
  if (menu && !menu.contains(e.target) && !menuBtn?.contains(e.target)) {
    menu.classList.add('hidden');
  }
});

// Navigate to intro page
function navigateToIntro() {
  window.location.href = 'intro.html';
}

// Toggle attachment menu
function toggleAttachMenu() {
  const attachMenu = document.getElementById('attachMenu');
  if (attachMenu) {
    attachMenu.classList.toggle('hidden');
  }
}

// Close attach menu when clicking outside
document.addEventListener('click', (e) => {
  const attachMenu = document.getElementById('attachMenu');
  const attachBtn = document.querySelector('.attach-btn');
  if (attachMenu && !attachMenu.contains(e.target) && !attachBtn?.contains(e.target)) {
    attachMenu.classList.add('hidden');
  }
});

function autoResizeMessageInput(target) {
  const input = target || document.getElementById('messageInput');
  if (!input) return;
  const minHeight = 36;
  const maxHeight = 160;
  input.style.height = 'auto';
  const newHeight = Math.min(input.scrollHeight, maxHeight);
  const finalHeight = Math.max(minHeight, newHeight);
  input.style.height = `${finalHeight}px`;
  input.style.overflowY = input.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

// Handle input change to toggle voice/send button
function handleInputChange() {
  const input = document.getElementById('messageInput');
  const voiceOrSend = document.getElementById('voiceOrSend');
  const micIcon = voiceOrSend?.querySelector('.mic-icon');
  const sendIcon = voiceOrSend?.querySelector('.send-icon');
  
  if (!input || !voiceOrSend || !micIcon || !sendIcon) return;

  autoResizeMessageInput(input);
  
  const hasText = input.value.trim().length > 0;
  
  if (hasText) {
    // Show send button
    micIcon.classList.add('hidden');
    sendIcon.classList.remove('hidden');
    voiceOrSend.title = 'Send message';
    
    // Remove voice recording events
    voiceOrSend.onmousedown = null;
    voiceOrSend.onmouseup = null;
    voiceOrSend.ontouchstart = null;
    voiceOrSend.ontouchend = null;
    
    // Add click to send
    voiceOrSend.onclick = () => {
      sendMessage();
      handleInputChange(); // Reset after sending
    };
  } else {
    // Show mic button
    micIcon.classList.remove('hidden');
    sendIcon.classList.add('hidden');
    voiceOrSend.title = 'Hold to record';
    
    // Remove click event
    voiceOrSend.onclick = null;
    
    // Add voice recording events
    voiceOrSend.onmousedown = (e) => startVoiceRecord(e);
    voiceOrSend.onmouseup = (e) => stopVoiceRecord(e);
    voiceOrSend.ontouchstart = (e) => startVoiceRecord(e);
    voiceOrSend.ontouchend = (e) => stopVoiceRecord(e);
  }
}

// Initialize voice/send button on page load
function initVoiceSendToggle() {
  const input = document.getElementById('messageInput');
  const voiceOrSend = document.getElementById('voiceOrSend');
  
  if (input && voiceOrSend) {
    // Set initial state (mic visible)
    handleInputChange();
    
    // Listen for input events
    input.addEventListener('input', handleInputChange);
    input.addEventListener('paste', () => setTimeout(handleInputChange, 0));
    input.addEventListener('cut', () => setTimeout(handleInputChange, 0));
  }
}

// Voice recording variables
let isRecording = false;
let recordingStartTime = null;
let recordingTimer = null;
let mediaRecorder = null;
let audioChunks = [];
let recordingCanceled = false;

// Start voice recording (WhatsApp-like hold to record)
async function startVoiceRecord(e) {
  if (e) e.preventDefault();
  
  const input = document.getElementById('messageInput');
  if (input && input.value.trim().length > 0) {
    return; // Don't record if there's text
  }
  
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    audioChunks = [];
    
    mediaRecorder.ondataavailable = (event) => {
      audioChunks.push(event.data);
    };
    
    mediaRecorder.onstop = async () => {
      const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
      console.log('Audio recorded:', audioBlob);

      // If canceled, do not send or show messages
      if (recordingCanceled) {
        recordingCanceled = false;
        return;
      }

      // Helper: measure duration from blob
      const getAudioDuration = (blob) => new Promise((resolve) => {
        try {
          const url = URL.createObjectURL(blob);
          const audio = new Audio();
          audio.src = url;
          audio.addEventListener('loadedmetadata', () => {
            const d = audio.duration || 0;
            URL.revokeObjectURL(url);
            resolve(d);
          });
          audio.addEventListener('error', () => {
            URL.revokeObjectURL(url);
            resolve(0);
          });
        } catch (e) {
          resolve(0);
        }
      });

      try {
        const duration = await getAudioDuration(audioBlob);
        const size = audioBlob.size || 0;
        // Consider silent if duration very short or size very small
        if (duration < 0.5 || size < 2000) {
          // silent or accidental recording — do nothing and clean up
          console.log('Recording ignored: silent or too short', { duration, size });
          // cleanup UI
          const recordingBox = document.getElementById('voiceRecordingBox');
          const voiceBtn = document.getElementById('voiceOrSend');
          if (recordingBox) recordingBox.classList.add('hidden');
          if (voiceBtn) voiceBtn.classList.remove('recording');
          if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null; }
          isRecording = false;
          return;
        }

        // Convert to File and reuse upload flow
        const audioFile = new File([audioBlob], `voice_${Date.now()}.webm`, { type: audioBlob.type });
        const result = await uploadFileToBackend(audioFile, { quiet: true });

        let audioUrl = '';
        let local = false;
        if (result && result.ok && result.file && result.file.file_url) {
          const root = getApiRoot();
          audioUrl = (result.file.file_url.startsWith('http') ? result.file.file_url : (root + result.file.file_url));
        } else {
          // fallback to blob URL
          audioUrl = URL.createObjectURL(audioBlob);
          local = true;
        }

        // Start transcription and auto-send the transcribed text (no audio bubble in chat)
        const recordingBox = document.getElementById('voiceRecordingBox');
        if (recordingBox) {
          const label = recordingBox.querySelector('.recording-label');
          if (label) label.textContent = 'Transcribing…';
        }

        const transcript = await transcribeVoice({ audioUrl, filename: audioFile.name });
        // restore recording UI label
        if (recordingBox) {
          const label = recordingBox.querySelector('.recording-label');
          if (label) label.textContent = 'Voice Note';
        }

        if (transcript && transcript.trim()) {
          // send the transcribed text as user's message and get bot reply
          await sendTranscribedText(transcript);
        } else {
          // no transcript available — silently ignore or notify user briefly
          console.log('No transcript produced for voice note.');
        }
      } catch (err) {
        console.error('Voice upload failed, saving locally.', err);
        const audioUrl = URL.createObjectURL(audioBlob);
        const recordingBox = document.getElementById('voiceRecordingBox');
        if (recordingBox) {
          const label = recordingBox.querySelector('.recording-label');
          if (label) label.textContent = 'Transcribing…';
        }
        const transcript = await transcribeVoice({ audioUrl, filename: `voice_${Date.now()}.webm` });
        if (recordingBox) {
          const label = recordingBox.querySelector('.recording-label');
          if (label) label.textContent = 'Voice Note';
        }
        if (transcript && transcript.trim()) {
          await sendTranscribedText(transcript);
        }
        try { URL.revokeObjectURL(audioUrl); } catch (e) {}
      }

      // final cleanup (ensure UI hidden and timers cleared)
      try {
        const recordingBoxFinal = document.getElementById('voiceRecordingBox');
        const voiceBtnFinal = document.getElementById('voiceOrSend');
        if (recordingBoxFinal) recordingBoxFinal.classList.add('hidden');
        if (voiceBtnFinal) voiceBtnFinal.classList.remove('recording');
      } catch (e) {}
      if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null; }
      isRecording = false;
    };
    
    mediaRecorder.start();
    isRecording = true;
    recordingStartTime = Date.now();
    
    // Show recording UI
    const recordingBox = document.getElementById('voiceRecordingBox');
    const voiceBtn = document.getElementById('voiceOrSend');
    
    if (recordingBox) {
      recordingBox.classList.remove('hidden');
    }
    
    if (voiceBtn) {
      voiceBtn.classList.add('recording');
    }
    
    // Start timer
    recordingTimer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - recordingStartTime) / 1000);
      const minutes = Math.floor(elapsed / 60);
      const seconds = elapsed % 60;
      const timeEl = document.getElementById('recordingTime');
      if (timeEl) {
        timeEl.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
      }
    }, 1000);
    
  } catch (error) {
    console.error('Error accessing microphone:', error);
    alert('Could not access microphone. Please check permissions.');
  }
}

// Stop voice recording
function stopVoiceRecord(e) {
  if (e) e.preventDefault();
  
  if (!isRecording) return;
  
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
    mediaRecorder.stream.getTracks().forEach(track => track.stop());
  }
  
  // leave UI visible while transcription runs in onstop
}

// Cancel current recording (discard)
function cancelRecording() {
  if (!isRecording) {
    // hide UI if still visible
    const recordingBox = document.getElementById('voiceRecordingBox');
    if (recordingBox) recordingBox.classList.add('hidden');
    return;
  }

  recordingCanceled = true;
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
    try { mediaRecorder.stream.getTracks().forEach(track => track.stop()); } catch (err) {}
  }

  isRecording = false;
  const recordingBox = document.getElementById('voiceRecordingBox');
  const voiceBtn = document.getElementById('voiceOrSend');
  if (recordingBox) recordingBox.classList.add('hidden');
  if (voiceBtn) voiceBtn.classList.remove('recording');

  if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null; }
  // Do not add chat messages for cancel; keep UI clean.
}

// Explicitly send the current recording (stop and upload)
function sendRecording() {
  if (!isRecording) return;
  // ensure not flagged as canceled
  recordingCanceled = false;
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
    try { mediaRecorder.stream.getTracks().forEach(track => track.stop()); } catch (err) {}
  }
  // Leave UI visible until onstop completes transcription and cleanup
}
