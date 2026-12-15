# Fallos, mejoras y comprobación con el perfil

Este documento recoge las incidencias encontradas durante el desarrollo y las pruebas de «¿Dónde me siento?», junto con los comentarios recibidos en la feria del 14 de diciembre. Indicamos qué se ha cambiado y qué propuestas siguen pendientes.

## Comentarios de la feria

### Interacción por audio — Grupos 6 y 10

Los dos grupos señalaron que el asistente tenía dificultades para entender algunas palabras y que la interacción por voz necesitaba mejorar. El ruido de fondo, las voces bajas y las órdenes cortas afectan al reconocimiento con Whisper Tiny.

Se amplió el intérprete para aceptar más formas de pedir lo mismo, como «quiero sentarme», «hay algún hueco» o «dondemesiento». También se corrigen algunos errores de transcripción próximos a las palabras de una orden, como «isquierda», «asiendo» o «siguente», conservando palabras reales parecidas que no deben tratarse como comandos.

Ahora se emite un tono al recibir una frase. Si no se reconoce como orden, se usa un tono diferente y se muestra lo que se ha entendido. «Ayuda» lee las órdenes disponibles, y expresiones como «otra vez» o «no te he oído» repiten la indicación sin rechazar el asiento.

Estos cambios están implementados. Mejoran la interpretación y la respuesta al usuario, pero no eliminan los errores de reconocimiento en situaciones con mucho ruido.

Archivos: `js/guia.js`, `js/feedback.js` y `js/main.js`.

### Objetos sobre las sillas — Grupo 9

El grupo recordó que una silla con un objeto encima puede pertenecer a alguien que se haya levantado. La aplicación ya la marcaba como dudosa, pero era necesario explicar mejor esa situación y evitar proponerla mientras hubiera sitios libres.

Se da prioridad a los asientos libres y se penalizan los que tienen objetos encima al ordenar las alternativas dudosas. Si se propone uno de ellos, el asistente nombra el objeto y avisa de que podría estar ocupado por otra persona. En ese caso siempre pide confirmación, incluso si está seleccionado el guiado directo.

Si aparece un objeto durante el guiado, se informa del cambio y se ofrece buscar otro sitio. La consulta «¿qué ves?» también distingue las sillas con cosas encima. Se trata de una indicación de posible ocupación: detectar un objeto no permite saber a quién pertenece.

El cambio está implementado en `js/guia.js`, sobre la detección de objetos de `js/perception.js` y `js/config.js`.

### Mando con botones — Grupo 9

También se propuso un mando físico con botones que la persona pudiera reconocer al tacto y asociar a acciones concretas: buscar, cambiar de asiento o detener el guiado.

La propuesta queda pendiente. No disponemos de un mando con el que probar la conexión y el manejo. Como punto de partida, la aplicación ya tiene atajos de teclado: Espacio para buscar, N para pedir otro sitio y Esc para detenerse. Un mando que enviase esas pulsaciones podría aprovechar las mismas acciones, pero habría que comprobarlo con el dispositivo y evaluar si sus botones se distinguen con facilidad.

### Más opciones para elegir asiento — Grupo 8

El grupo pidió poder elegir un sitio lejano o apartado, en lugar de limitarse a buscar el más cercano o rechazarlo con «otro sitio».

Se añadieron estas órdenes:

- «Más lejos» o «al fondo»: favorecen los asientos a mayor distancia estimada de la cámara.
- «Sitio apartado» o «lejos de la gente»: favorecen los asientos separados de las personas y sillas ocupadas que aparecen en la imagen.
- «A la izquierda» o «a la derecha»: buscan en el lado indicado. Si no hay ninguno libre, el asistente lo explica y ofrece una alternativa cercana.
- «Más cerca»: recupera el criterio de búsqueda habitual.

«Otro sitio» conserva la preferencia elegida. En todos los casos se siguen penalizando los candidatos con obstáculos en el camino. La tecla L permite pedir un sitio lejano.

Estas opciones están implementadas en `js/guia.js`, `js/config.js` e `index.html`. Su alcance se limita a la escena visible: el sistema no conoce la distribución completa del aula ni identifica la puerta o la pizarra como referencias de distancia.

## Otras incidencias resueltas durante el desarrollo

### Voz y rendimiento en el móvil

La primera versión solo tenía la visión como entrada real. Se incorporó Whisper para transcribir el audio en el dispositivo, con detección automática del habla y calibración del ruido ambiente.

Ejecutar visión y voz a la vez sobrecargaba el móvil. Para reducir esa carga se bajó la resolución de cámara a 640 × 480, se espació el análisis de fotogramas y se pausó la visión mientras Whisper transcribe. La escucha automática pasó a ser la opción inicial también en móvil; mantener pulsado para hablar queda disponible para situaciones con mucho ruido.

En las pruebas también se cortaba el final de algunas frases y aparecían transcripciones sin una orden real, como «Gracias» o «Thank you». Se añadieron 350 ms de grabación después de soltar el botón, filtrado al remuestrear el audio a 16 kHz, normalización del volumen y un filtro de transcripciones habituales del silencio o el ruido.

Archivos: `js/whisper.js`, `js/whisper-worker.js`, `js/config.js` y `js/main.js`.

### Seguimiento de sillas y objetos

