/* ============================================================
   Productivity Monitor 2.0 - Monitor Module v2.4.0
   Transcripción en tiempo real multi-proveedor:
     1) Deepgram Nova-3 (WebSocket streaming + diarización + keyterms)
     2) Groq Whisper (VAD real + overlap + prompt contextual + verbose_json + retry 429)
     3) Web Speech API (fallback nativo del navegador sin API key)
   ============================================================ */

// ===== Compatibilidad legacy Groq API Key helpers =====
function getGroqApiKey() {
  const cfg = Storage.getSTTConfig();
  if (cfg.keys?.groq) return cfg.keys.groq;
  return localStorage.getItem('groq_api_key') || '';
}

function saveGroqApiKey() {
  const input = document.getElementById('groqApiKeyInput');
  if (!input) return;
  const key = input.value.trim();
  if (!key) { showToast('⚠️ Ingresa una API key primero', 'error'); return; }
  if (key.length < 20) { showToast('⚠️ La key parece demasiado corta', 'error'); return; }
  localStorage.setItem('groq_api_key', key);
  Storage.saveSTTConfig({ provider: 'groq', apiKey: key, keys: { groq: key } });
  updateGroqKeyStatus();
  if (typeof initSTTProviderUI === 'function') initSTTProviderUI();
  showToast('✅ API key de Groq guardada.');
}

function clearGroqApiKey() {
  localStorage.removeItem('groq_api_key');
  const cfg = Storage.getSTTConfig();
  const keys = { ...(cfg.keys || {}) };
  delete keys.groq;
  Storage.saveSTTConfig({
    apiKey: cfg.provider === 'groq' ? '' : cfg.apiKey,
    keys
  });
  const input = document.getElementById('groqApiKeyInput');
  if (input) input.value = '';
  updateGroqKeyStatus();
  showToast('🗑️ API key eliminada');
}

function onGroqKeyInput() {}

function toggleGroqKeyVisibility() {
  const input = document.getElementById('groqApiKeyInput');
  const icon = document.getElementById('groqKeyEyeIcon');
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    if (icon) icon.className = 'fas fa-eye-slash';
  } else {
    input.type = 'password';
    if (icon) icon.className = 'fas fa-eye';
  }
}

function updateGroqKeyStatus() {
  const key = getGroqApiKey();
  const statusEl = document.getElementById('groqKeyStatus');
  const input = document.getElementById('groqApiKeyInput');
  if (!statusEl) return;
  if (key) {
    if (input && !input.value) input.value = key;
    statusEl.innerHTML = '<i class="fas fa-check-circle" style="color:var(--success)"></i> API key configurada — transcripción con <strong>Groq Whisper</strong>.';
  } else {
    statusEl.innerHTML = '<i class="fas fa-info-circle"></i> Sin API key — usando reconocimiento de voz del navegador como fallback.';
  }
}

function initGroqKeyUI() {
  const key = getGroqApiKey();
  const input = document.getElementById('groqApiKeyInput');
  if (input && key) input.value = key;
  updateGroqKeyStatus();
  initOpenRouterKeyUI();
}

// ===== OpenRouter API Key helpers (legacy para compatibilidad) =====
function getOpenRouterApiKey() {
  return localStorage.getItem('openrouter_api_key') || '';
}

function saveOpenRouterApiKey() {
  const input = document.getElementById('openrouterApiKeyInput');
  if (!input) return;
  const key = input.value.trim();
  if (!key) { showToast('⚠️ Ingresa una API key primero', 'error'); return; }
  if (key.length < 20) { showToast('⚠️ La key parece demasiado corta', 'error'); return; }
  localStorage.setItem('openrouter_api_key', key);
  updateOpenRouterKeyStatus();
  showToast('✅ API key de OpenRouter guardada');
}

function clearOpenRouterApiKey() {
  localStorage.removeItem('openrouter_api_key');
  const input = document.getElementById('openrouterApiKeyInput');
  if (input) input.value = '';
  updateOpenRouterKeyStatus();
  showToast('🗑️ API key de OpenRouter eliminada');
}

function toggleOpenRouterKeyVisibility() {
  const input = document.getElementById('openrouterApiKeyInput');
  const icon = document.getElementById('openrouterKeyEyeIcon');
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    if (icon) icon.className = 'fas fa-eye-slash';
  } else {
    input.type = 'password';
    if (icon) icon.className = 'fas fa-eye';
  }
}

function updateOpenRouterKeyStatus() {
  const key = getOpenRouterApiKey();
  const statusEl = document.getElementById('openrouterKeyStatus');
  const input = document.getElementById('openrouterApiKeyInput');
  if (!statusEl) return;
  if (key) {
    if (input && !input.value) input.value = key;
    statusEl.innerHTML = '<i class="fas fa-check-circle" style="color:var(--success)"></i> API key configurada — el Resumen IA está disponible.';
  } else {
    statusEl.innerHTML = '<i class="fas fa-info-circle"></i> Sin API key — el Resumen IA no estará disponible.';
  }
}

function initOpenRouterKeyUI() {
  const key = getOpenRouterApiKey();
  const input = document.getElementById('openrouterApiKeyInput');
  if (input && key) input.value = key;
  updateOpenRouterKeyStatus();
}

// ===== Variables de módulo =====
let _systemController = null;
let _micController = null;
let _speechRetryCount = 0;
let _speechRetryTimer = null;
const _MAX_SPEECH_RETRIES = 10;

// Último texto transcrito por fuente (para continuity prompt de Whisper y dedup de overlap)
const _lastTranscriptBySource = { mic: '', system: '' };

// Cola secuencial por fuente para Groq Whisper (preserva orden y evita ráfagas 429)
const _groqQueue = { mic: [], system: [] };
const _groqBusy = { mic: false, system: false };
let _groqRateLimitUntil = 0;
let _invalidKeyAlerted = false;

// ===== Frame Differencing — captura por cambio de pantalla =====
const DIFF_SAMPLE_INTERVAL = 2000;
const DIFF_THRESHOLD = 0.08;
const DIFF_COOLDOWN = 5000;
const DIFF_CANVAS_WIDTH = 160;

let _prevFrameData = null;
let _lastDiffCapture = 0;
let _diffAnalysisInterval = null;

function startDiffAnalysis() {
  stopDiffAnalysis();
  _prevFrameData = null;

  _diffAnalysisInterval = setInterval(async () => {
    if (!App.screenStream || !App.currentSession) return;

    const video = document.querySelector('#screenPreview video');
    if (!video || video.videoWidth === 0) return;

    const w = DIFF_CANVAS_WIDTH;
    const h = Math.round(video.videoHeight * w / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);

    const currentData = ctx.getImageData(0, 0, w, h).data;

    if (_prevFrameData && _prevFrameData.length === currentData.length) {
      const diffRatio = _calculateFrameDiff(_prevFrameData, currentData);
      const now = Date.now();

      if (diffRatio > DIFF_THRESHOLD && (now - _lastDiffCapture) > DIFF_COOLDOWN) {
        _lastDiffCapture = now;
        console.log(`[Diff] Cambio detectado (${(diffRatio * 100).toFixed(1)}%) — capturando`);
        captureScreenshot();
      }
    }

    _prevFrameData = currentData;
  }, DIFF_SAMPLE_INTERVAL);
}

function stopDiffAnalysis() {
  clearInterval(_diffAnalysisInterval);
  _diffAnalysisInterval = null;
  _prevFrameData = null;
}

