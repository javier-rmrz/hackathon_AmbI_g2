/*
 * Orquestador principal de «¿Dónde me siento? v3»
 * Fusiona Señal 1 (COCO-SSD en local) + Señal 2 (Whisper en local)
 * con modo ligero para móvil, faro sonoro estéreo, línea Braille de 40 celdas,
 * calibración de ruido del aula, explicación «¿por qué?» y paneles por rol para la feria.
 */

import { CFG, restaurarCFG, cargarPrefs, guardarPrefs } from './config.js';
import {
  cargarModeloVision,
  modeloVisionListo,
  detectarFrame,
  estimarBrillo,
  analizarEscena,
} from './perception.js';
import { direccionCorta, pasosCortos } from './braille.js';
import { GestorFeedback } from './feedback.js';
import { ControladorWhisper } from './whisper.js';
import { MotorGuia } from './guia.js';
import { dibujarEscena } from './canvas.js';
import { ESCENARIOS_PRUEBA } from './escenarios.js';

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
const elMotivo = $('motivoDecision');

const elBadgeVision = $('badgeVision');
const elBadgeVoz = $('badgeVoz');
const elBadgeAula = $('badgeAula');
const btnToggleAula = $('btnToggleAula');

const elBrujulaTexto = $('brujulaTexto');
const elBrujulaDot = $('brujulaDot');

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
const btnQueVes = $('btnQueVes');
const btnPorQue = $('btnPorQue');
const btnCallar = $('btnCallar');

const selModoSalida = $('modoSalida');
const inAutoSilencio = $('autoSilencio');
const inBrailleCompacto = $('brailleCompacto');
const inFaroEstereo = $('faroEstereo');
const selAutonomia = $('autonomia');
const selModoMicro = $('modoMicro');
const inModoLigero = $('modoLigero');

const inVelocidad = $('velocidad');
const elVelocidadValor = $('velocidadValor');
const selVoz = $('voz');
const inTono = $('tono');
const elTonoValor = $('tonoValor');
const inTonos = $('tonos');
const inVibrar = $('vibrar');
const inEspejo = $('espejo');
const inFoto = $('foto');

// Panel Percepción (Javier)
const slMinScore = $('slMinScore');
const valMinScore = $('valMinScore');
const slScoreSeguro = $('slScoreSeguro');
const valScoreSeguro = $('valScoreSeguro');
const slSolapePersona = $('slSolapePersona');
const valSolapePersona = $('valSolapePersona');
const slVentanaMs = $('slVentanaMs');
const valVentanaMs = $('valVentanaMs');
const btnResetCfg = $('btnResetCfg');
const elTelemetria = $('telemetria');

// Panel Pruebas (Jorge)
const elMetricas = $('metricasEscena');
const elLog = $('logEventos');
const formSimulador = $('formSimulador');
const inComandoSim = $('comandoSim');
const inSimHablaAula = $('simHablaAula');

// Estado de ejecución
const prefs = cargarPrefs();
let fuente = null;           // video | imagen | null (escenario sintético)
let corriendo = false;
let timerBucle = null;
let fotoObjectUrl = null;
let modoEstatico = false;
let nombreEscenarioActivo = null;
let pasoObstaculoSim = 0;
let timerOcupacionSim = null;

// Telemetría rendimiento
let ultimoMsVision = 0;
let fpsVision = 0;
let ultimoTickVision = 0;

function logEvento(texto) {
  if (!elLog) return;
  const hora = new Date().toLocaleTimeString('es-ES', { hour12: false });
  const li = document.createElement('li');
  li.textContent = `${hora} · ${texto}`;
  elLog.prepend(li);
  while (elLog.children.length > 18) {
    elLog.lastElementChild.remove();
  }
}

function setBadge(el, texto, clase) {
  if (!el) return;
  el.textContent = texto;
  el.className = `badge ${clase}`;
}

