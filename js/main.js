/*
 * Orquestador principal de «¿Dónde me siento?»
 * Interfaz minimalista por fuera, motor completo por dentro:
 *   Señal 1: COCO-SSD local  +  Señal 2: Whisper Tiny local (Web Worker)
 *   Faro sonoro estéreo 3D · Línea Braille ≤40 celdas · Modo Aula · Auto-silencio · Confirmación · Deshacer · «¿Por qué?»
 */

import { CFG, cargarPrefs, guardarPrefs } from './config.js';
import {
  cargarModeloVision,
  modeloVisionListo,
  detectarFrame,
  estimarBrillo,
  analizarEscena,
} from './perception.js';
import { GestorFeedback } from './feedback.js';
import { ControladorWhisper } from './whisper.js';
import { MotorGuia } from './guia.js';
import { dibujarEscena } from './canvas.js';
import { iniciarDialogoMovil, desbloquearAudioEnPrimerGesto, mantenerPantallaEncendida } from './movil.js';

const $ = (id) => document.getElementById(id);

// Referencias DOM
const video = $('video');
const imagen = $('imagen');
const lienzo = $('lienzo');
const ctx = lienzo.getContext('2d');
const elPlaceholder = $('escenaPlaceholder');

const elEstado = $('estado');
const elMensaje = $('mensaje');
const elBraille = $('braillePreview');
const elBrailleDots = $('brailleDots');
const elBrailleCount = $('brailleCount');

const elBadgeVision = $('badgeVision');
const elBadgeVoz = $('badgeVoz');
const elBadgeAula = $('badgeAula');
const btnToggleAula = $('btnToggleAula');

const elWhisperEstado = $('whisperEstado');
const elWhisperProgreso = $('whisperProgreso');
const elUltimaTranscripcion = $('ultimaTranscripcion');
const elNivelAudio = $('nivelAudio');

const btnCamara = $('btnCamara');
const btnMicro = $('btnMicro');
const btnHablar = $('btnHablar');
const btnCalibrarRuido = $('btnCalibrarRuido');
const btnPreguntar = $('btnPreguntar');
const btnConfirmar = $('btnConfirmar');
const btnOtro = $('btnOtro');
const btnCallar = $('btnCallar');

const selAutonomia = $('autonomia');
const selModoMicro = $('modoMicro');
const inFaroEstereo = $('faroEstereo');
const inVelocidad = $('velocidad');
const elVelocidadValor = $('velocidadValor');
const selVoz = $('voz');
const inTono = $('tono');
const elTonoValor = $('tonoValor');
const inVibrar = $('vibrar');
const inEspejo = $('espejo');
const inFoto = $('foto');

const elMetricas = $('metricasEscena');
const elLog = $('logEventos');
const formSimulador = $('formSimulador');
const inComandoSim = $('comandoSim');

// Preferencias (con comportamientos inteligentes activos por defecto sin ruido visual)
const prefs = cargarPrefs();
prefs.brailleCompacto = true;
prefs.autoSilencioAula = true;
prefs.tonos = true;

let fuente = null;
let corriendo = false;
let timerBucle = null;
let fotoObjectUrl = null;
let modoEstatico = false;
let ultimoMsVision = 0;
let revisionCamara = 0;
let camaraInterrumpida = false;
let ultimoTiempoVideo = -1;
let ultimoAnalizadoVideo = -1;
let ultimoFrameT = 0;
let ultimoIntentoPlayT = -Infinity;

// Una pista suspendida puede entregar negro: no confundirlo con poca luz.
function estadoCaptura(ahora) {
  const pista = video.srcObject?.getVideoTracks()[0];
  if (!pista || pista.readyState !== 'live') return 'La cámara se ha desconectado.';
  if (pista.muted || !pista.enabled) return 'El navegador ha interrumpido la cámara.';
  if (video.paused || video.ended) return 'La imagen de la cámara está en pausa.';
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return 'Esperando imagen de la cámara.';
  }
  if (video.currentTime !== ultimoTiempoVideo) {
    ultimoTiempoVideo = video.currentTime;
    ultimoFrameT = ahora;
  }
  return ahora - ultimoFrameT > 2500 ? 'La cámara ha dejado de enviar imágenes.' : '';
}

