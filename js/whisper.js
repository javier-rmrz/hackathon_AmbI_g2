/*
 * Señal 2: Captura de micrófono en local + VAD adaptativo + Calibración de ruido del aula
 * + Pulsar para hablar (PTT) + Detector de habla ambiente ("cuándo NO actuar").
 *
 * Todo el audio se remuestrea a 16 kHz mono en el navegador y se envía al Web Worker de Whisper.
 * Ningún dato de micrófono sale del dispositivo.
 */

import { CFG } from './config.js';

const TARGET_SR = 16000;

// Pasa a 16 kHz promediando cada tramo de muestras (filtro paso bajo sencillo).
// Tomar una muestra de cada 3 sin filtrar (48 kHz -> 16 kHz) mete ruido de aliasing
// en las sibilantes («siento», «sitio») y empeora lo que entiende Whisper.
function remuestrearA16k(samples, sampleRateOrigen) {
  if (sampleRateOrigen === TARGET_SR) return samples;
  const ratio = sampleRateOrigen / TARGET_SR;
  const nuevaLong = Math.max(1, Math.round(samples.length / ratio));
  const salida = new Float32Array(nuevaLong);
  if (ratio < 1) {
    for (let i = 0; i < nuevaLong; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, samples.length - 1);
      const frac = pos - i0;
      salida[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
    }
    return salida;
  }
  for (let i = 0; i < nuevaLong; i++) {
    const ini = Math.floor(i * ratio);
    const fin = Math.min(samples.length, Math.max(ini + 1, Math.floor((i + 1) * ratio)));
    let suma = 0;
    for (let j = ini; j < fin; j++) suma += samples[j];
    salida[i] = suma / (fin - ini);
  }
  return salida;
}

// Quita el desvío de continua y sube el volumen si la grabación es floja
// (móvil lejos de la boca, voz baja). No amplifica más de 8 veces para no subir solo ruido.
function normalizarVolumen(pcm) {
  let media = 0;
  for (let i = 0; i < pcm.length; i++) media += pcm[i];
  media /= Math.max(pcm.length, 1);
  let pico = 0;
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] -= media;
    const a = Math.abs(pcm[i]);
    if (a > pico) pico = a;
  }
  if (pico < 1e-4) return pcm;
  const ganancia = Math.min(8, 0.6 / pico);
  if (ganancia > 1) for (let i = 0; i < pcm.length; i++) pcm[i] *= ganancia;
  return pcm;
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

