# Fallos detectados, soluciones aplicadas y comprobación con el perfil

> Documento de soporte para la entrega del martes 15 de diciembre (Grupo 2 — *¿Dónde me siento?*).
> Completar las filas de prueba cruzada (jueves 3 y feria del lunes 14) y marcar las casillas de verificación real antes de entregar.

## 1. Fallos detectados y cómo se resolvieron

| Origen | Fallo detectado | Causa raíz | Solución implementada | Módulo |
|---|---|---|---|---|
| **Auto-auditoría / Pruebas** | El sistema solo tenía 1 señal real (COCO-SSD); los comandos de voz dependían del teclado. | Faltaba integrar Whisper en local sin congelar el bucle de visión. | Integrado `onnx-community/whisper-tiny` (`q8`) en Web Worker + captura PCM 16 kHz con VAD local, modo pulsar para hablar (`V`) para entornos ruidosos y guarda anti-eco con el TTS. | `js/whisper-worker.js`, `js/whisper.js` |
| **Auto-auditoría / Perfil** | Asientos `dudosos` (con mochila o confianza baja) se mezclaban dentro de `libres` y en recordatorios no avisaban «no estoy seguro». | `libres` filtraba `estado !== 'ocupado'` sin separar `dudoso`. | Separación estricta `libres` vs `dudosos` vs `ocupados`. Si un asiento pasa a `dudoso` durante el guiado, el sistema avisa explícitamente. | `js/perception.js`, `js/guia.js` |
| **Auto-auditoría / Nivel Avanzado** | Decir *«otro sitio»* volvía a elegir exactamente la misma silla. | No existía memoria de asientos rechazados (deshacer). | Lista temporal `descartados` (TTL 30 s) + paso opcional de confirmación (*«¿Te guío a ese sitio? Di sí, otro o calla»*). | `js/guia.js`, `js/perception.js` |
| **Auto-auditoría / Perfil** | El lector de pantalla / línea Braille se saturaba al actualizar `#estado` cada 150 ms y la tecla `Espacio` secuestraba botones/checkboxes. | Escritura continua en `aria-live="polite"` dentro del bucle de visión y `preventDefault()` global en `Space`. | `#estado` solo cambia ante transiciones semánticas reales; atajos respetan controles interactivos (WCAG); añadido **Modo Aula (solo Braille + vibración)** y auto-silencio ante habla continua en clase. | `js/feedback.js`, `js/main.js` |
| **Auto-auditoría / Percepción** | Otras sillas en el pasillo no se detectaban como obstáculos, un obstáculo que cambiaba de lado no actualizaba la dirección de rodeo, y en móvil vertical el FOV estaba invertido. | `chair` faltaba en `OBSTACULOS`, solo se comparaba `obs.nombre`, y `fovHorizontal`/`fovVertical` eran fijos. | Incluidas sillas no-objetivo como obstáculos, clave `nombre\|rodear` con cooldown, intercambio automático de FOV en vertical, debounce de 3 frames para `ocupado` y heurística de llegada al desaparecer cerca por el borde inferior. | `js/perception.js`, `js/guia.js` |
| **Prueba cruzada (jueves 3)** | *[Completar con el fallo exacto que os indicó el equipo pareja el jueves 3]* | *[Causa]* | *[Cómo quedó resuelto]* | *[Archivo]* |
| **Feria de demos (lunes 14)** | *[Completar con los fallos señalados por los visitantes en la feria]* | *[Causa]* | *[Cómo quedó resuelto]* | *[Archivo]* |

---

## 2. Comprobación de que la respuesta llega a la persona del perfil (sin simular discapacidad)

> Según el guion, **no se prueba con ojos vendados ni tapones**. Se comprueba técnicamente que la respuesta llega por los canales reales que usa una persona ciega o con baja visión en el aula: **auricular (voz corta / tonos)**, **lector de pantalla** y **línea Braille (`aria-live`)**, además de **vibración** en móvil.

### Checklist de verificación antes de la entrega (martes 15)

- [ ] **Lector de pantalla + Visor Braille (NVDA en Windows o VoiceOver en macOS/iOS):**
  - Abrir la app con NVDA activado y *Herramientas → Visor Braille* abierto.
  - Navegar únicamente con `Tab` / `Shift+Tab` / `Espacio` / `Enter`: comprobar que todos los controles tienen foco visible, etiqueta clara y que `Espacio` activa botones/checkboxes sin disparar búsquedas accidentales.
  - Lanzar un comando por voz (Whisper) y confirmar que el texto aparece limpio en `#mensaje` (`aria-live="assertive"`) y en el Visor Braille **sin repeticiones ni spam**.
  - Activar **Modo Aula (solo Braille + vibración)** y verificar que el TTS permanece en silencio mientras el Visor Braille recibe la indicación completa (*«Sitio libre a la 1, a tu derecha, a unos 3 pasos.»*).
- [ ] **Auricular (voz corta que no tapa el entorno):**
  - Verificar con auriculares que las frases duran < 3 s, no usan palabras vagas (*«allí»*, *«por ahí»*), respetan la voz local, velocidad y tono elegidos y no generan eco con Whisper.
- [ ] **Móvil (HTTPS vía GitHub Pages) + Vibración + Cámara trasera:**
  - Comprobar que abre la cámara trasera sin modo espejo activado por defecto, que el FOV vertical calcula correctamente izquierda/derecha y que los patrones de vibración se distinguen (asiento encontrado vs duda vs obstáculo).
- [ ] **Privacidad en el dispositivo:**
  - Comprobar en la pestaña *Network* de DevTools que, una vez cargados los pesos de COCO-SSD y Whisper (en caché local), **no sale ninguna petición de red** durante la captura de vídeo ni durante la transcripción de voz.