function actualizarBrujula(objetivo, fase) {
  if (!elBrujulaTexto || !elBrujulaDot) return;
  if (!objetivo || (fase !== 'confirmando' && fase !== 'guiando')) {
    elBrujulaTexto.textContent = 'Sin objetivo fijado';
    elBrujulaDot.style.left = '50%';
    elBrujulaDot.className = 'brujula-dot idle';
    return;
  }
  const pan = Math.max(-1, Math.min(1, objetivo.angulo / 35));
  const pct = 50 + pan * 44;
  elBrujulaDot.style.left = `${pct.toFixed(1)}%`;
  elBrujulaDot.className = `brujula-dot ${Math.abs(objetivo.angulo) < 8 ? 'center' : 'active'}`;
  const ladoPan = pan < -0.15 ? 'auricular izq.' : pan > 0.15 ? 'auricular der.' : 'centrado';
  elBrujulaTexto.textContent = `${direccionCorta(objetivo.angulo)} · ${pasosCortos(objetivo.distancia, CFG.pasoM)} (${ladoPan})`;
}

// 1) Feedback multimodal
let whisper = null;
const feedback = new GestorFeedback({
  elEstado,
  elMensaje,
  elBraille,
  elBrailleDots,
  elBrailleCount,
  elMotivo,
  selVoz,
  getPrefs: () => prefs,
  hayHablaAmbiente: () => (whisper ? whisper.hayHablaAmbiente() : false),
});

// 2) Motor de guiado
const guia = new MotorGuia({
  feedback,
  getPrefs: () => prefs,
  onEstadoCambio: (fase, objetivo) => {
    btnConfirmar.disabled = fase !== 'confirmando';
    btnConfirmar.hidden = fase !== 'confirmando';
    btnOtro.disabled = !(objetivo && (fase === 'confirmando' || fase === 'guiando'));
    btnCallar.disabled = fase === 'inactivo' || fase === 'pausa';
    actualizarBrujula(objetivo, fase);
    if (guia.ultimaEscena) {
      dibujarEscena(ctx, lienzo, guia.ultimaEscena, guia, espejoActivo(), performance.now(), nombreEscenarioActivo);
      actualizarMetricasDebug(guia.ultimaEscena);
    }
  },
  onEscenaLog: logEvento,
});

// 3) Señal 2: Whisper en local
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
    actualizarTelemetria();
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
    actualizarTelemetria();
    guia.procesarComando(texto, origen, aplicarModoSalidaPorVoz);
  },
});

function actualizarBadgeAula() {
  if (prefs.modoSalida === 'aula') {
    setBadge(elBadgeAula, 'Salida: Modo Aula (Braille + vibración)', 'badge-info');
    if (btnToggleAula) {
      btnToggleAula.textContent = 'Cambiar a Modo Voz';
      btnToggleAula.setAttribute('aria-pressed', 'true');
    }
  } else {
    setBadge(elBadgeAula, 'Salida: Voz auricular + Braille', 'badge-ok');
    if (btnToggleAula) {
      btnToggleAula.textContent = 'Activar Modo Aula (Silencio)';
      btnToggleAula.setAttribute('aria-pressed', 'false');
    }
  }
}

function actualizarBotonesMicro() {
  btnMicro.textContent = whisper.microActivo ? 'Apagar micrófono' : 'Activar micrófono (Whisper)';
  btnMicro.setAttribute('aria-pressed', String(whisper.microActivo));
  btnHablar.disabled = !(whisper.microActivo && whisper.modeloListo);
  btnCalibrarRuido.disabled = !whisper.microActivo;
}

function aplicarModoSalidaPorVoz(nuevoModo) {
  prefs.modoSalida = nuevoModo;
  selModoSalida.value = nuevoModo;
  guardarPrefs(prefs);
  actualizarBadgeAula();
  if (nuevoModo === 'aula') {
    feedback.anunciar('Modo aula activado. A partir de ahora solo usaré braille y vibración.', {
      tipo: 'ok',
      prioridad: 'alta',
      earcon: 'ok',
      forzarVoz: true,
      brailleCorto: 'Modo aula: solo Braille',
      motivo: 'Cambiaste a Modo Aula: silencio TTS para no interrumpir en clase.',
    });
  } else {
    feedback.anunciar('Modo voz activado por auricular.', {
      tipo: 'ok',
      prioridad: 'alta',
      earcon: 'ok',
      forzarVoz: true,
      brailleCorto: 'Modo voz por auricular',
      motivo: 'Cambiaste a Modo Voz por auricular.',
    });
  }
}

