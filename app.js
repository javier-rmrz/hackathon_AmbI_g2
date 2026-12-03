/*
 * ¿Dónde me siento? — Esqueleto (sprint del jueves 3)
 *
 * Señal real -> respuesta perceptible:
 *   cámara del móvil -> COCO-SSD (en el navegador) -> asiento libre más cercano
 *   -> indicación corta por voz (auricular), texto en región aria-live y vibración.
 *
 * Segunda señal (después de clase): comandos de voz con Whisper en local.
 * Mientras tanto, los comandos entran por teclado/botones y por
 * window.asistente.comando("¿dónde me siento?"), que es donde se enchufará Whisper.
 *
 * Nada de la cámara sale del navegador.
 */

// ---------------------------------------------------------------------------
// Parámetros (rol Percepción: aquí se ajustan los umbrales)
// ---------------------------------------------------------------------------
const CFG = {
  minScore: 0.35,          // confianza mínima para considerar una detección
  scoreSeguro: 0.6,        // por debajo, el asiento se anuncia "no estoy seguro"
  solapePersona: 0.25,     // fracción del asiento cubierta por una persona => ocupado
  solapeObjeto: 0.3,       // mochila/bolso encima => dudoso
  ventanaEstableMs: 1000,  // el asiento tiene que verse libre durante 1 s
  fraccionEstable: 0.7,    // ...en al menos el 70 % de los fotogramas de esa ventana
  fovHorizontal: 60,       // grados (cámara típica de móvil/portátil)
  fovVertical: 45,
  alturaSillaM: 0.85,      // altura aproximada de una silla, para estimar distancia
  pasoM: 0.7,              // longitud de un paso
  anchoPasillo: 0.08,      // medio ancho del corredor hacia el asiento (fracción del ancho)
  intervaloRecordatorioMs: 5000,
  intervaloSinSitioMs: 6000,
};

const ASIENTOS = new Set(['chair', 'couch', 'bench']);
const OBJETOS_EN_ASIENTO = new Set(['backpack', 'handbag', 'suitcase']);
const OBSTACULOS = new Set(['person', 'dining table', 'backpack', 'suitcase', 'handbag', 'bench', 'potted plant']);
const NOMBRES = {
  person: 'una persona', 'dining table': 'una mesa', backpack: 'una mochila',
  suitcase: 'una maleta', handbag: 'un bolso', bench: 'un banco', 'potted plant': 'una planta',
};

// ---------------------------------------------------------------------------
// Elementos de la página
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const video = $('video'), imagen = $('imagen'), lienzo = $('lienzo');
const ctx = lienzo.getContext('2d');
const elEstado = $('estado'), elMensaje = $('mensaje');
const btnCamara = $('btnCamara'), btnPreguntar = $('btnPreguntar'), btnCallar = $('btnCallar');
const inVelocidad = $('velocidad'), elVelocidadValor = $('velocidadValor');
const selVoz = $('voz'), inTono = $('tono'), elTonoValor = $('tonoValor');
const inVibrar = $('vibrar'), inFoto = $('foto'), inEspejo = $('espejo');

let modelo = null;
let fuente = null;          // video o imagen sobre la que detectamos
let corriendo = false;
let historial = [];         // [{t, libres:[asiento]}] de la última ventana
let ultimaEscena = null;    // resultado del último análisis (para dibujar)

// Estado del guiado
const guia = {
  activo: false,
  objetivo: null,           // {cx, cy, ...} del asiento elegido
  ultimoVistoT: 0,
  ultimoAvisoT: 0,
  ultimoObstaculo: null,
  inicioBusquedaT: 0,
  ultimaFrase: '',
};

// ---------------------------------------------------------------------------
// Respuesta perceptible: voz, texto accesible y vibración (rol Interacción)
// ---------------------------------------------------------------------------
// Voces instaladas en el sistema (solo español). La persona elige voz, tono y velocidad.
let vozEs = null;
function elegirVoz() {
  const voces = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('es'));
  const previa = localStorage.getItem('voz');
  selVoz.innerHTML = '';
  for (const v of voces) {
    const op = document.createElement('option');
    op.value = v.name;
    op.textContent = `${v.name} (${v.lang})${v.localService ? '' : ' · en línea'}`;
    selVoz.appendChild(op);
  }
  vozEs = voces.find(v => v.name === previa) || voces.find(v => v.lang === 'es-ES' && v.localService) || voces[0] || null;
  if (vozEs) selVoz.value = vozEs.name;
}
if ('speechSynthesis' in window) {
  elegirVoz();
  speechSynthesis.onvoiceschanged = elegirVoz;
}