export function calcularUmbralesDesdeRuido(muestrasRms) {
  if (!muestrasRms || muestrasRms.length === 0) {
    return {
      ruidoBase: 0.008,
      vadUmbral: CFG.vadUmbralRms,
      hablaUmbral: CFG.hablaAmbienteUmbral,
    };
  }
  const ordenadas = [...muestrasRms].sort((a, b) => a - b);
  const p80 = ordenadas[Math.min(ordenadas.length - 1, Math.floor(ordenadas.length * 0.8))];
  const ruidoBase = Math.max(0.004, p80);
  const vadUmbral = Math.min(0.11, Math.max(0.015, ruidoBase * 2.4));
  const hablaUmbral = Math.min(0.095, Math.max(0.018, ruidoBase * 2.0));
  return { ruidoBase, vadUmbral, hablaUmbral };
}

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
    this.ultimoMsTranscripcion = 0;

    this.audioCtx = null;
    this.stream = null;
    this.sourceNode = null;
    this.processorNode = null;

    // Estado VAD + Pre-roll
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
    this.timerColaPtt = null;

    // Calibración de ruido de aula/feria
    this.calibrando = false;
    this.muestrasCalibracion = [];

    // Monitor de habla continua en el aula (real o simulado en pruebas)
    this.historialAmbiente = [];
    this.hablaAmbienteActiva = false;
    this.hablaAmbienteSimulada = false;
  }

  estaTranscribiendo() {
    return this.transcribiendo;
  }

  simularHablaAmbiente(activa) {
    this.hablaAmbienteSimulada = Boolean(activa);
    this.onHablaAmbiente(this.hayHablaAmbiente());
  }

  hayHablaAmbiente() {
    return this.hablaAmbienteSimulada || this.hablaAmbienteActiva;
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
        this.ultimoMsTranscripcion = msg.ms || 0;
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

      if (this.audioCtx.audioWorklet) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await this.audioCtx.audioWorklet.addModule(url);
          this.processorNode = new AudioWorkletNode(this.audioCtx, 'captura-pcm-processor');
          this.processorNode.port.onmessage = (ev) => this.procesarChunk(ev.data);
          this.sourceNode.connect(this.processorNode);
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
      this.onEstado(`No se pudo abrir el micrófono (${e.name}). Puedes usar teclado o el simulador.`, 'error');
      return false;
    }
  }

  desactivarMicrofono() {
    this.microActivo = false;
    if (this.timerColaPtt) { clearTimeout(this.timerColaPtt); this.timerColaPtt = null; }
    this.grabandoVad = false;
    this.grabandoPtt = false;
    this.calibrando = false;
    this.chunksGrabacion = [];
    this.preRoll = [];
    this.preRollSamples = 0;
    this.hablaAmbienteActiva = false;
    this.onHablaAmbiente(this.hablaAmbienteSimulada);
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

  // Mide 1,5 s del ruido base del aula/feria y ajusta automáticamente los umbrales de VAD y aula
  async calibrarRuidoAmbiente(duracionMs = 1500) {
    if (!this.microActivo) return null;
    this.calibrando = true;
    this.grabandoVad = false;
    this.chunksGrabacion = [];
    this.muestrasCalibracion = [];
    this.onEstado('Calibrando ruido del aula (1,5 s en silencio)…', 'cargando');

    await new Promise(r => setTimeout(r, duracionMs));

    this.calibrando = false;
    const res = calcularUmbralesDesdeRuido(this.muestrasCalibracion);
    CFG.vadUmbralRms = res.vadUmbral;
    CFG.hablaAmbienteUmbral = res.hablaUmbral;
    this.onEstado(
      `Ruido calibrado (umbral voz ${(res.vadUmbral * 100).toFixed(1)} %). Micrófono activo.`,
      this.modeloListo ? 'listo' : 'cargando'
    );
    return res;
  }

  iniciarPtt() {
    if (!this.microActivo) return false;
    if (!this.modeloListo) {
      this.onEstado('Whisper todavía se está cargando. Espera a que ponga «listo» y vuelve a intentarlo.', 'cargando');
      return false;
    }
    if (this.grabandoPtt) {
      // Volvió a pulsar justo después de soltar: se sigue con la misma grabación
      if (this.timerColaPtt) { clearTimeout(this.timerColaPtt); this.timerColaPtt = null; }
      return true;
    }
    this.grabandoVad = false;
    this.grabandoPtt = true;
    this.chunksGrabacion = [...this.preRoll];
    this.inicioHablaT = performance.now();
    this.onEstado('Grabando comando (suelta para transcribir)…', 'escuchando');
    return true;
  }

  // Al soltar el botón se graba un poco más (colaPttMs): la gente suelta justo al acabar
  // de hablar y sin esto se perdía el final («dónde me sien…»).
  detenerPtt({ inmediato = false } = {}) {
    if (!this.grabandoPtt) return;
    if (!inmediato) {
      if (!this.timerColaPtt) {
        this.timerColaPtt = setTimeout(() => {
          this.timerColaPtt = null;
          this.detenerPtt({ inmediato: true });
        }, CFG.colaPttMs);
      }
      return;
    }
    if (this.timerColaPtt) { clearTimeout(this.timerColaPtt); this.timerColaPtt = null; }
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

  procesarChunk(chunkOriginal) {
    if (!this.microActivo || !this.audioCtx) return;

    const ahora = performance.now();
    const sr = this.audioCtx.sampleRate;
    const rms = calcularRms(chunkOriginal);

    const hablandoSistema = this.estaHablandoSistema();
    if (this.prevHablandoSistema && !hablandoSistema) {
      this.finTtsT = ahora;
    }
    this.prevHablandoSistema = hablandoSistema;
    const enGuardiaEco = hablandoSistema || (ahora - this.finTtsT < CFG.pausaPostTtsMs);

    this.onNivelAudio(rms, this.grabandoVad || this.grabandoPtt);

    if (this.calibrando) {
      if (!enGuardiaEco) this.muestrasCalibracion.push(rms);
      return;
    }

    // Pre-roll (~280 ms) para no cortar la primera sílaba
    this.preRoll.push(chunkOriginal);
    this.preRollSamples += chunkOriginal.length;
    const maxPreRoll = Math.round(sr * 0.28);
    while (this.preRollSamples > maxPreRoll && this.preRoll.length > 1) {
      const viejo = this.preRoll.shift();
      this.preRollSamples -= viejo.length;
    }

    // Monitor de habla ambiente en el aula
    if (!enGuardiaEco) {
      this.historialAmbiente.push({ t: ahora, activo: rms > CFG.hablaAmbienteUmbral });
      this.historialAmbiente = this.historialAmbiente.filter(x => ahora - x.t <= CFG.hablaAmbienteVentanaMs);
      if (this.historialAmbiente.length >= 12) {
        const ratio = this.historialAmbiente.filter(x => x.activo).length / this.historialAmbiente.length;
        const nuevoEstado = ratio >= 0.60;
        if (nuevoEstado !== this.hablaAmbienteActiva) {
          this.hablaAmbienteActiva = nuevoEstado;
          this.onHablaAmbiente(this.hayHablaAmbiente());
        }
      }
    }

    // Modo Pulsar para hablar (PTT)
    if (this.grabandoPtt) {
      this.chunksGrabacion.push(chunkOriginal);
      if (ahora - this.inicioHablaT >= CFG.vadMaxHablaMs) {
        this.detenerPtt({ inmediato: true });
      }
      return;
    }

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
    const pcm16k = normalizarVolumen(remuestrearA16k(combinado, this.audioCtx.sampleRate));
    this.transcribiendo = true;
    const id = ++this.seqId;
    this.worker.postMessage(
      { tipo: 'transcribir', id, audio: pcm16k, origen },
      [pcm16k.buffer]
    );
  }
}
