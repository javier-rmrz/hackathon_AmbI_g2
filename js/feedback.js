/*
 * Respuesta perceptible multimodal (Rol Interacción — Martín):
 *   1. Voz corta por auricular (Web Speech API, priorizando voces locales)
 *   2. Tonos suaves / earcons (Web Audio API) que no tapan sonidos del entorno
 *   3. Salida limpia para lector de pantalla y línea braille (aria-live sin spam)
 *   4. Vibración diferenciada por tipo de aviso
 *   5. Modo Aula (discreto / Braille sin voz) + auto-silencio cuando alguien habla en clase
 */

export class GestorFeedback {
  constructor({ elEstado, elMensaje, elBraille, selVoz, getPrefs, hayHablaAmbiente }) {
    this.elEstado = elEstado;
    this.elMensaje = elMensaje;
    this.elBraille = elBraille;
    this.selVoz = selVoz;
    this.getPrefs = getPrefs;
    this.hayHablaAmbiente = hayHablaAmbiente || (() => false);

    this.vozEs = null;
    this.ultimoEstadoTexto = '';
    this.ultimaFrase = '';
    this.hablando = false;
    this.audioCtx = null;

    if ('speechSynthesis' in window) {
      this.cargarVoces();
      window.speechSynthesis.onvoiceschanged = () => this.cargarVoces();
    }
  }

  cargarVoces() {
    const todas = window.speechSynthesis.getVoices();
    const vocesEs = todas.filter(v => v.lang.toLowerCase().startsWith('es'));
    // Ordenar poniendo primero las voces locales (privacidad / latencia cero)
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
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  // Solo actualiza aria-live="polite" cuando el texto semántico realmente cambia (cero spam a 6 Hz)
  actualizarEstado(texto) {
    const nuevo = 'Estado: ' + texto;
    if (nuevo === this.ultimoEstadoTexto) return;
    this.ultimoEstadoTexto = nuevo;
    this.elEstado.textContent = nuevo;
  }

  mostrarMensajeSilencioso(texto, tipo = 'ok') {
    this.ultimaFrase = texto;
    this.elMensaje.textContent = texto;
    this.elMensaje.className = 'mensaje' + (tipo === 'duda' ? ' duda' : tipo === 'aviso' ? ' aviso' : '');
    if (this.elBraille) {
      this.elBraille.textContent = texto;
    }
  }

  // Tonos breves no intrusivos con Web Audio API (earcons)
  tocarTono(tipo) {
    const prefs = this.getPrefs();
    if (!prefs.tonos) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!this.audioCtx) this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume();

      const now = this.audioCtx.currentTime;
      const nota = (freq, inicio, dur, vol = 0.08, onda = 'sine') => {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = onda;
        osc.frequency.setValueAtTime(freq, now + inicio);
        gain.gain.setValueAtTime(0.001, now + inicio);
        gain.gain.exponentialRampToValueAtTime(vol, now + inicio + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + inicio + dur);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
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

  vibrar(patron) {
    const prefs = this.getPrefs();
    if (!prefs.vibrar || !navigator.vibrate) return;
    navigator.vibrate(patron);
  }

  /*
   * Anuncia un mensaje por el canal adecuado al perfil y contexto:
   * - prioridad: 'baja' (recordatorio) | 'normal' | 'alta' | 'critica' (obstáculo)
   * - Si estamos en Modo Aula (discreto/braille) => NO habla por voz, usa Braille (aria-live) + vibración + tono suave.
   * - Si autoSilencioAula está activo y hay habla continua en el aula => suprime voz en avisos de prioridad baja.
   */
  anunciar(texto, { tipo = 'ok', prioridad = 'normal', earcon = null, forzarVoz = false } = {}) {
    const prefs = this.getPrefs();
    this.mostrarMensajeSilencioso(texto, tipo);

    // Patrón háptico diferenciado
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

    // Decidir si debemos hablar o callar ("cuándo NO actuar" / modo aula)
    const modoAula = prefs.modoSalida === 'aula' && !forzarVoz;
    const silencioPorHablaClase =
      !forzarVoz &&
      prefs.autoSilencioAula &&
      prioridad === 'baja' &&
      this.hayHablaAmbiente();

    if (modoAula) {
      this.actualizarEstado('Modo aula (silencioso): indicación enviada a línea braille y vibración.');
      return { hablado: false, motivoSilencio: 'modo_aula' };
    }

    if (silencioPorHablaClase) {
      this.actualizarEstado('Habla detectada en el aula: recordatorio solo por braille y vibración.');
      return { hablado: false, motivoSilencio: 'habla_ambiente' };
    }

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(texto);
      u.lang = 'es-ES';
      if (this.vozEs) u.voice = this.vozEs;
      u.rate = Number(prefs.velocidad) || 1.25;
      u.pitch = Number(prefs.tono) || 1.0;
      u.volume = 0.9;
      this.hablando = true;
      u.onend = () => { this.hablando = false; };
      u.onerror = () => { this.hablando = false; };
      window.speechSynthesis.speak(u);
      return { hablado: true };
    }

    return { hablado: false, motivoSilencio: 'sin_tts' };
  }
}