function revisarCamara() {
  if (fuente !== video || !corriendo || document.hidden) return false;
  const ahora = performance.now();
  const problema = estadoCaptura(ahora);
  if (problema) {
    if (!camaraInterrumpida) {
      camaraInterrumpida = true;
      guia.callar();
      guia.ultimaEscena = null;
      guia.reiniciarHistorial(false);
      ctx.clearRect(0, 0, lienzo.width, lienzo.height);
      feedback.actualizarEstado(problema + ' Pulsa Reiniciar cámara si no se recupera.');
      feedback.anunciar('La imagen se ha interrumpido. Detengo el guiado. Puedes reiniciar la cámara.', {
        tipo: 'aviso', prioridad: 'alta', brailleCorto: 'Imagen interrumpida. Reinicia camara',
      });
      setBadge(elBadgeVision, 'Imagen interrumpida', 'badge-err');
      logEvento(problema);
    }
    // Reanudar reproducción no vuelve a pedir permisos ni abre otra cámara.
    if (video.paused && ahora - ultimoIntentoPlayT > 3000) {
      ultimoIntentoPlayT = ahora;
      video.play().catch(() => {});
    }
    return false;
  }
  if (camaraInterrumpida) {
    camaraInterrumpida = false;
    guia.reiniciarHistorial(false);
    setBadge(elBadgeVision, 'Cámara activa', 'badge-ok');
    feedback.actualizarEstado('Imagen recuperada. Vuelve a buscar asiento cuando quieras.');
    logEvento('Imagen recuperada; guiado en pausa hasta una nueva orden.');
  }
  return true;
}

// Se vigila también mientras Whisper ocupa el procesamiento de visión.
setInterval(revisarCamara, 600);
document.addEventListener('visibilitychange', () => {
  if (fuente !== video || !corriendo) return;
  if (document.hidden) {
    revisionCamara++;
    guia.callar();
    guia.ultimaEscena = null;
    guia.reiniciarHistorial(false);
  } else {
    revisionCamara++;
    ultimoTiempoVideo = -1;
    ultimoFrameT = performance.now();
    video.play().catch(() => {});
    revisarCamara();
    if (timerBucle) clearTimeout(timerBucle);
    bucle();
  }
});

function logEvento(texto) {
  if (!elLog) return;
  const hora = new Date().toLocaleTimeString('es-ES', { hour12: false });
  const li = document.createElement('li');
  li.textContent = `${hora} · ${texto}`;
  elLog.prepend(li);
  while (elLog.children.length > 12) {
    elLog.lastElementChild.remove();
  }
}

function setBadge(el, texto, clase) {
  if (!el) return;
  el.textContent = texto;
  el.className = `badge ${clase}`;
}

// 1) Feedback multimodal (voz, faro estéreo 3D, earcons, vibración, Braille <= 40 celdas)
let whisper = null;
const feedback = new GestorFeedback({
  elEstado,
  elMensaje,
  elBraille,
  elBrailleDots,
  elBrailleCount,
  selVoz,
  getPrefs: () => prefs,
  hayHablaAmbiente: () => (whisper ? whisper.hayHablaAmbiente() : false),
});

// 2) Motor de guiado (confirmación, deshacer, ruta segura, EMA, «¿por qué?»)
const guia = new MotorGuia({
  feedback,
  getPrefs: () => prefs,
  onEstadoCambio: (fase, objetivo) => {
    const enConfirm = fase === 'confirmando';
    const conObjetivo = Boolean(objetivo && (fase === 'confirmando' || fase === 'guiando'));
    btnConfirmar.disabled = !enConfirm;
    btnConfirmar.hidden = !enConfirm;
    btnOtro.disabled = !conObjetivo;
    btnOtro.hidden = !conObjetivo;
    btnCallar.disabled = fase === 'inactivo' || fase === 'pausa';
    if (guia.ultimaEscena) {
      dibujarEscena(ctx, lienzo, guia.ultimaEscena, guia, false, performance.now());
      actualizarMetricasDebug(guia.ultimaEscena);
    }
  },
  onEscenaLog: logEvento,
});