// ---------------------------------------------------------------------------
// Percepción: cámara, foto estática, escenarios de prueba y bucle optimizado
// ---------------------------------------------------------------------------
function dimensiones() {
  if (fuente === video) return { W: video.videoWidth, H: video.videoHeight };
  if (fuente === imagen) return { W: imagen.naturalWidth, H: imagen.naturalHeight };
  if (guia.ultimaEscena) return { W: guia.ultimaEscena.W, H: guia.ultimaEscena.H };
  return { W: 0, H: 0 };
}

function espejoActivo() {
  return fuente === video && inEspejo.checked;
}

function aplicarEspejo() {
  video.classList.toggle('espejo', inEspejo.checked);
  if (guia.ultimaEscena) {
    dibujarEscena(ctx, lienzo, guia.ultimaEscena, guia, espejoActivo(), performance.now(), nombreEscenarioActivo);
  }
}

function actualizarMetricasDebug(esc) {
  if (!elMetricas) return;
  elMetricas.textContent =
    `Libres: ${esc.libres.length} · Dudosos: ${esc.dudosos.length} · Ocupados: ${esc.ocupados.length} · ` +
    `Obstáculos: ${esc.obstaculos.length} · Descartados: ${guia.descartados.length} · Brillo: ${Math.round(esc.brillo)}`;
}

function actualizarTelemetria() {
  if (!elTelemetria) return;
  const { W, H } = dimensiones();
  const resTxt = W && H ? `${W}×${H}` : '—';
  const visTxt = ultimoMsVision ? `${ultimoMsVision} ms (${fpsVision.toFixed(1)} FPS)` : '—';
  const whTxt = whisper.ultimoMsTranscripcion ? `${whisper.ultimoMsTranscripcion} ms` : '—';
  elTelemetria.textContent =
    `Resolución: ${resTxt} · COCO-SSD: ${visTxt} · Whisper local: ${whTxt} · Umbral VAD: ${(CFG.vadUmbralRms * 100).toFixed(1)} % · Modo ligero: ${prefs.modoLigero ? 'Sí' : 'No'}`;
}

async function procesarUnFrame() {
  const listo = fuente === video ? video.readyState >= 2 : (fuente === imagen && imagen.complete && imagen.naturalWidth > 0);
  if (!listo || !modeloVisionListo()) return;

  const { W, H } = dimensiones();
  if (!W || !H) return;

  const t0 = performance.now();
  const preds = await detectarFrame(fuente);
  const brillo = estimarBrillo(fuente);
  const ahora = performance.now();
  ultimoMsVision = Math.round(ahora - t0);
  if (ultimoTickVision) {
    const dt = Math.max(1, ahora - ultimoTickVision);
    fpsVision = fpsVision ? fpsVision * 0.7 + (1000 / dt) * 0.3 : (1000 / dt);
  }
  ultimoTickVision = ahora;

  const esc = analizarEscena(preds, W, H, brillo);
  guia.registrarFrame(esc, ahora);
  dibujarEscena(ctx, lienzo, esc, guia, espejoActivo(), ahora, null);
  actualizarMetricasDebug(esc);
  actualizarTelemetria();
}

async function bucle() {
  if (!corriendo || modoEstatico) return;

  // Optimización móvil/portátil: pausar inferencia de COCO-SSD mientras Whisper transcribe en WASM
  const pausaPorWhisper = whisper.estaTranscribiendo();
  if (!pausaPorWhisper) {
    try {
      await procesarUnFrame();
    } catch (e) {
      logEvento(`Error en percepción: ${e.message}`);
    }
  }

  if (corriendo && !modoEstatico) {
    const intervalo = prefs.modoLigero ? CFG.intervaloBucleMovilMs : CFG.intervaloBucleMs;
    timerBucle = setTimeout(bucle, pausaPorWhisper ? 220 : intervalo);
  }
}

