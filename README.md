# ¿Dónde me siento? — Hackathon de Inteligencia Ambiental (Grupo 2)

Asistente ambiental accesible para que una **persona ciega o con baja visión** que entra en un aula encuentre el **asiento libre más seguro y cercano** y llegue a él sin depender de terceros. Funciona **100 % en el navegador**, sin enviar ningún dato de cámara ni de micrófono fuera del dispositivo.

## Equipo y roles (Feria de demos — lunes 14 de diciembre)

| Rol | Persona | Responde de | Módulos principales | Pregunta típica de rol |
|---|---|---|---|---|
| **Percepción** | Javier Ramírez Zarzoso | COCO-SSD, umbrales en vivo (`CFG`), estabilidad temporal, ruta más segura, suavizado EMA y cámara oscura | `js/config.js`, `js/perception.js`, `js/canvas.js` | *¿Qué entra al modelo y qué sale?* |
| **Interacción** | Martín Hernández Tonzán | Whisper local en Worker, faro sonoro estéreo 3D, línea Braille de 40 celdas (`aria-live`), Modo Aula, confirmación, deshacer y explicabilidad (*«¿por qué?»*) | `js/whisper.js`, `js/whisper-worker.js`, `js/feedback.js`, `js/braille.js`, `js/guia.js` | *¿Cómo sabe la persona qué ha entendido el sistema?* |
| **Pruebas** | Jorge Sabariego Martos | Casos de fallo (mochilas, objetos y ropa sobre la silla, ocupación súbita, obstáculos, cámara oscura), pruebas con foto/simulador, uso en móvil (QR, iOS/Android) y comprobación real con lector de pantalla / Visor Braille | `js/main.js`, `js/movil.js`, `FALLOS_Y_VERIFICACION.md` | *¿Cuándo se equivoca y qué pasa entonces?* |

## Arquitectura (2 señales locales + Nivel Avanzado)

```text
Señal 1: Cámara ──► COCO-SSD (TF.js local) ──► asientos (libres / dudosos / ocupados) + obstáculos + brillo
                                                      │
                                                      ▼
                                       Fusión y máquina de estados (js/guia.js)
                     [estabilidad 1 s · ruta segura · suavizado EMA · confirmación · deshacer · ¿por qué?]
                                                      ▲
                                                      │
Señal 2: Micrófono ──► VAD adaptativo / PTT + Whisper Tiny (Web Worker WASM) ──► comandos + habla en aula
                                                      │
                                                      ▼
     Salida accesible: Voz corta (auricular) · Faro sonoro estéreo 3D · Línea Braille ≤40 celdas · Vibración
```

### Puntos fuertes frente a la rúbrica (Nivel Avanzado)

1. **Dos señales de laboratorios distintos 100 % en el dispositivo:**
   - **Visión:** `COCO-SSD` (`lite_mobilenet_v2` en TensorFlow.js).
   - **Voz:** `Whisper Tiny` (`onnx-community/whisper-tiny`, `q8`, WASM en Web Worker con fallback a `Xenova/whisper-tiny` y calibración de ruido del aula en 1,5 s).
   - **Optimización de rendimiento:** pausa automática de COCO-SSD mientras Whisper transcribe y **Modo ligero** automático en móvil (`640×480` y ~3,5 FPS).
2. **Respuesta adaptada al perfil (sin tapar el entorno ni molestar en clase):**
   - **Faro sonoro estéreo 3D (`StereoPannerNode`):** pulso suave paneado a izquierda/derecha en los auriculares según el ángulo del asiento para orientar sin encadenar frases.
   - **Línea Braille refrescable de 40 celdas (`js/braille.js`):** en **Modo Aula**, las indicaciones se compactan a `≤ 40` caracteres en `#mensaje` (`aria-live="assertive"`) para que quepan en una sola línea Braille sin desplazamiento, con visor en pantalla de contador de celdas y puntos Braille Unicode.
   - **Posiciones claras:** siempre en horas del reloj, lado y pasos (*«Sitio libre a la 1, a tu derecha, a unos 3 pasos»*); nunca *«allí»* ni *«por ahí»*.
3. **Cuándo NO actuar (proactividad, interrupción y personas presentes):**
   - **Modo Aula (Braille + vibración):** silencia el TTS por completo.
   - **Auto-silencio en aula:** si el micrófono detecta habla continua en clase (p. ej. el docente hablando), suprime recordatorios periódicos de baja prioridad por voz y los envía solo a Braille y vibración.
   - **Antieco TTS↔Micrófono:** ignora el VAD mientras el asistente habla (+420 ms).
4. **Confirmación, deshacer y explicabilidad:**
   - **Confirmación:** pregunta *«¿Te guío a ese sitio? Di sí, otro o calla»* (configurable a guiado directo).
   - **Deshacer real (*«otro sitio»* / *«deshacer»* / `N`):** descarta ese asiento durante 30 s y propone inmediatamente el siguiente más seguro.
   - **Explicabilidad (*«¿por qué?»* / `P`):** explica por qué eligió esa silla (ej. pasillo despejado frente a otra bloqueada), por qué la marcó dudosa o por qué decidió callar.
5. **Gestión de fallos previstos:**
   - Separación estricta `libre` / `dudoso` (mochila encima o confianza < 60 %, anunciando siempre *«no estoy seguro»*) / `ocupado`.
   - Ruta más segura: penaliza candidatos con obstáculos en el pasillo frente a uno libre despejado.
   - Estabilidad temporal de 1 s (≥ 70 % frames) para anunciar libre, debounce de 3 frames para ocupación, aviso de **«Camino despejado»** al retirarse un obstáculo, detección de cámara tapada/oscura y llegada probable cuando el asiento desaparece por el borde inferior a corta distancia.