function _calculateFrameDiff(prev, curr) {
  const w = DIFF_CANVAS_WIDTH;
  const totalPixels = prev.length / 4;
  const h = Math.round(totalPixels / w);

  const xStart = Math.round(w * 0.15);
  const xEnd   = Math.round(w * 0.85);
  const yStart = Math.round(h * 0.10);
  const yEnd   = Math.round(h * 0.90);

  let diffPixels = 0;
  let analyzed = 0;

  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const i = (y * w + x) * 4;
      if (Math.abs(prev[i] - curr[i]) > 25) diffPixels++;
      analyzed++;
    }
  }

  return analyzed > 0 ? diffPixels / analyzed : 0;
}

// ===== Captura de Pantalla =====
async function startScreenCapture() {
  if (App.privacyMode) {
    showToast('🔒 Modo privacidad activado. Desactívalo para monitorear.', 'error');
    return;
  }

  try {
    App.screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 5 },
      audio: true
    });

    const audioTracks = App.screenStream.getAudioTracks();
    if (audioTracks.length > 0) {
      App.systemAudioStream = new MediaStream(audioTracks);
    }

    const video = document.createElement('video');
    video.srcObject = App.screenStream;
    video.autoplay = true;
    video.muted = true;
    video.style.width = '100%';
    video.style.borderRadius = '8px';

    const preview = document.getElementById('screenPreview');
    if (preview) {
      preview.innerHTML = '';
      preview.appendChild(video);
    }

    const btnStart = document.getElementById('btnStartScreen');
    const btnStop = document.getElementById('btnStopScreen');
    if (btnStart) btnStart.style.display = 'none';
    if (btnStop) btnStop.style.display = 'inline-flex';

    const status = document.getElementById('screenStatus');
    if (status) status.innerHTML = '<span class="status-badge active"><i class="fas fa-circle"></i> Capturando</span>';

    if (App.currentSession) {
      startScreenshotInterval();
    }

    App.screenStream.getVideoTracks()[0].addEventListener('ended', () => {
      stopScreenCapture();
    });

    showToast('📺 Captura de pantalla iniciada');
  } catch (err) {
    console.error('Error al capturar pantalla:', err);
    if (err.name === 'NotAllowedError') {
      showToast('❌ Permiso de pantalla denegado. Acepta el diálogo para compartir.', 'error');
    } else if (err.name === 'AbortError') {
      showToast('ℹ️ Captura de pantalla cancelada', 'info');
    } else {
      showToast('❌ No se pudo iniciar la captura de pantalla', 'error');
    }
  }
}

function stopScreenCapture() {
  // Si el audio del sistema estaba corriendo solo desde screenStream, detener su transcripción
  if (_systemController && App.screenStream && App.systemAudioStream) {
    const sysTrack = App.systemAudioStream.getAudioTracks()[0];
    const scrTracks = App.screenStream.getAudioTracks();
    if (sysTrack && scrTracks.includes(sysTrack)) {
      stopSystemTranscription();
    }
  }

  if (App.screenStream) {
    App.screenStream.getTracks().forEach(t => t.stop());
    App.screenStream = null;
  }

  App.systemAudioStream = null;

  clearInterval(App.screenshotInterval);
  App.screenshotInterval = null;
  stopDiffAnalysis();

  const preview = document.getElementById('screenPreview');
  if (preview) {
    preview.innerHTML = `
      <div class="preview-placeholder">
        <i class="fas fa-desktop"></i>
        <p>La captura de pantalla aparecerá aquí</p>
      </div>
    `;
  }

  const btnStart = document.getElementById('btnStartScreen');
  const btnStop = document.getElementById('btnStopScreen');
  if (btnStart) btnStart.style.display = 'inline-flex';
  if (btnStop) btnStop.style.display = 'none';

  const status = document.getElementById('screenStatus');
  if (status) status.innerHTML = '<span class="status-badge idle"><i class="fas fa-circle"></i> Inactivo</span>';
}

function startScreenshotInterval() {
  clearInterval(App.screenshotInterval);
  App.screenshotInterval = null;

  if (!App.screenshotsEnabled) {
    stopDiffAnalysis();
    return;
  }

  captureScreenshot();

  App.screenshotInterval = setInterval(() => {
    if (App.currentSession && App.screenStream && App.screenshotsEnabled) {
      captureScreenshot();
    }
  }, 30000);

  startDiffAnalysis();
}

function toggleScreenshots(enabled) {
  App.screenshotsEnabled = enabled;
  const statusEl = document.getElementById('screenshotsStatus');

  if (enabled) {
    if (App.currentSession && App.screenStream) {
      startScreenshotInterval();
    }
    if (statusEl) statusEl.textContent = 'cada 30s + cambios detectados';
    showToast('📸 Capturas automáticas activadas');
  } else {
    clearInterval(App.screenshotInterval);
    App.screenshotInterval = null;
    stopDiffAnalysis();
    if (statusEl) statusEl.textContent = 'desactivadas';
    showToast('⏸️ Capturas automáticas desactivadas', 'info');
  }
}

async function captureScreenshot() {
  if (!App.screenStream || !App.currentSession) return;

  const video = document.querySelector('#screenPreview video');
  if (!video || video.videoWidth === 0) return;

  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0);

  const dataUrl = canvas.toDataURL('image/png');
  const compressed = await Storage.compressScreenshot(dataUrl);

  const screenshotId = generateId();
  const sessionId = App.currentSession.id;

  const screenshot = {
    id: screenshotId,
    timestamp: Date.now()
  };

  if (typeof isLoggedIn === 'function' && isLoggedIn() &&
      typeof uploadScreenshot === 'function') {
    const storageUrl = await uploadScreenshot(sessionId, screenshotId, compressed);
    if (storageUrl) {
      screenshot.storageUrl = storageUrl;
    } else {
      screenshot.dataUrl = compressed;
    }
  } else {
    screenshot.dataUrl = compressed;
  }

  const session = Storage.getSession(sessionId);
  if (session) {
    const screenshots = session.screenshots || [];
    if (screenshots.length >= Storage.MAX_SCREENSHOTS_PER_SESSION) {
      screenshots.shift();
    }
    screenshots.push(screenshot);
    Storage.updateSession(sessionId, { screenshots });
  }
}

// ===== Helpers de proveedor STT activo =====
function getEffectiveSTTConfig() {
  const cfg = Storage.getSTTConfig();
  const provider = cfg.provider || 'groq';
  const apiKey = (cfg.keys?.[provider] || cfg.apiKey || '').trim();

  if (provider === 'deepgram' && apiKey) {
    return { ...cfg, provider: 'deepgram', apiKey, model: cfg.model || 'nova-3' };
  }
  if (provider === 'groq' && apiKey) {
    return { ...cfg, provider: 'groq', apiKey, model: cfg.model || 'whisper-large-v3-turbo' };
  }
  // Si eligió Groq/Deepgram sin key, probar si existe Groq key legacy antes de Web Speech
  const legacyGroq = getGroqApiKey();
  if (provider !== 'webspeech' && legacyGroq) {
    return { ...cfg, provider: 'groq', apiKey: legacyGroq, model: 'whisper-large-v3-turbo' };
  }
  return { ...cfg, provider: 'webspeech', apiKey: '', model: 'browser' };
}

function getSTTProviderLabel(cfg) {
  if (cfg.provider === 'deepgram') return `Deepgram ${cfg.model || 'nova-3'} (tiempo real)`;
  if (cfg.provider === 'groq') return `Groq ${cfg.model || 'whisper-large-v3-turbo'} (VAD)`;
  return 'Web Speech API';
}

function _updateTranscriptStatus(text, active = true) {
  const ts = document.getElementById('transcriptStatus');
  if (!ts) return;
  const pending = _groqQueue.mic.length + _groqQueue.system.length + (_groqBusy.mic ? 1 : 0) + (_groqBusy.system ? 1 : 0);
  const queueSuffix = pending > 0 ? ` · ${pending} en cola` : '';
  const cls = active ? 'active' : 'idle';
  ts.innerHTML = `<span class="status-badge ${cls}"><i class="fas fa-circle"></i> ${escapeHtml(text + queueSuffix)}</span>`;
}

