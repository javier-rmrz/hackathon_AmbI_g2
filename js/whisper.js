/*
 * Señal 2: Captura de micrófono en local + VAD + Pulsar para hablar (PTT)
 * + Detector de habla ambiente en el aula ("cuándo NO actuar").
 *
 * Todo el audio se remuestrea a 16 kHz mono en el navegador y se envía al Web Worker de Whisper.
 * Ningún dato de micrófono sale del dispositivo.
 */

import { CFG } from './config.js';

const TARGET_SR = 16000;

// Remuestreo lineal ligero a 16 kHz mono
function remuestrearA16k(samples, sampleRateOrigen) {
  if (sampleRateOrigen === TARGET_SR) return samples;
  const ratio = sampleRateOrigen / TARGET_SR;
  const nuevaLong = Math.max(1, Math.round(samples.length / ratio));
  const salida = new Float32Array(nuevaLong);
  for (let i = 0; i < nuevaLong; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const frac = pos - i0;
    salida[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return salida;
}

function concatenarFloat32(chunks) {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const res = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    res.set(c, offset);
    offset += c.length;
  }
  return res;
}

function calcularRms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(buf.length, 1));
}

// AudioWorklet inline para evitar problemas de ruta en subcarpetas o GitHub Pages
const WORKLET_CODE = `
class CapturaPCMProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('captura-pcm-processor', CapturaPCMProcessor);
`;

export class ControladorWhisper {
  constructor({
    onEstado,
    onProgreso,
    onTranscripcion,
    onNivelAudio,
    onHablaAmbiente,
    estaHablandoSistema,
    getModoMicro,
  }) {
    this.onEstado = onEstado || (() => {});
    this.onProgreso = onProgreso || (() => {});
    this.onTranscripcion = onTranscripcion || (() => {});
    this.onNivelAudio = onNivelAudio || (() => {});
    this.onHablaAmbiente = onHablaAmbiente || (() => {});
    this.estaHablandoSistema = estaHablandoSistema || (() => false);
    this.getModoMicro = getModoMicro || (() => 'vad');

    this.worker = null;
    this.modeloListo = false;
    this.transcribiendo = false;
    this.microActivo = false;

    this.audioCtx = null;
    this.stream = null;
    this.sourceNode = null;
    this.processorNode = null;

    // Estado VAD + Pre-roll (para no cortar la primera sílaba)
    this.preRoll = [];
    this.preRollSamples = 0;
    this.grabandoVad = false;
    this.grabandoPtt = false;
    this.chunksGrabacion = [];
    this.inicioHablaT = 0;
    this.ultimoSonidoT = 0;
    this.finTtsT = 0;
    this.prevHablandoSistema = false;
    this.seqId = 0;

    // Monitor de habla continua en el aula (para decidir cuándo NO hablar)
    this.historialAmbiente = []; // [{t, activo}]
    this.hablaAmbienteActiva = false;
  }

  iniciarWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
    this.worker.addEventListener('message', (e) => {
      const msg = e.data || {};
      if (msg.tipo === 'estado') {
        this.onEstado(msg.mensaje, 'cargando');
      } else if (msg.tipo === 'progreso') {
        this.onProgreso(msg);
      } else if (msg.tipo === 'listo') {
        this.modeloListo = true;
        this.onEstado(
          this.microActivo
            ? 'Whisper local listo y escuchando.'
            : 'Whisper local cargado. Activa el micrófono para usar comandos de voz.',
          'listo'
        );
      } else if (msg.tipo === 'procesando') {
        this.transcribiendo = true;
        this.onEstado('Transcribiendo comando en local…', 'procesando');
      } else if (msg.tipo === 'resultado') {
        this.transcribiendo = false;
        this.onEstado(this.microActivo ? 'Micrófono activo (Whisper local).' : 'Whisper local listo.', 'listo');
        if (msg.texto) {
          this.onTranscripcion(msg.texto, msg.origen || 'vad', msg.ms);
        }
      } else if (msg.tipo === 'error') {
        this.transcribiendo = false;
        this.onEstado(`Error de Whisper: ${msg.mensaje}`, 'error');
      }
    });
    this.worker.postMessage({ tipo: 'cargar' });
  }

  async activarMicrofono() {
    if (this.microActivo) return true;
    this.iniciarWorker();

    try {
      this.onEstado('Pidiendo permiso para el micrófono…', 'cargando');
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      this.sourceNode = this.audioCtx.createMediaStreamSource(this.stream);

      // Intentar AudioWorklet moderno; fallback a ScriptProcessor si el navegador no lo soporta
      if (this.audioCtx.audioWorklet) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await this.audioCtx.audioWorklet.addModule(url);
          this.processorNode = new AudioWorkletNode(this.audioCtx, 'captura-pcm-processor');
          this.processorNode.port.onmessage = (ev) => this.procesarChunk(ev.data);
          this.sourceNode.connect(this.processorNode);
          // Conectar a destino en silencio para mantener el grafo vivo en todos los navegadores
          const gananciaCero = this.audioCtx.createGain();
          gananciaCero.gain.value = 0;
          this.processorNode.connect(gananciaCero);
          gananciaCero.connect(this.audioCtx.destination);
        } finally {
          URL.revokeObjectURL(url);
        }
      } else {
        const sp = this.audioCtx.createScriptProcessor(2048, 1, 1);
        sp.onaudioprocess = (ev) => {
          const input = ev.inputBuffer.getChannelData(0);
          this.procesarChunk(new Float32Array(input));
        };
        this.processorNode = sp;
        this.sourceNode.connect(sp);
        const gananciaCero = this.audioCtx.createGain();
        gananciaCero.gain.value = 0;
        sp.connect(gananciaCero);
        gananciaCero.connect(this.audioCtx.destination);
      }

      this.microActivo = true;
      this.onEstado(
        this.modeloListo ? 'Micrófono activo (Whisper local).' : 'Micrófono activo. Terminando de cargar Whisper local…',
        this.modeloListo ? 'listo' : 'cargando'
      );
      return true;
    } catch (e) {
      this.onEstado(`No se pudo abrir el micrófono (${e.name}). Puedes usar teclado o el simulador de comandos.`, 'error');
      return false;
    }
  }

  desactivarMicrofono() {
    this.microActivo = false;
    this.grabandoVad = false;
    this.grabandoPtt = false;
    this.chunksGrabacion = [];
    this.preRoll = [];
    this.preRollSamples = 0;
    this.hablaAmbienteActiva = false;
    this.onHablaAmbiente(false);
    this.onNivelAudio(0, false);

    try { this.processorNode?.disconnect(); } catch {}
    try { this.sourceNode?.disconnect(); } catch {}
    try { this.stream?.getTracks().forEach(t => t.stop()); } catch {}
    try { this.audioCtx?.close(); } catch {}

    this.processorNode = null;
    this.sourceNode = null;
    this.stream = null;
    this.audioCtx = null;
    this.onEstado('Micrófono apagado.', 'inactivo');
  }

  iniciarPtt() {
    if (!this.microActivo || !this.modeloListo) return false;
    if (this.grabandoPtt) return true;
    this.grabandoVad = false;
    this.grabandoPtt = true;
    this.chunksGrabacion = [...this.preRoll];
    this.inicioHablaT = performance.now();
    this.onEstado('Grabando comando (suelta para transcribir)…', 'escuchando');
    return true;
  }

  detenerPtt() {
    if (!this.grabandoPtt) return;
    this.grabandoPtt = false;
    const duracion = performance.now() - this.inicioHablaT;
    const chunks = this.chunksGrabacion;
    this.chunksGrabacion = [];
    if (duracion < 220 || chunks.length === 0) {
      this.onEstado('Comando demasiado corto. Mantén pulsado mientras hablas.', 'listo');
      return;
    }
    this.enviarATranscribir(chunks, 'ptt');
  }

  hayHablaAmbiente() {
    return this.hablaAmbienteActiva;
  }

  procesarChunk(chunkOriginal) {
    if (!this.microActivo || !this.audioCtx) return;

    const ahora = performance.now();
    const sr = this.audioCtx.sampleRate;
    const rms = calcularRms(chunkOriginal);

    // Anti-eco: ignorar VAD mientras el asistente habla + margen post-TTS
    const hablandoSistema = this.estaHablandoSistema();
    if (this.prevHablandoSistema && !hablandoSistema) {
      this.finTtsT = ahora;
    }
    this.prevHablandoSistema = hablandoSistema;
    const enGuardiaEco = hablandoSistema || (ahora - this.finTtsT < CFG.pausaPostTtsMs);

    this.onNivelAudio(rms, this.grabandoVad || this.grabandoPtt);

    // Mantener pre-roll (~250 ms) para no cortar el principio de la palabra
    this.preRoll.push(chunkOriginal);
    this.preRollSamples += chunkOriginal.length;
    const maxPreRoll = Math.round(sr * 0.28);
    while (this.preRollSamples > maxPreRoll && this.preRoll.length > 1) {
      const viejo = this.preRoll.shift();
      this.preRollSamples -= viejo.length;
    }

    // Monitor de habla ambiente en el aula (solo cuando el sistema no está hablando)
    if (!enGuardiaEco) {
      this.historialAmbiente.push({ t: ahora, activo: rms > CFG.hablaAmbienteUmbral });
      this.historialAmbiente = this.historialAmbiente.filter(x => ahora - x.t <= CFG.hablaAmbienteVentanaMs);
      if (this.historialAmbiente.length >= 12) {
        const ratio = this.historialAmbiente.filter(x => x.activo).length / this.historialAmbiente.length;
        const nuevoEstado = ratio >= 0.60;
        if (nuevoEstado !== this.hablaAmbienteActiva) {
          this.hablaAmbienteActiva = nuevoEstado;
          this.onHablaAmbiente(nuevoEstado);
        }
      }
    }

    // Modo Pulsar para hablar (PTT)
    if (this.grabandoPtt) {
      this.chunksGrabacion.push(chunkOriginal);
      if (ahora - this.inicioHablaT >= CFG.vadMaxHablaMs) {
        this.detenerPtt();
      }
      return;
    }

    // Si estamos en modo PTT o esperando modelo/transcripción/anti-eco, no disparar VAD
    if (this.getModoMicro() !== 'vad' || !this.modeloListo || this.transcribiendo || enGuardiaEco) {
      if (this.grabandoVad && enGuardiaEco) {
        this.grabandoVad = false;
        this.chunksGrabacion = [];
      }
      return;
    }

    // VAD automático local
    if (!this.grabandoVad) {
      if (rms >= CFG.vadUmbralRms) {
        this.grabandoVad = true;
        this.inicioHablaT = ahora;
        this.ultimoSonidoT = ahora;
        this.chunksGrabacion = [...this.preRoll];
        this.onEstado('Escuchando voz…', 'escuchando');
      }
    } else {
      this.chunksGrabacion.push(chunkOriginal);
      if (rms >= CFG.vadUmbralRms * 0.72) {
        this.ultimoSonidoT = ahora;
      }
      const silencio = ahora - this.ultimoSonidoT;
      const duracion = ahora - this.inicioHablaT;
      if (silencio >= CFG.vadSilencioMs || duracion >= CFG.vadMaxHablaMs) {
        this.grabandoVad = false;
        const chunks = this.chunksGrabacion;
        this.chunksGrabacion = [];
        if (duracion >= CFG.vadMinHablaMs) {
          this.enviarATranscribir(chunks, 'vad');
        } else {
          this.onEstado('Micrófono activo (Whisper local).', 'listo');
        }
      }
    }
  }

  enviarATranscribir(chunks, origen) {
    if (!this.worker || !this.audioCtx) return;
    const combinado = concatenarFloat32(chunks);
    const pcm16k = remuestrearA16k(combinado, this.audioCtx.sampleRate);
    this.transcribiendo = true;
    const id = ++this.seqId;
    this.worker.postMessage(
      { tipo: 'transcribir', id, audio: pcm16k, origen },
      [pcm16k.buffer]
    );
  }
}
