# ¿Dónde me siento?

Proyecto del grupo 2 para el hackathon de Inteligencia Ambiental. La aplicación ayuda a una persona ciega o con baja visión a buscar un asiento disponible en el aula y orientarse hacia él.

La cámara detecta sillas, personas y objetos; el micrófono permite dar órdenes por voz. Ambos modelos se ejecutan en el navegador y las imágenes y grabaciones se procesan en el dispositivo. Para empezar hace falta conexión, ya que las bibliotecas y los modelos se descargan al abrir la aplicación.

[**Abrir la aplicación**](https://javier-rmrz.github.io/hackathon_AmbI_g2/)

## Equipo

| Integrante | Responsabilidad | Archivos principales |
|---|---|---|
| Javier Ramírez Zarzoso | Percepción: detección de asientos y obstáculos, estabilidad de las detecciones y estimación de posiciones. | `js/config.js`, `js/perception.js`, `js/canvas.js` |
| Martín Hernández Tonzán | Interacción: reconocimiento de voz, indicaciones sonoras, confirmación de acciones y explicación de las decisiones. | `js/whisper.js`, `js/whisper-worker.js`, `js/feedback.js`, `js/guia.js` |
| Jorge Sabariego Martos | Pruebas: casos de fallo, uso en móvil y comprobación de la respuesta con lector de pantalla. | `js/main.js`, `js/movil.js`, `FALLOS_Y_VERIFICACION.md` |

## Cómo funciona

La visión utiliza COCO-SSD, en su versión ligera `lite_mobilenet_v2`, con TensorFlow.js. Clasifica los asientos como libres, ocupados o dudosos. Si ve una mochila u otro objeto sobre una silla, avisa de que podría pertenecer a alguien que se ha levantado. Antes de anunciar un asiento libre, comprueba que la detección se mantenga durante aproximadamente un segundo.

Para entender las órdenes usamos Whisper Tiny. La transcripción se ejecuta en un Web Worker, separado de la interfaz. Se carga `onnx-community/whisper-tiny` con cuantización `q8` y, si falla, se intenta con `Xenova/whisper-tiny`. En el móvil se reduce la resolución de cámara a 640 × 480 y se pausa el análisis visual mientras Whisper transcribe para reducir la carga de procesamiento.

El guiado combina esas dos entradas. Por defecto busca un asiento cercano y penaliza los candidatos con obstáculos en el camino. También se puede pedir uno más lejano, apartado de las personas detectadas o situado a un lado. La elección se limita a lo que aparece en la cámara.

Antes de empezar a guiar, el asistente pide confirmación. Este paso puede desactivarse en Ajustes, aunque los asientos dudosos siempre requieren confirmación. La orden «otro sitio» descarta la propuesta durante 30 segundos y busca una alternativa manteniendo la preferencia indicada.

Las instrucciones se dan por voz, con referencias como «a tu derecha» y «a unos tres pasos». Un pulso sonoro estéreo ayuda a orientar hacia el asiento usando auriculares. Los mensajes también están disponibles para lectores de pantalla y se acompañan de vibración cuando el dispositivo la admite.

El modo Aula silencia la voz del asistente. Los mensajes siguen en pantalla y pueden leerse con VoiceOver o TalkBack. Además, si se detecta habla continua en el aula, se silencian los recordatorios de voz de baja prioridad. Durante las respuestas del asistente se suspende la detección de órdenes para reducir el riesgo de que se escuche a sí mismo.

## Usarlo en el móvil

1. Abre el [enlace de la aplicación](https://javier-rmrz.github.io/hackathon_AmbI_g2/) en Safari en iPhone o en Chrome en Android. También puedes pulsar **Usar en el móvil** desde el ordenador y escanear el QR.
2. Pulsa **Activar cámara** y **Activar voz (Whisper)**. Acepta los permisos y espera a que se cargue el modelo de voz.
3. Coloca el móvil en vertical, a la altura del pecho, con la cámara trasera mirando al frente. Usa auriculares para recibir las indicaciones.
4. Di «¿dónde me siento?» y confirma la propuesta cuando te lo pida.

La escucha es automática por defecto. Si hay mucho ruido, en **Ajustes y pruebas** puedes calibrar el ruido del aula o cambiar a **Mantener pulsado para hablar**. En iPhone, el primer toque en la página permite activar el audio.

Si la imagen se queda negra o se interrumpe, pulsa **Reiniciar cámara**. Cuando vuelve la imagen, hay que pedir una nueva búsqueda para continuar el guiado. La aplicación solicita mantener la pantalla encendida mientras usa la cámara, si el navegador lo permite.

No hace falta instalar nada. Puedes añadir un acceso directo a la pantalla de inicio o descargar el QR para compartir el enlace.

## Órdenes y atajos

| Qué quieres hacer | Orden de voz | Atajo |
|---|---|---|
| Buscar un asiento cercano | «¿Dónde me siento?» o «Más cerca» | Espacio |
| Buscar uno más lejano | «Más lejos» o «Al fondo» | L |
| Buscar uno separado de otras personas | «Sitio apartado» o «Lejos de la gente» | — |
| Elegir un lado | «A la izquierda» o «A la derecha» | — |
| Aceptar la propuesta | «Sí» o «Guíame» | Enter |
| Rechazarla y buscar otra | «Otro sitio» | N |
| Repetir la indicación | «Repite» o «No te he oído» | R |
| Consultar lo que detecta | «¿Qué ves?» | E |
| Escuchar el motivo de la elección | «¿Por qué?» | P |
| Cambiar el modo de salida | «Modo aula» o «Modo voz» | M |
| Escuchar las órdenes disponibles | «Ayuda» | H |
| Detener el guiado | «Calla» o «Para» | Esc |

La tecla **V** permite mantener pulsado para hablar cuando el micrófono y el modelo están preparados. Los atajos respetan los campos de texto y los controles de la página.

## Ejecutarlo en el ordenador

Desde la carpeta del proyecto, inicia un servidor local:

```bash
python3 -m http.server 8000
```

Abre [localhost:8000](http://localhost:8000) y activa la cámara y la voz. En **Ajustes y pruebas** puedes cambiar la velocidad de voz, el modo de confirmación y la escucha. También puedes cargar una foto o escribir una orden para probar partes de la aplicación sin cámara o micrófono.

Para abrirla en un móvil se usa la versión HTTPS de GitHub Pages. El propietario puede configurar la publicación en **Settings → Pages**, eligiendo **Deploy from a branch**, la rama que se vaya a publicar y la carpeta **/ (root)**. La versión usada en las pruebas está en `v2-whisper-accesible`. El resultado del despliegue se consulta en **Actions**.

## Limitaciones

- Las distancias se estiman a partir del tamaño habitual de una silla; los pasos son orientativos. No se mide la profundidad real de la escena.
- COCO-SSD no reconoce específicamente los abrigos. Si una prenda reduce la confianza de la detección, el asiento pasa a dudoso, pero esto no garantiza que se detecte toda la ropa. Un objeto situado detrás de una silla también puede parecer colocado encima por la perspectiva.
- «Más lejos» se refiere a la distancia estimada respecto a la cámara. «Apartado» usa la separación en la imagen respecto a las personas y sillas ocupadas detectadas. No se dispone de un mapa del aula ni de la posición de la puerta o la pizarra.
- El ruido, la iluminación y la potencia del móvil influyen en el funcionamiento. Conviene cargar los modelos antes de una demostración y comprobar el audio en el dispositivo que se vaya a usar.
- Al llegar, el asistente pide comprobar el asiento con la mano o el bastón antes de sentarse.

Las incidencias y las comprobaciones realizadas se recogen en [FALLOS_Y_VERIFICACION.md](FALLOS_Y_VERIFICACION.md).

## Archivos del proyecto

| Archivo | Contenido |
|---|---|
| `index.html`, `style.css` | Interfaz, controles y diseño para ordenador y móvil. |
| `js/main.js` | Cámara, análisis de fotogramas, eventos y atajos. |
| `js/perception.js` | Detección, posiciones, estabilidad y obstáculos. |
| `js/guia.js` | Interpretación de órdenes, elección del asiento y seguimiento del guiado. |
| `js/feedback.js` | Voz, señales sonoras, vibración y mensajes accesibles. |
| `js/whisper.js` | Captura de audio, escucha automática y pulsación para hablar. |
| `js/whisper-worker.js` | Transcripción local con Whisper. |
| `js/canvas.js` | Dibujo de las detecciones para las pruebas y la demo. |
| `js/movil.js` | QR, activación del audio y solicitud de pantalla encendida. |
| `js/config.js` | Umbrales de detección y preferencias guardadas. |
| `manifest.webmanifest`, `icons/` | Nombre e iconos del acceso directo a la aplicación. |