Al aparecer varias sillas, el seguimiento podía confundir el objetivo con una silla cercana. También había avisos repetidos cuando una mochila aparecía y desaparecía en las detecciones.

Ahora se elige la silla que mejor coincide con la posición anterior, considerando su solape y cercanía. Los cambios a ocupado o dudoso requieren tres fotogramas de confirmación; los obstáculos requieren dos. El aviso de duda no se repite continuamente para la misma silla.

Además, se amplió la lista de objetos revisados sobre los asientos. Los pequeños, como un móvil o un vaso, cuentan cuando al menos el 60 % de su caja de detección queda dentro de la silla. Los estados libre, ocupado y dudoso se mantienen separados, y las indicaciones expresan la incertidumbre cuando corresponde.

La prueba cruzada del 3 de diciembre mostró una limitación que sigue presente: COCO-SSD no reconoce la clase «abrigo». Una silla parcialmente tapada puede pasar a dudosa si baja la confianza, pero no se garantiza la detección de cualquier prenda.

Archivos: `js/perception.js`, `js/guia.js` y `js/config.js`.

### Cambiar de asiento y avisar de obstáculos

La orden «otro sitio» podía volver a proponer la misma silla. Se añadió una memoria de descartes de 30 segundos y un paso de confirmación antes de iniciar el guiado.

También se incluyeron las demás sillas como posibles obstáculos. La elección penaliza los caminos bloqueados, los avisos se actualizan cuando cambia el lado por el que rodear y se anuncia «Camino despejado» cuando el obstáculo desaparece. La dirección se suaviza entre fotogramas para reducir los cambios bruscos en las indicaciones.

Archivos: `js/guia.js` y `js/perception.js`.

### Audio, orientación y controles

Con la webcam en modo espejo, las indicaciones de izquierda y derecha no coincidían con la vista mostrada. Se corrigió aplicando la misma transformación a las detecciones y a la imagen.

Las respuestas de voz también se interrumpían entre sí. Ahora los mensajes tienen prioridad: un recordatorio de «sigue» no corta una advertencia de «para».

Para el lector de pantalla, el estado solo se actualiza cuando cambia su contenido. Los atajos respetan los controles y no actúan mientras está abierto el diálogo del QR. El modo Aula permite silenciar la voz del asistente manteniendo los mensajes accesibles.

Archivos: `js/main.js` y `js/feedback.js`.

### Acceso y cámara en el móvil

Se añadió un QR hacia la página HTTPS para abrir la aplicación desde el móvil sin instalarla. El primer toque permite activar el audio y se solicita mantener la pantalla encendida mientras se usa la cámara, cuando el navegador lo admite.

En iPhone se observaron interrupciones que dejaban la imagen negra y provocaban avisos de oscuridad. Se añadió la vigilancia de la captura: si se interrumpe o congela, se detiene el guiado y se descartan las detecciones anteriores. El botón «Reiniciar cámara» permite cerrar la captura y abrirla de nuevo. Los avisos de imagen oscura ya no dan por hecho que la lente esté tapada.

Archivos: `js/movil.js`, `js/main.js`, `js/perception.js` y `js/guia.js`.

## Comprobación de que la respuesta llega a la persona del perfil

El perfil elegido es una persona ciega o con baja visión. La comprobación se centra en los canales que puede utilizar: voz por auriculares, lector de pantalla y vibración cuando esté disponible. No se simula la discapacidad mediante vendas o tapones.

El registro del equipo recoge las siguientes comprobaciones como realizadas:

- [x] **Lector de pantalla y teclado.** Revisar la lectura de los mensajes con NVDA o VoiceOver y la navegación con Tab, Shift+Tab, Espacio y Enter. Comprobar que el foco se distingue y que activar un control no dispara una búsqueda por error. En modo Aula, comprobar que el lector recibe los mensajes aunque la voz del asistente esté silenciada.
- [x] **Auriculares.** Comprobar que el pulso estéreo se oye a izquierda o derecha según la posición del asiento y centrado cuando está delante. Revisar la brevedad de las frases, su comprensión y que el micrófono no interprete la voz del asistente como una nueva orden. El protocolo original fijaba menos de tres segundos como referencia para las indicaciones breves; las explicaciones y la ayuda pueden necesitar más tiempo.
- [x] **Guiado y gestión de fallos.** Probar la confirmación y «otro sitio», una mochila sobre la silla, un camino bloqueado, una persona que ocupa el asiento y otra que se cruza. Revisar el aviso al despejarse el camino, la respuesta ante una imagen oscura y la explicación solicitada con «¿por qué?».
- [x] **Uso en móvil.** Abrir la aplicación desde el QR, aceptar los permisos y comprobar la cámara trasera sin espejo, el audio tras el primer toque y la lectura de mensajes con TalkBack o VoiceOver. Revisar también el comportamiento al mantener la pantalla encendida.
- [x] **Procesamiento local.** Revisar las peticiones de red en las herramientas del navegador para comprobar que, una vez cargadas las dependencias y los modelos, no se envían fotogramas ni grabaciones para su análisis.

Estas comprobaciones verifican el funcionamiento de los canales de interacción. No sustituyen una evaluación de uso con personas del perfil ni garantizan que el sistema detecte correctamente cualquier situación del aula.
