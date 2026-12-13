# Fallos detectados, soluciones aplicadas y comprobación con el perfil

> Documento para la entrega del martes 15 de diciembre (Grupo 2 — *¿Dónde me siento?*).
> Pendiente: rellenar la fila de la feria de demos (lunes 14) con los comentarios de los visitantes y marcar el checklist tras la prueba con NVDA/VoiceOver.

## 1. Fallos detectados y cómo se resolvieron

| Origen | Fallo detectado | Causa raíz | Solución implementada | Módulo |
|---|---|---|---|---|
| **Esqueleto / Señales** | Solo existía una señal real (COCO-SSD); la voz dependía del teclado. | Faltaba integrar Whisper en local sin congelar la cámara. | `onnx-community/whisper-tiny` (`q8`, WASM) en Web Worker + captura 16 kHz con VAD adaptativo, calibración de ruido del aula (1,5 s), modo PTT (`V`) para entornos ruidosos y guarda anti-eco con el TTS. | `js/whisper-worker.js`, `js/whisper.js` |
| **Pruebas en móvil** | Ejecutar COCO-SSD (1280×720 a ~6 FPS) y Whisper a la vez saturaba el navegador móvil. | Contención de CPU/WebGL entre ambos modelos en móvil. | Modo ligero automático en móvil (`640×480`, ~3,5 FPS) y **pausa automática de COCO-SSD mientras Whisper transcribe**. Al principio el móvil arrancaba en «pulsar para hablar», pero obligaba a una persona ciega a encontrar y mantener pulsado un botón: ahora escucha de forma automática también en el móvil y el PTT queda como opción para entornos muy ruidosos. | `js/config.js`, `js/main.js` |
| **Perfil / Falso positivo** | Asientos `dudosos` (con mochila o confianza baja) se mezclaban dentro de `libres` y los recordatorios no decían «no estoy seguro». | `libres` incluía `dudoso` y el recordatorio omitía la cautela. | Separación estricta `libres` / `dudosos` / `ocupados` + aviso inmediato si un asiento pasa a `dudoso` durante el guiado. | `js/perception.js`, `js/guia.js` |
| **Nivel Avanzado (Deshacer)** | Decir *«otro sitio»* volvía a elegir exactamente la misma silla. | No existía memoria de asientos rechazados ni paso de confirmación. | Confirmación previa (*«¿Te guío a ese sitio? Di sí, otro o calla»*) + lista de `descartados` (TTL 30 s) que salta al siguiente asiento más seguro. | `js/guia.js`, `js/perception.js` |
| **Perfil / Aula y Braille** | El lector de pantalla se saturaba al actualizar `#estado` cada 150 ms, `Espacio` rompía checkboxes/botones y las frases superaban las 40 celdas de una línea Braille. | Escritura a 6 Hz en `aria-live`, `preventDefault()` global en `Space` y texto largo sin formato Braille. | Actualización semántica de `#estado`, atajos WCAG, **Modo Aula (solo Braille ≤40 celdas + vibración)**, auto-silencio ante habla continua en clase, **faro sonoro estéreo 3D** y comando **«¿por qué?»**. | `js/feedback.js`, `js/braille.js`, `js/main.js` |
| **Percepción / Obstáculos** | Otras sillas no contaban como obstáculos, el rodeo no se actualizaba al cambiar de lado, no avisaba al despejarse el camino, y la ruta no evitaba pasillos bloqueados. | `chair` faltaba en `OBSTACULOS`, comparación solo por nombre y ordenación solo por distancia. | Sillas no-objetivo como obstáculos, clave `nombre\|rodear`, aviso **«Camino despejado»**, puntuación de **ruta segura** (penaliza pasillo bloqueado), suavizado EMA, FOV vertical automático, debounce de 3 frames para `ocupado` y detección de cámara oscura. | `js/perception.js`, `js/guia.js` |
| **Prueba cruzada (jueves 3)** | Una silla con un **abrigo** encima se anunciaba como **libre**. | COCO-SSD no tiene la clase «abrigo» y solo se revisaban mochila, bolso y maleta sobre la silla. | Ampliada la lista de objetos sobre el asiento (portátil, libro, paraguas, botella, vaso, móvil, peluche): la silla pasa a *dudosa* y se nombra lo que hay encima (*«Parece tener un portátil encima. No estoy seguro»*). Si la ropa tapa la silla y la confianza del modelo baja del 60 %, también queda como dudosa; al llegar, siempre se pide comprobar con la mano o el bastón. Limitación documentada en el README. | `js/config.js`, `js/perception.js`, `js/guia.js` |
| **Revisión para móvil (iPhone / Android)** | Riesgos detectados al preparar el uso en el móvil: en iPhone la voz no suena sin un toque previo, si la pantalla se bloquea a mitad de guiado se pierde la cámara, y no había forma cómoda de abrir la app en el móvil. | Safari exige un gesto del usuario para activar voz y audio; el bloqueo de pantalla detiene la cámara; cámara y micrófono solo funcionan con HTTPS. | Desbloqueo de audio en el primer toque, **Screen Wake Lock** mientras la cámara está activa, **código QR** hacia la versión HTTPS (GitHub Pages), manifiesto para instalarla como app y espejo automático solo en cámara frontal. | `js/movil.js`, `js/main.js`, `manifest.webmanifest` |
| **Feria de demos (lunes 14)** | *[Completar con los fallos señalados por los visitantes en la feria]* | *[Causa]* | *[Solución aplicada]* | *[Módulo]* |