function decir(texto, tipo = 'ok') {
  guia.ultimaFrase = texto;
  elMensaje.textContent = texto;
  elMensaje.className = 'mensaje' + (tipo === 'duda' ? ' duda' : tipo === 'aviso' ? ' aviso' : '');
  if ('speechSynthesis' in window) {
    speechSynthesis.cancel();                 // nunca encadenar frases: solo la última importa
    const u = new SpeechSynthesisUtterance(texto);
    u.lang = 'es-ES';
    if (vozEs) u.voice = vozEs;
    u.rate = parseFloat(inVelocidad.value);
    u.pitch = parseFloat(inTono.value);
    u.volume = 0.9;
    speechSynthesis.speak(u);
  }
  if (inVibrar.checked && navigator.vibrate) {
    navigator.vibrate(tipo === 'aviso' ? [300] : tipo === 'duda' ? [100, 80, 100] : [120]);
  }
  guia.ultimoAvisoT = performance.now();
}

function estado(texto) { elEstado.textContent = 'Estado: ' + texto; }

function callar() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  guia.activo = false;
  guia.objetivo = null;
  estado(corriendo ? 'en pausa. Pulsa Espacio para buscar sitio.' : 'cámara apagada.');
  elMensaje.textContent = 'En pausa.';
  elMensaje.className = 'mensaje';
}

