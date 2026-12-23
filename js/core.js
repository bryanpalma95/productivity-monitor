/* ============================================================
   Productivity Monitor 2.0 - Core Module v2.4.0
   Estado global, almacenamiento, proveedores IA/STT y utilidades
   ============================================================ */

const APP_VERSION = '2.4.0';

// ===== Estado Global =====
const App = {
  sessions: [],
  currentSession: null,
  screenStream: null,
  systemAudioStream: null,
  audioStream: null,
  recognition: null,
  transcriptBuffer: [],
  screenshotInterval: null,
  systemTranscriptionInterval: null,
  micTranscriptionInterval: null,
  audioContext: null,
  analyser: null,
  visualizerInterval: null,
  privacyMode: false,
  isRecording: false,
  restoredSession: null,
  screenshotsEnabled: true,
  sttStats: { pending: 0, rateLimited: false, provider: 'groq' }
};

// Debounce timer para sincronización con Firestore
let _cloudSyncTimer = null;

// ===== Almacenamiento Local =====
const Storage = {
  KEY: 'productivity_monitor_2_data',
  META_KEY: 'productivity_monitor_2_meta',
  MAX_SCREENSHOTS_PER_SESSION: 50,

  load() {
    try {
      const data = localStorage.getItem(this.KEY);
      return data ? JSON.parse(data) : { sessions: [] };
    } catch (e) {
      console.error('Error cargando datos:', e);
      return { sessions: [] };
    }
  },

  save(data) {
    try {
      localStorage.setItem(this.KEY, JSON.stringify(data));
    } catch (e) {
      console.error('Error guardando datos:', e);
      showToast('⚠️ Error al guardar datos. El almacenamiento está lleno.', 'error');
    }
  },

  getSessions() {
    return this.load().sessions || [];
  },

  saveSessions(sessions) {
    const data = this.load();
    data.sessions = sessions;
    this.save(data);
  },

  addSession(session) {
    const sessions = this.getSessions();
    const now = Date.now();
    sessions.unshift({ ...session, updatedAt: session.updatedAt || now });
    this.saveSessions(sessions);
    this.syncToCloud(true);
  },

  updateSession(sessionId, updates) {
    const sessions = this.getSessions();
    const idx = sessions.findIndex(s => s.id === sessionId);
    if (idx !== -1) {
      sessions[idx] = { ...sessions[idx], ...updates, updatedAt: Date.now() };
      this.saveSessions(sessions);
      // Solo forzar sync inmediato si se cerró la sesión o se guardó resumen/informe
      const immediate = updates.status === 'ended' || 'aiSummary' in updates || 'aiDetailedReport' in updates;
      this.syncToCloud(immediate);
    }
  },

  getSession(sessionId) {
    return this.getSessions().find(s => s.id === sessionId);
  },

  deleteSession(sessionId) {
    const sessions = this.getSessions().filter(s => s.id !== sessionId);
    this.saveSessions(sessions);
    this.syncToCloud(true);
  },

  clearAll() {
    localStorage.removeItem(this.KEY);
    localStorage.removeItem(this.META_KEY);
    localStorage.removeItem('project_context');
    this.syncToCloud(true);
  },

  // ===== Contexto del Proyecto (Resumen IA + Transcripción en vivo) =====
  PROJECT_CONTEXT_KEY: 'project_context',

  getProjectContext() {
    return localStorage.getItem(this.PROJECT_CONTEXT_KEY) || '';
  },

  saveProjectContext(text) {
    if (text && text.trim()) {
      localStorage.setItem(this.PROJECT_CONTEXT_KEY, text.trim());
    } else {
      localStorage.removeItem(this.PROJECT_CONTEXT_KEY);
    }
  },

  clearProjectContext() {
    localStorage.removeItem(this.PROJECT_CONTEXT_KEY);
  },

  // ===== Proveedor de Transcripción en Tiempo Real (STT) =====
  STT_CONFIG_KEY: 'stt_provider_config',

  STT_PROVIDERS: {
    groq: {
      name: 'Groq Whisper (gratis, VAD inteligente)',
      models: [
        { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo (rápido, $0.04/h)' },
        { id: 'whisper-large-v3', name: 'Whisper Large v3 (máxima precisión)' }
      ],
      defaultModel: 'whisper-large-v3-turbo',
      keyPlaceholder: 'gsk_...',
      requiresKey: true,
      streaming: false,
      supportsDiarization: false
    },
    deepgram: {
      name: 'Deepgram Nova-3 (WebSocket tiempo real)',
      models: [
        { id: 'nova-3', name: 'Nova-3 (recomendado, <300ms + diarización)' }
      ],
      defaultModel: 'nova-3',
      keyPlaceholder: 'Token de Deepgram...',
      requiresKey: true,
      streaming: true,
      supportsDiarization: true
    },
    webspeech: {
      name: 'Web Speech API (navegador, sin API key)',
      models: [
        { id: 'browser', name: 'Reconocimiento nativo Chrome/Edge' }
      ],
      defaultModel: 'browser',
      keyPlaceholder: 'No requiere API key',
      requiresKey: false,
      streaming: true,
      supportsDiarization: false
    }
  },

  getSTTConfig() {
    const legacyGroqKey = localStorage.getItem('groq_api_key') || '';
    try {
      const saved = localStorage.getItem(this.STT_CONFIG_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // Asegurar compatibilidad con groq_api_key legacy
        if (parsed.provider === 'groq' && !parsed.apiKey && legacyGroqKey) {
          parsed.apiKey = legacyGroqKey;
        }
        return {
          provider: parsed.provider || (legacyGroqKey ? 'groq' : 'webspeech'),
          model: parsed.model || (this.STT_PROVIDERS[parsed.provider]?.defaultModel || 'whisper-large-v3-turbo'),
          apiKey: parsed.apiKey || '',
          language: parsed.language || 'es',
          diarize: parsed.diarize !== false,
          useContextHints: parsed.useContextHints !== false,
          keys: parsed.keys || (legacyGroqKey ? { groq: legacyGroqKey } : {})
        };
      }
    } catch (e) {}

    return {
      provider: legacyGroqKey ? 'groq' : 'groq',
      model: 'whisper-large-v3-turbo',
      apiKey: legacyGroqKey,
      language: 'es',
      diarize: true,
      useContextHints: true,
      keys: legacyGroqKey ? { groq: legacyGroqKey } : {}
    };
  },

  saveSTTConfig(config) {
    const current = this.getSTTConfig();
    const keys = { ...(current.keys || {}), ...(config.keys || {}) };
    if (config.provider && config.apiKey !== undefined) {
      keys[config.provider] = config.apiKey;
    }
    const merged = {
      ...current,
      ...config,
      keys
    };
    localStorage.setItem(this.STT_CONFIG_KEY, JSON.stringify(merged));
    // Mantener compatibilidad con código que lea groq_api_key
    if (keys.groq) {
      localStorage.setItem('groq_api_key', keys.groq);
    } else if (config.provider === 'groq' && config.apiKey === '') {
      localStorage.removeItem('groq_api_key');
    }
    return merged;
  },

  // ===== Proveedor IA Configurable (Resúmenes e Informes) =====
  AI_PROVIDER_KEY: 'ai_provider_config',

  AI_PROVIDERS: {
    openrouter: {
      name: 'OpenRouter (gratuito)',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      models: [
        { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron Ultra 550B (gratis, contexto amplio)' },
        { id: 'nvidia/nemotron-3.5-super-vl:free', name: 'Nemotron 3.5 Super VL (gratis)' },
        { id: 'z-ai/glm-5.3:free', name: 'GLM-5.3 (gratis, contexto largo)' },
        { id: 'openrouter/auto', name: 'Auto (mejor modelo disponible)' },
        { id: 'openrouter/free', name: 'Free Auto (fallback gratuito)' }
      ],
      defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b:free',
      keyPlaceholder: 'sk-or-...',
      contextLimitChars: 80000,
      headers: (key) => ({
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': window.location.origin,
        'X-Title': 'Productivity Monitor'
      })
    },
    openai: {
      name: 'OpenAI (GPT-6)',
      url: 'https://api.openai.com/v1/chat/completions',
      models: [
        { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol (recomendado)' },
        { id: 'gpt-6-luna', name: 'GPT-6 Luna (rápido y económico)' },
        { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra (redacción)' },
        { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra (análisis profundo)' }
      ],
      defaultModel: 'gpt-6.2-sol',
      keyPlaceholder: 'sk-...',
      contextLimitChars: 80000,
      headers: (key) => ({
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json'
      })
    },
    groq: {
      name: 'Groq (ultra rápido)',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      models: [
        { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B (alta calidad)' },
        { id: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B (ultra rápido)' },
        { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B (estructurado)' },
        { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B (legacy)' }
      ],
      defaultModel: 'openai/gpt-oss-120b',
      keyPlaceholder: 'gsk_...',
      contextLimitChars: 48000,
      headers: (key) => ({
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json'
      })
    },
    anthropic: {
      name: 'Anthropic (Claude)',
      url: 'https://api.anthropic.com/v1/messages',
      models: [
        { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6 (recomendado)' },
        { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5 (rápido)' },
        { id: 'claude-opus-5-6', name: 'Claude Opus 5.6 (máxima calidad)' }
      ],
      defaultModel: 'claude-sonnet-5-6',
      keyPlaceholder: 'sk-ant-...',
      format: 'anthropic',
      contextLimitChars: 120000,
      headers: (key) => ({
        'x-api-key': key,
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      })
    },
    mistral: {
      name: 'Mistral AI',
      url: 'https://api.mistral.ai/v1/chat/completions',
      models: [
        { id: 'mistral-large-latest', name: 'Mistral Large' },
        { id: 'mistral-small-latest', name: 'Mistral Small' }
      ],
      defaultModel: 'mistral-large-latest',
      keyPlaceholder: 'API key...',
      contextLimitChars: 64000,
      headers: (key) => ({
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json'
      })
    },
    custom: {
      name: 'Personalizado (Custom URL)',
      url: '',
      models: [],
      defaultModel: '',
      keyPlaceholder: 'API key...',
      contextLimitChars: 40000,
      headers: (key) => ({
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json'
      })
    }
  },

  getAIProviderConfig() {
    try {
      const saved = localStorage.getItem(this.AI_PROVIDER_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return {
      provider: 'openrouter',
      model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
      apiKey: localStorage.getItem('openrouter_api_key') || '',
      customUrl: ''
    };
  },

  saveAIProviderConfig(config) {
    localStorage.setItem(this.AI_PROVIDER_KEY, JSON.stringify(config));
    if (config.provider === 'openrouter' && config.apiKey) {
      localStorage.setItem('openrouter_api_key', config.apiKey);
    }
  },

  // Sincronizar con la nube con debounce (evita saturar Firestore en cada frase transcrita)
  syncToCloud(immediate = false) {
    if (typeof isLoggedIn !== 'function' || !isLoggedIn() || typeof pushToCloud !== 'function') {
      return;
    }
    clearTimeout(_cloudSyncTimer);
    if (immediate) {
      _cloudSyncTimer = null;
      pushToCloud();
    } else {
      _cloudSyncTimer = setTimeout(() => {
        _cloudSyncTimer = null;
        pushToCloud();
      }, 2500);
    }
  },

  flushCloudSync() {
    if (_cloudSyncTimer) {
      clearTimeout(_cloudSyncTimer);
      _cloudSyncTimer = null;
      if (typeof isLoggedIn === 'function' && isLoggedIn() && typeof pushToCloud === 'function') {
        pushToCloud();
      }
    }
  },

  // Métricas de almacenamiento
  getUsage() {
    let total = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const value = localStorage.getItem(key);
      total += (key.length + (value ? value.length : 0)) * 2;
    }
    return total;
  },

  getQuota() {
    return 5 * 1024 * 1024;
  },

  getUsagePercent() {
    const usage = this.getUsage();
    const quota = this.getQuota();
    return Math.min(100, Math.round((usage / quota) * 100));
  },

  // Compresión de capturas
  compressScreenshot(dataUrl, maxWidth = 1280) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }
};

// ===== Extracción de vocabulario del Contexto del Proyecto para STT =====
// Extrae términos clave, correcciones fonéticas y nombres de equipo desde el texto libre
// de "Contexto del Proyecto" para usarlos como:
//   - `prompt` en Groq Whisper (vocabulario + continuidad)
//   - `keyterm` en Deepgram Nova-3 (multi-parámetro ?keyterm=...)
function extractSTTContextHints(rawContext) {
  const text = (rawContext || Storage.getProjectContext() || '').trim();
  if (!text) return { keyterms: [], whisperGlossary: '' };

  const terms = new Set();
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Formato corrección fonética: ... → Término Correcto
    const arrowMatch = line.match(/[→>-]{1,2}\s*([A-Za-zÁÉÍÓÚáéíóúÑñ0-9][A-Za-zÁÉÍÓÚáéíóúÑñ0-9\s./-]{1,38})/);
    if (arrowMatch) {
      const target = arrowMatch[1].replace(/\(.*?\)/g, '').trim();
      if (target.length >= 2 && target.length <= 35) terms.add(target);
      continue;
    }

    // Formato lista "Término: descripción" o "- Nombre (alias): rol"
    const kvMatch = line.match(/^[-•*]?\s*([A-Za-zÁÉÍÓÚáéíóúÑñ0-9][A-Za-zÁÉÍÓÚáéíóúÑñ0-9\s/+.-]{1,32}?)(?:\s*\([^)]*\))?\s*:/);
    if (kvMatch) {
      const key = kvMatch[1].trim();
      const upper = key.toUpperCase();
      // Ignorar encabezados de sección del bloque
      if (!['GLOSARIO', 'GLOSARIO TÉCNICO', 'EQUIPO', 'EQUIPO DEL PROYECTO', 'CORRECCIONES', 'CORRECCIONES FONÉTICAS', 'REGLAS', 'REGLAS DE NEGOCIO CLAVE', 'STREAMS DEL PROYECTO', 'CONTEXTO', 'CONTEXTO DEL PROYECTO', 'PROYECTO'].includes(upper)) {
        if (key.length >= 2 && key.length <= 30) terms.add(key);
      }
    }
  }

  // Fallback: si el usuario pegó texto separado por comas/espacios sin formato "clave: valor"
  if (terms.size === 0) {
    const matches = text.match(/\b[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚáéíóúÑñ0-9-]{2,}\b/g) || [];
    matches.slice(0, 25).forEach(m => terms.add(m));
  }

  const keyterms = Array.from(terms).slice(0, 40);
  // Whisper acepta ~224 tokens en `prompt`: mantener el glosario corto (~320 chars)
  // para dejar espacio al texto previo del chunk anterior.
  const whisperGlossary = keyterms.length > 0
    ? keyterms.join(', ').slice(0, 320)
    : text.replace(/\s+/g, ' ').slice(0, 280);

  return { keyterms, whisperGlossary };
}

// ===== Utilidades =====
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(ts) {
  return `${formatDate(ts)} ${formatTime(ts)}`;
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = `toast show ${type}`;
  setTimeout(() => toast.classList.remove('show'), 3200);
}

// Notificaciones del sistema
function showSystemNotification(title, body) {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body, icon: 'favicon.svg' });
  } else if (Notification.permission !== 'denied') {
    Notification.requestPermission().then(perm => {
      if (perm === 'granted') {
        new Notification(title, { body, icon: 'favicon.svg' });
      }
    });
  }
}

// ===== Navegación =====
function switchView(viewName) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.querySelectorAll('.bn-item').forEach(n => n.classList.remove('active'));

  const view = document.getElementById(`view-${viewName}`);
  if (view) view.classList.add('active');

  const navItem = document.querySelector(`.nav-item[data-view="${viewName}"]`);
  if (navItem) navItem.classList.add('active');

  const bnItem = document.querySelector(`.bn-item[data-view="${viewName}"]`);
  if (bnItem) bnItem.classList.add('active');

  if (window.innerWidth < 768) {
    closeSidebar();
  }

  if (viewName === 'dashboard') loadDashboard();
  if (viewName === 'sessions') loadSessions();
  if (viewName === 'reports') loadReports();
  if (viewName === 'data') {
    updateStorageIndicator();
    if (typeof initGroqKeyUI === 'function') initGroqKeyUI();
    if (typeof initSTTProviderUI === 'function') initSTTProviderUI();
    if (typeof initProjectContextUI === 'function') initProjectContextUI();
    if (typeof initAIProviderUI === 'function') initAIProviderUI();
  }

  // Persistir vista en el hash para sobrevivir recargas
  history.replaceState(null, '', '#' + viewName);

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Restaura la vista desde el hash de la URL (si existe)
function restoreViewFromHash() {
  const valid = ['dashboard', 'monitor', 'sessions', 'reports', 'search', 'data'];
  const hash = window.location.hash.replace('#', '');
  switchView(valid.includes(hash) ? hash : 'dashboard');
}

function closeSidebar() {
  const sidebar = document.querySelector('.sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  sidebar?.classList.remove('open');
  overlay?.classList.remove('show');
  document.body.style.overflow = '';
}

function getTypeLabel(type) {
  const labels = {
    work: 'Trabajo',
    meeting: 'Reunión',
    individual: 'Individual',
    study: 'Estudio'
  };
  return labels[type] || type;
}