// 3) Señal 2: Whisper local en Web Worker
whisper = new ControladorWhisper({
  estaHablandoSistema: () => feedback.estaHablando(),
  getModoMicro: () => prefs.modoMicro,
  onEstado: (texto, estado) => {
    elWhisperEstado.textContent = texto;
    if (estado === 'listo') {
      setBadge(elBadgeVoz, whisper.microActivo ? 'Whisper activo' : 'Whisper listo', 'badge-ok');
      elWhisperProgreso.hidden = true;
    } else if (estado === 'escuchando') {
      setBadge(elBadgeVoz, 'Escuchando…', 'badge-warn');
      feedback.tocarTono('escuchando');
    } else if (estado === 'procesando') {
      setBadge(elBadgeVoz, 'Transcribiendo…', 'badge-warn');
    } else if (estado === 'cargando') {
      setBadge(elBadgeVoz, 'Cargando Whisper…', 'badge-info');
    } else if (estado === 'error') {
      setBadge(elBadgeVoz, 'Whisper inactivo', 'badge-err');
    } else {
      setBadge(elBadgeVoz, 'Whisper apagado', 'badge-off');
    }
    actualizarBotonesMicro();
  },
  onProgreso: ({ archivo, progreso }) => {
    if (typeof progreso === 'number') {
      elWhisperProgreso.hidden = false;
      elWhisperProgreso.value = progreso;
      const corto = archivo ? archivo.split('/').pop() : 'modelo';
      elWhisperEstado.textContent = `Descargando Whisper local (${corto}): ${progreso} %`;
    }
  },
  onNivelAudio: (rms, grabando) => {
    const pct = Math.min(100, Math.round(rms * 550));
    elNivelAudio.value = pct;
    elNivelAudio.classList.toggle('grabando', grabando);
  },
  onHablaAmbiente: (activa) => {
    if (elBadgeAula) elBadgeAula.hidden = !activa;
    if (activa) logEvento('Habla continua en clase: recordatorios en silencio (Braille/vibración).');
  },
  onTranscripcion: (texto, origen, ms) => {
    elUltimaTranscripcion.textContent = `«${texto}» (${ms} ms)`;
    guia.procesarComando(texto, origen, aplicarModoSalidaPorVoz);
  },
});

function actualizarModoAulaUI() {
  const esAula = prefs.modoSalida === 'aula';
  btnToggleAula.textContent = esAula ? 'Modo Aula activo (Braille)' : 'Modo Aula (Braille)';
  btnToggleAula.setAttribute('aria-pressed', String(esAula));
}

function actualizarBotonesMicro() {
  btnMicro.textContent = whisper.microActivo ? 'Apagar voz' : 'Activar voz (Whisper)';
  btnMicro.setAttribute('aria-pressed', String(whisper.microActivo));
  btnHablar.hidden = !whisper.microActivo;
  btnHablar.disabled = !(whisper.microActivo && whisper.modeloListo);
  btnCalibrarRuido.disabled = !whisper.microActivo;
}

function aplicarModoSalidaPorVoz(nuevoModo) {
  prefs.modoSalida = nuevoModo;
  guardarPrefs(prefs);
  actualizarModoAulaUI();
  if (nuevoModo === 'aula') {
    feedback.anunciar('Modo aula activado. Solo braille y vibración.', {
      tipo: 'ok',
      prioridad: 'alta',
      earcon: 'ok',
      forzarVoz: true,
      brailleCorto: 'Modo aula: solo Braille',
      motivo: 'Modo aula activado: silencio la voz para no interrumpir en clase.',
    });
  } else {
    feedback.anunciar('Modo voz activado por auricular.', {
      tipo: 'ok',
      prioridad: 'alta',
      earcon: 'ok',
      forzarVoz: true,
      brailleCorto: 'Modo voz por auricular',
      motivo: 'Modo voz activado por auricular.',
    });
  }
}

