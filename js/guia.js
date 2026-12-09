/*
 * Motor de guiado, fusión multimodal y nivel avanzado (confirmación, deshacer y "cuándo no actuar").
 *
 * Máquina de estados explícita:
 *   inactivo -> listo -> buscando -> confirmando (opcional) -> guiando -> llegado / pausa
 */

import { CFG } from './config.js';
import {
  direccion,
  pasos,
  esMismoAsiento,
  estaDescartado,
  esEstable,
  obstaculoEnCamino,
} from './perception.js';

export class MotorGuia {
  constructor({ feedback, getPrefs, onEstadoCambio, onEscenaLog }) {
    this.feedback = feedback;
    this.getPrefs = getPrefs;
    this.onEstadoCambio = onEstadoCambio || (() => {});
    this.onEscenaLog = onEscenaLog || (() => {});

    this.fase = 'inactivo';       // inactivo | listo | buscando | confirmando | guiando | llegado | pausa
    this.objetivo = null;
    this.ultimoVistoT = 0;
    this.ultimoAvisoT = 0;
    this.ultimoObstaculoClave = null;
    this.ultimoObstaculoT = 0;
    this.inicioBusquedaT = 0;
    this.avisoBuscandoDado = false;
    this.framesOcupado = 0;
    this.framesOscuro = 0;
    this.avisoOscuroDado = false;
    this.estadoObjetivoPrevio = null;

    this.historial = [];          // [{t, libres, candidatos}]
    this.descartados = [];        // [{cx, cy, bbox, t}]
    this.ultimaEscena = null;
    this.modoFoto = false;
  }

  setFase(nuevaFase, descripcionEstado) {
    this.fase = nuevaFase;
    if (descripcionEstado) {
      this.feedback.actualizarEstado(descripcionEstado);
    }
    this.onEstadoCambio(nuevaFase, this.objetivo);
  }

  reiniciarHistorial(modoFoto = false) {
    this.historial = [];
    this.descartados = [];
    this.modoFoto = modoFoto;
    this.framesOcupado = 0;
    this.framesOscuro = 0;
    this.avisoOscuroDado = false;
  }

  limpiarDescartados(ahora) {
    this.descartados = this.descartados.filter(d => ahora - d.t < CFG.ttlDescartadoMs);
  }

  registrarFrame(esc, ahora) {
    this.ultimaEscena = esc;
    this.limpiarDescartados(ahora);

    // En modo foto (imagen estática) rellenamos la ventana de estabilidad de una vez
    if (this.modoFoto) {
      this.historial = [];
      for (let i = 0; i < CFG.minFramesEstable; i++) {
        this.historial.push({ t: ahora - i * 100, libres: esc.libres, candidatos: esc.candidatos });
      }
    } else {
      this.historial.push({ t: ahora, libres: esc.libres, candidatos: esc.candidatos });
      this.historial = this.historial.filter(f => ahora - f.t <= CFG.ventanaEstableMs * 2);
    }

    // Control de cámara tapada / escena demasiado oscura (estado perceptible)
    if (esc.oscura && !this.modoFoto) {
      this.framesOscuro++;
      if (this.framesOscuro >= CFG.framesOscuroConfirm && !this.avisoOscuroDado) {
        this.avisoOscuroDado = true;
        this.feedback.actualizarEstado('Cámara demasiado oscura o tapada.');
        if (this.fase === 'buscando' || this.fase === 'guiando') {
          this.feedback.anunciar(
            'La cámara está muy oscura o tapada. No puedo ver los asientos.',
            { tipo: 'aviso', prioridad: 'alta', earcon: 'error' }
          );
        }
      }
      return;
    } else if (!esc.oscura && this.avisoOscuroDado) {
      this.framesOscuro = 0;
      this.avisoOscuroDado = false;
      this.feedback.actualizarEstado('Visibilidad recuperada.');
    } else if (!esc.oscura) {
      this.framesOscuro = 0;
    }

    // Ejecutar paso de guiado si estamos buscando o guiando
    if (this.fase === 'buscando' || this.fase === 'guiando') {
      this.pasoGuiado(esc, ahora);
    } else if (this.fase === 'confirmando' && this.objetivo) {
      this.vigilarObjetivoEnConfirmacion(esc, ahora);
    }
  }

