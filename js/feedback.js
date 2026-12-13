/*
 * Respuesta perceptible multimodal (Rol Interacción — Martín):
 *   1. Voz corta por auricular (Web Speech API, priorizando voces locales)
 *   2. Faro sonoro estéreo 3D (StereoPannerNode) para orientar sin tapar el entorno
 *   3. Tonos suaves / earcons diferenciados (Web Audio API)
 *   4. Salida limpia para lector de pantalla y línea Braille de 40 celdas (aria-live sin spam)
 *   5. Modo Aula (discreto / Braille sin voz) + auto-silencio cuando alguien habla en clase
 *   6. Trazabilidad de decisiones («¿por qué actuó / calló?»)
 */

import { aBrailleUnicode, ajustar40Celdas, CELDAS_BRAILLE } from './braille.js';

export class GestorFeedback {
  constructor({
    elEstado,
    elMensaje,
    elBraille,
    elBrailleDots,
    elBrailleCount,
    elMotivo,
    selVoz,
    getPrefs,
    hayHablaAmbiente,
  }) {
    this.elEstado = elEstado;
    this.elMensaje = elMensaje;
    this.elBraille = elBraille;
    this.elBrailleDots = elBrailleDots;
    this.elBrailleCount = elBrailleCount;
    this.elMotivo = elMotivo;
    this.selVoz = selVoz;
    this.getPrefs = getPrefs;
    this.hayHablaAmbiente = hayHablaAmbiente || (() => false);

    this.vozEs = null;
    this.ultimoEstadoTexto = '';
    this.ultimaFrase = '';
    this.ultimaDecision = 'Aún no se ha tomado ninguna decisión.';
    this.hablando = false;
    this.prioridadHablando = -1;
    this.audioCtx = null;

    if ('speechSynthesis' in window) {
      this.cargarVoces();
      window.speechSynthesis.onvoiceschanged = () => this.cargarVoces();
    }
  }