// ---------------------------------------------------------------------------
// Percepción: cámara, foto estática y bucle (pausa automática al transcribir)
// ---------------------------------------------------------------------------
function dimensiones() {
  if (fuente === video) return { W: video.videoWidth, H: video.videoHeight };
  if (fuente === imagen) return { W: imagen.naturalWidth, H: imagen.naturalHeight };
  return { W: 0, H: 0 };
}

function espejoActivo() {
  return fuente === video && inEspejo.checked;
}

function aplicarEspejo() {
  video.classList.toggle('espejo', inEspejo.checked);
  // Las coordenadas de la escena dependen del espejo: al cambiarlo se empieza de cero
  if (fuente === video && corriendo) {
    guia.ultimaEscena = null;
    guia.reiniciarHistorial(false);
    ctx.clearRect(0, 0, lienzo.width, lienzo.height);
  }
}

// Con la cámara en modo espejo (webcam del portátil, la persona mira a la cámara) la imagen que
// se ve está volteada. Se voltean también las detecciones para que «a tu izquierda / derecha»
// coincida con la imagen y con el lado de quien está delante. Con la cámara trasera no cambia nada.
function deteccionesEnVista(preds, W) {
  if (!espejoActivo()) return preds;
  return preds.map(p => ({ ...p, bbox: [W - p.bbox[0] - p.bbox[2], p.bbox[1], p.bbox[2], p.bbox[3]] }));
}

function actualizarMetricasDebug(esc) {
  if (!elMetricas) return;
  elMetricas.textContent =
    `Libres: ${esc.libres.length} · Dudosos: ${esc.dudosos.length} · Ocupados: ${esc.ocupados.length} · ` +
    `COCO-SSD: ${ultimoMsVision} ms · Brillo: ${Math.round(esc.brillo)}`;
}

async function procesarUnFrame() {
  const listo = fuente === video ? video.readyState >= 2 : (fuente === imagen && imagen.complete && imagen.naturalWidth > 0);
  if (!listo || !modeloVisionListo()) return;

  if (fuente === video && !revisarCamara()) return;
  const { W, H } = dimensiones();
  if (!W || !H) return;

  if (fuente === video) {
    if (video.currentTime === ultimoAnalizadoVideo) return;
    ultimoAnalizadoVideo = video.currentTime;
  }
  const revision = revisionCamara;
  const fuenteFrame = fuente;
  const t0 = performance.now();
  const brillo = estimarBrillo(fuenteFrame);
  if (brillo === null) return; // No reutilizar píxeles anteriores si falla la lectura.
  const preds = await detectarFrame(fuenteFrame);
  if (revision !== revisionCamara || fuente !== fuenteFrame) return;
  if (fuente === video && !revisarCamara()) return;
  const ahora = performance.now();
  ultimoMsVision = Math.round(ahora - t0);

  const esc = analizarEscena(deteccionesEnVista(preds, W), W, H, brillo);
  guia.registrarFrame(esc, ahora);
  dibujarEscena(ctx, lienzo, esc, guia, false, ahora);
  actualizarMetricasDebug(esc);
}

async function bucle() {
  if (!corriendo || modoEstatico || document.hidden) return;

  const revisionBucle = revisionCamara;
  const pausaPorWhisper = whisper.estaTranscribiendo();
  if (!pausaPorWhisper) {
    try {
      await procesarUnFrame();
    } catch (e) {
      logEvento(`Error visión: ${e.message}`);
    }
  }

  if (corriendo && !modoEstatico && revisionBucle === revisionCamara) {
    const intervalo = prefs.modoLigero ? CFG.intervaloBucleMovilMs : CFG.intervaloBucleMs;
    timerBucle = setTimeout(bucle, pausaPorWhisper ? 220 : intervalo);
  }
}