// ---------------------------------------------------------------------------
// Geometría
// ---------------------------------------------------------------------------
function areaInterseccion(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

function dimensiones() {
  return fuente === video
    ? { W: video.videoWidth, H: video.videoHeight }
    : { W: imagen.naturalWidth, H: imagen.naturalHeight };
}

// Ángulo horizontal y distancia aproximada a partir de la caja (modelo pinhole)
function situar(bbox, W, H) {
  const [x, y, w, h] = bbox;
  const fx = (W / 2) / Math.tan((CFG.fovHorizontal / 2) * Math.PI / 180);
  const fy = (H / 2) / Math.tan((CFG.fovVertical / 2) * Math.PI / 180);
  const cx = x + w / 2;
  const angulo = Math.atan((cx - W / 2) / fx) * 180 / Math.PI;     // negativo = izquierda
  const distancia = (CFG.alturaSillaM * fy) / Math.max(h, 1);
  return { cx, cy: y + h / 2, base: y + h, angulo, distancia };
}

// Dirección en lenguaje de reloj + lado, nunca "allí"
function direccion(angulo) {
  if (Math.abs(angulo) < 8) return 'justo delante de ti, a las 12';
  const hora = Math.round(12 + angulo / 30);
  const horaTxt = hora <= 0 ? hora + 12 : hora > 12 ? hora - 12 : hora;
  const lado = angulo < 0 ? 'a tu izquierda' : 'a tu derecha';
  return `${horaTxt === 1 ? 'a la 1' : 'a las ' + horaTxt}, ${lado}`;
}

function pasos(distancia) {
  const n = Math.max(1, Math.round(distancia / CFG.pasoM));
  return n === 1 ? 'a un paso' : `a unos ${n} pasos`;
}

// ---------------------------------------------------------------------------
// Análisis de una escena: asientos libres, ocupados, dudosos y obstáculos
// ---------------------------------------------------------------------------
function analizar(preds, W, H) {
  const personas = preds.filter(p => p.class === 'person');
  const objetos = preds.filter(p => OBJETOS_EN_ASIENTO.has(p.class));

  const asientos = preds.filter(p => ASIENTOS.has(p.class)).map(p => {
    const area = p.bbox[2] * p.bbox[3];
    const cubiertoPersona = Math.max(0, ...personas.map(q => areaInterseccion(p.bbox, q.bbox) / area));
    const cubiertoObjeto = Math.max(0, ...objetos.map(q => areaInterseccion(p.bbox, q.bbox) / area));
    let estadoAsiento = 'libre';
    if (cubiertoPersona > CFG.solapePersona) estadoAsiento = 'ocupado';
    else if (cubiertoObjeto > CFG.solapeObjeto || p.score < CFG.scoreSeguro) estadoAsiento = 'dudoso';
    return { ...p, ...situar(p.bbox, W, H), estado: estadoAsiento };
  });

  const obstaculos = preds.filter(p => OBSTACULOS.has(p.class)).map(p => ({ ...p, base: p.bbox[1] + p.bbox[3] }));
  return { W, H, asientos, obstaculos, libres: asientos.filter(a => a.estado !== 'ocupado') };
}

// ¿Se ha visto un asiento libre en esta posición durante la última ventana?
function esEstable(asiento, W, ahora) {
  const ventana = historial.filter(f => ahora - f.t <= CFG.ventanaEstableMs);
  if (ventana.length < 3) return false;
  const tolerancia = 0.12 * W;
  const vistos = ventana.filter(f => f.libres.some(l => Math.abs(l.cx - asiento.cx) < tolerancia && Math.abs(l.cy - asiento.cy) < tolerancia)).length;
  return vistos / ventana.length >= CFG.fraccionEstable;
}

// Primer obstáculo en el corredor entre la persona (abajo, centro) y el asiento
function obstaculoEnCamino(esc, objetivo) {
  const { W, H } = esc;
  const x0 = W / 2, y0 = H, x1 = objetivo.cx, y1 = objetivo.base;
  const medio = CFG.anchoPasillo * W;
  let peor = null;
  for (const o of esc.obstaculos) {
    if (o.base <= y1 + 0.02 * H) continue;                    // está más lejos que el asiento
    if (objetivo.bbox && areaInterseccion(o.bbox, objetivo.bbox) > 0.5 * o.bbox[2] * o.bbox[3]) continue;
    const t = (H - o.base) / Math.max(H - y1, 1);             // 0 = a mis pies, 1 = en el asiento
    const xc = x0 + (x1 - x0) * Math.min(Math.max(t, 0), 1);
    const [ox, , ow] = o.bbox;
    if (ox < xc + medio && ox + ow > xc - medio) {
      if (!peor || o.base > peor.base) peor = { ...o, xc };
    }
  }
  if (!peor) return null;
  const centro = peor.bbox[0] + peor.bbox[2] / 2;
  return { nombre: NOMBRES[peor.class] || peor.class, rodear: centro > peor.xc ? 'por la izquierda' : 'por la derecha' };
}

// ---------------------------------------------------------------------------
// Guiado (lógica del «¿y si hay más personas u obstáculos en el aula?»)
// ---------------------------------------------------------------------------
function elegirAsiento(esc, ahora) {
  const candidatos = esc.libres
    .filter(a => esEstable(a, esc.W, ahora))
    .sort((a, b) => (a.estado === 'dudoso') - (b.estado === 'dudoso') || a.distancia - b.distancia);
  return candidatos[0] || null;
}

function fraseAsiento(a) {
  const base = `Sitio libre ${direccion(a.angulo)}, ${pasos(a.distancia)}`;
  return a.estado === 'dudoso' ? `Posible ${base.charAt(0).toLowerCase() + base.slice(1)}. No estoy seguro.` : base + '.';
}

function guiar(esc, ahora) {
  if (!guia.activo) return;
  const tol = 0.15 * esc.W;

  // 1) Sin objetivo: buscar uno estable
  if (!guia.objetivo) {
    const a = elegirAsiento(esc, ahora);
    if (a) {
      guia.objetivo = a; guia.ultimoVistoT = ahora; guia.ultimoObstaculo = null;
      const obs = obstaculoEnCamino(esc, a);
      decir(fraseAsiento(a) + (obs ? ` Cuidado, hay ${obs.nombre} en el camino: ve ${obs.rodear}.` : ''), a.estado === 'dudoso' ? 'duda' : 'ok');
      guia.ultimoObstaculo = obs ? obs.nombre : null;
      estado('guiando hacia un asiento.');
    } else if (ahora - guia.inicioBusquedaT > 3000 && ahora - guia.ultimoAvisoT > CFG.intervaloSinSitioMs) {
      decir('No veo sitios libres. Gira despacio a un lado y vuelvo a mirar.', 'duda');
    }
    return;
  }

  // 2) Con objetivo: seguirlo
  const o = guia.objetivo;
  const mismo = (a) => Math.abs(a.cx - o.cx) < tol && Math.abs(a.cy - o.cy) < tol;
  const ocupadoAhora = esc.asientos.find(a => a.estado === 'ocupado' && mismo(a));
  const sigueLibre = esc.libres.filter(mismo).sort((a, b) => Math.abs(a.cx - o.cx) - Math.abs(b.cx - o.cx))[0];

  if (ocupadoAhora) {
    decir('Ese sitio se ha ocupado. Te busco otro.', 'aviso');
    guia.objetivo = null; guia.inicioBusquedaT = ahora;
    return;
  }
  if (!sigueLibre) {
    if (ahora - guia.ultimoVistoT > 2000) {
      decir('He perdido el sitio. Te busco otro.', 'duda');
      guia.objetivo = null; guia.inicioBusquedaT = ahora;
    }
    return;
  }

  guia.objetivo = sigueLibre;
  guia.ultimoVistoT = ahora;

  if (sigueLibre.distancia <= CFG.pasoM * 1.2) {
    decir('Has llegado. El asiento está justo delante de ti.');
    guia.activo = false; guia.objetivo = null;
    estado('asiento alcanzado. Pulsa Espacio para buscar otro.');
    return;
  }

  const obs = obstaculoEnCamino(esc, sigueLibre);
  if (obs && obs.nombre !== guia.ultimoObstaculo) {
    decir(`Para. Hay ${obs.nombre} en el camino: ve ${obs.rodear}.`, 'aviso');
    guia.ultimoObstaculo = obs.nombre;
    return;
  }
  if (!obs) guia.ultimoObstaculo = null;

  if (ahora - guia.ultimoAvisoT > CFG.intervaloRecordatorioMs) {
    decir(`Sigue: ${direccion(sigueLibre.angulo)}, ${pasos(sigueLibre.distancia)}.`, sigueLibre.estado === 'dudoso' ? 'duda' : 'ok');
  }
}

// ---------------------------------------------------------------------------
// Dibujo (solo para el equipo y la demo; la persona usa voz/vibración)
// ---------------------------------------------------------------------------
function dibujar(esc) {
  const { W, H } = esc;
  lienzo.width = W; lienzo.height = H;
  ctx.clearRect(0, 0, W, H);
  ctx.lineWidth = Math.max(2, W / 300);
  ctx.font = `${Math.max(14, W / 45)}px system-ui`;

  // Modo espejo: el vídeo se voltea por CSS y las cajas se recolocan aquí (el texto no se invierte).
  // Solo afecta a lo que se ve; la lógica de izquierda/derecha usa la imagen original de la cámara.
  const esp = espejoActivo();
  const m = (b) => esp ? [W - b[0] - b[2], b[1], b[2], b[3]] : b;
  const caja = (b, color, texto) => {
    b = m(b);
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.strokeRect(...b);
    ctx.fillText(texto, b[0] + 4, Math.max(16, b[1] - 4));
  };

  for (const o of esc.obstaculos) caja(o.bbox, o.class === 'person' ? '#42a5f5' : '#ff9800', o.class);
  for (const a of esc.asientos) {
    const color = a.estado === 'libre' ? '#4caf50' : a.estado === 'dudoso' ? '#ffb300' : '#ef5350';
    caja(a.bbox, color, `${a.estado} ${Math.round(a.score * 100)}%`);
  }
  if (guia.objetivo) {
    const o = guia.objetivo;
    ctx.strokeStyle = '#fff'; ctx.lineWidth *= 2;
    ctx.strokeRect(...m(o.bbox));
    ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.moveTo(W / 2, H); ctx.lineTo(esp ? W - o.cx : o.cx, o.base); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function espejoActivo() { return fuente === video && inEspejo.checked; }
function aplicarEspejo() { video.classList.toggle('espejo', inEspejo.checked); }

// ---------------------------------------------------------------------------
// Bucle de percepción
// ---------------------------------------------------------------------------
async function bucle() {
  if (!corriendo) return;
  const listo = fuente === video ? video.readyState >= 2 : imagen.complete && imagen.naturalWidth;
  if (listo) {
    const { W, H } = dimensiones();
    const preds = await modelo.detect(fuente, 30, CFG.minScore);
    const ahora = performance.now();
    const esc = analizar(preds, W, H);
    historial.push({ t: ahora, libres: esc.libres });
    historial = historial.filter(f => ahora - f.t <= CFG.ventanaEstableMs * 2);
    guiar(esc, ahora);
    ultimaEscena = esc;
    dibujar(esc);
    if (!guia.activo && !elEstado.textContent.includes('alcanzado') && !elEstado.textContent.includes('pausa')) {
      estado(`escuchando el aula. Veo ${esc.libres.length} sitio(s) libre(s) y ${esc.asientos.length - esc.libres.length} ocupado(s). Pulsa Espacio para que te guíe.`);
    }
  }
  setTimeout(bucle, 150);
}

async function cargarModelo() {
  if (modelo) return;
  estado('cargando el modelo de visión (COCO-SSD)…');
  modelo = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
}

async function arrancar(nuevaFuente) {
  await cargarModelo();
  fuente = nuevaFuente;
  historial = [];
  btnPreguntar.disabled = false;
  btnCallar.disabled = false;
  if (!corriendo) { corriendo = true; bucle(); }
}

async function activarCamara() {
  try {
    btnCamara.disabled = true;
    estado('pidiendo permiso para la cámara…');
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false,
    });
    video.srcObject = stream;
    await video.play();
    video.hidden = false; imagen.hidden = true;
    await arrancar(video);
    decir('Cámara lista. Pulsa Espacio o di «¿dónde me siento?» cuando quieras.');
  } catch (e) {
    btnCamara.disabled = false;
    estado('no se pudo abrir la cámara (' + e.name + '). Puedes probar con una foto.');
  }
}

// ---------------------------------------------------------------------------
// Comandos (hoy: teclado y botones; después: Whisper en local)
// ---------------------------------------------------------------------------
function preguntar() {
  if (!modelo) { decir('Primero activa la cámara.', 'duda'); return; }
  guia.activo = true;
  guia.objetivo = null;
  guia.ultimoObstaculo = null;
  guia.inicioBusquedaT = performance.now();
  guia.ultimoAvisoT = 0;
  estado('buscando un sitio libre…');
  decir('Buscando sitio.');
}

function comando(texto) {
  const t = texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (/(calla|para|silencio|stop)/.test(t)) return callar();
  if (/(otra vez|repite|de nuevo|otro sitio)/.test(t)) return preguntar();
  if (/(donde|sitio|asiento|sentar|siento)/.test(t)) return preguntar();
  decir('No te he entendido. Puedes decir: dónde me siento, otra vez, o calla.', 'duda');
}

// Punto de enganche para la segunda señal (Whisper):  asistente.comando(transcripcion)
window.asistente = { comando, preguntar, callar, CFG };

btnCamara.addEventListener('click', activarCamara);
btnPreguntar.addEventListener('click', preguntar);
btnCallar.addEventListener('click', callar);
inEspejo.addEventListener('change', aplicarEspejo);
aplicarEspejo();
inVelocidad.addEventListener('input', () => { elVelocidadValor.textContent = inVelocidad.value; });
inTono.addEventListener('input', () => { elTonoValor.textContent = inTono.value; });
inTono.addEventListener('change', () => decir('Así suena este tono.'));
selVoz.addEventListener('change', () => {
  vozEs = speechSynthesis.getVoices().find(v => v.name === selVoz.value) || vozEs;
  localStorage.setItem('voz', selVoz.value);
  decir('Hola, esta es mi voz.');
});

inFoto.addEventListener('change', async () => {
  const f = inFoto.files[0];
  if (!f) return;
  imagen.src = URL.createObjectURL(f);
  await imagen.decode();
  imagen.hidden = false; video.hidden = true;
  await arrancar(imagen);
  estado('modo prueba con foto. Pulsa Espacio para buscar sitio.');
});

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  if (e.code === 'Space') { e.preventDefault(); preguntar(); }
  else if (e.key === 'Escape') callar();
  else if (e.key === 'r' || e.key === 'R') preguntar();
  else if (e.key === '+') { inVelocidad.stepUp(); elVelocidadValor.textContent = inVelocidad.value; }
  else if (e.key === '-') { inVelocidad.stepDown(); elVelocidadValor.textContent = inVelocidad.value; }
});