---

## 2. Comprobación de que la respuesta llega a la persona del perfil (sin simular discapacidad)

> Según el guion, **no se prueba con los ojos vendados ni con tapones**. Se comprueba técnicamente que la respuesta llega por los canales reales que utiliza una persona ciega o con baja visión en el aula: **auricular (voz corta + faro estéreo)**, **lector de pantalla** y **línea Braille de 40 celdas (`aria-live`)**, además de **vibración** en móvil.

### Protocolo de verificación (completar antes del martes 15)

- [ ] **Lector de pantalla + Visor Braille (NVDA en Windows o VoiceOver en macOS/iOS):**
  - Abrir la aplicación en Chrome/Edge con NVDA activo y *Herramientas → Visor Braille* abierto.
  - Navegar solo con teclado (`Tab`, `Shift+Tab`, `Espacio`, `Enter`): verificar foco visible en todos los controles y que `Espacio` activa botones/checkboxes sin disparar búsquedas por error.
  - Activar **Modo Aula (solo Braille + vibración)** con **Braille compacto (≤40 cel.)** y ejecutar un escenario o búsqueda real: comprobar que el TTS permanece en silencio y que el Visor Braille recibe el mensaje limpio en **una sola línea de ≤40 celdas** (p. ej. `Libre 1h der · 3p · si/otro?`) sin repeticiones ni spam.
- [ ] **Auricular (voz corta + faro sonoro estéreo 3D):**
  - Comprobar con auriculares puestos que el faro estéreo se percibe a izquierda/derecha según la posición de la silla y centrado a las 12, que las frases duran < 3 s, nunca usan *«allí»* ni *«por ahí»*, y que no hay eco entre TTS y Whisper.
- [ ] **Explicabilidad y gestión de fallos en aula real / con foto:**
  - Verificar con cámara o foto: (1) confirmación y *«otro sitio»*, (2) mochila en silla → *«no estoy seguro»*, (3) ruta despejada preferida frente a ruta bloqueada, (4) persona sentándose → recálculo automático, (5) persona cruzándose + *«Camino despejado»*, (6) cámara tapada + *«¿por qué?»*.
- [ ] **Móvil (Android con TalkBack, iPhone con VoiceOver):**
  - Escanear el QR de **Usar en el móvil**, permitir cámara y micrófono y comprobar que la cámara trasera se abre sin espejo, que la voz suena tras el primer toque, que la pantalla no se bloquea durante el guiado y que TalkBack/VoiceOver leen `#mensaje` sin repeticiones.
- [ ] **Privacidad en el dispositivo:**
  - Comprobar en DevTools (*Network*) que, una vez descargados los pesos en caché local, **ningún fotograma ni audio sale por red** durante la ejecución.