async function arrancarFuente(nuevaFuente, esEstatico) {
  setBadge(elBadgeVision, 'Cargando visión…', 'badge-info');
  await cargarModeloVision((txt) => feedback.actualizarEstado(txt));
  setBadge(elBadgeVision, esEstatico ? 'Foto fija' : 'Cámara activa', 'badge-ok');

  if (timerBucle) { clearTimeout(timerBucle); timerBucle = null; }
  fuente = nuevaFuente;
  modoEstatico = esEstatico;
  if (elPlaceholder) elPlaceholder.hidden = true;
  guia.reiniciarHistorial(esEstatico);
  btnPreguntar.disabled = false;

  if (esEstatico) {
    corriendo = false;
    await procesarUnFrame();
    guia.setFase('listo', 'Foto cargada. Di «¿dónde me siento?» o pulsa el botón.');
  } else {
    corriendo = true;
    guia.setFase('listo', 'Cámara lista. Di «¿dónde me siento?» cuando quieras.');
    bucle();
  }
}

async function activarCamara() {
  try {
    btnCamara.disabled = true;
    revisionCamara++;
    corriendo = false;
    if (timerBucle) { clearTimeout(timerBucle); timerBucle = null; }
    guia.callar();
    guia.ultimaEscena = null;
    guia.reiniciarHistorial(false);
    const anterior = video.srcObject;
    video.srcObject = null;
    anterior?.getTracks().forEach(t => t.stop());
    camaraInterrumpida = false;
    ultimoAnalizadoVideo = -1;
    ultimoTiempoVideo = -1;
    ultimoFrameT = performance.now();
    feedback.actualizarEstado('Pidiendo permiso para la cámara…');
    const idealW = prefs.modoLigero ? 640 : 1280;
    const idealH = prefs.modoLigero ? 480 : 720;

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: idealW }, height: { ideal: idealH } },
      audio: false,
    });

    // Modo espejo: apagado solo en la cámara trasera del móvil ('environment').
    // Las webcams de portátil suelen no informar facingMode (undefined): se tratan como frontales.
    const track = stream.getVideoTracks()[0];
    const facing = track?.getSettings?.().facingMode;
    inEspejo.checked = facing !== 'environment';
    aplicarEspejo();

    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    video.hidden = false;
    imagen.hidden = true;
    if (elPlaceholder) elPlaceholder.hidden = true;
    await video.play();

    await arrancarFuente(video, false);
    const pantallaFija = await mantenerPantallaEncendida(true);
    feedback.anunciar('Modo cámara.', {
      tipo: 'ok', prioridad: 'alta', earcon: 'ok', brailleCorto: 'Modo camara',
    });
    logEvento(`Cámara activada (${idealW}×${idealH}, facingMode: ${facing || 'desconocido'}, espejo: ${inEspejo.checked}, pantalla fija: ${pantallaFija}).`);
  } catch (e) {
    corriendo = false;
    video.srcObject?.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    setBadge(elBadgeVision, 'Sin cámara', 'badge-err');
    feedback.actualizarEstado(`No se pudo preparar la cámara (${e.name}). Pulsa Reiniciar cámara para reintentar.`);
  } finally {
    btnCamara.disabled = false;
    btnCamara.textContent = 'Reiniciar cámara';
  }
}

async function alternarMicrofono() {
  if (whisper.microActivo) {
    whisper.desactivarMicrofono();
    logEvento('Micrófono apagado.');
    return;
  }
  btnMicro.disabled = true;
  const ok = await whisper.activarMicrofono();
  btnMicro.disabled = false;
  actualizarBotonesMicro();
  if (fuente === video && corriendo) {
    await video.play().catch(() => {});
    revisarCamara();
  }
  if (ok) {
    logEvento('Whisper local activado.');
    feedback.anunciar('Modo micro.', {
      tipo: 'ok', prioridad: 'alta', earcon: 'ok', brailleCorto: 'Modo micro',
    });
  }
}

// ---------------------------------------------------------------------------
// Móvil: QR para abrir la app, desbloqueo de audio (iOS) y pantalla encendida
// ---------------------------------------------------------------------------
iniciarDialogoMovil({ boton: $('btnMovil'), dialogo: $('dlgMovil'), onLog: logEvento });
desbloquearAudioEnPrimerGesto(feedback);

