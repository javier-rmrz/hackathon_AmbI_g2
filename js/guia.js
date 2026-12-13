/*
 * Motor de guiado, fusión multimodal y nivel avanzado:
 *   - Máquina de estados explícita: inactivo -> listo -> buscando -> confirmando -> guiando -> llegado / pausa
 *   - Selección de ruta más segura (prioriza pasillo despejado frente a pasillo bloqueado)
 *   - Suavizado EMA del objetivo + aviso "Camino despejado" tras esquivar obstáculo
 *   - Explicabilidad («¿por qué?»), confirmación, deshacer (descartados 30 s) y salida Braille <= 40 celdas
 */

import { CFG } from './config.js';
import { direccionCorta, pasosCortos } from './braille.js';
import {
  direccion,
  pasos,
  buscarCorrespondencia,
  estaDescartado,
  esEstable,
  obstaculoEnCamino,
  puntuarCandidato,
  suavizarObjetivo,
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
    this.ultimoFaroT = 0;
    this.ultimoObstaculoClave = null;
    this.ultimoObstaculoT = 0;
    this.obstaculoDespejadoDesdeT = 0;
    this.inicioBusquedaT = 0;
    this.avisoBuscandoDado = false;
    this.framesOcupado = 0;
    this.framesOscuro = 0;
    this.avisoOscuroDado = false;
    this.estadoObjetivoPrevio = null;

    this.historial = [];
    this.descartados = [];
    this.ultimaEscena = null;
    this.modoEstatico = false; // foto o escenario de prueba
  }

  setFase(nuevaFase, descripcionEstado) {
    this.fase = nuevaFase;
    if (descripcionEstado) {
      this.feedback.actualizarEstado(descripcionEstado);
    }
    this.onEstadoCambio(nuevaFase, this.objetivo);
  }

  reiniciarHistorial(modoEstatico = false) {
    this.historial = [];
    this.descartados = [];
    this.modoEstatico = modoEstatico;
    this.framesOcupado = 0;
    this.framesOscuro = 0;
    this.avisoOscuroDado = false;
    this.obstaculoDespejadoDesdeT = 0;
  }

  limpiarDescartados(ahora) {
    this.descartados = this.descartados.filter(d => ahora - d.t < CFG.ttlDescartadoMs);
  }

  registrarFrame(esc, ahora) {
    this.ultimaEscena = esc;
    this.limpiarDescartados(ahora);

    if (this.modoEstatico) {
      this.historial = [];
      for (let i = 0; i < CFG.minFramesEstable; i++) {
        this.historial.push({ t: ahora - i * 100, libres: esc.libres, candidatos: esc.candidatos });
      }
    } else {
      this.historial.push({ t: ahora, libres: esc.libres, candidatos: esc.candidatos });
      this.historial = this.historial.filter(f => ahora - f.t <= CFG.ventanaEstableMs * 2);
    }

    // Estado perceptible: cámara tapada o aula a oscuras
    if (esc.oscura) {
      this.framesOscuro++;
      const umbral = this.modoEstatico ? 1 : CFG.framesOscuroConfirm;
      if (this.framesOscuro >= umbral && !this.avisoOscuroDado) {
        this.avisoOscuroDado = true;
        this.feedback.actualizarEstado('Imagen demasiado oscura; no puedo confirmar la causa.');
        this.feedback.anunciar(
          'La imagen está muy oscura. Comprueba la luz y la lente; si la pantalla se ha quedado negra, pulsa Reiniciar cámara.',
          {
            tipo: 'aviso',
            prioridad: 'alta',
            earcon: 'error',
            brailleCorto: 'Imagen oscura. Revisa luz o reinicia',
            motivo: `Brillo medio muy bajo (${Math.round(esc.brillo)}/255): prefiero avisarte antes que inventar sitios.`,
          }
        );
      }
      return;
    } else if (this.avisoOscuroDado) {
      this.framesOscuro = 0;
      this.avisoOscuroDado = false;
      this.feedback.actualizarEstado('Visibilidad recuperada.');
    } else {
      this.framesOscuro = 0;
    }

    if (this.fase === 'buscando' || this.fase === 'guiando') {
      this.pasoGuiado(esc, ahora);
    } else if (this.fase === 'confirmando' && this.objetivo) {
      this.vigilarObjetivoEnConfirmacion(esc, ahora);
    }
  }

  // Selecciona el asiento libre más seguro (combinando cercanía + pasillo despejado)
  elegirAsientoConMotivo(esc, ahora) {
    const noDescartado = (a) => !estaDescartado(a, this.descartados, esc.W, ahora);
    const estable = (a, soloSeguro) => this.modoEstatico || esEstable(a, this.historial, esc.W, ahora, soloSeguro);

    const seguros = esc.libres
      .filter(a => noDescartado(a) && estable(a, true))
      .map(a => puntuarCandidato(esc, a))
      .sort((a, b) => a.coste - b.coste);

    if (seguros.length > 0) {
      const elegido = seguros[0];
      const masCercanoPuro = [...seguros].sort((a, b) => a.asiento.distancia - b.asiento.distancia)[0];
      let motivo;
      if (!elegido.obs && masCercanoPuro.asiento !== elegido.asiento && masCercanoPuro.obs) {
        motivo = `Elegí el sitio ${direccion(elegido.asiento.angulo)} porque tiene el camino despejado (el más cercano tenía ${masCercanoPuro.obs.nombre} delante).`;
      } else {
        motivo = `Asiento estable libre (>1 s) y más cercano (${pasos(elegido.asiento.distancia)})${elegido.obs ? `, con ${elegido.obs.nombre} en el camino` : ' con camino despejado'}.`;
      }
      return { asiento: elegido.asiento, obs: elegido.obs, motivo };
    }

    const dudosos = esc.dudosos
      .filter(a => noDescartado(a) && estable(a, false))
      .map(a => puntuarCandidato(esc, a))
      .sort((a, b) => a.coste - b.coste);

    if (dudosos.length > 0) {
      const elegido = dudosos[0];
      const razonDuda = elegido.asiento.motivo === 'objeto encima'
        ? `detecté ${elegido.asiento.objetoEncima || 'un objeto'} encima`
        : `la confianza visual es baja (${Math.round(elegido.asiento.score * 100)} %)`;
      return {
        asiento: elegido.asiento,
        obs: elegido.obs,
        motivo: `No hay sitios 100 % seguros; propongo este como dudoso porque ${razonDuda}.`,
      };
    }

    return null;
  }

  fraseAsiento(a) {
    const dir = direccion(a.angulo);
    const dist = pasos(a.distancia);
    if (a.estado === 'dudoso') {
      const detalle = a.motivo === 'objeto encima'
        ? `Parece tener ${a.objetoEncima || 'algo'} encima. `
        : '';
      return `Posible sitio libre ${dir}, ${dist}. ${detalle}No estoy seguro.`;
    }
    return `Sitio libre ${dir}, ${dist}.`;
  }

  brailleAsiento(a, prefijo = '', sufijo = '') {
    const base = a.estado === 'dudoso' ? 'Dudoso(?)' : 'Libre';
    const d = direccionCorta(a.angulo);
    const p = pasosCortos(a.distancia, CFG.pasoM);
    return `${prefijo}${base} ${d} · ${p}${sufijo}`.trim();
  }

  iniciarBusqueda({ limpiarDescartados = false, silenciosoInicio = false } = {}) {
    if (!this.ultimaEscena && this.fase === 'inactivo') {
      this.feedback.anunciar('Primero activa la cámara o carga una foto.', {
        tipo: 'duda',
        prioridad: 'alta',
        earcon: 'error',
        brailleCorto: 'Activa camara o carga foto',
      });
      return;
    }
    const ahora = performance.now();
    if (limpiarDescartados) this.descartados = [];

    this.objetivo = null;
    this.ultimoObstaculoClave = null;
    this.obstaculoDespejadoDesdeT = 0;
    this.framesOcupado = 0;
    this.inicioBusquedaT = ahora;
    this.avisoBuscandoDado = false;
    this.ultimoAvisoT = 0;

    this.setFase('buscando', 'Buscando el asiento libre más seguro…');

    if (this.ultimaEscena && !this.ultimaEscena.oscura) {
      const res = this.elegirAsientoConMotivo(this.ultimaEscena, ahora);
      if (res) {
        this.proponerOGuiar(res.asiento, this.ultimaEscena, ahora, res.motivo, res.obs);
        return;
      }
    }

    if (!silenciosoInicio) {
      this.avisoBuscandoDado = true;
      this.feedback.anunciar('Buscando sitio libre.', {
        tipo: 'ok',
        prioridad: 'normal',
        earcon: 'ok',
        brailleCorto: 'Buscando sitio libre…',
      });
    }
  }

  proponerOGuiar(asiento, esc, ahora, motivoSeleccion = null, obsPre = undefined) {
    const prefs = this.getPrefs();
    this.objetivo = asiento;
    this.ultimoVistoT = ahora;
    this.estadoObjetivoPrevio = asiento.estado;
    this.framesOcupado = 0;
    this.framesDudoso = 0;
    this.avisoDudosoDado = false;
    this.obstaculoPendiente = null;
    this.framesConObstaculo = 0;
    this.ultimoObstaculoClave = null;
    this.obstaculoDespejadoDesdeT = 0;

    const obs = obsPre !== undefined ? obsPre : obstaculoEnCamino(esc, asiento);
    const avisoObs = obs ? ` Cuidado, hay ${obs.nombre} en el camino: ve ${obs.rodear}.` : '';
    const tipo = asiento.estado === 'dudoso' ? 'duda' : (prefs.autonomia === 'confirmar' ? 'confirmar' : 'ok');

    if (prefs.autonomia === 'confirmar') {
      this.setFase('confirmando', 'Asiento propuesto. Esperando confirmación (di sí, otro o calla).');
      this.feedback.anunciar(
        `${this.fraseAsiento(asiento)}${avisoObs} ¿Te guío a ese sitio? Di sí, otro o calla.`,
        {
          tipo,
          prioridad: 'alta',
          earcon: 'encontrado',
          brailleCorto: this.brailleAsiento(asiento, '', ' · si/otro?'),
          motivo: motivoSeleccion || 'Propuesto el asiento más seguro; espero tu confirmación antes de guiar.',
        }
      );
      this.ultimoObstaculoClave = obs ? obs.clave : null;
      this.ultimoObstaculoT = ahora;
      this.ultimoAvisoT = ahora;
      return;
    }

    this.empezarGuiadoActivo(asiento, esc, ahora, true, motivoSeleccion, obs);
  }

  empezarGuiadoActivo(asiento, esc, ahora, incluirFraseAsiento = false, motivoSeleccion = null, obsPre = undefined) {
    this.objetivo = asiento;
    this.ultimoVistoT = ahora;
    this.ultimoFaroT = ahora;
    this.estadoObjetivoPrevio = asiento.estado;
    this.framesOcupado = 0;
    this.framesDudoso = 0;
    this.avisoDudosoDado = false;
    this.obstaculoPendiente = null;
    this.framesConObstaculo = 0;
    this.setFase('guiando', `Guiando hacia asiento (${direccion(asiento.angulo)}, ${pasos(asiento.distancia)}).`);

    const obs = obsPre !== undefined ? obsPre : (esc ? obstaculoEnCamino(esc, asiento) : null);
    const tipo = asiento.estado === 'dudoso' ? 'duda' : 'ok';
    const avisoObs = obs ? ` Cuidado, hay ${obs.nombre} en el camino: ve ${obs.rodear}.` : '';

    if (incluirFraseAsiento) {
      this.feedback.anunciar(this.fraseAsiento(asiento) + avisoObs, {
        tipo,
        prioridad: 'alta',
        earcon: 'encontrado',
        brailleCorto: this.brailleAsiento(asiento, 'Ir: ', obs ? ` · ${obs.rodear.replace('por la ', '')}` : ''),
        motivo: motivoSeleccion || 'Guiado directo iniciado hacia el asiento más seguro.',
      });
    } else {
      const prefijo = asiento.estado === 'dudoso' ? 'Guiando al sitio dudoso, compruébalo al llegar: ' : 'Te guío: ';
      this.feedback.anunciar(
        `${prefijo}${direccion(asiento.angulo)}, ${pasos(asiento.distancia)}.${avisoObs}`,
        {
          tipo,
          prioridad: 'alta',
          earcon: 'ok',
          brailleCorto: this.brailleAsiento(asiento, 'Ir: '),
          motivo: 'Confirmaste el asiento; activo el seguimiento y el faro estéreo.',
        }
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
        this.feedback.anunciar('No hay ningún asiento pendiente de confirmar.', {
          tipo: 'duda', prioridad: 'normal', brailleCorto: 'Sin asiento por confirmar',
        });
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
      this.onEscenaLog('Asiento descartado por el usuario (deshacer, TTL 30 s).');
      this.objetivo = null;
      this.setFase('buscando', 'Sitio descartado. Buscando el siguiente asiento libre…');

      if (this.ultimaEscena) {
        const siguiente = this.elegirAsientoConMotivo(this.ultimaEscena, ahora);
        if (siguiente) {
          this.proponerOGuiar(
            siguiente.asiento,
            this.ultimaEscena,
            ahora,
            `Descartaste el anterior (excluido 30 s). ${siguiente.motivo}`,
            siguiente.obs
          );
          return;
        }
      }
      this.feedback.anunciar(
        'Descartado. No veo otro sitio libre ahora mismo; gira despacio a un lado o di reiniciar.',
        {
          tipo: 'duda',
          prioridad: 'alta',
          earcon: 'duda',
          brailleCorto: 'Descartado · gira para buscar',
          motivo: 'El asiento anterior quedó descartado y no hay otro candidato estable en el encuadre.',
        }
      );
      this.ultimoAvisoT = ahora;
      return;
    }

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
        brailleCorto: this.brailleAsiento(a),
      });
      this.ultimoAvisoT = ahora;
      return;
    }
    this.iniciarBusqueda();
  }

  describirEntorno() {
    if (!this.ultimaEscena) {
      this.feedback.anunciar('La cámara aún no está activa.', {
        tipo: 'duda', prioridad: 'alta', brailleCorto: 'Camara no activa',
      });
      return;
    }
    const esc = this.ultimaEscena;
    if (esc.oscura) {
      this.feedback.anunciar('La imagen está muy oscura y no puedo confirmar los asientos. Revisa la luz o reinicia la cámara.', {
        tipo: 'aviso', prioridad: 'alta', brailleCorto: 'Imagen oscura. Revisa luz o reinicia',
      });
      return;
    }
    const l = esc.libres.length;
    const d = esc.dudosos.length;
    const o = esc.ocupados.length;
    const partes = [l === 1 ? '1 sitio libre' : `${l} sitios libres`];
    if (d > 0) partes.push(d === 1 ? '1 dudoso' : `${d} dudosos`);
    partes.push(o === 1 ? '1 ocupado' : `${o} ocupados`);
    this.feedback.anunciar(`Veo ${partes.join(', ')}.`, {
      tipo: l > 0 ? 'ok' : 'duda',
      prioridad: 'alta',
      earcon: 'ok',
      brailleCorto: `Veo ${l} lib · ${d} dud · ${o} ocu`,
      motivo: 'Resumen actual de la percepción visual solicitado por voz.',
    });
  }

  explicarUltimaDecision() {
    const explicacion = this.feedback.ultimaDecision || 'Todavía no he tomado ninguna decisión.';
    this.feedback.anunciar(explicacion, {
      tipo: 'ok',
      prioridad: 'alta',
      earcon: 'ok',
      brailleCorto: explicacion,
    });
  }

  callar() {
    this.feedback.silenciarVoz();
    this.objetivo = null;
    this.framesOcupado = 0;
    this.ultimoObstaculoClave = null;
    this.obstaculoDespejadoDesdeT = 0;
    const enMarcha = this.fase !== 'inactivo';
    this.setFase(
      enMarcha ? 'pausa' : 'inactivo',
      enMarcha ? 'En pausa. Di «¿dónde me siento?» o pulsa Buscar sitio.' : 'Cámara apagada.'
    );
    this.feedback.mostrarMensajeSilencioso('En pausa. Listo cuando me llames.', 'ok', 'En pausa');
    this.feedback.registrarMotivo('Has pedido detener el guiado; el sistema queda en pausa.');
  }

  vigilarObjetivoEnConfirmacion(esc, ahora) {
    const o = this.objetivo;
    const match = buscarCorrespondencia(esc.asientos, o, esc.W);
    const ocupadoAhora = match && match.estado === 'ocupado';
    const umbralOcup = this.modoEstatico ? 1 : CFG.framesOcupadoConfirm;

    if (ocupadoAhora) {
      this.framesOcupado++;
      if (this.framesOcupado >= umbralOcup) {
        this.feedback.anunciar('Ese sitio se acaba de ocupar. Te busco otro.', {
          tipo: 'aviso',
          prioridad: 'alta',
          earcon: 'aviso',
          brailleCorto: 'Sitio ocupado · buscando otro',
          motivo: 'Detecté una persona ocupando el asiento propuesto durante la confirmación.',
        });
        this.objetivo = null;
        this.framesOcupado = 0;
        this.setFase('buscando', 'Asiento ocupado durante la confirmación. Buscando otro…');
        this.inicioBusquedaT = ahora;
      }
      return;
    }
    this.framesOcupado = 0;
    const actualizado = match;
    if (actualizado) {
      this.objetivo = suavizarObjetivo(o, actualizado);
      this.ultimoVistoT = ahora;
      this.onEstadoCambio(this.fase, this.objetivo);
    }
  }

  pasoGuiado(esc, ahora) {
    // 1) Sin objetivo: buscar candidato estable
    if (!this.objetivo) {
      const res = this.elegirAsientoConMotivo(esc, ahora);
      if (res) {
        this.proponerOGuiar(res.asiento, esc, ahora, res.motivo, res.obs);
      } else {
        if (!this.avisoBuscandoDado && (ahora - this.inicioBusquedaT > CFG.retardoBuscandoMs)) {
          this.avisoBuscandoDado = true;
          this.feedback.anunciar('Buscando sitio libre.', {
            tipo: 'ok', prioridad: 'normal', brailleCorto: 'Buscando sitio libre…',
          });
        } else if (ahora - this.inicioBusquedaT > 3200 && ahora - this.ultimoAvisoT > CFG.intervaloSinSitioMs) {
          const extra = this.descartados.length > 0 ? ' o di «reiniciar» para volver a considerar sitios descartados' : '';
          this.feedback.anunciar(
            `No veo sitios libres estables. Gira despacio a un lado y vuelvo a mirar${extra}.`,
            {
              tipo: 'duda',
              prioridad: 'normal',
              earcon: 'duda',
              brailleCorto: 'Sin sitio libre · gira despacio',
              motivo: 'Ningún asiento ha cumplido la estabilidad de 1 s libre en este encuadre.',
            }
          );
          this.ultimoAvisoT = ahora;
        }
      }
      return;
    }

    // 2) Con objetivo: seguirlo
    const o = this.objetivo;
    const match = buscarCorrespondencia(esc.asientos, o, esc.W);
    const ocupadoAhora = match && match.estado === 'ocupado';
    const sigueCandidato = match && match.estado !== 'ocupado' ? match : null;
    const umbralOcup = this.modoEstatico ? 1 : CFG.framesOcupadoConfirm;

    if (ocupadoAhora) {
      this.framesOcupado++;
      if (this.framesOcupado >= umbralOcup) {
        this.feedback.anunciar('Ese sitio se ha ocupado. Te busco otro.', {
          tipo: 'aviso',
          prioridad: 'alta',
          earcon: 'aviso',
          brailleCorto: 'Sitio ocupado · busco otro',
          motivo: 'Confirmado ocupación del asiento objetivo; recalculo inmediatamente.',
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
        if (o.distancia <= CFG.distanciaLlegadaClipM && o.tocaBordeInferior) {
          this.feedback.anunciar(
            'Deberías estar junto al asiento. Compruébalo con la mano o el bastón.',
            {
              tipo: 'ok',
              prioridad: 'alta',
              earcon: 'llegada',
              brailleCorto: 'Junto al sitio · comprueba',
              motivo: 'El asiento desapareció por el borde inferior a menos de 1,6 m (llegada probable).',
            }
          );
          this.objetivo = null;
          this.setFase('llegado', 'Llegada probable al asiento. Di «otra vez» si necesitas buscar otro.');
          return;
        }

        this.feedback.anunciar('He perdido de vista el sitio. Te busco otro.', {
          tipo: 'duda',
          prioridad: 'alta',
          earcon: 'duda',
          brailleCorto: 'Sitio perdido · buscando otro',
          motivo: 'El asiento salió del encuadre más de 2,2 s.',
        });
        this.objetivo = null;
        this.inicioBusquedaT = ahora;
        this.avisoBuscandoDado = true;
        this.setFase('buscando', 'Objetivo perdido. Buscando de nuevo…');
      }
      return;
    }

    // Solo se avisa de «ya no estoy seguro» si sigue dudoso varios fotogramas seguidos y una vez por
    // asiento: con varios objetos alrededor, el estado parpadeaba libre/dudoso y repetía el aviso sin parar.
    if (sigueCandidato.estado === 'dudoso') this.framesDudoso = (this.framesDudoso || 0) + 1;
    else this.framesDudoso = 0;
    const umbralDudoso = this.modoEstatico ? 1 : CFG.framesDudosoConfirm;
    const cambioADudoso = this.estadoObjetivoPrevio === 'libre' && !this.avisoDudosoDado &&
      this.framesDudoso >= umbralDudoso;
    if (cambioADudoso) this.avisoDudosoDado = true;
    this.objetivo = suavizarObjetivo(o, sigueCandidato);
    this.ultimoVistoT = ahora;
    if (sigueCandidato.estado === 'libre' || this.framesDudoso >= umbralDudoso) {
      this.estadoObjetivoPrevio = sigueCandidato.estado;
    }
    this.onEstadoCambio(this.fase, this.objetivo);

    // Llegada
    if (this.objetivo.distancia <= CFG.distanciaLlegadaM) {
      const cautela = this.objetivo.estado === 'dudoso'
        ? 'No estoy seguro de que esté despejado; compruébalo con la mano o el bastón.'
        : 'Compruébalo con la mano o el bastón.';
      this.feedback.anunciar(`Has llegado. El asiento está justo delante de ti. ${cautela}`, {
        tipo: this.objetivo.estado === 'dudoso' ? 'duda' : 'ok',
        prioridad: 'alta',
        earcon: 'llegada',
        brailleCorto: 'Has llegado · sitio delante',
        motivo: 'Distancia estimada menor de un paso.',
      });
      this.objetivo = null;
      this.setFase('llegado', 'Asiento alcanzado.');
      return;
    }

    // Regla #1: nunca afirmar libre si pasó a dudoso
    if (cambioADudoso) {
      this.feedback.anunciar(
        `Cuidado, ya no estoy seguro de que el sitio ${direccion(this.objetivo.angulo)} esté libre. Di «otro» si prefieres cambiar.`,
        {
          tipo: 'duda',
          prioridad: 'alta',
          earcon: 'duda',
          brailleCorto: `Dudoso(?) ${direccionCorta(this.objetivo.angulo)} · otro?`,
          motivo: `El asiento pasó a dudoso (${sigueCandidato.motivo}); aviso de inmediato para evitar falsos positivos.`,
        }
      );
      this.ultimoAvisoT = ahora;
      return;
    }

    // Obstáculos en el corredor + aviso de camino despejado
    // Un obstáculo tiene que verse igual varios fotogramas seguidos antes de decir «para»:
    // con muchos objetos, el más cercano cambiaba de un fotograma a otro y repetía avisos sin parar.
    const obs = obstaculoEnCamino(esc, this.objetivo);
    if (obs) {
      this.obstaculoDespejadoDesdeT = 0;
      if (this.obstaculoPendiente && this.obstaculoPendiente.clave === obs.clave) {
        this.obstaculoPendiente.frames++;
      } else {
        this.obstaculoPendiente = { clave: obs.clave, frames: 1 };
      }
      this.framesConObstaculo = (this.framesConObstaculo || 0) + 1;
      const umbralObs = this.modoEstatico ? 1 : CFG.framesObstaculoConfirm;
      const cambioObs = obs.clave !== this.ultimoObstaculoClave;
      const pasoCooldown = (ahora - this.ultimoObstaculoT) > CFG.cooldownObstaculoMs;
      // Primer aviso: basta con que haya algún obstáculo varios fotogramas seguidos (aunque el más
      // cercano cambie). Cambiar de un obstáculo a otro ya avisado: ese nuevo tiene que mantenerse.
      const primerAviso = !this.ultimoObstaculoClave && this.framesConObstaculo >= umbralObs;
      const cambioConfirmado = this.ultimoObstaculoClave && cambioObs && pasoCooldown &&
        this.obstaculoPendiente.frames >= umbralObs;
      if (primerAviso || cambioConfirmado) {
        const ladoCorto = obs.rodear.includes('izquierda') ? 'izq' : 'der';
        this.feedback.anunciar(`Para. Hay ${obs.nombre} en el camino: ve ${obs.rodear}.`, {
          tipo: 'aviso',
          prioridad: 'critica',
          earcon: 'aviso',
          brailleCorto: `PARA ${obs.nombre.replace(/^un[a]?\s+/,'')} · ve ${ladoCorto}`,
          motivo: `Detectado obstáculo (${obs.nombre}) dentro del corredor hacia tu asiento.`,
        });
        this.ultimoObstaculoClave = obs.clave;
        this.ultimoObstaculoT = ahora;
        this.ultimoAvisoT = ahora;
        return;
      }
    } else {
      this.framesConObstaculo = 0;
      this.obstaculoPendiente = null;
    }
    if (!obs && this.ultimoObstaculoClave) {
      if (!this.modoEstatico && !this.obstaculoDespejadoDesdeT) {
        this.obstaculoDespejadoDesdeT = ahora;
      } else if (this.modoEstatico || (ahora - this.obstaculoDespejadoDesdeT >= CFG.obstaculoDespejadoMs)) {
        this.ultimoObstaculoClave = null;
        this.obstaculoDespejadoDesdeT = 0;
        this.feedback.anunciar(
          `Camino despejado. Sigue ${direccion(this.objetivo.angulo)}, ${pasos(this.objetivo.distancia)}.`,
          {
            tipo: 'ok',
            prioridad: 'normal',
            earcon: 'despejado',
            brailleCorto: `Libre pasillo · ${direccionCorta(this.objetivo.angulo)} ${pasosCortos(this.objetivo.distancia, CFG.pasoM)}`,
            motivo: 'El obstáculo que bloqueaba tu pasillo se ha retirado.',
          }
        );
        this.ultimoAvisoT = ahora;
        return;
      }
    }

    // Faro sonoro estéreo 3D (orientación continua suave sin interrumpir con frases)
    if (!this.modoEstatico) {
      const cadencia = Math.max(650, CFG.intervaloFaroMs - Math.max(0, 3 - this.objetivo.distancia) * 180);
      if (ahora - this.ultimoFaroT >= cadencia) {
        this.feedback.tocarFaroEstereo(this.objetivo.angulo, this.objetivo.distancia);
        this.ultimoFaroT = ahora;
      }
    }

    // Recordatorio periódico (suprimible por auto-silencio de aula)
    if (!this.modoEstatico && (ahora - this.ultimoAvisoT > CFG.intervaloRecordatorioMs)) {
      const esDudoso = this.objetivo.estado === 'dudoso';
      const texto = esDudoso
        ? `Sigue hacia posible sitio ${direccion(this.objetivo.angulo)}, ${pasos(this.objetivo.distancia)}. No estoy seguro.`
        : `Sigue: ${direccion(this.objetivo.angulo)}, ${pasos(this.objetivo.distancia)}.`;
      this.feedback.anunciar(texto, {
        tipo: esDudoso ? 'duda' : 'ok',
        prioridad: 'baja',
        brailleCorto: this.brailleAsiento(this.objetivo, 'Sigue: '),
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

    // 1) Parar / Callar
    if (/\b(calla|callate|para|detente|silencio|stop|cancela|cancelar|basta|salir)\b/.test(t)) {
      this.callar();
      return { accion: 'callar', texto: limpio };
    }

    // 2) Explicabilidad: «¿por qué?»
    if (/\b(por que|porque|motivo|explica|razon)\b/.test(t)) {
      this.explicarUltimaDecision();
      return { accion: 'explicar', texto: limpio };
    }

    // 3) Cambio de modo de salida
    if (/\b(modo clase|modo aula|braille|discreto|sin voz|solo vibracion)\b/.test(t)) {
      if (onCambioModo) onCambioModo('aula');
      return { accion: 'modo_aula', texto: limpio };
    }
    if (/\b(modo voz|con voz|habla|hablame|auricular)\b/.test(t)) {
      if (onCambioModo) onCambioModo('voz');
      return { accion: 'modo_voz', texto: limpio };
    }

    // 4) Confirmación cuando hay asiento propuesto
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

    // 5) Deshacer / cambiar de asiento
    if (/\b(otro sitio|otro asiento|otro|siguiente|ese no|deshacer|cambia|cambiar|ignora|descarta)\b/.test(t)) {
      this.descartarYBuscarOtro();
      return { accion: 'deshacer', texto: limpio };
    }

    // 6) Reiniciar descartados
    if (/\b(reinicia|reiniciar|reset|todos)\b/.test(t)) {
      this.iniciarBusqueda({ limpiarDescartados: true });
      return { accion: 'reiniciar', texto: limpio };
    }

    // 7) Consultar entorno
    if (/\b(estado|que ves|cuantos|alrededor|que hay|resumen)\b/.test(t)) {
      this.describirEntorno();
      return { accion: 'estado', texto: limpio };
    }

    // 8) Repetir indicación
    if (/\b(otra vez|repite|repetir|de nuevo|como|perdona)\b/.test(t)) {
      this.repetirUltimaIndicacion();
      return { accion: 'repetir', texto: limpio };
    }

    // 9) Buscar asiento
    // Tolerante con lo que Whisper Tiny suele oír mal: «sentó», «siente», «asientos», «sillas»…
    if (/\b(donde|dond\w*|sitio\w*|asiento\w*|silla\w*|sentar\w*|sient\w*|sento|sente|buscar|busca\w*|libre\w*|guiame|guia)\b/.test(t)) {
      this.iniciarBusqueda();
      return { accion: 'buscar', texto: limpio };
    }

    if (origen !== 'vad' || this.fase === 'confirmando') {
      this.feedback.anunciar(
        `No entendí «${limpio}». Puedes decir: dónde me siento, sí, otro sitio, qué ves, por qué, modo aula o calla.`,
        { tipo: 'duda', prioridad: 'alta', earcon: 'duda', brailleCorto: 'Comando no entendido' }
      );
    }
    return { accion: 'desconocido', texto: limpio };
  }
}