  elegirAsiento(esc, ahora) {
    const noDescartado = (a) => !estaDescartado(a, this.descartados, esc.W, ahora);
    const estable = (a, soloSeguro) => this.modoFoto || esEstable(a, this.historial, esc.W, ahora, soloSeguro);

    // 1) Preferir siempre asientos claramente libres y estables
    const seguros = esc.libres
      .filter(a => noDescartado(a) && estable(a, true))
      .sort((a, b) => a.distancia - b.distancia);
    if (seguros.length > 0) return seguros[0];

    // 2) Solo si no hay ninguno seguro, ofrecer uno dudoso (avisando "no estoy seguro")
    const dudosos = esc.dudosos
      .filter(a => noDescartado(a) && estable(a, false))
      .sort((a, b) => a.distancia - b.distancia);
    return dudosos[0] || null;
  }

  fraseAsiento(a) {
    const dir = direccion(a.angulo);
    const dist = pasos(a.distancia);
    if (a.estado === 'dudoso') {
      const detalle = a.motivo === 'objeto encima' ? 'Parece tener algo encima. ' : '';
      return `Posible sitio libre ${dir}, ${dist}. ${detalle}No estoy seguro.`;
    }
    return `Sitio libre ${dir}, ${dist}.`;
  }

  // Inicia una nueva búsqueda (limpia descartados si el usuario empieza de cero)
  iniciarBusqueda({ limpiarDescartados = false, silenciosoInicio = false } = {}) {
    if (!this.ultimaEscena && this.fase === 'inactivo') {
      this.feedback.anunciar('Primero activa la cámara o carga una foto.', { tipo: 'duda', prioridad: 'alta', earcon: 'error' });
      return;
    }
    const ahora = performance.now();
    if (limpiarDescartados) this.descartados = [];

    this.objetivo = null;
    this.ultimoObstaculoClave = null;
    this.framesOcupado = 0;
    this.inicioBusquedaT = ahora;
    this.avisoBuscandoDado = false;
    this.ultimoAvisoT = 0;

    this.setFase('buscando', 'Buscando el asiento libre más cercano…');

    // Si ya tenemos escena y candidato estable, anunciarlo ya sin cortar un "Buscando sitio" a medias
    if (this.ultimaEscena) {
      const candidato = this.elegirAsiento(this.ultimaEscena, ahora);
      if (candidato) {
        this.proponerOGuiar(candidato, this.ultimaEscena, ahora);
        return;
      }
    }

    if (!silenciosoInicio) {
      this.avisoBuscandoDado = true;
      this.feedback.anunciar('Buscando sitio libre.', { tipo: 'ok', prioridad: 'normal', earcon: 'ok' });
    }
  }

  proponerOGuiar(asiento, esc, ahora) {
    const prefs = this.getPrefs();
    this.objetivo = asiento;
    this.ultimoVistoT = ahora;
    this.estadoObjetivoPrevio = asiento.estado;
    this.framesOcupado = 0;
    this.ultimoObstaculoClave = null;

    const obs = obstaculoEnCamino(esc, asiento);
    const avisoObs = obs ? ` Cuidado, hay ${obs.nombre} en el camino: ve ${obs.rodear}.` : '';
    const tipo = asiento.estado === 'dudoso' ? 'duda' : 'ok';

    if (prefs.autonomia === 'confirmar') {
      this.setFase('confirmando', 'Asiento propuesto. Esperando confirmación (di sí, otro o calla).');
      this.feedback.anunciar(
        `${this.fraseAsiento(asiento)}${avisoObs} ¿Te guío a ese sitio? Di sí, otro o calla.`,
        { tipo, prioridad: 'alta', earcon: 'encontrado' }
      );
      this.ultimoObstaculoClave = obs ? obs.clave : null;
      this.ultimoObstaculoT = ahora;
      this.ultimoAvisoT = ahora;
      return;
    }

    // Modo guiado directo
    this.empezarGuiadoActivo(asiento, esc, ahora, true);
  }