// ===== Filtro de alucinaciones Whisper y deduplicación de overlap =====
const WHISPER_HALLUCINATION_PATTERNS = [
  /subt[ií]tulos?\s+(realizados|creados|hechos)\s+por/i,
  /amara\.org/i,
  /gracias\s+por\s+ver(\s+el\s+video|\s+este\s+video)?/i,
  /no\s+olvides\s+suscribirte/i,
  /suscr[ií]bete\s+al\s+canal/i,
  /dale\s+like\s+y\s+suscr/i,
  /^\[?(m[uú]sica|aplausos|risas|silencio|ruido)\]?\.?$/i,
  /^\(?m[uú]sica\)?\.?$/i,
  /^gracias\.?$/i,
  /^muchas\s+gracias\.?$/i,
  /^ok\.?$/i,
  /^\.{1,5}$/,
  /^[,\s.;:!?¿¡\-–—]+$/,
  /transcripci[oó]n\s+(realizada|por)/i,
  /traducci[oó]n\s+por/i
];

function isWhisperHallucination(text) {
  const clean = (text || '').trim();
  if (clean.length < 2) return true;
  if (WHISPER_HALLUCINATION_PATTERNS.some(p => p.test(clean))) return true;
  // Detectar bucle repetitivo de la misma palabra ("gracias gracias gracias gracias")
  const words = clean.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 4) {
    const unique = new Set(words);
    if (unique.size === 1) return true;
    if (words.length >= 6 && unique.size / words.length < 0.3) return true;
  }
  return false;
}

function deduplicateOverlap(prevText, nextText) {
  if (!prevText || !nextText) return nextText;
  const normalize = (w) => w.toLowerCase().replace(/[^a-záéíóúüñ0-9]/gi, '');
  const prevWords = prevText.trim().split(/\s+/);
  const nextWords = nextText.trim().split(/\s+/);
  const maxOverlap = Math.min(8, prevWords.length, nextWords.length);

  for (let k = maxOverlap; k >= 2; k--) {
    const tail = prevWords.slice(-k).map(normalize).join(' ');
    const head = nextWords.slice(0, k).map(normalize).join(' ');
    if (tail && tail === head) {
      return nextWords.slice(k).join(' ').trim();
    }
  }
  return nextText.trim();
}

function getBestAudioMimeType() {
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find(m => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) || '';
}

// ===== Audio y Transcripción =====
function handleAudioSourceChange() {
  const hasMic = document.getElementById('audioSourceMic')?.checked;
  const hasSystem = document.getElementById('audioSourceSystem')?.checked;
  const hint = document.getElementById('audioSourceHint');
  const btnStart = document.getElementById('btnStartAudio');
  const sysInstructions = document.getElementById('systemAudioInstructions');

  if (sysInstructions) sysInstructions.style.display = hasSystem ? 'block' : 'none';
  if (!hint || !btnStart) return;

  if (!hasMic && !hasSystem) {
    hint.innerHTML = '<i class="fas fa-exclamation-triangle" style="color:var(--warning)"></i> <span>Selecciona al menos una fuente.</span>';
    btnStart.disabled = true;
    return;
  }
  btnStart.disabled = false;

  const cfg = getEffectiveSTTConfig();
  const parts = [];
  if (hasMic) parts.push('🎤 Micrófono');
  if (hasSystem) parts.push('🔊 Sistema');
  let msg = parts.join(' + ') + '. ';
  msg += `Motor: ${getSTTProviderLabel(cfg)}.`;
  if (hasSystem && cfg.provider === 'webspeech') {
    msg += ' (Web Speech solo transcribe micrófono; configura Groq o Deepgram para audio del sistema).';
  }
  hint.innerHTML = `<i class="fas fa-info-circle"></i> <span>${escapeHtml(msg)}</span>`;
}

async function startAudioCapture() {
  if (App.privacyMode) {
    showToast('🔒 Modo privacidad activado.', 'error');
    return;
  }

  _invalidKeyAlerted = false;
  const useMic    = document.getElementById('audioSourceMic')?.checked ?? true;
  const useSystem = document.getElementById('audioSourceSystem')?.checked ?? false;

  if (!useMic && !useSystem) {
    showToast('⚠️ Selecciona al menos una fuente de audio.', 'error');
    return;
  }

  try {
    // ── 1. Micrófono via getUserMedia ──
    if (useMic) {
      App.audioStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    }

    // ── 2. Audio del sistema ──
    if (useSystem) {
      const cfg = getEffectiveSTTConfig();
      const canTranscribeSystem = cfg.provider === 'groq' || cfg.provider === 'deepgram';

      if (App.systemAudioStream && App.systemAudioStream.getAudioTracks().length > 0
          && App.systemAudioStream.getAudioTracks()[0].readyState === 'live') {
        const statusMsg = document.getElementById('systemAudioStatusMsg');
        if (statusMsg) statusMsg.innerHTML = canTranscribeSystem
          ? `<span style="color:var(--success)">✅ Audio del sistema capturado (desde pantalla compartida). Motor: <strong>${escapeHtml(getSTTProviderLabel(cfg))}</strong>.</span>`
          : '<span style="color:var(--warning)">⚠️ Audio capturado, pero necesitas Groq o Deepgram API key para transcribirlo.</span>';
        startSystemAudioTranscription();
        showToast('🔊 Audio del sistema reutilizado desde pantalla compartida');
      } else {
        try {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              suppressLocalAudioPlayback: false
            }
          });

          displayStream.getVideoTracks().forEach(t => t.stop());

          const audioTracks = displayStream.getAudioTracks();
          const statusMsg = document.getElementById('systemAudioStatusMsg');

          if (audioTracks.length === 0) {
            if (statusMsg) statusMsg.innerHTML =
              '<span style="color:var(--warning)">⚠️ No se detectó audio del sistema. ' +
              'Asegúrate de marcar <strong>"Compartir audio del sistema"</strong> en el diálogo antes de hacer clic en "Compartir".</span>';
            showToast('⚠️ Sin audio del sistema — marca la opción en el diálogo del navegador', 'error');
          } else {
            App.systemAudioStream = new MediaStream(audioTracks);
            audioTracks[0].addEventListener('ended', () => {
              stopSystemTranscription();
              App.systemAudioStream = null;
              const s = document.getElementById('audioStatus');
              if (s && !App.audioStream) s.innerHTML = '<span class="status-badge idle"><i class="fas fa-circle"></i> Sistema detenido</span>';
            });

            startSystemAudioTranscription();

            if (statusMsg) statusMsg.innerHTML = canTranscribeSystem
              ? `<span style="color:var(--success)">✅ Audio del sistema capturado. Motor: <strong>${escapeHtml(getSTTProviderLabel(cfg))}</strong>.</span>`
              : '<span style="color:var(--warning)">⚠️ Audio capturado, pero <strong>necesitas Groq o Deepgram API key</strong> para transcribirlo. Configúralo en <strong>Mis Datos</strong>.</span>';
            showToast('🔊 Audio del sistema capturado' + (canTranscribeSystem ? '' : ' (sin transcripción — falta API key)'));
          }
        } catch (sysErr) {
          if (sysErr.name === 'NotAllowedError' || sysErr.name === 'AbortError') {
            showToast('ℹ️ Diálogo de pantalla cancelado. Continuando solo con micrófono.', 'info');
          } else {
            console.error('Error getDisplayMedia:', sysErr);
            showToast('⚠️ No se pudo abrir el diálogo de pantalla: ' + sysErr.message, 'error');
          }
          if (!useMic) return;
        }
      }
    }

    // ── 3. Visualizador ──
    const vizStream = App.audioStream || App.systemAudioStream;
    if (vizStream) setupAudioVisualizer(vizStream);

    // ── 4. Transcripción del micrófono ──
    if (useMic && App.audioStream) startMicTranscription();

    const btnStart = document.getElementById('btnStartAudio');
    const btnStop = document.getElementById('btnStopAudio');
    if (btnStart) btnStart.style.display = 'none';
    if (btnStop) btnStop.style.display = 'inline-flex';

    const statusParts = [];
    if (useMic && App.audioStream) statusParts.push('🎤 Mic');
    if (useSystem && App.systemAudioStream) statusParts.push('🔊 Sistema');

    const audioStatus = document.getElementById('audioStatus');
    if (audioStatus) {
      audioStatus.innerHTML = `<span class="status-badge active"><i class="fas fa-circle"></i> ${statusParts.join(' + ') || 'Grabando'}</span>`;
    }

    if (statusParts.length) showToast('🎙️ Audio: ' + statusParts.join(' + '));

  } catch (err) {
    console.error('Error al iniciar audio:', err);
    if (err.name === 'NotAllowedError') {
      showToast('❌ Permiso denegado. Habilita el micrófono en tu navegador.', 'error');
    } else {
      showToast('❌ Error al iniciar audio: ' + err.message, 'error');
    }
  }
}