function detenerEscenarioOTimers() {
  if (timerOcupacionSim) { clearTimeout(timerOcupacionSim); timerOcupacionSim = null; }
  nombreEscenarioActivo = null;
}

async function arrancarFuente(nuevaFuente, esEstatico) {
  detenerEscenarioOTimers();
  setBadge(elBadgeVision, 'Visión: cargando COCO-SSD…', 'badge-info');
  await cargarModeloVision((txt) => feedback.actualizarEstado(txt));
  setBadge(elBadgeVision, esEstatico ? 'Visión: foto fija' : 'Visión: COCO-SSD activo', 'badge-ok');

  if (timerBucle) { clearTimeout(timerBucle); timerBucle = null; }
  fuente = nuevaFuente;
  modoEstatico = esEstatico;
  if (elPlaceholder) elPlaceholder.hidden = true;
  guia.reiniciarHistorial(esEstatico);
  btnPreguntar.disabled = false;
  btnQueVes.disabled = false;
  btnPorQue.disabled = false;

  if (esEstatico) {
    corriendo = false;
    await procesarUnFrame();
    guia.setFase('listo', 'Foto cargada. Di «¿dónde me siento?» o pulsa Buscar sitio.');
  } else {
    corriendo = true;
    guia.setFase('listo', 'Cámara lista. Di «¿dónde me siento?» o pulsa Buscar sitio.');
    bucle();
  }
}

function detenerCamaraSiActiva() {
  if (timerBucle) { clearTimeout(timerBucle); timerBucle = null; }
  corriendo = false;
  if (video.srcObject) {
    video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    btnCamara.disabled = false;
  }
}

async function activarCamara() {
  try {
    btnCamara.disabled = true;
    feedback.actualizarEstado('Pidiendo permiso para la cámara…');
    const idealW = prefs.modoLigero ? 640 : 1280;
    const idealH = prefs.modoLigero ? 480 : 720;

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: idealW },
        height: { ideal: idealH },
      },
      audio: false,
    });

    const track = stream.getVideoTracks()[0];
    const facing = track?.getSettings?.().facingMode;
    inEspejo.checked = facing === 'user';
    aplicarEspejo();

    video.srcObject = stream;
    await video.play();
    video.hidden = false;
    imagen.hidden = true;
    lienzo.classList.remove('solo-canvas');

    await arrancarFuente(video, false);
    feedback.anunciar(
      'Cámara lista. Activa el micrófono para usar comandos de voz o pulsa Buscar sitio.',
      { tipo: 'ok', prioridad: 'alta', earcon: 'ok', brailleCorto: 'Camara lista' }
    );
    logEvento(`Cámara activada (${idealW}×${idealH}, facingMode: ${facing || 'desconocido'}, ligero: ${prefs.modoLigero}).`);
  } catch (e) {
    btnCamara.disabled = false;
    setBadge(elBadgeVision, 'Visión: sin cámara', 'badge-err');
    feedback.actualizarEstado(`No se pudo abrir la cámara (${e.name}). Puedes probar con una foto o un escenario.`);
    logEvento(`Error cámara: ${e.name}`);
  }
}

