# ¿Dónde me siento? — Hackathon de Inteligencia Ambiental (Grupo 2)

Asistente ambiental accesible para que una **persona ciega o con baja visión** que entra en un aula encuentre el **asiento libre más cercano** y llegue a él de forma segura. Funciona **100 % en el navegador**, sin enviar ningún dato de cámara ni de micrófono fuera del dispositivo.

## Equipo y roles

| Rol | Persona | Responde de | Módulos principales |
|---|---|---|---|
| **Percepción** | Javier Ramírez Zarzoso | COCO-SSD, umbrales (`CFG`), estabilidad temporal, geometría reloj/pasos y cámara oscura | `js/config.js`, `js/perception.js`, `js/canvas.js` |
| **Interacción** | Martín Hernández Tonzán | Whisper en local, estado perceptible, voz/earcons/Braille (`aria-live`), modo aula, confirmación y deshacer | `js/whisper.js`, `js/whisper-worker.js`, `js/feedback.js`, `js/guia.js` |
| **Pruebas** | Jorge Sabariego Martos | Casos de fallo (mochilas, oclusión, ruido en aula, llegada), panel de pruebas y comprobación con lector de pantalla / Braille | `js/main.js`, `FALLOS_Y_VERIFICACION.md` |

## Arquitectura (2 señales locales + Nivel Avanzado)

```text
Señal 1: Cámara ──► COCO-SSD (TF.js en local) ──► asientos (libres / dudosos / ocupados) + obstáculos + brillo
                                                           │
                                                           ▼
                                            Fusión y máquina de estados (js/guia.js)
                                       [estabilidad 1 s · confirmación · deshacer · obstáculos]
                                                           ▲
                                                           │
Señal 2: Micrófono ──► VAD / PTT + Whisper Tiny (Web Worker WASM) ──► comandos en español + detección de habla en aula
                                                           │
                                                           ▼
                Salida accesible: Voz corta (auricular) · Tonos suaves · Vibración · Línea Braille (aria-live)
```

### Requisitos cubiertos

1. **Dos señales de laboratorios distintos:**
   - **Visión:** `COCO-SSD` (`lite_mobilenet_v2` en TensorFlow.js).
   - **Voz:** `Whisper Tiny` (`onnx-community/whisper-tiny`, cuantizado `q8` con `@huggingface/transformers` v3 en un **Web Worker**, con fallback automático a `Xenova/whisper-tiny`).
2. **Todo en el dispositivo:** ningún fotograma ni fragmento de audio sale del navegador. Se priorizan voces locales del sistema (`localService: true`).
3. **Estado perceptible sin saturar lectores de pantalla:**
   - `#estado` (`aria-live="polite"`) solo se actualiza ante cambios semánticos reales (nunca a 6 Hz).
   - `#mensaje` (`aria-live="assertive"`) expone la indicación actual para lectores de pantalla y líneas Braille (con espejo visual de depuración en pantalla).
   - Feedback auditivo breve (tonos Web Audio no intrusivos) y vibración diferenciada por tipo de evento, más comando **«¿qué ves?»** para consultar en cualquier momento qué percibe el sistema y aviso si la cámara está tapada/oscura.
4. **Nivel Avanzado — cuándo NO actuar, confirmación y deshacer:**
   - **Modo Aula (discreto / Braille):** silencia el TTS y entrega las indicaciones por línea Braille (`aria-live`) + vibración + tonos opcionales para no molestar en clase ni tapar el entorno.
   - **Auto-silencio en aula:** si el micrófono detecta habla continua en clase (ej. el profesor hablando), suprime los recordatorios periódicos de baja prioridad por voz y los envía solo por Braille/vibración.
   - **Confirmación antes de guiar:** al encontrar asiento, el sistema pregunta *«¿Te guío a ese sitio? Di sí, otro o calla»* (configurable a guiado directo).
   - **Deshacer / rechazar asiento:** decir *«otro sitio»*, *«ese no»* o *«deshacer»* descarta temporalmente (30 s) ese asiento y propone inmediatamente el siguiente más cercano.
5. **Gestión de fallos previstos:**
   - Separación estricta entre `libre`, `dudoso` (mochila encima o confianza < 60 %, anunciando siempre *«no estoy seguro»*) y `ocupado`.
   - Ventana de estabilidad temporal (1 s, ≥ 70 % de fotogramas) antes de anunciar un asiento libre y confirmación de 3 fotogramas antes de abortar por ocupación (evita falsos abandonos por ruido de 1 frame).
   - Antieco TTS↔Micrófono para que Whisper no transcriba la propia voz del asistente.
   - Otras sillas incluidas como obstáculos en el corredor; actualización si un obstáculo cambia de lado; detección de llegada probable cuando el asiento desaparece por el borde inferior a corta distancia.

## Uso

1. Servir la carpeta por HTTP (cámara, micrófono y Web Workers requieren `localhost` o HTTPS):
   ```bash
   python -m http.server 8000
   ```
   Abrir `http://localhost:8000` (o en móvil vía GitHub Pages con HTTPS).
2. Pulsar **Activar cámara** (Señal 1) y **Activar micrófono (Whisper)** (Señal 2). La primera vez Whisper descarga ~40 MB al caché del navegador; después arranca en local al instante.
3. Hablar al sistema (o usar **Mantener para hablar / tecla `V`** en entornos ruidosos como la feria de demos):
   - *«¿Dónde me siento?»* → propone el asiento libre más cercano con hora de reloj y pasos.
   - *«Sí»* / *«guíame»* → inicia el guiado.
   - *«Otro sitio»* / *«deshacer»* → descarta ese sitio y busca el siguiente.
   - *«¿Qué ves?»* → resume el estado actual del aula.
   - *«Modo aula»* / *«modo voz»* → alterna entre modo silencioso Braille y auricular.
   - *«Calla»* → pausa y silencia el sistema.

Para probar sin cámara ni micro, incluye **Probar con foto** (inferencia única sin saturar CPU) y un **Panel de pruebas y diagnóstico** con simulador de comandos Whisper.

## Entrega y verificación

Ver [FALLOS_Y_VERIFICACION.md](FALLOS_Y_VERIFICACION.md) para el registro de fallos detectados/resueltos y el protocolo de comprobación con lector de pantalla y visor Braille (sin simular discapacidad).