  empezarGuiadoActivo(asiento, esc, ahora, incluirFraseAsiento = false) {
    this.objetivo = asiento;
    this.ultimoVistoT = ahora;
    this.estadoObjetivoPrevio = asiento.estado;
    this.framesOcupado = 0;
    this.setFase('guiando', `Guiando hacia asiento (${direccion(asiento.angulo)}, ${pasos(asiento.distancia)}).`);

    const obs = esc ? obstaculoEnCamino(esc, asiento) : null;
    const tipo = asiento.estado === 'dudoso' ? 'duda' : 'ok';

    if (incluirFraseAsiento) {
      const avisoObs = obs ? ` Cuidado, hay ${obs.nombre} en el camino: ve ${obs.rodear}.` : '';
      this.feedback.anunciar(this.fraseAsiento(asiento) + avisoObs, { tipo, prioridad: 'alta', earcon: 'encontrado' });
    } else {
      const prefijo = asiento.estado === 'dudoso' ? 'Guiando al sitio dudoso, compruébalo al llegar: ' : 'Te guío: ';
      const avisoObs = obs ? ` Cuidado, hay ${obs.nombre} en el camino: ve ${obs.rodear}.` : '';
      this.feedback.anunciar(
        `${prefijo}${direccion(asiento.angulo)}, ${pasos(asiento.distancia)}.${avisoObs}`,
        { tipo, prioridad: 'alta', earcon: 'ok' }
      );
    }

    this.ultimoObstaculoClave = obs ? obs.clave : null;
    this.ultimoObstaculoT = ahora;
    this.ultimoAvisoT = ahora;
  }

  confirmarObjetivo() {
    if (this.fase !== 'confirmando' || !this.objetivo) {
      if (this.fase === 'listo' || this.fase === 'pausa' || this.fase === 'llegado') {
        this.iniciarBusqueda();
      } else {
        this.feedback.anunciar('No hay ningún asiento pendiente de confirmar.', { tipo: 'duda', prioridad: 'normal' });
      }
      return;
    }
    this.empezarGuiadoActivo(this.objetivo, this.ultimaEscena, performance.now(), false);
  }

  // Nivel Avanzado: DESHACER / RECHAZAR ASIENTO ("otro sitio", "ese no", "deshacer")
  descartarYBuscarOtro() {
    const ahora = performance.now();
    if (this.objetivo) {
      this.descartados.push({
        cx: this.objetivo.cx,
        cy: this.objetivo.cy,
        bbox: [...this.objetivo.bbox],
        t: ahora,
      });
      this.onEscenaLog('Asiento actual descartado por el usuario (deshacer).');
      this.objetivo = null;
      this.setFase('buscando', 'Sitio descartado. Buscando el siguiente asiento libre…');

      if (this.ultimaEscena) {
        const siguiente = this.elegirAsiento(this.ultimaEscena, ahora);
        if (siguiente) {
          this.proponerOGuiar(siguiente, this.ultimaEscena, ahora);
          return;
        }
      }
      this.feedback.anunciar(
        'Descartado. No veo otro sitio libre ahora mismo; gira despacio a un lado.',
        { tipo: 'duda', prioridad: 'alta', earcon: 'duda' }
      );
      this.ultimoAvisoT = ahora;
      return;
    }

    // Si no había objetivo activo, simplemente busca otro
    this.iniciarBusqueda();
  }

  repetirUltimaIndicacion() {
    const ahora = performance.now();
    if ((this.fase === 'guiando' || this.fase === 'confirmando') && this.objetivo) {
      const a = this.objetivo;
      const sufijo = this.fase === 'confirmando' ? ' Di sí para guiarte u otro para cambiar.' : '';
      this.feedback.anunciar(this.fraseAsiento(a) + sufijo, {
        tipo: a.estado === 'dudoso' ? 'duda' : 'ok',
        prioridad: 'alta',
      });
      this.ultimoAvisoT = ahora;
      return;
    }
    this.iniciarBusqueda();
  }