// ---------------------------------------------------------------------------
// Escenarios interactivos de prueba (Rol Pruebas — Jorge)
// ---------------------------------------------------------------------------
function ejecutarEscenario(clave) {
  const def = ESCENARIOS_PRUEBA[clave];
  if (!def) return;

  detenerCamaraSiActiva();
  detenerEscenarioOTimers();

  fuente = null;
  modoEstatico = true;
  nombreEscenarioActivo = def.titulo;
  video.hidden = true;
  imagen.hidden = true;
  lienzo.classList.add('solo-canvas');
  if (elPlaceholder) elPlaceholder.hidden = true;

  btnPreguntar.disabled = false;
  btnQueVes.disabled = false;
  btnPorQue.disabled = false;
  setBadge(elBadgeVision, 'Visión: escenario de prueba', 'badge-info');

  const ahora = performance.now();

  // Caso especial 5: ciclar obstáculo derecha -> izquierda -> despejado
  let preds = def.preds.map(p => ({ ...p, bbox: [...p.bbox] }));
  if (clave === 'obstaculo_dinamico') {
    pasoObstaculoSim = (pasoObstaculoSim % 3) + 1;
    if (pasoObstaculoSim === 1) {
      // Persona a la derecha del corredor -> rodea por la izquierda
      preds = [
        { class: 'chair', score: 0.90, bbox: [575, 250, 130, 190] },
        { class: 'person', score: 0.92, bbox: [620, 410, 135, 285] },
      ];
      nombreEscenarioActivo = `${def.titulo} (1/3: persona a la derecha)`;
    } else if (pasoObstaculoSim === 2) {
      // Persona se mueve a la izquierda -> rodea por la derecha
      preds = [
        { class: 'chair', score: 0.90, bbox: [575, 250, 130, 190] },
        { class: 'person', score: 0.92, bbox: [500, 410, 135, 285] },
      ];
      nombreEscenarioActivo = `${def.titulo} (2/3: persona cambia a la izquierda)`;
    } else {
      // Pasillo despejado -> avisa "Camino despejado"
      preds = [{ class: 'chair', score: 0.90, bbox: [575, 250, 130, 190] }];
      nombreEscenarioActivo = `${def.titulo} (3/3: camino despejado)`;
    }

    const esc = analizarEscena(preds, def.W, def.H, def.brillo);
    if (pasoObstaculoSim === 1) {
      guia.reiniciarHistorial(true);
      guia.registrarFrame(esc, ahora);
      guia.empezarGuiadoActivo(esc.libres[0], esc, ahora, true, 'Simulación de obstáculo en pasillo.');
    } else {
      // Forzar cooldown expirado para demostrar actualización inmediata
      guia.ultimoObstaculoT = 0;
      guia.registrarFrame(esc, ahora + 2500);
    }
    dibujarEscena(ctx, lienzo, esc, guia, false, ahora, nombreEscenarioActivo);
    actualizarMetricasDebug(esc);
    logEvento(`Escenario: ${nombreEscenarioActivo}`);
    return;
  }

  // Caso especial 4: arranca guiando a la silla 1 y tras 1,4 s alguien se sienta
  if (clave === 'ocupacion_subita') {
    const base = ESCENARIOS_PRUEBA.aula_normal;
    const escInicial = analizarEscena(base.preds, base.W, base.H, base.brillo);
    guia.reiniciarHistorial(true);
    guia.registrarFrame(escInicial, ahora);
    guia.empezarGuiadoActivo(escInicial.libres[0], escInicial, ahora, true, 'Simulación: guiando antes de que se ocupe.');
    dibujarEscena(ctx, lienzo, escInicial, guia, false, ahora, '4. Guiando al sitio a la 1 (en 1,5 s alguien se sienta)…');
    actualizarMetricasDebug(escInicial);
    logEvento('Escenario 4 iniciado: en 1,5 s se ocupará el asiento objetivo.');

    timerOcupacionSim = setTimeout(() => {
      const t2 = performance.now();
      const escOcup = analizarEscena(def.preds, def.W, def.H, def.brillo);
      nombreEscenarioActivo = '4. ¡Alguien se sentó! Recalculando hacia la 2.ª silla';
      guia.registrarFrame(escOcup, t2);
      // Un segundo tick en modo búsqueda propone la silla alternativa inmediatamente
      guia.registrarFrame(escOcup, t2 + 100);
      dibujarEscena(ctx, lienzo, escOcup, guia, false, t2 + 100, nombreEscenarioActivo);
      actualizarMetricasDebug(escOcup);
    }, 1500);
    return;
  }

  // Resto de escenarios estándar (1, 2, 3, 6)
  guia.reiniciarHistorial(true);
  const esc = analizarEscena(preds, def.W, def.H, def.brillo);
  guia.registrarFrame(esc, ahora);
  if (!esc.oscura) {
    guia.iniciarBusqueda({ limpiarDescartados: true });
  }
  dibujarEscena(ctx, lienzo, esc, guia, false, ahora, nombreEscenarioActivo);
  actualizarMetricasDebug(esc);
  logEvento(`Escenario lanzado: ${def.titulo}`);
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
    feedback.anunciar('Micrófono activado. Puedes decir: dónde me siento, qué ves, por qué, otro sitio o calla.', {
      tipo: 'ok', prioridad: 'alta', earcon: 'ok', brailleCorto: 'Microfono Whisper activo',
    });
  }
}