// ============================================================
// MOTOR 1: Groq Whisper con VAD real + Overlap + Context Prompt
// ============================================================

/**
 * Crea un controlador de grabación continua con detección de actividad de voz (VAD).
 * - Elimina los gaps fijos (antes el mic perdía 5s de cada 15s!).
 * - Corta en pausas naturales de habla o al llegar a maxSegmentMs con un overlap de 250ms.
 * - Descarta segmentos completamente silenciosos antes de llamar a la API.
 */
function _createVADGroqController(stream, source, cfg) {
  const SILENCE_MS = 1150;          // pausa natural para enviar la frase
  const MIN_SEGMENT_MS = 2800;      // evitar requests diminutos innecesarios
  const MAX_SEGMENT_MS = 14500;     // tope de segmento (sin perder palabras)
  const OVERLAP_MS = 250;           // solapamiento al cortar por maxSegmentMs
  const SPEECH_RMS_THRESHOLD = source === 'system' ? 0.012 : 0.018;
  const MIN_SPEECH_FRAMES = 3;      // ~300ms de energía sobre umbral
  const SAMPLE_MS = 100;

  let active = true;
  let audioCtx = null;
  let analyser = null;
  let sampleTimer = null;
  let currentRecorder = null;
  let segmentStartTime = 0;
  let speechFrames = 0;
  let lastSpeechAt = 0;
  let rotating = false;

  const mimeType = getBestAudioMimeType();
  const capturedSessionId = App.currentSession?.id || null;

  // Configurar analyser RMS para VAD
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    const src = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
  } catch (e) {
    console.warn(`[VAD:${source}] No se pudo inicializar AudioContext; usando modo continuo por tiempo.`, e);
  }

  const timeDomainData = analyser ? new Float32Array(analyser.fftSize) : null;

  function computeRMS() {
    if (!analyser || !timeDomainData) return 1; // si no hay analyser, asumir que hay audio
    analyser.getFloatTimeDomainData(timeDomainData);
    let sum = 0;
    for (let i = 0; i < timeDomainData.length; i++) {
      sum += timeDomainData[i] * timeDomainData[i];
    }
    return Math.sqrt(sum / timeDomainData.length);
  }

  function startSegment() {
    if (!active || App.privacyMode) return;
    const tracks = stream.getAudioTracks();
    if (!tracks.length || tracks[0].readyState !== 'live') {
      stop();
      return;
    }

    const startTime = Date.now();
    const chunks = [];
    let localSpeechFrames = 0;
    let rec;

    try {
      rec = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    } catch (e) {
      console.error(`[VAD:${source}] No se pudo crear MediaRecorder:`, e);
      return;
    }

    // Vincular snapshot de frames de voz antes de rotar
    rec._getSpeechFrames = () => localSpeechFrames;
    rec._addSpeechFrame = () => { localSpeechFrames++; };
    rec._startTime = startTime;
    rec._discard = false;

    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    rec.onstop = () => {
      if (rec._discard || App.privacyMode) return;
      if (!chunks.length) return;
      const recordedSpeech = rec._getSpeechFrames();
      const durationMs = Date.now() - rec._startTime;

      // Si hubo AudioContext/VAD y no se detectó voz real, omitir el envío a Groq
      if (analyser && recordedSpeech < MIN_SPEECH_FRAMES) {
        console.log(`[VAD:${source}] Silencio descartado (${durationMs}ms, frames=${recordedSpeech})`);
        return;
      }

      const blobType = mimeType || 'audio/webm';
      const blob = new Blob(chunks, { type: blobType });
      if (blob.size < 1200) return;

      _enqueueGroqChunk({
        blob,
        blobType,
        source,
        startTime: rec._startTime,
        sessionId: capturedSessionId,
        cfg
      });
    };

    rec.onerror = (e) => {
      console.warn(`[VAD:${source}] MediaRecorder error:`, e);
    };

    rec.start(250);
    currentRecorder = rec;
    segmentStartTime = startTime;
    speechFrames = 0;
    lastSpeechAt = 0;
  }

  function rotateSegment(withOverlap = false) {
    if (rotating || !active) return;
    rotating = true;
    const prevRec = currentRecorder;

    if (withOverlap) {
      // Arrancar el nuevo segmento ANTES de cerrar el anterior → cero pérdida de audio
      startSegment();
      setTimeout(() => {
        if (prevRec && prevRec.state !== 'inactive') {
          try { prevRec.stop(); } catch (e) {}
        }
        rotating = false;
      }, OVERLAP_MS);
    } else {
      if (prevRec && prevRec.state !== 'inactive') {
        try { prevRec.stop(); } catch (e) {}
      }
      startSegment();
      rotating = false;
    }
  }

  // Iniciar primer segmento de inmediato
  startSegment();

  // Loop de monitoreo VAD cada 100ms
  sampleTimer = setInterval(() => {
    if (!active || !App.currentSession || App.privacyMode) return;
    const tracks = stream.getAudioTracks();
    if (!tracks.length || tracks[0].readyState !== 'live') {
      stop();
      return;
    }

    const rms = computeRMS();
    const now = Date.now();
    const elapsed = now - segmentStartTime;

    if (rms >= SPEECH_RMS_THRESHOLD) {
      speechFrames++;
      lastSpeechAt = now;
      if (currentRecorder && currentRecorder._addSpeechFrame) {
        currentRecorder._addSpeechFrame();
      }
    }

    // Caso 1: detectó habla y luego hubo una pausa natural >= SILENCE_MS
    if (analyser && speechFrames >= MIN_SPEECH_FRAMES && elapsed >= MIN_SEGMENT_MS && (now - lastSpeechAt) >= SILENCE_MS) {
      rotateSegment(false);
      return;
    }

    // Caso 2: habla continua (o sin VAD) alcanzó MAX_SEGMENT_MS → rotar con overlap
    if (elapsed >= MAX_SEGMENT_MS) {
      rotateSegment(speechFrames >= MIN_SPEECH_FRAMES);
    }
  }, SAMPLE_MS);

  function stop(discardCurrent = false) {
    active = false;
    clearInterval(sampleTimer);
    sampleTimer = null;

    if (currentRecorder) {
      currentRecorder._discard = discardCurrent || App.privacyMode;
      if (currentRecorder.state !== 'inactive') {
        try { currentRecorder.stop(); } catch (e) {}
      }
      currentRecorder = null;
    }

    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
  }

  return { stop, provider: 'groq' };
}