  describirEntorno() {
    if (!this.ultimaEscena) {
      this.feedback.anunciar('La cámara aún no está activa.', { tipo: 'duda', prioridad: 'alta' });
      return;
    }
    const esc = this.ultimaEscena;
    const libres = esc.libres.length;
    const dudosos = esc.dudosos.length;
    const ocupados = esc.ocupados.length;
    const partes = [];
    partes.push(libres === 1 ? '1 sitio libre' : `${libres} sitios libres`);
    if (dudosos > 0) partes.push(dudosos === 1 ? '1 dudoso' : `${dudosos} dudosos`);
    partes.push(ocupados === 1 ? '1 ocupado' : `${ocupados} ocupados`);
    const desc = `Veo ${partes.join(', ')}.`;
    this.feedback.anunciar(desc, { tipo: libres > 0 ? 'ok' : 'duda', prioridad: 'alta', earcon: 'ok' });
  }

  callar() {
    this.feedback.silenciarVoz();
    this.objetivo = null;
    this.framesOcupado = 0;
    this.ultimoObstaculoClave = null;
    const enMarcha = this.fase !== 'inactivo';
    this.setFase(
      enMarcha ? 'pausa' : 'inactivo',
      enMarcha ? 'En pausa. Di «¿dónde me siento?» o pulsa Buscar sitio.' : 'Cámara apagada.'
    );
    this.feedback.mostrarMensajeSilencioso('En pausa. Listo cuando me llames.');
  }

  vigilarObjetivoEnConfirmacion(esc, ahora) {
    const o = this.objetivo;
    const ocupadoAhora = esc.ocupados.find(a => esMismoAsiento(a, o, esc.W));
    if (ocupadoAhora) {
      this.framesOcupado++;
      if (this.framesOcupado >= CFG.framesOcupadoConfirm) {
        this.feedback.anunciar('Ese sitio se acaba de ocupar. Te busco otro.', {
          tipo: 'aviso', prioridad: 'alta', earcon: 'aviso',
        });
        this.objetivo = null;
        this.framesOcupado = 0;
        this.setFase('buscando', 'Asiento ocupado durante la confirmación. Buscando otro…');
        this.inicioBusquedaT = ahora;
      }
      return;
    }
    this.framesOcupado = 0;
    const actualizado = esc.candidatos.find(a => esMismoAsiento(a, o, esc.W));
    if (actualizado) {
      this.objetivo = actualizado;
      this.ultimoVistoT = ahora;
    }
  }