// ---------------------------------------------------------------------------
// Inicializar preferencias y sliders de calibración en la UI
// ---------------------------------------------------------------------------
function sincronizarControlesConPrefs() {
  selModoSalida.value = prefs.modoSalida;
  inAutoSilencio.checked = prefs.autoSilencioAula;
  inBrailleCompacto.checked = prefs.brailleCompacto;
  inFaroEstereo.checked = prefs.faroEstereo;
  selAutonomia.value = prefs.autonomia;
  selModoMicro.value = prefs.modoMicro;
  inModoLigero.checked = prefs.modoLigero;
  inVelocidad.value = String(prefs.velocidad);
  elVelocidadValor.textContent = String(prefs.velocidad);
  inTono.value = String(prefs.tono);
  elTonoValor.textContent = String(prefs.tono);
  inTonos.checked = prefs.tonos;
  inVibrar.checked = prefs.vibrar;
  inEspejo.checked = false;
  aplicarEspejo();
  actualizarBadgeAula();
  sincronizarSlidersCFG();
  actualizarTelemetria();
}

function sincronizarSlidersCFG() {
  if (!slMinScore) return;
  slMinScore.value = String(CFG.minScore);
  valMinScore.textContent = CFG.minScore.toFixed(2);
  slScoreSeguro.value = String(CFG.scoreSeguro);
  valScoreSeguro.textContent = CFG.scoreSeguro.toFixed(2);
  slSolapePersona.value = String(CFG.solapePersona);
  valSolapePersona.textContent = `${Math.round(CFG.solapePersona * 100)} %`;
  slVentanaMs.value = String(CFG.ventanaEstableMs);
  valVentanaMs.textContent = `${CFG.ventanaEstableMs} ms`;
}

sincronizarControlesConPrefs();

// ---------------------------------------------------------------------------
// Eventos UI
// ---------------------------------------------------------------------------
btnCamara.addEventListener('click', activarCamara);
btnMicro.addEventListener('click', alternarMicrofono);

if (btnToggleAula) {
  btnToggleAula.addEventListener('click', () => {
    aplicarModoSalidaPorVoz(prefs.modoSalida === 'aula' ? 'voz' : 'aula');
  });
}

btnCalibrarRuido.addEventListener('click', async () => {
  btnCalibrarRuido.disabled = true;
  const res = await whisper.calibrarRuidoAmbiente(1500);
  btnCalibrarRuido.disabled = !whisper.microActivo;
  if (res) {
    prefs.ruidoBaseRms = res.ruidoBase;
    guardarPrefs(prefs);
    actualizarTelemetria();
    logEvento(`Ruido calibrado: base ${(res.ruidoBase * 100).toFixed(2)} %, umbral VAD ${(res.vadUmbral * 100).toFixed(1)} %.`);
    feedback.tocarTono('ok');
  }
});

// Pulsar para hablar (ratón y táctil)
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

btnPreguntar.addEventListener('click', () => guia.iniciarBusqueda());
btnConfirmar.addEventListener('click', () => guia.confirmarObjetivo());
btnOtro.addEventListener('click', () => guia.descartarYBuscarOtro());
btnQueVes.addEventListener('click', () => guia.describirEntorno());
btnPorQue.addEventListener('click', () => guia.explicarUltimaDecision());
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

inBrailleCompacto.addEventListener('change', () => {
  prefs.brailleCompacto = inBrailleCompacto.checked;
  guardarPrefs(prefs);
});