function _enqueueGroqChunk(item) {
  _groqQueue[item.source].push(item);
  _updateTranscriptStatus(`Escuchando (${getSTTProviderLabel(item.cfg)})...`, true);
  _processGroqQueue(item.source);
}

async function _processGroqQueue(source) {
  if (_groqBusy[source] || _groqQueue[source].length === 0) return;
  _groqBusy[source] = true;

  while (_groqQueue[source].length > 0) {
    if (App.privacyMode || _invalidKeyAlerted) {
      _groqQueue[source] = [];
      break;
    }

    const item = _groqQueue[source].shift();

    // Respetar backoff global si hubo HTTP 429 reciente
    const waitMs = _groqRateLimitUntil - Date.now();
    if (waitMs > 0) {
      _updateTranscriptStatus(`Rate limit Groq · esperando ${Math.ceil(waitMs / 1000)}s`, false);
      await _sleep(waitMs);
    }

    await _sendGroqWithRetry(item);
  }

  _groqBusy[source] = false;
  if (_micController || _systemController) {
    _updateTranscriptStatus(`Escuchando (${getSTTProviderLabel(getEffectiveSTTConfig())})...`, true);
  }
}

async function _sendGroqWithRetry(item, attempt = 0) {
  const MAX_RETRIES = 3;
  const { blob, blobType, source, startTime, cfg } = item;
  const ext = blobType.includes('ogg') ? 'ogg' : blobType.includes('mp4') ? 'mp4' : 'webm';

  const formData = new FormData();
  formData.append('file', blob, `${source}.${ext}`);
  formData.append('model', cfg.model || 'whisper-large-v3-turbo');
  formData.append('temperature', '0');
  formData.append('response_format', 'verbose_json');

  if (cfg.language && cfg.language !== 'auto' && cfg.language !== 'multi') {
    formData.append('language', cfg.language);
  }

  // Prompt contextual: glosario del proyecto + últimas palabras de la misma fuente
  if (cfg.useContextHints !== false) {
    const hints = extractSTTContextHints();
    const prevTail = (_lastTranscriptBySource[source] || '').slice(-180).trim();
    const promptParts = [];
    if (hints.whisperGlossary) promptParts.push(`Vocabulario: ${hints.whisperGlossary}.`);
    if (prevTail) promptParts.push(prevTail);
    const prompt = promptParts.join(' ').trim().slice(0, 600);
    if (prompt) formData.append('prompt', prompt);
  }

  try {
    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${cfg.apiKey}` },
      body: formData
    });

    if (res.status === 401) {
      if (!_invalidKeyAlerted) {
        _invalidKeyAlerted = true;
        showToast('❌ API key de Groq inválida. Verifica en Mis Datos.', 'error');
      }
      _updateTranscriptStatus('API key de Groq inválida', false);
      return;
    }

    if (res.status === 429) {
      if (attempt < MAX_RETRIES) {
        const retryAfter = parseFloat(res.headers.get('retry-after') || '0');
        const backoffMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 25000) : Math.min(3000 * Math.pow(2, attempt), 24000);
        _groqRateLimitUntil = Date.now() + backoffMs;
        console.warn(`[Groq:${source}] 429 rate limit — reintento ${attempt + 1}/${MAX_RETRIES} en ${backoffMs}ms`);
        _updateTranscriptStatus(`Rate limit · reintento ${attempt + 1}/${MAX_RETRIES}`, false);
        await _sleep(backoffMs);
        return _sendGroqWithRetry(item, attempt + 1);
      }
      showToast('⚠️ Límite de Groq alcanzado — un fragmento fue omitido', 'error');
      return;
    }

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`[Groq:${source}] Error ${res.status}:`, errText.slice(0, 200));
      if (res.status >= 500 && attempt < 2) {
        await _sleep(2000 * (attempt + 1));
        return _sendGroqWithRetry(item, attempt + 1);
      }
      return;
    }

    const data = await res.json();
    let finalText = '';

    // Inspeccionar métricas de calidad por segmento en verbose_json
    if (Array.isArray(data.segments) && data.segments.length > 0) {
      const goodSegments = data.segments.filter(seg => {
        const noSpeech = seg.no_speech_prob ?? 0;
        const avgLogProb = seg.avg_logprob ?? 0;
        const compression = seg.compression_ratio ?? 1;
        if (noSpeech > 0.72 && avgLogProb < -0.95) return false;
        if (compression > 2.4) return false;
        return seg.text && seg.text.trim().length > 0;
      });
      finalText = goodSegments.map(s => s.text.trim()).join(' ').trim();
    } else {
      finalText = (data.text || '').trim();
    }

    if (!finalText || isWhisperHallucination(finalText)) {
      return;
    }

    // Deduplicar posible solapamiento de palabras con el chunk anterior
    const deduped = deduplicateOverlap(_lastTranscriptBySource[source], finalText);
    if (!deduped || isWhisperHallucination(deduped)) {
      return;
    }

    _lastTranscriptBySource[source] = deduped;
    const prefix = source === 'system' ? '[🔊] ' : '';
    addTranscriptEntry(prefix + deduped, startTime, { source, provider: 'groq', sessionId: item.sessionId });

  } catch (err) {
    console.error(`[Groq:${source}] Fetch falló:`, err);
    if (attempt < 2) {
      await _sleep(1500 * (attempt + 1));
      return _sendGroqWithRetry(item, attempt + 1);
    }
  }
}

// ============================================================
// MOTOR 2: Deepgram Nova-3 WebSocket Streaming (tiempo real)
// ============================================================

function _buildDeepgramUrl(cfg) {
  const params = new URLSearchParams();
  params.set('model', cfg.model || 'nova-3');

  const lang = cfg.language || 'es';
  if (lang === 'auto' || lang === 'multi') {
    params.set('language', 'multi');
    params.set('language_hint', 'es');
  } else {
    params.set('language', lang);
  }

  params.set('smart_format', 'true');
  params.set('punctuate', 'true');
  params.set('interim_results', 'true');
  params.set('endpointing', '400');
  params.set('utterance_end_ms', '1000');
  params.set('vad_events', 'true');
  if (cfg.diarize !== false) {
    params.set('diarize', 'true');
  }

  // Keyterms de Nova-3 (texto plano, sin :peso, parámetro repetido)
  if (cfg.useContextHints !== false) {
    const hints = extractSTTContextHints();
    hints.keyterms.slice(0, 35).forEach(term => {
      const cleaned = term.replace(/[:]/g, '').trim();
      if (cleaned.length >= 2) params.append('keyterm', cleaned);
    });
  }

  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}

function _getDominantSpeaker(words) {
  if (!Array.isArray(words) || words.length === 0) return null;
  const counts = {};
  let bestSpeaker = null;
  let bestCount = 0;
  for (const w of words) {
    if (w.speaker === undefined || w.speaker === null) continue;
    counts[w.speaker] = (counts[w.speaker] || 0) + 1;
    if (counts[w.speaker] > bestCount) {
      bestCount = counts[w.speaker];
      bestSpeaker = w.speaker;
    }
  }
  return bestSpeaker;
}

function _createDeepgramController(stream, source, cfg) {
  const capturedSessionId = App.currentSession?.id || null;
  let active = true;
  let socket = null;
  let recorder = null;
  let keepAliveTimer = null;
  let reconnectTimer = null;
  let retryCount = 0;
  let lastSendAt = 0;
  let seenSpeakers = new Set();
  const MAX_RETRIES = 6;

  const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
    .find(m => MediaRecorder.isTypeSupported(m)) || '';

  if (!mimeType) {
    showToast('⚠️ Tu navegador no soporta audio/webm para Deepgram. Cambiando a Groq/Web Speech.', 'error');
    return null;
  }

  function connect() {
    if (!active || App.privacyMode) return;
    const tracks = stream.getAudioTracks();
    if (!tracks.length || tracks[0].readyState !== 'live') {
      stop();
      return;
    }

    const url = _buildDeepgramUrl(cfg);
    try {
      socket = new WebSocket(url, ['token', cfg.apiKey]);
    } catch (e) {
      console.error(`[Deepgram:${source}] Error creando WebSocket:`, e);
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      retryCount = 0;
      console.log(`[Deepgram:${source}] Conectado (${cfg.model})`);
      _updateTranscriptStatus(`En vivo (${getSTTProviderLabel(cfg)})`, true);

      try {
        recorder = new MediaRecorder(stream, { mimeType });
      } catch (e) {
        console.error(`[Deepgram:${source}] MediaRecorder error:`, e);
        stop();
        return;
      }

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0 && socket && socket.readyState === WebSocket.OPEN) {
          socket.send(e.data);
          lastSendAt = Date.now();
        }
      };

      recorder.start(250);

      clearInterval(keepAliveTimer);
      keepAliveTimer = setInterval(() => {
        if (socket && socket.readyState === WebSocket.OPEN && (Date.now() - lastSendAt) > 7000) {
          socket.send(JSON.stringify({ type: 'KeepAlive' }));
          lastSendAt = Date.now();
        }
      }, 4000);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'Results' && msg.channel?.alternatives?.[0]) {
          const alt = msg.channel.alternatives[0];
          const text = (alt.transcript || '').trim();
          if (!text) {
            if (msg.is_final) _clearInterimEntry(source);
            return;
          }

          const speaker = cfg.diarize !== false ? _getDominantSpeaker(alt.words) : null;
          if (speaker !== null) seenSpeakers.add(speaker);

          let labelPrefix = '';
          if (source === 'system') {
            labelPrefix = speaker !== null ? `[🔊 · H${speaker + 1}] ` : '[🔊] ';
          } else if (speaker !== null && seenSpeakers.size > 1) {
            // En entrevistas presenciales con 1 mic y varias personas, mostrar hablante
            labelPrefix = `[H${speaker + 1}] `;
          }

          if (msg.is_final) {
            _clearInterimEntry(source);
            // Estimar timestamp aproximado al inicio de la frase
            const offsetMs = typeof msg.duration === 'number' ? Math.round(msg.duration * 1000) : 0;
            const entryTs = Date.now() - Math.min(offsetMs, 15000);
            addTranscriptEntry(labelPrefix + text, entryTs, { source, speaker, provider: 'deepgram', sessionId: capturedSessionId });
          } else {
            _updateInterimEntry(source, labelPrefix + text);
          }
        }
      } catch (e) {
        console.warn(`[Deepgram:${source}] Mensaje no parseable:`, e);
      }
    };

    socket.onerror = (err) => {
      console.warn(`[Deepgram:${source}] WebSocket error:`, err);
    };

    socket.onclose = (ev) => {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
      _clearInterimEntry(source);

      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (e) {}
      }
      recorder = null;

      if (!active) return;

      // Error de autenticación o URL inválida
      if (ev.code === 1008 || ev.code === 4001) {
        showToast('❌ API key de Deepgram inválida o sin permisos.', 'error');
        _updateTranscriptStatus('API key Deepgram inválida', false);
        active = false;
        return;
      }

      console.warn(`[Deepgram:${source}] Socket cerrado (code=${ev.code}). Reintentando...`);
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    if (!active || App.privacyMode) return;
    retryCount++;
    if (retryCount > MAX_RETRIES) {
      showToast('❌ Se perdió la conexión con Deepgram.', 'error');
      _updateTranscriptStatus('Sin conexión Deepgram', false);
      return;
    }
    const delay = Math.min(1500 * Math.pow(2, retryCount - 1), 15000);
    _updateTranscriptStatus(`Reconectando Deepgram (${retryCount})...`, false);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, delay);
  }

  function stop() {
    active = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
    _clearInterimEntry(source);

    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch (e) {}
    }
    recorder = null;

    if (socket) {
      try {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'CloseStream' }));
        }
        socket.close();
      } catch (e) {}
      socket = null;
    }
  }

  connect();
  return { stop, provider: 'deepgram' };
}

// ===== Transcripción del Audio del Sistema =====
function startSystemAudioTranscription() {
  stopSystemTranscription();

  if (!App.currentSession) {
    _updateTranscriptStatus('Inicia sesión para transcribir...', false);
    App.systemTranscriptionInterval = setInterval(() => {
      if (App.currentSession && App.systemAudioStream) {
        clearInterval(App.systemTranscriptionInterval);
        App.systemTranscriptionInterval = null;
        startSystemAudioTranscription();
      }
    }, 1500);
    return;
  }

  const tracks = App.systemAudioStream ? App.systemAudioStream.getAudioTracks() : [];
  if (!tracks.length || tracks[0].readyState !== 'live') {
    _updateTranscriptStatus('Sin audio del sistema', false);
    return;
  }

  const cfg = getEffectiveSTTConfig();
  _lastTranscriptBySource.system = '';

  if (cfg.provider === 'deepgram') {
    _systemController = _createDeepgramController(App.systemAudioStream, 'system', cfg);
    if (_systemController) {
      _updateTranscriptStatus(`En vivo (${getSTTProviderLabel(cfg)})`, true);
      return;
    }
  }

  if (cfg.provider === 'groq') {
    _systemController = _createVADGroqController(App.systemAudioStream, 'system', cfg);
    _updateTranscriptStatus(`Escuchando (${getSTTProviderLabel(cfg)})...`, true);
    return;
  }

  _updateTranscriptStatus('Sistema requiere Groq o Deepgram', false);
  showToast('ℹ️ Configura Groq o Deepgram en Mis Datos para transcribir audio del sistema', 'info');
}

function stopSystemTranscription(discardPending = false) {
  clearInterval(App.systemTranscriptionInterval);
  App.systemTranscriptionInterval = null;
  if (discardPending || App.privacyMode) _groqQueue.system = [];
  if (_systemController) {
    _systemController.stop(discardPending || App.privacyMode);
    _systemController = null;
  }
  _clearInterimEntry('system');
}

// Alias de compatibilidad
async function transcribeSystemAudioChunk() {}

// ===== Transcripción del Micrófono =====
function startMicTranscription() {
  stopMicTranscription();

  if (!App.audioStream) return;
  if (!App.currentSession) {
    _updateTranscriptStatus('Inicia sesión para transcribir...', false);
    App.micTranscriptionInterval = setInterval(() => {
      if (App.currentSession && App.audioStream) {
        clearInterval(App.micTranscriptionInterval);
        App.micTranscriptionInterval = null;
        startMicTranscription();
      }
    }, 1500);
    return;
  }

  const cfg = getEffectiveSTTConfig();
  _lastTranscriptBySource.mic = '';
  _invalidKeyAlerted = false;

  if (cfg.provider === 'deepgram') {
    _micController = _createDeepgramController(App.audioStream, 'mic', cfg);
    if (_micController) {
      _updateTranscriptStatus(`En vivo (${getSTTProviderLabel(cfg)})`, true);
      return;
    }
  }

  if (cfg.provider === 'groq') {
    _micController = _createVADGroqController(App.audioStream, 'mic', cfg);
    _updateTranscriptStatus(`Escuchando (${getSTTProviderLabel(cfg)})...`, true);
    return;
  }

  _initSpeechRecognition(cfg);
}

// ----- Web Speech API (fallback) -----
function _initSpeechRecognition(cfg) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    showToast('⚠️ Tu navegador no soporta reconocimiento de voz. Usa Chrome o Edge.', 'error');
    stopAudioCapture();
    return;
  }

  if (App.recognition) {
    try { App.recognition.abort(); } catch (e) {}
    App.recognition = null;
  }

  const rec = new SpeechRecognition();
  const lang = cfg?.language || Storage.getSTTConfig().language || 'es';
  rec.lang = lang === 'es' ? 'es-ES' : lang === 'en' ? 'en-US' : lang;
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  App.recognition = rec;

  rec.onstart = () => {
    _speechRetryCount = 0;
    _updateTranscriptStatus('Escuchando (Web Speech)...', true);
  };

  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const transcript = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        _clearInterimEntry('mic');
        if (transcript.trim()) addTranscriptEntry(transcript.trim(), Date.now(), { source: 'mic', provider: 'webspeech' });
      } else {
        interim += transcript;
      }
    }
    if (interim) _updateInterimEntry('mic', interim);
  };

  rec.onerror = (event) => {
    console.warn('SpeechRecognition error:', event.error);
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      showToast('❌ Permiso de micrófono denegado o servicio bloqueado.', 'error');
      stopAudioCapture();
      return;
    }

    if (event.error === 'network') {
      _speechRetryCount++;
      const delay = Math.min(2000 * _speechRetryCount, 15000);
      _updateTranscriptStatus(`Reintentando (${_speechRetryCount})...`, false);

      if (_speechRetryCount <= _MAX_SPEECH_RETRIES) {
        clearTimeout(_speechRetryTimer);
        _speechRetryTimer = setTimeout(() => {
          if (App.audioStream && !App.privacyMode) {
            _initSpeechRecognition(cfg);
          }
        }, delay);
      } else {
        showToast('❌ No se pudo conectar al servicio de voz tras varios intentos.', 'error');
        _updateTranscriptStatus('Sin conexión al servicio de voz', false);
      }
    }
  };

  rec.onend = () => {
    _clearInterimEntry('mic');
    if (App.audioStream && !App.privacyMode && App.recognition && !_speechRetryTimer) {
      try { App.recognition.start(); } catch (e) {}
    }
  };

  try {
    rec.start();
  } catch (e) {
    console.error('Error iniciando SpeechRecognition:', e);
  }
}

function stopMicTranscription(discardPending = false) {
  clearTimeout(_speechRetryTimer);
  _speechRetryTimer = null;
  _speechRetryCount = 0;

  clearInterval(App.micTranscriptionInterval);
  App.micTranscriptionInterval = null;
  if (discardPending || App.privacyMode) _groqQueue.mic = [];

  if (_micController) {
    _micController.stop(discardPending || App.privacyMode);
    _micController = null;
  }

  if (App.recognition) {
    const rec = App.recognition;
    App.recognition = null;
    try { rec.abort(); } catch (e) {}
  }
  _clearInterimEntry('mic');
}

function stopAudioCapture() {
  stopSystemTranscription();
  stopMicTranscription();

  if (App.audioStream) {
    App.audioStream.getTracks().forEach(t => t.stop());
    App.audioStream = null;
  }

  // Solo detener pistas del sistema si no pertenecen a screenStream activo
  if (App.systemAudioStream) {
    const screenTracks = App.screenStream ? App.screenStream.getAudioTracks() : [];
    App.systemAudioStream.getTracks().forEach(t => {
      if (!screenTracks.includes(t)) t.stop();
    });
    if (!screenTracks.length) App.systemAudioStream = null;
  }

  if (App.audioContext) {
    App.audioContext.close().catch(() => {});
    App.audioContext = null;
  }

  clearInterval(App.visualizerInterval);
  App.visualizerInterval = null;

  document.querySelectorAll('#visualizerBars span').forEach(bar => {
    bar.style.height = '5px';
  });

  const btnStart = document.getElementById('btnStartAudio');
  const btnStop = document.getElementById('btnStopAudio');
  if (btnStart) btnStart.style.display = 'inline-flex';
  if (btnStop) btnStop.style.display = 'none';

  const status = document.getElementById('audioStatus');
  if (status) status.innerHTML = '<span class="status-badge idle"><i class="fas fa-circle"></i> Inactivo</span>';

  const transcriptStatus = document.getElementById('transcriptStatus');
  if (transcriptStatus) transcriptStatus.innerHTML = '<span class="status-badge idle"><i class="fas fa-circle"></i> Detenido</span>';

  // Forzar sincronización de las últimas transcripciones
  if (typeof Storage.flushCloudSync === 'function') Storage.flushCloudSync();
}

function setupAudioVisualizer(stream) {
  const src = stream || App.audioStream;
  if (!src) return;

  if (App.audioContext) {
    App.audioContext.close().catch(() => {});
  }

  App.audioContext = new (window.AudioContext || window.webkitAudioContext)();
  if (App.audioContext.state === 'suspended') {
    App.audioContext.resume().catch(err => console.warn('AudioContext resume fallido:', err));
  }

  const source = App.audioContext.createMediaStreamSource(src);
  App.analyser = App.audioContext.createAnalyser();
  App.analyser.fftSize = 256;
  source.connect(App.analyser);

  const dataArray = new Uint8Array(App.analyser.frequencyBinCount);

  clearInterval(App.visualizerInterval);
  App.visualizerInterval = setInterval(() => {
    if (!App.analyser) return;
    App.analyser.getByteFrequencyData(dataArray);

    const bars = document.querySelectorAll('#visualizerBars span');
    bars.forEach((bar, i) => {
      const value = dataArray[i * 2] || 0;
      const height = Math.max(5, (value / 255) * 60);
      bar.style.height = `${height}px`;
    });
  }, 100);
}

// ===== Transcripción en vivo (UI segura + orden cronológico) =====
function _updateInterimEntry(source, text) {
  const liveTranscript = document.getElementById('liveTranscript');
  if (!liveTranscript) return;
  if (liveTranscript.querySelector('.empty-state')) liveTranscript.innerHTML = '';

  const selector = `.transcript-entry.interim[data-source="${source}"]`;
  let el = liveTranscript.querySelector(selector);
  if (el) {
    el.querySelector('.transcript-text').textContent = text;
  } else {
    el = document.createElement('div');
    el.className = 'transcript-entry interim' + (source === 'system' ? ' transcript-system' : '');
    el.dataset.source = source;
    el.innerHTML = `<span class="transcript-time">${formatTime(Date.now())}</span><span class="transcript-text">${escapeHtml(text)}</span>`;
    liveTranscript.appendChild(el);
  }
  liveTranscript.scrollTop = liveTranscript.scrollHeight;
}

function _clearInterimEntry(source) {
  const liveTranscript = document.getElementById('liveTranscript');
  if (!liveTranscript) return;
  const el = liveTranscript.querySelector(`.transcript-entry.interim[data-source="${source}"]`);
  if (el) el.remove();
}

function addTranscriptEntry(text, timestamp, meta = {}) {
  const targetSessionId = meta.sessionId || App.currentSession?.id;
  if (!targetSessionId) return;
  const cleanText = (text || '').trim();
  if (!cleanText) return;

  const ts = timestamp || Date.now();
  const entry = {
    id: generateId(),
    timestamp: ts,
    text: cleanText,
    ...(meta.source ? { source: meta.source } : {}),
    ...(meta.speaker !== undefined && meta.speaker !== null ? { speaker: meta.speaker } : {}),
    ...(meta.provider ? { provider: meta.provider } : {})
  };

  const session = Storage.getSession(targetSessionId);
  if (session) {
    const transcripts = session.transcripts || [];
    transcripts.push(entry);
    // Mantener orden cronológico por timestamp
    transcripts.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    Storage.updateSession(session.id, { transcripts });
  }

  // Solo actualizar la vista en vivo si sigue perteneciendo a la sesión actual
  if (!App.currentSession || App.currentSession.id !== targetSessionId) return;

  const liveTranscript = document.getElementById('liveTranscript');
  if (!liveTranscript) return;

  if (liveTranscript.querySelector('.empty-state')) {
    liveTranscript.innerHTML = '';
  }

  const isSystem = cleanText.startsWith('[🔊]') || cleanText.startsWith('[🔊 ·') || meta.source === 'system';
  const entryEl = document.createElement('div');
  entryEl.className = 'transcript-entry' + (isSystem ? ' transcript-system' : '');
  entryEl.dataset.timestamp = String(ts);
  entryEl.innerHTML = `
    <span class="transcript-time">${formatTime(ts)}</span>
    <span class="transcript-text">${escapeHtml(entry.text)}</span>
  `;

  // Insertar en posición cronológica correcta antes de entradas futuras o de los interim
  const existing = Array.from(liveTranscript.querySelectorAll('.transcript-entry'));
  const insertBefore = existing.find(el => {
    if (el.classList.contains('interim')) return true;
    const elTs = Number(el.dataset.timestamp || 0);
    return elTs > ts;
  });

  if (insertBefore) {
    liveTranscript.insertBefore(entryEl, insertBefore);
  } else {
    liveTranscript.appendChild(entryEl);
  }

  liveTranscript.scrollTop = liveTranscript.scrollHeight;
}

function _sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ===== Modo Entrevista =====
let _interviewRecorder = null;
let _interviewChunks = [];
let _interviewActive = false;

async function startInterviewMode() {
  if (_interviewActive) return;
  if (App.privacyMode) {
    showToast('🔒 Modo privacidad activado.', 'error');
    return;
  }

  const title = document.getElementById('sessionTitle')?.value?.trim() || 'Entrevista';
  const type = document.getElementById('sessionType')?.value || 'meeting';

  try {
    App.audioStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true }
    });

    const session = {
      id: generateId(),
      title,
      type,
      startedAt: Date.now(),
      endedAt: null,
      duration: 0,
      transcripts: [],
      screenshots: [],
      status: 'active',
      interviewMode: true
    };

    Storage.addSession(session);
    App.currentSession = session;
    App.isRecording = true;
    saveActiveSessionMeta(session.id);

    const mimeType = getBestAudioMimeType();
  const capturedSessionId = App.currentSession?.id || null;
    _interviewChunks = [];
    _interviewRecorder = new MediaRecorder(App.audioStream, mimeType ? { mimeType } : {});
    _interviewRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) _interviewChunks.push(e.data);
    };
    _interviewRecorder.start(2000);

    startMicTranscription();
    setupAudioVisualizer(App.audioStream);
    startSessionTimer(session.startedAt);

    _interviewActive = true;
    _updateInterviewUI(true);
    showRecordingIndicator();
    showToast(`🎙️ Modo Entrevista iniciado (${getSTTProviderLabel(getEffectiveSTTConfig())})`);

  } catch (err) {
    console.error('Error iniciando entrevista:', err);
    if (err.name === 'NotAllowedError') {
      showToast('❌ Permiso de micrófono denegado.', 'error');
    } else {
      showToast('❌ Error al iniciar entrevista: ' + err.message, 'error');
    }
  }
}

function stopInterviewMode() {
  if (!_interviewActive || !App.currentSession) return;

  const sessionId = App.currentSession.id;
  const session = Storage.getSession(sessionId);
  if (session) {
    const duration = Date.now() - session.startedAt;
    Storage.updateSession(sessionId, { status: 'ended', endedAt: Date.now(), duration });
  }

  stopMicTranscription();

  // Esperar al último ondataavailable antes de ofrecer la descarga
  const finalize = () => {
    if (App.audioStream) {
      App.audioStream.getTracks().forEach(t => t.stop());
      App.audioStream = null;
    }

    if (App.audioContext) {
      App.audioContext.close().catch(() => {});
      App.audioContext = null;
    }
    clearInterval(App.visualizerInterval);
    document.querySelectorAll('#visualizerBars span').forEach(bar => bar.style.height = '5px');

    stopSessionTimer();
    clearActiveSessionMeta();

    App.currentSession = null;
    App.isRecording = false;
    _interviewActive = false;

    _updateInterviewUI(false);
    hideRecordingIndicator();
    _offerInterviewDownload(sessionId);
    showToast('✅ Entrevista terminada');
  };

  if (_interviewRecorder && _interviewRecorder.state !== 'inactive') {
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      _interviewRecorder = null;
      finalize();
    };
    _interviewRecorder.onstop = once;
    try {
      _interviewRecorder.stop();
      setTimeout(once, 2000);
    } catch (e) {
      once();
    }
  } else {
    finalize();
  }
}

function _offerInterviewDownload(sessionId) {
  if (!_interviewChunks.length) return;

  const session = Storage.getSession(sessionId);
  const title = session?.title || 'entrevista';
  const mimeType = _interviewChunks[0]?.type || 'audio/webm';
  const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'mp4' : 'webm';
  const blob = new Blob(_interviewChunks, { type: mimeType });
  const sizeMB = (blob.size / (1024 * 1024)).toFixed(1);

  const modal = document.getElementById('reportModal');
  const modalTitle = document.getElementById('modalTitle');
  const modalBody = document.getElementById('modalBody');

  if (modal && modalTitle && modalBody) {
    modalTitle.textContent = 'Entrevista Finalizada';
    modalBody.innerHTML = `
      <div style="text-align:center;padding:20px">
        <i class="fas fa-check-circle" style="font-size:3rem;color:var(--success);margin-bottom:16px"></i>
        <h3>Entrevista grabada correctamente</h3>
        <p style="color:var(--text-secondary);margin:12px 0">
          <strong>${escapeHtml(title)}</strong><br>
          Audio: ${sizeMB} MB · Formato: ${ext.toUpperCase()}
        </p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:20px">
          <button class="btn btn-primary" onclick="_downloadInterviewAudio('${sessionId}')">
            <i class="fas fa-download"></i> Descargar Audio
          </button>
          <button class="btn btn-secondary" onclick="generateAISummary('${sessionId}')">
            <i class="fas fa-robot"></i> Resumen IA
          </button>
          <button class="btn btn-secondary" onclick="closeModal()">
            <i class="fas fa-times"></i> Cerrar
          </button>
        </div>
      </div>
    `;
    modal.style.display = 'flex';
  }
}

function _downloadInterviewAudio(sessionId) {
  if (!_interviewChunks.length) { showToast('⚠️ No hay audio grabado', 'error'); return; }

  const session = Storage.getSession(sessionId);
  const title = (session?.title || 'entrevista').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const mimeType = _interviewChunks[0]?.type || 'audio/webm';
  const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'mp4' : 'webm';

  const blob = new Blob(_interviewChunks, { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title}.${ext}`;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`✅ Audio descargado (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`);
}

function _updateInterviewUI(active) {
  const interviewPanel = document.getElementById('interviewModePanel');
  const normalControls = document.getElementById('normalMonitorControls');
  const btnStart = document.getElementById('btnStartInterview');
  const btnStop = document.getElementById('btnStopInterview');

  if (active) {
    if (interviewPanel) interviewPanel.style.display = 'block';
    if (normalControls) normalControls.style.opacity = '0.4';
    if (btnStart) btnStart.style.display = 'none';
    if (btnStop) btnStop.style.display = 'inline-flex';
  } else {
    if (interviewPanel) interviewPanel.style.display = 'none';
    if (normalControls) normalControls.style.opacity = '1';
    if (btnStart) btnStart.style.display = 'inline-flex';
    if (btnStop) btnStop.style.display = 'none';
  }
}