// ---------------------------------------------------------------------------
// Inicializar preferencias
// ---------------------------------------------------------------------------
selAutonomia.value = prefs.autonomia;
selModoMicro.value = prefs.modoMicro;
inFaroEstereo.checked = prefs.faroEstereo;
inVelocidad.value = String(prefs.velocidad);
elVelocidadValor.textContent = String(prefs.velocidad);
inTono.value = String(prefs.tono);
elTonoValor.textContent = String(prefs.tono);
inVibrar.checked = prefs.vibrar;
inEspejo.checked = false;
aplicarEspejo();
actualizarModoAulaUI();

// ---------------------------------------------------------------------------
// Eventos UI
// ---------------------------------------------------------------------------
btnCamara.addEventListener('click', activarCamara);
btnMicro.addEventListener('click', alternarMicrofono);
btnToggleAula.addEventListener('click', () => {
  aplicarModoSalidaPorVoz(prefs.modoSalida === 'aula' ? 'voz' : 'aula');
});

btnCalibrarRuido.addEventListener('click', async () => {
  btnCalibrarRuido.disabled = true;
  const res = await whisper.calibrarRuidoAmbiente(1500);
  btnCalibrarRuido.disabled = !whisper.microActivo;
  if (res) {
    prefs.ruidoBaseRms = res.ruidoBase;
    guardarPrefs(prefs);
    logEvento(`Ruido calibrado (umbral voz ${(res.vadUmbral * 100).toFixed(1)} %).`);
    feedback.tocarTono('ok');
  }
});

// En el móvil el dedo se mueve un poco al mantener pulsado: se «captura» el puntero para que
// la grabación no se corte al salirse unos píxeles del botón, y se evita el menú de pulsación larga.
btnHablar.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  try { btnHablar.setPointerCapture(e.pointerId); } catch { /* navegador sin captura */ }
  if (whisper.iniciarPtt()) btnHablar.classList.add('grabando');
});
const finPtt = () => {
  btnHablar.classList.remove('grabando');
  whisper.detenerPtt();
};
btnHablar.addEventListener('pointerup', finPtt);
btnHablar.addEventListener('pointercancel', finPtt);
btnHablar.addEventListener('lostpointercapture', () => {
  if (whisper.grabandoPtt) finPtt();
});
btnHablar.addEventListener('contextmenu', (e) => e.preventDefault());

btnPreguntar.addEventListener('click', () => guia.iniciarBusqueda());
btnConfirmar.addEventListener('click', () => guia.confirmarObjetivo());
btnOtro.addEventListener('click', () => guia.descartarYBuscarOtro());
btnCallar.addEventListener('click', () => guia.callar());

selAutonomia.addEventListener('change', () => {
  prefs.autonomia = selAutonomia.value;
  guardarPrefs(prefs);
});
selModoMicro.addEventListener('change', () => {
  prefs.modoMicro = selModoMicro.value;
  guardarPrefs(prefs);
});
inFaroEstereo.addEventListener('change', () => {
  prefs.faroEstereo = inFaroEstereo.checked;
  guardarPrefs(prefs);
  if (prefs.faroEstereo) feedback.tocarFaroEstereo(0, 2.0);
});
inVelocidad.addEventListener('input', () => {
  prefs.velocidad = parseFloat(inVelocidad.value);
  elVelocidadValor.textContent = inVelocidad.value;
  guardarPrefs(prefs);
});
inTono.addEventListener('input', () => {
  prefs.tono = parseFloat(inTono.value);
  elTonoValor.textContent = inTono.value;
  guardarPrefs(prefs);
});
inTono.addEventListener('change', () => feedback.anunciar('Así suena este tono.', { forzarVoz: true }));
selVoz.addEventListener('change', () => {
  prefs.voz = selVoz.value;
  feedback.seleccionarVozPorNombre(selVoz.value);
  guardarPrefs(prefs);
  feedback.anunciar('Hola, esta es la voz seleccionada.', { forzarVoz: true });
});
inVibrar.addEventListener('change', () => {
  prefs.vibrar = inVibrar.checked;
  guardarPrefs(prefs);
});
inEspejo.addEventListener('change', aplicarEspejo);