inFaroEstereo.addEventListener('change', () => {
  prefs.faroEstereo = inFaroEstereo.checked;
  guardarPrefs(prefs);
  if (prefs.faroEstereo) feedback.tocarFaroEstereo(0, 2.0);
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

inModoLigero.addEventListener('change', () => {
  prefs.modoLigero = inModoLigero.checked;
  guardarPrefs(prefs);
  actualizarTelemetria();
  logEvento(`Modo ligero: ${prefs.modoLigero ? 'activado (640×480 / 3,5 FPS)' : 'desactivado'}.`);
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

  detenerCamaraSiActiva();
  imagen.src = fotoObjectUrl;
  await imagen.decode();
  imagen.hidden = false;
  video.hidden = true;
  lienzo.classList.remove('solo-canvas');
  await arrancarFuente(imagen, true);
  logEvento(`Foto cargada para pruebas: ${f.name}`);
});

// Sliders en vivo del Panel de Percepción (Javier)
if (slMinScore) {
  slMinScore.addEventListener('input', () => {
    CFG.minScore = parseFloat(slMinScore.value);
    valMinScore.textContent = CFG.minScore.toFixed(2);
    if (modoEstatico && fuente === imagen) procesarUnFrame();
  });
  slScoreSeguro.addEventListener('input', () => {
    CFG.scoreSeguro = parseFloat(slScoreSeguro.value);
    valScoreSeguro.textContent = CFG.scoreSeguro.toFixed(2);
    if (modoEstatico && fuente === imagen) procesarUnFrame();
  });
  slSolapePersona.addEventListener('input', () => {
    CFG.solapePersona = parseFloat(slSolapePersona.value);
    valSolapePersona.textContent = `${Math.round(CFG.solapePersona * 100)} %`;
    if (modoEstatico && fuente === imagen) procesarUnFrame();
  });
  slVentanaMs.addEventListener('input', () => {
    CFG.ventanaEstableMs = parseInt(slVentanaMs.value, 10);
    valVentanaMs.textContent = `${CFG.ventanaEstableMs} ms`;
  });
  btnResetCfg.addEventListener('click', () => {
    restaurarCFG();
    sincronizarSlidersCFG();
    logEvento('Umbrales de percepción restaurados a valores por defecto.');
  });
}

// Panel de Pruebas (Jorge): escenarios, habla simulada y simulador de comandos
document.querySelectorAll('[data-escenario]').forEach((btn) => {
  btn.addEventListener('click', () => {
    ejecutarEscenario(btn.getAttribute('data-escenario'));
  });
});

if (inSimHablaAula) {
  inSimHablaAula.addEventListener('change', () => {
    whisper.simularHablaAmbiente(inSimHablaAula.checked);
    if (inSimHablaAula.checked) {
      feedback.anunciar('Sigue hacia el sitio libre.', {
        tipo: 'ok',
        prioridad: 'baja',
        brailleCorto: 'Sigue: 1h der · 3p (silencio aula)',
      });
    }
  });
}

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
// Atajos de teclado accesibles (WCAG: nunca secuestran Espacio/Enter en controles)
// ---------------------------------------------------------------------------
function focoEnControlInteractivo(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A';
}

document.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const enTexto = e.target && ((e.target.tagName === 'INPUT' && e.target.type === 'text') || e.target.tagName === 'TEXTAREA');
  if (enTexto) return;

  if (e.key === 'Escape') {
    guia.callar();
    return;
  }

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

// API pública en consola para depuración y demo
window.asistente = {
  comando: (texto) => guia.procesarComando(texto, 'consola', aplicarModoSalidaPorVoz),
  preguntar: () => guia.iniciarBusqueda(),
  confirmar: () => guia.confirmarObjetivo(),
  otro: () => guia.descartarYBuscarOtro(),
  estadoEntorno: () => guia.describirEntorno(),
  porQue: () => guia.explicarUltimaDecision(),
  escenario: (clave) => ejecutarEscenario(clave),
  callar: () => guia.callar(),
  CFG,
  prefs,
  guia,
};
