/*
 * Orquestador principal de «¿Dónde me siento? v2»
 * Fusiona Señal 1 (COCO-SSD en local) + Señal 2 (Whisper en local)
 * con estado perceptible, modo aula/braille, confirmación y deshacer.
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

const $ = (id) => document.getElementById(id);

// Referencias DOM
const video = $('video');
const imagen = $('imagen');
const lienzo = $('lienzo');
const ctx = lienzo.getContext('2d');

const elEstado = $('estado');
const elMensaje = $('mensaje');
const elBraille = $('braillePreview');
const elBadgeVision = $('badgeVision');
const elBadgeVoz = $('badgeVoz');
const elBadgeAula = $('badgeAula');
const elWhisperEstado = $('whisperEstado');
const elWhisperProgreso = $('whisperProgreso');
const elUltimaTranscripcion = $('ultimaTranscripcion');
const elNivelAudio = $('nivelAudio');

const btnCamara = $('btnCamara');
const btnMicro = $('btnMicro');
const btnHablar = $('btnHablar');
const btnPreguntar = $('btnPreguntar');
const btnConfirmar = $('btnConfirmar');
const btnOtro = $('btnOtro');
const btnCallar = $('btnCallar');

const selModoSalida = $('modoSalida');
const inAutoSilencio = $('autoSilencio');
const selAutonomia = $('autonomia');
const selModoMicro = $('modoMicro');
const inVelocidad = $('velocidad');
const elVelocidadValor = $('velocidadValor');
const selVoz = $('voz');
const inTono = $('tono');
const elTonoValor = $('tonoValor');
const inTonos = $('tonos');
const inVibrar = $('vibrar');
const inEspejo = $('espejo');
const inFoto = $('foto');

// Panel de pruebas (Jorge)
const elMetricas = $('metricasEscena');
const elLog = $('logEventos');
const formSimulador = $('formSimulador');
const inComandoSim = $('comandoSim');

// Estado de ejecución
const prefs = cargarPrefs();
let fuente = null;
let corriendo = false;
let timerBucle = null;
let fotoObjectUrl = null;
let modoFoto = false;

function logEvento(texto) {
  if (!elLog) return;
  const hora = new Date().toLocaleTimeString('es-ES', { hour12: false });
  const li = document.createElement('li');
  li.textContent = `${hora} · ${texto}`;
  elLog.prepend(li);
  while (elLog.children.length > 14) {
    elLog.lastElementChild.remove();
  }
}

function setBadge(el, texto, clase) {
  if (!el) return;
  el.textContent = texto;
  el.className = `badge ${clase}`;
}

// 1) Feedback multimodal (voz, tonos, vibración, Braille aria-live)
let whisper = null;
const feedback = new GestorFeedback({
  elEstado,
  elMensaje,
  elBraille,
  selVoz,
  getPrefs: () => prefs,
  hayHablaAmbiente: () => (whisper ? whisper.hayHablaAmbiente() : false),
});

// 2) Motor de guiado (FSM + confirmación + deshacer)
const guia = new MotorGuia({
  feedback,
  getPrefs: () => prefs,
  onEstadoCambio: (fase, objetivo) => {
    btnConfirmar.disabled = fase !== 'confirmando';
    btnConfirmar.hidden = fase !== 'confirmando';
    btnOtro.disabled = !(objetivo && (fase === 'confirmando' || fase === 'guiando'));
    btnCallar.disabled = fase === 'inactivo' || fase === 'pausa';
    if (guia.ultimaEscena) {
      dibujarEscena(ctx, lienzo, guia.ultimaEscena, guia, espejoActivo(), performance.now());
      actualizarMetricasDebug(guia.ultimaEscena);
    }
  },
  onEscenaLog: logEvento,
});

// 3) Señal 2: Whisper en local (Web Worker + VAD + PTT + habla ambiente)
whisper = new ControladorWhisper({
  estaHablandoSistema: () => feedback.estaHablando(),
  getModoMicro: () => prefs.modoMicro,
  onEstado: (texto, estado) => {
    elWhisperEstado.textContent = texto;
    if (estado === 'listo') {
      setBadge(elBadgeVoz, whisper.microActivo ? 'Voz: Whisper activo' : 'Voz: Whisper listo', 'badge-ok');
      elWhisperProgreso.hidden = true;
    } else if (estado === 'escuchando') {
      setBadge(elBadgeVoz, 'Voz: escuchando…', 'badge-warn');
      feedback.tocarTono('escuchando');
    } else if (estado === 'procesando') {
      setBadge(elBadgeVoz, 'Voz: transcribiendo…', 'badge-warn');
    } else if (estado === 'cargando') {
      setBadge(elBadgeVoz, 'Voz: cargando Whisper…', 'badge-info');
    } else if (estado === 'error') {
      setBadge(elBadgeVoz, 'Voz: error / inactivo', 'badge-err');
    } else {
      setBadge(elBadgeVoz, 'Voz: micrófono apagado', 'badge-off');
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
    if (activa) {
      setBadge(elBadgeAula, 'Aula: habla detectada (auto-silencio)', 'badge-warn');
      logEvento('Habla continua detectada en el aula (recordatorios en silencio).');
    } else {
      actualizarBadgeAula();
    }
  },
  onTranscripcion: (texto, origen, ms) => {
    elUltimaTranscripcion.textContent = `«${texto}» (${ms} ms, local)`;
    guia.procesarComando(texto, origen, aplicarModoSalidaPorVoz);
  },
});

function actualizarBadgeAula() {
  if (prefs.modoSalida === 'aula') {
    setBadge(elBadgeAula, 'Salida: Modo Aula (Braille + vibración)', 'badge-info');
  } else {
    setBadge(elBadgeAula, 'Salida: Voz auricular + Braille', 'badge-ok');
  }
}

function actualizarBotonesMicro() {
  btnMicro.textContent = whisper.microActivo ? 'Apagar micrófono' : 'Activar micrófono (Whisper)';
  btnMicro.setAttribute('aria-pressed', String(whisper.microActivo));
  btnHablar.disabled = !(whisper.microActivo && whisper.modeloListo);
}

function aplicarModoSalidaPorVoz(nuevoModo) {
  prefs.modoSalida = nuevoModo;
  selModoSalida.value = nuevoModo;
  guardarPrefs(prefs);
  actualizarBadgeAula();
  if (nuevoModo === 'aula') {
    feedback.anunciar('Modo aula activado. A partir de ahora solo usaré braille y vibración.', {
      tipo: 'ok', prioridad: 'alta', earcon: 'ok', forzarVoz: true,
    });
  } else {
    feedback.anunciar('Modo voz activado por auricular.', {
      tipo: 'ok', prioridad: 'alta', earcon: 'ok', forzarVoz: true,
    });
  }
}

// ---------------------------------------------------------------------------
// Percepción: cámara, foto estática y bucle
// ---------------------------------------------------------------------------
function dimensiones() {
  return fuente === video
    ? { W: video.videoWidth, H: video.videoHeight }
    : { W: imagen.naturalWidth, H: imagen.naturalHeight };
}

function espejoActivo() {
  return fuente === video && inEspejo.checked;
}

function aplicarEspejo() {
  video.classList.toggle('espejo', inEspejo.checked);
  if (guia.ultimaEscena) {
    dibujarEscena(ctx, lienzo, guia.ultimaEscena, guia, espejoActivo(), performance.now());
  }
}

function actualizarMetricasDebug(esc) {
  if (!elMetricas) return;
  elMetricas.textContent =
    `Libres: ${esc.libres.length} · Dudosos: ${esc.dudosos.length} · Ocupados: ${esc.ocupados.length} · ` +
    `Obstáculos: ${esc.obstaculos.length} · Descartados: ${guia.descartados.length} · Brillo: ${Math.round(esc.brillo)}`;
}

async function procesarUnFrame() {
  const listo = fuente === video ? video.readyState >= 2 : imagen.complete && imagen.naturalWidth > 0;
  if (!listo || !modeloVisionListo()) return;

  const { W, H } = dimensiones();
  if (!W || !H) return;

  const preds = await detectarFrame(fuente);
  const brillo = estimarBrillo(fuente);
  const ahora = performance.now();
  const esc = analizarEscena(preds, W, H, brillo);

  guia.registrarFrame(esc, ahora);
  dibujarEscena(ctx, lienzo, esc, guia, espejoActivo(), ahora);
  actualizarMetricasDebug(esc);
}

async function bucle() {
  if (!corriendo || modoFoto) return;
  try {
    await procesarUnFrame();
  } catch (e) {
    logEvento(`Error en percepción: ${e.message}`);
  }
  if (corriendo && !modoFoto) {
    timerBucle = setTimeout(bucle, CFG.intervaloBucleMs);
  }
}

async function arrancarFuente(nuevaFuente, esFoto) {
  setBadge(elBadgeVision, 'Visión: cargando COCO-SSD…', 'badge-info');
  await cargarModeloVision((txt) => feedback.actualizarEstado(txt));
  setBadge(elBadgeVision, esFoto ? 'Visión: foto fija' : 'Visión: COCO-SSD activo', 'badge-ok');

  if (timerBucle) { clearTimeout(timerBucle); timerBucle = null; }
  fuente = nuevaFuente;
  modoFoto = esFoto;
  guia.reiniciarHistorial(esFoto);
  btnPreguntar.disabled = false;

  if (esFoto) {
    corriendo = false;
    await procesarUnFrame();
    guia.setFase('listo', 'Foto cargada. Di «¿dónde me siento?» o pulsa Buscar sitio.');
  } else {
    corriendo = true;
    guia.setFase('listo', 'Cámara lista. Di «¿dónde me siento?» o pulsa Buscar sitio.');
    bucle();
  }
}

async function activarCamara() {
  try {
    btnCamara.disabled = true;
    feedback.actualizarEstado('Pidiendo permiso para la cámara…');
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
      audio: false,
    });

    // Auto-ajustar modo espejo: solo en cámara frontal ('user'), apagado en trasera ('environment')
    const track = stream.getVideoTracks()[0];
    const facing = track?.getSettings?.().facingMode;
    inEspejo.checked = facing === 'user';
    aplicarEspejo();

    video.srcObject = stream;
    await video.play();
    video.hidden = false;
    imagen.hidden = true;

    await arrancarFuente(video, false);
    feedback.anunciar(
      'Cámara lista. Activa el micrófono para usar comandos de voz o pulsa Buscar sitio.',
      { tipo: 'ok', prioridad: 'alta', earcon: 'ok' }
    );
    logEvento(`Cámara activada (facingMode: ${facing || 'desconocido'}, espejo: ${inEspejo.checked}).`);
  } catch (e) {
    btnCamara.disabled = false;
    setBadge(elBadgeVision, 'Visión: sin cámara', 'badge-err');
    feedback.actualizarEstado(`No se pudo abrir la cámara (${e.name}). Puedes probar con una foto.`);
    logEvento(`Error cámara: ${e.name}`);
  }
}

async function alternarMicrofono() {
  if (whisper.microActivo) {
    whisper.desactivarMicrofono();
    logEvento('Micrófono desactivado.');
    return;
  }
  btnMicro.disabled = true;
  const ok = await whisper.activarMicrofono();
  btnMicro.disabled = false;
  actualizarBotonesMicro();
  if (ok) {
    logEvento('Micrófono activado (Whisper local).');
    feedback.anunciar('Micrófono activado. Puedes decir: dónde me siento, qué ves, otro sitio o calla.', {
      tipo: 'ok', prioridad: 'alta', earcon: 'ok',
    });
  }
}

// ---------------------------------------------------------------------------
// Inicializar preferencias en la UI
// ---------------------------------------------------------------------------
function sincronizarControlesConPrefs() {
  selModoSalida.value = prefs.modoSalida;
  inAutoSilencio.checked = prefs.autoSilencioAula;
  selAutonomia.value = prefs.autonomia;
  selModoMicro.value = prefs.modoMicro;
  inVelocidad.value = String(prefs.velocidad);
  elVelocidadValor.textContent = String(prefs.velocidad);
  inTono.value = String(prefs.tono);
  elTonoValor.textContent = String(prefs.tono);
  inTonos.checked = prefs.tonos;
  inVibrar.checked = prefs.vibrar;
  inEspejo.checked = false; // por defecto sin espejo (cámara trasera)
  aplicarEspejo();
  actualizarBadgeAula();
}

sincronizarControlesConPrefs();

// ---------------------------------------------------------------------------
// Eventos UI
// ---------------------------------------------------------------------------
btnCamara.addEventListener('click', activarCamara);
btnMicro.addEventListener('click', alternarMicrofono);

// Pulsar para hablar (soporta ratón y táctil)
btnHablar.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  whisper.iniciarPtt();
});
const finPtt = () => whisper.detenerPtt();
btnHablar.addEventListener('pointerup', finPtt);
btnHablar.addEventListener('pointercancel', finPtt);
btnHablar.addEventListener('pointerleave', () => {
  if (whisper.grabandoPtt) whisper.detenerPtt();
});

btnPreguntar.addEventListener('click', () => {
  guia.iniciarBusqueda();
});
btnConfirmar.addEventListener('click', () => guia.confirmarObjetivo());
btnOtro.addEventListener('click', () => {
  guia.descartarYBuscarOtro();
});
btnCallar.addEventListener('click', () => guia.callar());

selModoSalida.addEventListener('change', () => {
  prefs.modoSalida = selModoSalida.value;
  guardarPrefs(prefs);
  actualizarBadgeAula();
  logEvento(`Modo de salida cambiado a: ${prefs.modoSalida}.`);
});

inAutoSilencio.addEventListener('change', () => {
  prefs.autoSilencioAula = inAutoSilencio.checked;
  guardarPrefs(prefs);
});

selAutonomia.addEventListener('change', () => {
  prefs.autonomia = selAutonomia.value;
  guardarPrefs(prefs);
  logEvento(`Nivel de autonomía: ${prefs.autonomia}.`);
});

selModoMicro.addEventListener('change', () => {
  prefs.modoMicro = selModoMicro.value;
  guardarPrefs(prefs);
  logEvento(`Modo de micrófono: ${prefs.modoMicro}.`);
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
inTono.addEventListener('change', () => {
  feedback.anunciar('Así suena este tono.', { forzarVoz: true });
});

selVoz.addEventListener('change', () => {
  prefs.voz = selVoz.value;
  feedback.seleccionarVozPorNombre(selVoz.value);
  guardarPrefs(prefs);
  feedback.anunciar('Hola, esta es la voz seleccionada.', { forzarVoz: true });
});

inTonos.addEventListener('change', () => {
  prefs.tonos = inTonos.checked;
  guardarPrefs(prefs);
  if (prefs.tonos) feedback.tocarTono('ok');
});

inVibrar.addEventListener('change', () => {
  prefs.vibrar = inVibrar.checked;
  guardarPrefs(prefs);
});

inEspejo.addEventListener('change', aplicarEspejo);

inFoto.addEventListener('change', async () => {
  const f = inFoto.files[0];
  if (!f) return;
  if (fotoObjectUrl) URL.revokeObjectURL(fotoObjectUrl);
  fotoObjectUrl = URL.createObjectURL(f);

  // Detener cámara si estaba activa
  if (video.srcObject) {
    video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    btnCamara.disabled = false;
  }

  imagen.src = fotoObjectUrl;
  await imagen.decode();
  imagen.hidden = false;
  video.hidden = true;
  await arrancarFuente(imagen, true);
  logEvento(`Foto cargada para pruebas: ${f.name}`);
});

// Panel de pruebas: simulador de comandos
if (formSimulador) {
  formSimulador.addEventListener('submit', (e) => {
    e.preventDefault();
    const txt = inComandoSim.value.trim();
    if (!txt) return;
    elUltimaTranscripcion.textContent = `«${txt}» (simulado)`;
    guia.procesarComando(txt, 'simulador', aplicarModoSalidaPorVoz);
    inComandoSim.value = '';
  });
}

document.querySelectorAll('[data-cmd]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const cmd = btn.getAttribute('data-cmd');
    elUltimaTranscripcion.textContent = `«${cmd}» (botón prueba)`;
    guia.procesarComando(cmd, 'prueba', aplicarModoSalidaPorVoz);
  });
});

// ---------------------------------------------------------------------------
// Atajos de teclado accesibles (NO secuestran Espacio/Enter en controles interactivos)
// ---------------------------------------------------------------------------
function focoEnControlInteractivo(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A';
}

document.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const enTexto = e.target && (e.target.tagName === 'INPUT' && e.target.type === 'text' || e.target.tagName === 'TEXTAREA');
  if (enTexto) return;

  if (e.key === 'Escape') {
    guia.callar();
    return;
  }

  // Atajo V: mantener pulsado para hablar (PTT)
  if ((e.key === 'v' || e.key === 'V') && !e.ctrlKey && !e.altKey) {
    if (whisper.microActivo && whisper.modeloListo) {
      e.preventDefault();
      whisper.iniciarPtt();
    }
    return;
  }

  // Espacio y Enter respetan botones, selects y checkboxes (WCAG)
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

// API pública en consola para depuración y pruebas del equipo
window.asistente = {
  comando: (texto) => guia.procesarComando(texto, 'consola', aplicarModoSalidaPorVoz),
  preguntar: () => guia.iniciarBusqueda(),
  confirmar: () => guia.confirmarObjetivo(),
  otro: () => guia.descartarYBuscarOtro(),
  estadoEntorno: () => guia.describirEntorno(),
  callar: () => guia.callar(),
  CFG,
  prefs,
  guia,
};
