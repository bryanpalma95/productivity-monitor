# Productivity Monitor 2.0

Sistema de monitoreo de productividad y transcripción de reuniones — **100% Web, sin instalar nada**.

## 🚀 Uso en Línea

👉 **https://bryanpalma95.github.io/productivity-monitor/**

Abre la página en Chrome o Edge y comienza a monitorear. Sin instalación, sin backend propio.

---

## ⚡ Inicio Rápido

1. Abre la página en **Chrome o Edge**
2. La guía de primera vez te explicará cómo configurar todo
3. Ve a **Mis Datos** → configura tus API keys (ver sección [API Keys](#-api-keys))
4. Ve a **Monitoreo** → elige entre Sesión Normal o Modo Entrevista
5. Al terminar → **Resumen IA** o **Informe Detallado**

---

## 🔑 API Keys

La app usa **dos servicios de IA distintos**. Ambos son gratuitos (sin tarjeta de crédito).

### Motor de Transcripción (STT) — Groq Whisper o Deepgram Nova-3

Configura tu motor de voz en **Mis Datos → Transcripción de Audio (Motor STT)**:

- **Groq Whisper (gratis, recomendado para empezar)** — VAD real (descarta silencios), *overlap* sin cortes, contexto del proyecto en vivo (`prompt`), `verbose_json` y reintentos automáticos ante `429`.
  1. Ve a [console.groq.com](https://console.groq.com) → crea cuenta gratuita → **API Keys** → **Create API Key** (`gsk_...`)
  2. Pégala en **Mis Datos → Transcripción de Audio** → **Guardar Configuración STT**
- **Deepgram Nova-3 (tiempo real `<300ms` + diarización)** — WebSocket directo desde el navegador con parciales en vivo, `keyterm` prompting y etiquetado automático de hablantes (`H1, H2...`).
  1. Ve a [console.deepgram.com](https://console.deepgram.com) → crea una API key
  2. Selecciona **Deepgram Nova-3** en **Mis Datos** y guarda tu key
- **Web Speech API (fallback)** — funciona sin API key (solo micrófono, Chrome/Edge).

### Proveedor de Resumen IA (configurable)

Genera resúmenes ejecutivos e informes detallados de cada sesión.

Por defecto usa **OpenRouter (gratuito)**. También soporta: OpenAI, Groq, Anthropic (Claude), Mistral o URL personalizada.

1. Ve a **Mis Datos** → sección **Resumen IA — Proveedor**
2. Selecciona tu proveedor y modelo
3. Pega tu API key → **Guardar**
4. Opcionalmente usa **Probar conexión** para verificar

> **Resumen:** Groq = transcripción de audio. Proveedor IA = resumen/informe. Son servicios y keys distintos.

---

## 📋 Características

### 🎙️ Transcripción de Audio (v2.4.0)
- **Multi-proveedor STT**: **Groq Whisper** (gratis, mejorado), **Deepgram Nova-3** (WebSocket streaming `<300ms` + diarización) o **Web Speech API** (fallback)
- **VAD real en el navegador**: graba continuamente sin los gaps fijos anteriores, descarta silencios y rota con *overlap* de 250 ms
- **Vocabulario en vivo**: reutiliza tu **Contexto del Proyecto** como `prompt` (Whisper) o `keyterm` (Deepgram)
- **Anti-alucinaciones y retry `429`**: `verbose_json`, deduplicación de bordes y cola con backoff exponencial
- **Micrófono + Audio del sistema simultáneamente** — entradas del sistema marcadas con `🔊` (o `[🔊 · H1]` con diarización Deepgram)
- Timestamps precisos (orden cronológico garantizado)

### 🎙️ Modo Entrevista (ideal para móvil)
- Un clic para iniciar — solo micrófono, sin compartir pantalla
- Graba el audio completo para descargar al finalizar (.webm)
- Transcribe en paralelo con Groq Whisper
- Al terminar: descargar audio + generar resumen IA

### 📺 Capturas de Pantalla Inteligentes
- Capturas periódicas cada 30 segundos
- **Frame differencing**: captura automática al detectar cambios significativos (presentaciones, cambio de ventana)
- Analiza solo la zona central (ignora paneles laterales de Teams/Meet)
- Calidad HD (1280px, JPEG 75%)
- Lightbox con navegación, descarga individual y eliminación
- Export ZIP de todas las capturas
- Almacenamiento en Firebase Storage (si hay cuenta activa)

### 🤖 Resumen IA (2 modos)
- **Resumen Ejecutivo** — síntesis priorizada con puntos clave etiquetados (Decisión, Acción, Riesgo, etc.)
- **Informe Detallado** — exhaustivo, con subsecciones por tema, campos técnicos, escenarios y reglas de negocio
- Contexto del Proyecto configurable — glosario, equipo, correcciones fonéticas
- Identificación de hablantes: micrófono = Bryan, [🔊] = otros (inferencia por contexto)
- Proveedor configurable: OpenRouter, OpenAI, Groq, Claude, Mistral o custom

### 📊 Reportes y Exportación
- Reporte PDF con transcripciones y capturas
- Excel/CSV compatible con Excel en español
- Backup JSON completo
- Descarga de audio de entrevistas (.webm)

### 🔍 Buscador
- Búsqueda full-text en todas las transcripciones
- Resultados con contexto de sesión, fecha y hora

### ☁️ Sincronización en la Nube (Firebase)
- Cuenta con email/contraseña
- Datos sincronizados entre dispositivos
- Capturas en Firebase Storage (5 GB gratis)
- Cada usuario tiene sus datos completamente aislados

### 🔒 Modo Privacidad
- Pausa todo el monitoreo con un toggle
- Detiene captura de pantalla, audio y transcripción

---

## 🔊 Capturar Audio del Sistema (reuniones en PC)

1. Marca el checkbox **🔊 Audio del sistema**
2. Haz clic en **Iniciar Audio**
3. En el diálogo: selecciona **"Toda la pantalla"** o la ventana de la reunión
4. Activa **"Compartir el audio del sistema"** (checkbox inferior del diálogo)
5. Haz clic en **Compartir**

---

## 🏗️ Arquitectura

```
productivity-monitor/
├── index.html              # App principal — carga partials y módulos JS
├── sw.js                   # Service Worker PWA (network-first)
├── manifest.json           # Manifiesto PWA
├── favicon.svg
├── firestore.rules         # Reglas Firestore
├── storage.rules           # Reglas Firebase Storage
├── css/
│   ├── styles.css          # Estilos base y componentes
│   └── standalone.css      # Estilos adicionales
├── js/
│   ├── core.js             # Estado global, Storage, proveedores IA, utilidades
│   ├── monitor.js          # Captura pantalla, audio, transcripción, modo entrevista
│   ├── sessions.js         # Sesiones, cronómetro, paginación, lightbox, ZIP
│   ├── dashboard.js        # Dashboard con métricas y gráficos
│   ├── reports.js          # Resumen IA, informe detallado, exportación PDF/Excel
│   ├── init.js             # Inicialización, onboarding, proveedor IA UI, PWA
│   ├── app.js              # Carga de partials, navegación
│   ├── firebase-config.js  # Configuración Firebase
│   └── firebase.js         # Auth + Firestore sync + Storage upload
└── partials/
    ├── header.html         # Header, sidebar, navegación
    ├── dashboard.html      # Vista Dashboard
    ├── monitor.html        # Vista Monitoreo + Modo Entrevista
    ├── sessions.html       # Vista Sesiones
    ├── reports.html        # Vista Reportes
    ├── search.html         # Vista Buscar
    ├── data.html           # Mis Datos (keys, proveedor, contexto proyecto, storage)
    └── footer.html         # Footer, modales, onboarding, nav inferior
```

---

## 🖥️ Uso Local

Requiere un servidor HTTP local (usa `fetch()` para cargar partials).

```bash
# Python
python -m http.server 8080

# Node.js
npx serve .

# VS Code
# Clic derecho en index.html → Open with Live Server
```

---

## ⚠️ Requisitos

- **Chrome o Edge** (recomendado) — Firefox tiene soporte limitado para `getDisplayMedia`
- Permisos de micrófono habilitados
- HTTPS o localhost (requerido para APIs de medios)
- Groq API key para transcripción
- API key de proveedor IA para resúmenes (OpenRouter gratuito por defecto)

---

## 📝 Versiones Recientes

| Versión | Fecha | Cambios principales |
|---------|-------|---------------------|
| 2.4.0 | 23-12-2026 | Multi-proveedor STT (Groq VAD/retry + Deepgram Nova-3 streaming/diarización), contexto en vivo, caché Informe Detallado y fixes críticos (Firebase, PDF, SW, UTF-8) |
| 2.3.4 | 21-09-2026 | Toggle capturas automáticas |
| 2.3.3 | 20-08-2026 | Informe Detallado + Resumen Ejecutivo (2 modos) |
| 2.3.1 | 20-08-2026 | Guía de onboarding de primera vez |
| 2.3.0 | 20-08-2026 | Modo Entrevista (mic + descarga audio) |
| 2.2.0 | 20-08-2026 | Selector de proveedor IA configurable |
| 2.1.1 | 20-08-2026 | Contexto del Proyecto para resumen IA |
| 2.1.0 | 20-08-2026 | Prompts de resumen mejorados |
| 2.0.8 | 20-08-2026 | Firebase Storage para capturas |
| 2.0.6 | 20-08-2026 | Frame differencing zona central + storage mejorado |
| 2.0.3 | 20-08-2026 | Capturas inteligentes (diff + descarga + lightbox + ZIP) |
| 2.0.0 | 19-08-2026 | Versión inicial v2 — resumen IA, cronómetro, paginación |

Ver [CHANGELOG.md](CHANGELOG.md) para el historial completo.
