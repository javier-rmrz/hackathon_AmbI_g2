# ¿Dónde me siento? — Hackathon de Inteligencia Ambiental (Grupo 2)

Asistente ambiental para que una **persona ciega** que llega a un aula encuentre el **asiento libre más cercano** y llegue a él de forma segura. Le habla por un auricular, con frases cortas y posiciones respecto a ella («Sitio libre a la 1, a tu derecha, a unos 3 pasos»).

## Equipo

| Rol | Persona | Responde de |
|---|---|---|
| Percepción | Javier Ramírez Zarzoso | COCO-SSD, umbrales (`CFG` en `app.js`), qué entra y qué sale del modelo |
| Interacción | Martín Hernán Yahoo Tonzán | Voz, texto `aria-live`, vibración, estado perceptible, comandos |
| Pruebas | Jorge Sabariego Martos | Casos de fallo (mochilas, personas que se levantan, obstáculos) y prueba cruzada |

## Cómo funciona (esqueleto del jueves 3)

```
cámara ──► COCO-SSD (en el navegador) ──► asientos libres / ocupados / dudosos + obstáculos
                                           │
                                           ▼
                     asiento libre estable más cercano + obstáculo en el camino
                                           │
                                           ▼
            voz corta (auricular) · texto en región aria-live · vibración
```

- **Señal 1 (hoy):** visión con **COCO-SSD**: `chair`, `couch`, `bench`, `person`, `backpack`, `handbag`, `suitcase`, `dining table`.
- **Señal 2 (después de clase):** comandos de voz con **Whisper en local**. El punto de enganche ya existe: `window.asistente.comando(transcripcion)` entiende «¿dónde me siento?», «otra vez» y «calla». Hoy esos comandos se dan con el teclado.
- **Asiento libre:** silla que no está cubierta por una persona (más del 25 % de solape = ocupada). Si tiene una mochila encima o la confianza es baja, se marca como **dudosa** y el sistema dice «no estoy seguro».
- **Fallo previsto:** un falso positivo (decir «libre» cuando no lo está). Por eso el asiento tiene que verse libre durante **1 s** (70 % de los fotogramas) antes de anunciarse.
- **«¿Y si hay más personas u obstáculos?»:** el sistema sigue el asiento mientras el alumno avanza. Si alguien se sienta, dice «Ese sitio se ha ocupado. Te busco otro» y pasa al siguiente. Si una persona, mesa o mochila se cruza en el camino, dice «Para. Hay una persona en el camino: ve por la izquierda».
- **Posiciones:** en horas de reloj y lado («a las 11, a tu izquierda») y distancia aproximada en pasos (modelo pinhole con la altura típica de una silla). Nunca dice «aquí» ni «allí».
- **Privacidad:** todo se ejecuta en el navegador y ningún fotograma sale del dispositivo.

## Uso

1. Servir la carpeta por HTTP (la cámara exige `localhost` o HTTPS):
   ```
   python -m http.server 8000
   ```
   y abrir `http://localhost:8000`. En el móvil se puede usar GitHub Pages (HTTPS).
2. **Activar cámara** (usa la cámara trasera en el móvil). Para probar sin cámara: **Probar con una foto**.
3. Teclas:
   - `Espacio`: ¿dónde me siento? (empieza el guiado)
   - `R`: otra vez
   - `Esc`: callar
   - `+` y `-`: velocidad de la voz

En la imagen, las cajas verdes son asientos libres, las ámbar asientos dudosos y las rojas asientos ocupados. Las azules son personas, las naranjas obstáculos, y el recuadro blanco con la línea discontinua marca el asiento elegido y el camino. Este dibujo es solo para el equipo y la demo: la persona usa la voz y la vibración.

## Pendiente (hasta el 14 de diciembre)

- [ ] Whisper en local (transformers.js) → `asistente.comando(texto)`.
- [ ] Fusión: solo guiar tras la orden de voz; confirmar «¿te guío a ese sitio?».
- [ ] Profundidad (LiteRT.js) para distancias más fiables que la altura de la silla.
- [ ] Decidir cuándo **no** hablar (si el docente está hablando: solo vibración o texto braille).
- [ ] Página de fallos encontrados en la prueba cruzada y cómo se resolvieron.