  asegurarAudioCtx() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.audioCtx) this.audioCtx = new AudioCtx();
    if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
    return this.audioCtx;
  }

  cargarVoces() {
    const todas = window.speechSynthesis.getVoices();
    const vocesEs = todas.filter(v => v.lang.toLowerCase().startsWith('es'));
    vocesEs.sort((a, b) => Number(b.localService) - Number(a.localService));

    const prefs = this.getPrefs();
    this.selVoz.innerHTML = '';
    for (const v of vocesEs) {
      const op = document.createElement('option');
      op.value = v.name;
      op.textContent = `${v.name} (${v.lang})${v.localService ? ' · local' : ' · en línea'}`;
      this.selVoz.appendChild(op);
    }

    this.vozEs =
      vocesEs.find(v => v.name === prefs.voz) ||
      vocesEs.find(v => v.lang === 'es-ES' && v.localService) ||
      vocesEs.find(v => v.localService) ||
      vocesEs[0] ||
      null;

    if (this.vozEs) {
      this.selVoz.value = this.vozEs.name;
    }
  }

  seleccionarVozPorNombre(nombre) {
    const v = window.speechSynthesis.getVoices().find(x => x.name === nombre);
    if (v) this.vozEs = v;
  }

  estaHablando() {
    if (this.hablando) return true;
    return ('speechSynthesis' in window) && window.speechSynthesis.speaking;
  }

  silenciarVoz() {
    this.hablando = false;
    this.prioridadHablando = -1;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  // Solo actualiza aria-live="polite" cuando el texto semántico realmente cambia (cero spam)
  actualizarEstado(texto) {
    const nuevo = 'Estado: ' + texto;
    if (nuevo === this.ultimoEstadoTexto) return;
    this.ultimoEstadoTexto = nuevo;
    this.elEstado.textContent = nuevo;
  }

  registrarMotivo(motivo) {
    if (!motivo) return;
    this.ultimaDecision = motivo;
    if (this.elMotivo) {
      this.elMotivo.textContent = motivo;
    }
  }

  actualizarVistaBraille(textoParaBraille) {
    const limpio = String(textoParaBraille || '').trim();
    if (this.elBraille) {
      this.elBraille.textContent = limpio;
    }
    if (this.elBrailleDots) {
      this.elBrailleDots.textContent = aBrailleUnicode(limpio, CELDAS_BRAILLE);
    }
    if (this.elBrailleCount) {
      const n = limpio.length;
      this.elBrailleCount.textContent = `${n}/${CELDAS_BRAILLE} celdas`;
      this.elBrailleCount.className = n <= CELDAS_BRAILLE ? 'braille-count ok' : 'braille-count warn';
    }
  }

  mostrarMensajeSilencioso(texto, tipo = 'ok', textoBraille = null) {
    this.ultimaFrase = texto;
    const prefs = this.getPrefs();
    const usarCompacto = prefs.modoSalida === 'aula' && prefs.brailleCompacto && textoBraille;
    const salidaAccesible = usarCompacto ? ajustar40Celdas(textoBraille) : texto;

    this.elMensaje.textContent = salidaAccesible;
    this.elMensaje.className = 'mensaje' + (
      tipo === 'duda' ? ' duda'
      : tipo === 'aviso' ? ' aviso'
      : tipo === 'confirmar' ? ' confirmar'
      : ''
    );
    this.actualizarVistaBraille(textoBraille ? ajustar40Celdas(textoBraille) : salidaAccesible);
  }

  // Tonos breves no intrusivos con Web Audio API (earcons)
  tocarTono(tipo) {
    const prefs = this.getPrefs();
    if (!prefs.tonos) return;
    try {
      const ctx = this.asegurarAudioCtx();
      if (!ctx) return;

      const now = ctx.currentTime;
      const nota = (freq, inicio, dur, vol = 0.08, onda = 'sine') => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = onda;
        osc.frequency.setValueAtTime(freq, now + inicio);
        gain.gain.setValueAtTime(0.001, now + inicio);
        gain.gain.exponentialRampToValueAtTime(vol, now + inicio + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + inicio + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + inicio);
        osc.stop(now + inicio + dur + 0.02);
      };

      if (tipo === 'escuchando') {
        nota(660, 0, 0.07, 0.05);
      } else if (tipo === 'encontrado') {
        nota(523.25, 0, 0.09, 0.07);
        nota(659.25, 0.09, 0.12, 0.07);
      } else if (tipo === 'llegada') {
        nota(523.25, 0, 0.08, 0.07);
        nota(659.25, 0.08, 0.08, 0.07);
        nota(783.99, 0.16, 0.16, 0.08);
      } else if (tipo === 'despejado') {
        nota(440, 0, 0.07, 0.06);
        nota(587.33, 0.08, 0.10, 0.06);
      } else if (tipo === 'aviso') {
        nota(280, 0, 0.12, 0.10, 'triangle');
        nota(220, 0.14, 0.16, 0.10, 'triangle');
      } else if (tipo === 'duda' || tipo === 'error') {
        nota(392, 0, 0.10, 0.06);
        nota(330, 0.11, 0.12, 0.06);
      } else {
        nota(587.33, 0, 0.07, 0.05);
      }
    } catch {
      // Ignorar si el navegador bloquea audio antes de la primera interacción
    }
  }

  // Faro sonoro estéreo 3D: orienta hacia el asiento en auriculares sin tapar el aula
  tocarFaroEstereo(angulo, distancia) {
    const prefs = this.getPrefs();
    if (!prefs.faroEstereo || prefs.modoSalida === 'aula' || this.estaHablando()) return;
    if (prefs.autoSilencioAula && this.hayHablaAmbiente()) return;

    try {
      const ctx = this.asegurarAudioCtx();
      if (!ctx) return;

      const panVal = Math.max(-1, Math.min(1, angulo / 32));
      const centrado = Math.abs(angulo) < 8;
      const prox = Math.max(0, Math.min(1, 1 - (distancia - 0.8) / 4.5));
      const freq = centrado ? 540 + prox * 120 : 370 + prox * 70;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = centrado ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(centrado ? 0.055 : 0.045, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

      osc.connect(gain);
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(panVal, now);
        gain.connect(panner);
        panner.connect(ctx.destination);
      } else {
        gain.connect(ctx.destination);
      }

      osc.start(now);
      osc.stop(now + 0.13);
    } catch {
      // Silencio seguro si no hay interacción previa
    }
  }

  vibrar(patron) {
    const prefs = this.getPrefs();
    if (!prefs.vibrar || !navigator.vibrate) return;
    navigator.vibrate(patron);
  }

  /*
   * Anuncia un mensaje por el canal adecuado al perfil y contexto:
   * - prioridad: 'baja' (recordatorio) | 'normal' | 'alta' | 'critica' (obstáculo)
   * - Si estamos en Modo Aula => NO habla por voz, usa Braille (<=40 celdas) + vibración + tono suave.
   * - Si autoSilencioAula está activo y hay habla continua en clase => suprime voz en prioridad baja.
   */
  anunciar(texto, {
    tipo = 'ok',
    prioridad = 'normal',
    earcon = null,
    forzarVoz = false,
    brailleCorto = null,
    motivo = null,
  } = {}) {
    const prefs = this.getPrefs();
    this.mostrarMensajeSilencioso(texto, tipo, brailleCorto);

    if (tipo === 'aviso' || prioridad === 'critica') {
      this.vibrar([240, 80, 240]);
    } else if (tipo === 'duda') {
      this.vibrar([90, 70, 90]);
    } else if (earcon === 'llegada') {
      this.vibrar([100, 60, 100, 60, 180]);
    } else {
      this.vibrar([110]);
    }

    if (earcon) {
      this.tocarTono(earcon);
    }

    const modoAula = prefs.modoSalida === 'aula' && !forzarVoz;
    const silencioPorHablaClase =
      !forzarVoz &&
      prefs.autoSilencioAula &&
      prioridad === 'baja' &&
      this.hayHablaAmbiente();

    if (modoAula) {
      this.actualizarEstado('Modo aula (silencioso): indicación enviada a línea braille y vibración.');
      this.registrarMotivo(motivo || 'Modo aula activo: no hablo en voz alta para no interrumpir la clase; texto enviado a línea Braille.');
      return { hablado: false, motivoSilencio: 'modo_aula' };
    }

    if (silencioPorHablaClase) {
      this.actualizarEstado('Habla detectada en el aula: recordatorio solo por braille y vibración.');
      this.registrarMotivo('No hablé en el recordatorio porque detecté habla continua en el aula; lo envié solo a línea Braille y vibración.');
      return { hablado: false, motivoSilencio: 'habla_ambiente' };
    }

    if (motivo) {
      this.registrarMotivo(motivo);
    }

    if ('speechSynthesis' in window) {
      // Un aviso menos importante no corta al que se está diciendo (p. ej. un «Sigue…» no corta
      // un «Para, hay una silla en el camino»): queda en pantalla y en Braille, pero no se habla.
      const RANGO = { baja: 0, normal: 1, alta: 2, critica: 3 };
      const rango = RANGO[prioridad] ?? 1;
      const ocupado = this.estaHablando();
      if (ocupado && !forzarVoz && rango < this.prioridadHablando) {
        return { hablado: false, motivoSilencio: 'hablando_algo_mas_importante' };
      }
      // Chrome a veces se «traga» la frase si se cancela justo antes de hablar sin que haya nada sonando
      if (ocupado || window.speechSynthesis.pending) window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(texto);
      u.lang = 'es-ES';
      if (this.vozEs) u.voice = this.vozEs;
      u.rate = Number(prefs.velocidad) || 1.25;
      u.pitch = Number(prefs.tono) || 1.0;
      u.volume = 0.9;
      this.hablando = true;
      this.prioridadHablando = rango;
      // Solo la frase actual puede marcar el fin (la cancelada también avisa al terminar)
      const fin = () => {
        if (this.uttActual === u) { this.hablando = false; this.prioridadHablando = -1; }
      };
      this.uttActual = u;
      u.onend = fin;
      u.onerror = fin;
      window.speechSynthesis.speak(u);
      return { hablado: true };
    }

    return { hablado: false, motivoSilencio: 'sin_tts' };
  }
}