inFoto.addEventListener('change', async () => {
  const f = inFoto.files[0];
  if (!f) return;
  revisionCamara++;
  if (fotoObjectUrl) URL.revokeObjectURL(fotoObjectUrl);
  fotoObjectUrl = URL.createObjectURL(f);

  if (timerBucle) { clearTimeout(timerBucle); timerBucle = null; }
  corriendo = false;
  if (video.srcObject) {
    video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    btnCamara.disabled = false;
    mantenerPantallaEncendida(false);
  }

  imagen.src = fotoObjectUrl;
  await imagen.decode();
  imagen.hidden = false;
  video.hidden = true;
  await arrancarFuente(imagen, true);
  logEvento(`Foto cargada: ${f.name}`);
});

formSimulador.addEventListener('submit', (e) => {
  e.preventDefault();
  const txt = inComandoSim.value.trim();
  if (!txt) return;
  elUltimaTranscripcion.textContent = `«${txt}» (prueba)`;
  guia.procesarComando(txt, 'simulador', aplicarModoSalidaPorVoz);
  inComandoSim.value = '';
});

// ---------------------------------------------------------------------------
// Atajos de teclado accesibles (WCAG: nunca secuestran Espacio/Enter en controles)
// ---------------------------------------------------------------------------
function focoEnControlInteractivo(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A';
}

document.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  // Con un diálogo abierto (QR del móvil) los atajos no actúan: Esc solo cierra el diálogo
  if (document.querySelector('dialog[open]')) return;
  const enTexto = e.target && ((e.target.tagName === 'INPUT' && e.target.type === 'text') || e.target.tagName === 'TEXTAREA');
  if (enTexto) return;

  if (e.key === 'Escape') { guia.callar(); return; }

  if ((e.key === 'v' || e.key === 'V') && !e.ctrlKey && !e.altKey) {
    if (whisper.microActivo && whisper.modeloListo) {
      e.preventDefault();
      whisper.iniciarPtt();
    }
    return;
  }

  if (e.code === 'Space') {
    if (focoEnControlInteractivo(e.target)) return;
    e.preventDefault();
    guia.iniciarBusqueda();
  } else if (e.key === 'Enter' && guia.fase === 'confirmando') {
    if (focoEnControlInteractivo(e.target)) return;
    e.preventDefault();
    guia.confirmarObjetivo();
  } else if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.altKey) {
    guia.descartarYBuscarOtro();
  } else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.altKey) {
    guia.repetirUltimaIndicacion();
  } else if ((e.key === 'e' || e.key === 'E') && !e.ctrlKey && !e.altKey) {
    guia.describirEntorno();
  } else if ((e.key === 'p' || e.key === 'P') && !e.ctrlKey && !e.altKey) {
    guia.explicarUltimaDecision();
  } else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.altKey) {
    aplicarModoSalidaPorVoz(prefs.modoSalida === 'aula' ? 'voz' : 'aula');
  } else if (e.key === '+') {
    inVelocidad.stepUp();
    inVelocidad.dispatchEvent(new Event('input'));
  } else if (e.key === '-') {
    inVelocidad.stepDown();
    inVelocidad.dispatchEvent(new Event('input'));
  }
});

document.addEventListener('keyup', (e) => {
  if (e.key === 'v' || e.key === 'V') {
    if (whisper.grabandoPtt) whisper.detenerPtt();
  }
});

window.asistente = {
  comando: (texto) => guia.procesarComando(texto, 'consola', aplicarModoSalidaPorVoz),
  preguntar: () => guia.iniciarBusqueda(),
  confirmar: () => guia.confirmarObjetivo(),
  otro: () => guia.descartarYBuscarOtro(),
  estadoEntorno: () => guia.describirEntorno(),
  porQue: () => guia.explicarUltimaDecision(),
  callar: () => guia.callar(),
  CFG,
  prefs,
  guia,
};