## Usar en el móvil (Android e iPhone)

La persona ciega usa la app en su propio móvil, con auriculares y, si quiere, con TalkBack o VoiceOver.

1. En el ordenador, pulsa **Usar en el móvil** (arriba a la derecha): aparece un **código QR** con el enlace público.
2. Escanéalo con la cámara del móvil: la página se abre directamente en el navegador, **sin instalar nada**.
   - **Android:** se abre en **Chrome** → permitir cámara y micrófono.
   - **iPhone:** se abre en **Safari** → tocar la pantalla una vez (desbloquea el sonido) → permitir cámara y micrófono.
   - *Opcional:* «Añadir a pantalla de inicio» deja un acceso directo con icono propio.
3. Llevar el móvil **en vertical, a la altura del pecho, con la cámara trasera mirando al frente**.

En el móvil la app usa automáticamente la **cámara trasera sin espejo**, el **modo ligero** (640×480) y la **escucha automática** (no hay que pulsar nada para hablar; «mantener pulsado para hablar» queda en Ajustes por si hay mucho ruido), mantiene la **pantalla encendida** mientras guía (Screen Wake Lock) y, si se quiere, se puede añadir a la pantalla de inicio como acceso directo (manifiesto web con icono propio). El botón **Descargar QR** genera un PNG para imprimirlo en el puesto de la feria.

> **Por qué hace falta GitHub Pages:** los navegadores móviles solo permiten cámara y micrófono en páginas **HTTPS**. Desde `localhost` el QR apunta a `https://javier-rmrz.github.io/hackathon_AmbI_g2/`.
>
> **Activarlo (una vez, lo hace el propietario del repositorio):** *Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch:* la rama con la versión de la feria (`main` tras fusionar, o `v2-whisper-accesible`) *→ carpeta `/ (root)` → Save.* En 1–2 minutos la URL queda activa. El archivo `.nojekyll` ya está incluido.

## Uso rápido en el ordenador (feria y pruebas)

1. Servir la carpeta por HTTP local (cámara, micrófono y Web Workers exigen `localhost` o HTTPS):
   ```bash
   python -m http.server 8000
   ```
   y abrir `http://localhost:8000`.
2. Pulsar **Activar cámara** (Señal 1) y **Activar micrófono (Whisper)** (Señal 2).
3. En un aula o feria con ruido de fondo:
   - Pulsa **Calibrar ruido (1,5 s)** para adaptar el VAD al ruido de la sala, o cambia **Escucha de voz** a **Pulsar para hablar (`V`)**.
4. Comandos principales: *«¿Dónde me siento?»*, *«Sí»*, *«Otro sitio»*, *«¿Qué ves?»*, *«¿Por qué?»*, *«Modo aula»*, *«Modo voz»*, *«Calla»*.
5. En el acordeón plegado **Ajustes y pruebas** se pueden ajustar voz/autonomía, calibrar el ruido de la sala o probar con una foto fija sin cámara.

Ver [FALLOS_Y_VERIFICACION.md](FALLOS_Y_VERIFICACION.md) para el registro completo de fallos resueltos y el checklist de verificación con lector de pantalla y Visor Braille.

## Limitaciones conocidas

- **Ropa sobre la silla:** COCO-SSD no tiene la clase «abrigo». Si la ropa tapa la silla y la confianza del modelo baja del 60 %, el asiento se anuncia como *dudoso* («no estoy seguro»); al llegar, el sistema siempre pide comprobar con la mano o el bastón. Objetos que sí reconoce (mochila, bolso, portátil, libro, paraguas, botella, vaso, móvil…) marcan la silla como dudosa y se nombran: *«Parece tener un portátil encima»*. Un objeto en una mesa justo detrás de la silla puede marcarla también como dudosa: el sistema prefiere equivocarse por precaución.
- **Distancias aproximadas:** se estiman con un modelo pinhole a partir del tamaño típico de una silla; los pasos son orientativos y se recalculan mientras la persona avanza.
- **Primera carga:** Whisper descarga ~40 MB la primera vez (después queda en la caché del navegador). Conviene abrir la app con conexión antes de la demo.

## Estructura del proyecto

```text
index.html               Interfaz accesible (aria-live, atajos, diálogo QR)
style.css                Estilos (escritorio y móvil, zonas táctiles >= 48 px)
manifest.webmanifest     Instalación como app en Android / iPhone
icons/                   Iconos de la app
js/main.js               Orquestador: cámara, bucle de visión, eventos y atajos
js/perception.js         COCO-SSD, geometría (reloj/pasos), estabilidad y obstáculos
js/guia.js               Máquina de estados del guiado, confirmación, deshacer y «¿por qué?»
js/feedback.js           Voz, faro estéreo, tonos, vibración y salida Braille
js/braille.js            Compactación a 40 celdas y vista Braille Unicode
js/whisper.js            Micrófono, VAD, pulsar para hablar y habla ambiente
js/whisper-worker.js     Whisper Tiny en un Web Worker (WASM)
js/canvas.js             Dibujo de detecciones (solo para el equipo y la demo)
js/movil.js              QR, desbloqueo de audio en iOS y pantalla encendida
js/config.js             Umbrales y preferencias guardadas en el dispositivo
```