  pasoGuiado(esc, ahora) {
    // 1) Sin objetivo: buscar candidato estable
    if (!this.objetivo) {
      const a = this.elegirAsiento(esc, ahora);
      if (a) {
        this.proponerOGuiar(a, esc, ahora);
      } else {
        if (!this.avisoBuscandoDado && (ahora - this.inicioBusquedaT > CFG.retardoBuscandoMs)) {
          this.avisoBuscandoDado = true;
          this.feedback.anunciar('Buscando sitio libre.', { tipo: 'ok', prioridad: 'normal' });
        } else if (ahora - this.inicioBusquedaT > 3200 && ahora - this.ultimoAvisoT > CFG.intervaloSinSitioMs) {
          const extra = this.descartados.length > 0 ? ' (o di «reiniciar» para volver a considerar sitios descartados)' : '';
          this.feedback.anunciar(
            `No veo sitios libres estables. Gira despacio a un lado y vuelvo a mirar${extra}.`,
            { tipo: 'duda', prioridad: 'normal', earcon: 'duda' }
          );
          this.ultimoAvisoT = ahora;
        }
      }
      return;
    }

    // 2) Con objetivo: seguirlo
    const o = this.objetivo;
    const ocupadoAhora = esc.ocupados.find(a => esMismoAsiento(a, o, esc.W));
    const sigueCandidato = esc.candidatos
      .filter(a => esMismoAsiento(a, o, esc.W))
      .sort((a, b) => Math.abs(a.cx - o.cx) - Math.abs(b.cx - o.cx))[0];

    if (ocupadoAhora) {
      this.framesOcupado++;
      if (this.framesOcupado >= CFG.framesOcupadoConfirm) {
        this.feedback.anunciar('Ese sitio se ha ocupado. Te busco otro.', {
          tipo: 'aviso', prioridad: 'alta', earcon: 'aviso',
        });
        this.objetivo = null;
        this.framesOcupado = 0;
        this.inicioBusquedaT = ahora;
        this.avisoBuscandoDado = true;
        this.setFase('buscando', 'Asiento ocupado. Recalculando otro asiento libre…');
      }
      return;
    }
    this.framesOcupado = 0;

    if (!sigueCandidato) {
      if (ahora - this.ultimoVistoT > CFG.perdidaObjetivoMs) {
        // Si estábamos muy cerca y la silla tocaba el borde inferior, lo más probable es que hayamos llegado
        if (o.distancia <= CFG.distanciaLlegadaClipM && o.tocaBordeInferior) {
          this.feedback.anunciar(
            'Deberías estar junto al asiento. Compruébalo con la mano o el bastón.',
            { tipo: 'ok', prioridad: 'alta', earcon: 'llegada' }
          );
          this.objetivo = null;
          this.setFase('llegado', 'Llegada probable al asiento. Di «otra vez» si necesitas buscar otro.');
          return;
        }

        this.feedback.anunciar('He perdido de vista el sitio. Te busco otro.', {
          tipo: 'duda', prioridad: 'alta', earcon: 'duda',
        });
        this.objetivo = null;
        this.inicioBusquedaT = ahora;
        this.avisoBuscandoDado = true;
        this.setFase('buscando', 'Objetivo perdido. Buscando de nuevo…');
      }
      return;
    }

    // Actualizar seguimiento
    const cambioADudoso = this.estadoObjetivoPrevio === 'libre' && sigueCandidato.estado === 'dudoso';
    this.objetivo = sigueCandidato;
    this.ultimoVistoT = ahora;
    this.estadoObjetivoPrevio = sigueCandidato.estado;

    // Comprobar llegada
    if (sigueCandidato.distancia <= CFG.distanciaLlegadaM) {
      const cautela = sigueCandidato.estado === 'dudoso'
        ? 'No estoy seguro de que esté despejado; compruébalo con la mano o el bastón.'
        : 'Compruébalo con la mano o el bastón.';
      this.feedback.anunciar(`Has llegado. El asiento está justo delante de ti. ${cautela}`, {
        tipo: sigueCandidato.estado === 'dudoso' ? 'duda' : 'ok',
        prioridad: 'alta',
        earcon: 'llegada',
      });
      this.objetivo = null;
      this.setFase('llegado', 'Asiento alcanzado.');
      return;
    }

    // Regla #1 de la ficha: si pasó a dudoso, avisar explícitamente (nunca afirmar que está libre)
    if (cambioADudoso) {
      this.feedback.anunciar(
        `Cuidado, ya no estoy seguro de que el sitio ${direccion(sigueCandidato.angulo)} esté libre. Di «otro» si prefieres cambiar.`,
        { tipo: 'duda', prioridad: 'alta', earcon: 'duda' }
      );
      this.ultimoAvisoT = ahora;
      return;
    }

    // Comprobar obstáculos en el corredor (actualiza si cambia obstáculo O lado de rodeo)
    const obs = obstaculoEnCamino(esc, sigueCandidato);
    if (obs) {
      const cambioObs = obs.clave !== this.ultimoObstaculoClave;
      const pasoCooldown = (ahora - this.ultimoObstaculoT) > CFG.cooldownObstaculoMs;
      if (cambioObs && pasoCooldown) {
        this.feedback.anunciar(`Para. Hay ${obs.nombre} en el camino: ve ${obs.rodear}.`, {
          tipo: 'aviso', prioridad: 'critica', earcon: 'aviso',
        });
        this.ultimoObstaculoClave = obs.clave;
        this.ultimoObstaculoT = ahora;
        this.ultimoAvisoT = ahora;
        return;
      }
    } else {
      this.ultimoObstaculoClave = null;
    }

    // Recordatorio periódico (respetando "cuándo NO actuar" si hay habla continua en clase)
    if (!this.modoFoto && (ahora - this.ultimoAvisoT > CFG.intervaloRecordatorioMs)) {
      const esDudoso = sigueCandidato.estado === 'dudoso';
      const texto = esDudoso
        ? `Sigue hacia posible sitio ${direccion(sigueCandidato.angulo)}, ${pasos(sigueCandidato.distancia)}. No estoy seguro.`
        : `Sigue: ${direccion(sigueCandidato.angulo)}, ${pasos(sigueCandidato.distancia)}.`;
      this.feedback.anunciar(texto, {
        tipo: esDudoso ? 'duda' : 'ok',
        prioridad: 'baja', // susceptible de suprimirse por auto-silencio de aula
      });
      this.ultimoAvisoT = ahora;
    }
  }

  // Intérprete tolerante de comandos transcritos por Whisper (español)
  procesarComando(textoBruto, origen = 'voz', onCambioModo = null) {
    const limpio = String(textoBruto || '').trim();
    if (!limpio) return { accion: 'vacio' };

    const t = limpio
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[¿?¡!.,;:()\[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!t || t.length < 2) return { accion: 'ruido' };

    this.onEscenaLog(`[${origen}] «${limpio}»`);

    // 1) Parar / Callar (máxima prioridad)
    if (/\b(calla|callate|para|detente|silencio|stop|cancela|cancelar|basta|salir)\b/.test(t)) {
      this.callar();
      return { accion: 'callar', texto: limpio };
    }

    // 2) Cambio de modo de salida (Modo Aula / Braille vs Modo Voz)
    if (/\b(modo clase|modo aula|braille|discreto|sin voz|solo vibracion)\b/.test(t)) {
      if (onCambioModo) onCambioModo('aula');
      return { accion: 'modo_aula', texto: limpio };
    }
    if (/\b(modo voz|con voz|habla|hablame|auricular)\b/.test(t)) {
      if (onCambioModo) onCambioModo('voz');
      return { accion: 'modo_voz', texto: limpio };
    }

    // 3) Confirmación cuando hay un asiento propuesto
    if (this.fase === 'confirmando') {
      if (/\b(si|vale|adelante|guiame|guia|vamos|confirma|confirmar|ok|de acuerdo|claro|perfecto)\b/.test(t)) {
        this.confirmarObjetivo();
        return { accion: 'confirmar', texto: limpio };
      }
      if (/\b(no|otro|siguiente|ese no|deshacer|cambiar|ignora|descarta|descartar)\b/.test(t)) {
        this.descartarYBuscarOtro();
        return { accion: 'deshacer', texto: limpio };
      }
    }

    // 4) Deshacer / cambiar a otro sitio (en cualquier momento)
    if (/\b(otro sitio|otro asiento|otro|siguiente|ese no|deshacer|cambia|cambiar|ignora|descarta)\b/.test(t)) {
      this.descartarYBuscarOtro();
      return { accion: 'deshacer', texto: limpio };
    }

    // 5) Reiniciar descartados
    if (/\b(reinicia|reiniciar|reset|todos)\b/.test(t)) {
      this.iniciarBusqueda({ limpiarDescartados: true });
      return { accion: 'reiniciar', texto: limpio };
    }

    // 6) Consultar qué percibe el sistema (estado perceptible bajo demanda)
    if (/\b(estado|que ves|cuantos|alrededor|que hay|resumen)\b/.test(t)) {
      this.describirEntorno();
      return { accion: 'estado', texto: limpio };
    }

    // 7) Repetir indicación
    if (/\b(otra vez|repite|repetir|de nuevo|como|perdona)\b/.test(t)) {
      this.repetirUltimaIndicacion();
      return { accion: 'repetir', texto: limpio };
    }

    // 8) Buscar asiento (comando principal)
    if (/\b(donde|sitio|asiento|silla|sentar|siento|sentarme|buscar|busca|libre|guiame|guia)\b/.test(t)) {
      this.iniciarBusqueda();
      return { accion: 'buscar', texto: limpio };
    }

    // En modo escucha continua (VAD), si alguien habla de otra cosa en clase no molestamos con errores constantes.
    // Solo respondemos "no te he entendido" si vino por PTT/teclado o si estamos esperando confirmación.
    if (origen !== 'vad' || this.fase === 'confirmando') {
      this.feedback.anunciar(
        `No entendí «${limpio}». Puedes decir: dónde me siento, sí, otro sitio, qué ves, modo aula o calla.`,
        { tipo: 'duda', prioridad: 'alta', earcon: 'duda' }
      );
    }
    return { accion: 'desconocido', texto: limpio };
  }
}
