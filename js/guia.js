/*
 * Motor de guiado, fusión multimodal y nivel avanzado:
 *   - Máquina de estados explícita: inactivo -> listo -> buscando -> confirmando -> guiando -> llegado / pausa
 *   - Selección de ruta más segura (prioriza pasillo despejado frente a pasillo bloqueado)
 *   - Suavizado EMA del objetivo + aviso "Camino despejado" tras esquivar obstáculo
 *   - Explicabilidad («¿por qué?»), confirmación, deshacer (descartados 30 s)
 */

import { CFG } from './config.js';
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

// Cómo se dice cada criterio en las frases («Sitio libre más alejado, a las 2…»)
const ETIQUETA_CRITERIO = {
  cercano: 'más cercano',
  lejos: 'más alejado',
  apartado: 'más apartado de la gente',
  izquierda: 'a tu izquierda',
  derecha: 'a tu derecha',
};

// Separación (fracción del ancho de imagen) entre un asiento y la persona u ocupado más cercano
function separacionDePersonas(esc, asiento) {
  const gente = [
    ...esc.obstaculos.filter(o => o.class === 'person').map(o => ({ cx: o.cx, cy: o.bbox[1] + o.bbox[3] / 2 })),
    ...esc.ocupados.map(o => ({ cx: o.cx, cy: o.cy })),
  ];
  if (gente.length === 0) return 1;
  const W = Math.max(esc.W, 1);
  return Math.min(...gente.map(g => Math.hypot(asiento.cx - g.cx, asiento.cy - g.cy) / W));
}

// Palabras de las órdenes. Si Whisper oye una palabra «casi igual» (una letra cambiada, p. ej.
// «isquierda», «asiendo», «siguente»), se corrige a la más parecida antes de interpretar.
const VOCABULARIO = [
  'donde', 'siento', 'sentarme', 'sentar', 'asiento', 'asientos', 'sitio', 'sitios', 'silla', 'sillas',
  'libre', 'libres', 'buscar', 'busca', 'busco', 'hueco', 'plaza', 'otro', 'siguiente', 'cambiar',
  'deshacer', 'descarta', 'repite', 'repetir', 'calla', 'callate', 'silencio', 'detente', 'cancela',
  'adelante', 'confirma', 'perfecto', 'vamos', 'reinicia', 'reiniciar', 'explica', 'motivo', 'resumen',
  'alrededor', 'izquierda', 'derecha', 'lejos', 'alejado', 'lejano', 'fondo', 'apartado', 'tranquilo',
  'cerca', 'cercano', 'ayuda', 'ayudame', 'opciones', 'modo', 'aula', 'clase', 'guiame',
];

function distanciaEdicion(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return d[a.length][b.length];
}

// Palabras reales que se parecen a una orden pero no lo son: no se tocan («calle» no es «calla»)
const NO_CORREGIR = new Set(['calle', 'calles', 'libro', 'libros', 'sillon', 'sillas', 'plazo', 'plazos', 'cerdo', 'cerco', 'busco']);

export function corregirPalabras(t) {
  return t.split(' ').map(p => {
    if (p.length < 5 || VOCABULARIO.includes(p) || NO_CORREGIR.has(p)) return p;
    const max = p.length >= 8 ? 2 : 1;
    let mejor = null;
    let mejorD = max + 1;
    for (const v of VOCABULARIO) {
      if (v[0] !== p[0]) continue; // misma primera letra: evita cambiar palabras que no son órdenes
      const dEd = distanciaEdicion(p, v);
      if (dEd < mejorD) { mejorD = dEd; mejor = v; }
    }
    return mejor || p;
  }).join(' ');
}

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
    this.criterio = 'cercano'; // cercano | lejos | apartado | izquierda | derecha
    this.sinSitioEnLado = false;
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

  // Coste de un candidato según lo que ha pedido la persona (feria, grupo 8: «más acciones»):
  //   cercano  -> el más cercano (por defecto)      lejos    -> el más alejado (p. ej. al fondo)
  //   apartado -> el más separado de otras personas izquierda / derecha -> solo los de ese lado
  // En todos se sigue penalizando el pasillo bloqueado (ruta segura).
  costeSegunCriterio(esc, cand) {
    const a = cand.asiento;
    const pen = cand.obs ? CFG.penalizacionObstaculoM : 0;
    switch (this.criterio) {
      case 'lejos':
        return -a.distancia + pen;
      case 'apartado':
        return a.distancia * 0.25 - separacionDePersonas(esc, a) * CFG.pesoApartado + pen;
      default:
        return cand.coste;
    }
  }

  // Selecciona el asiento libre más seguro (combinando el criterio pedido + pasillo despejado)
  elegirAsientoConMotivo(esc, ahora) {
    const noDescartado = (a) => !estaDescartado(a, this.descartados, esc.W, ahora);
    const estable = (a, soloSeguro) => this.modoEstatico || esEstable(a, this.historial, esc.W, ahora, soloSeguro);
    const lado = this.criterio === 'izquierda' ? -1 : this.criterio === 'derecha' ? 1 : 0;
    const enLado = (a) => !lado || a.angulo * lado > CFG.margenLadoGrados;
    const etiqueta = ETIQUETA_CRITERIO[this.criterio] || '';
    this.sinSitioEnLado = false;

    const ordenar = (lista) => lista
      .map(a => puntuarCandidato(esc, a))
      .map(c => ({ ...c, orden: this.costeSegunCriterio(esc, c) }))
      .sort((a, b) => a.orden - b.orden);

    const segurosTodos = esc.libres.filter(a => noDescartado(a) && estable(a, true));
    let seguros = ordenar(segurosTodos.filter(enLado));
    // Si en ese lado no hay ninguno, se dice y se propone el más cercano del otro lado
    if (lado && seguros.length === 0 && segurosTodos.length > 0) {
      this.sinSitioEnLado = true;
      seguros = ordenar(segurosTodos).sort((a, b) => a.coste - b.coste);
    }

    if (seguros.length > 0) {
      const elegido = seguros[0];
      const masCercanoPuro = [...seguros].sort((a, b) => a.asiento.distancia - b.asiento.distancia)[0];
      let motivo;
      if (this.sinSitioEnLado) {
        motivo = `Pediste un sitio ${etiqueta}, pero no veo ninguno libre en ese lado; te propongo el más cercano.`;
      } else if (this.criterio !== 'cercano') {
        motivo = `Pediste un sitio ${etiqueta}: de ${seguros.length} libres, este es el que mejor cumple${elegido.obs ? `, aunque tiene ${elegido.obs.nombre} en el camino` : ' y tiene el camino despejado'}.`;
      } else if (!elegido.obs && masCercanoPuro.asiento !== elegido.asiento && masCercanoPuro.obs) {
        motivo = `Elegí el sitio ${direccion(elegido.asiento.angulo)} porque tiene el camino despejado (el más cercano tenía ${masCercanoPuro.obs.nombre} delante).`;
      } else {
        motivo = `Asiento estable libre (>1 s) y más cercano (${pasos(elegido.asiento.distancia)})${elegido.obs ? `, con ${elegido.obs.nombre} en el camino` : ' con camino despejado'}.`;
      }
      return { asiento: elegido.asiento, obs: elegido.obs, motivo };
    }

    // Sin libres: dudosos. Primero los de confianza baja y, al final, los que tienen un objeto
    // encima (feria, grupo 9: un objeto en la silla suele ser de alguien que se ha levantado).
    const dudosos = esc.dudosos
      .filter(a => noDescartado(a) && estable(a, false))
      .map(a => puntuarCandidato(esc, a))
      .map(c => ({ ...c, orden: c.coste + (c.asiento.motivo === 'objeto encima' ? CFG.penalizacionObjetoEncimaM : 0) }))
      .sort((a, b) => a.orden - b.orden);

    if (dudosos.length > 0) {
      const elegido = dudosos[0];
      const conObjeto = elegido.asiento.motivo === 'objeto encima';
      const razonDuda = conObjeto
        ? `detecté ${elegido.asiento.objetoEncima || 'un objeto'} encima (puede ser de alguien que se ha levantado)`
        : `la confianza visual es baja (${Math.round(elegido.asiento.score * 100)} %)`;
      return {
        asiento: elegido.asiento,
        obs: elegido.obs,
        motivo: `No hay sitios libres seguros; propongo este como dudoso porque ${razonDuda}. Por eso te pido confirmación.`,
      };
    }

    return null;
  }

  fraseAsiento(a) {
    const dir = direccion(a.angulo);
    const dist = pasos(a.distancia);
    if (a.estado === 'dudoso') {
      if (a.motivo === 'objeto encima') {
        return `No veo sitios libres. Hay uno ${dir}, ${dist}, con ${a.objetoEncima || 'algo'} encima: puede estar ocupado por alguien que se ha levantado.`;
      }
      return `Posible sitio libre ${dir}, ${dist}. No estoy seguro.`;
    }
    if (this.sinSitioEnLado) {
      return `No veo sitios libres ${ETIQUETA_CRITERIO[this.criterio]}. El más cercano está ${dir}, ${dist}.`;
    }
    // «Más alejado» / «más apartado» se dicen; izquierda/derecha ya van en la dirección
    const etiqueta = this.criterio === 'lejos' || this.criterio === 'apartado'
      ? ` ${ETIQUETA_CRITERIO[this.criterio]}:` : '';
    return `Sitio libre${etiqueta} ${dir}, ${dist}.`;
  }

  iniciarBusqueda({ limpiarDescartados = false, silenciosoInicio = false, criterio = 'cercano' } = {}) {
    if (!this.ultimaEscena && this.fase === 'inactivo') {
      this.feedback.anunciar('Primero activa la cámara o carga una foto.', {
        tipo: 'duda',
        prioridad: 'alta',
        earcon: 'error',
      });
      return;
    }
    const ahora = performance.now();
    if (limpiarDescartados) this.descartados = [];
    this.criterio = ETIQUETA_CRITERIO[criterio] ? criterio : 'cercano';

    this.objetivo = null;
    this.ultimoObstaculoClave = null;
    this.obstaculoDespejadoDesdeT = 0;
    this.framesOcupado = 0;
    this.inicioBusquedaT = ahora;
    this.avisoBuscandoDado = false;
    this.ultimoAvisoT = 0;

    const etiqueta = this.criterio !== 'cercano' ? ` ${ETIQUETA_CRITERIO[this.criterio]}` : '';
    this.setFase('buscando', `Buscando el asiento libre${etiqueta || ' más seguro'}…`);

    if (this.ultimaEscena && !this.ultimaEscena.oscura) {
      const res = this.elegirAsientoConMotivo(this.ultimaEscena, ahora);
      if (res) {
        this.proponerOGuiar(res.asiento, this.ultimaEscena, ahora, res.motivo, res.obs);
        return;
      }
    }

    if (!silenciosoInicio) {
      this.avisoBuscandoDado = true;
      this.feedback.anunciar(`Buscando sitio libre${etiqueta}.`, {
        tipo: 'ok',
        prioridad: 'normal',
        earcon: 'ok',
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
    // Una silla con un objeto encima puede ser de alguien que se ha levantado (feria, grupo 9):
    // nunca se guía hacia ella sin preguntar, aunque el modo sea «guiado directo».
    const pedirConfirmacion = prefs.autonomia === 'confirmar' || asiento.motivo === 'objeto encima';

    if (pedirConfirmacion) {
      this.setFase('confirmando', 'Asiento propuesto. Esperando confirmación (di sí, otro o calla).');
      this.feedback.anunciar(
        `${this.fraseAsiento(asiento)}${avisoObs} ¿Te guío ${asiento.motivo === 'objeto encima' ? 'de todos modos' : 'a ese sitio'}? Di sí, otro o calla.`,
        {
          tipo,
          prioridad: 'alta',
          earcon: 'encontrado',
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
          tipo: 'duda', prioridad: 'normal',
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
      });
      this.ultimoAvisoT = ahora;
      return;
    }
    this.iniciarBusqueda();
  }

  describirEntorno() {
    if (!this.ultimaEscena) {
      this.feedback.anunciar('La cámara aún no está activa.', {
        tipo: 'duda', prioridad: 'alta',
      });
      return;
    }
    const esc = this.ultimaEscena;
    if (esc.oscura) {
      this.feedback.anunciar('La imagen está muy oscura y no puedo confirmar los asientos. Revisa la luz o reinicia la cámara.', {
        tipo: 'aviso', prioridad: 'alta',
      });
      return;
    }
    const l = esc.libres.length;
    const conObjeto = esc.dudosos.filter(a => a.motivo === 'objeto encima').length;
    const d = esc.dudosos.length - conObjeto;
    const o = esc.ocupados.length;
    const partes = [l === 1 ? '1 sitio libre' : `${l} sitios libres`];
    if (d > 0) partes.push(d === 1 ? '1 dudoso' : `${d} dudosos`);
    if (conObjeto > 0) {
      partes.push(conObjeto === 1 ? '1 con cosas encima, puede estar ocupado' : `${conObjeto} con cosas encima, pueden estar ocupados`);
    }
    partes.push(o === 1 ? '1 ocupado' : `${o} ocupados`);
    this.feedback.anunciar(`Veo ${partes.join(', ')}.`, {
      tipo: l > 0 ? 'ok' : 'duda',
      prioridad: 'alta',
      earcon: 'ok',
      motivo: 'Resumen actual de la percepción visual solicitado por voz.',
    });
  }

  explicarUltimaDecision() {
    const explicacion = this.feedback.ultimaDecision || 'Todavía no he tomado ninguna decisión.';
    this.feedback.anunciar(explicacion, {
      tipo: 'ok',
      prioridad: 'alta',
      earcon: 'ok',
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
    this.feedback.mostrarMensajeSilencioso('En pausa. Listo cuando me llames.', 'ok');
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
          const etq = this.criterio !== 'cercano' ? ` ${ETIQUETA_CRITERIO[this.criterio]}` : '';
          this.feedback.anunciar(`Buscando sitio libre${etq}.`, {
            tipo: 'ok', prioridad: 'normal',
          });
        } else if (ahora - this.inicioBusquedaT > 3200 && ahora - this.ultimoAvisoT > CFG.intervaloSinSitioMs) {
          const extra = this.descartados.length > 0 ? ' o di «reiniciar» para volver a considerar sitios descartados' : '';
          this.feedback.anunciar(
            `No veo sitios libres estables. Gira despacio a un lado y vuelvo a mirar${extra}.`,
            {
              tipo: 'duda',
              prioridad: 'normal',
              earcon: 'duda',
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
        motivo: 'Distancia estimada menor de un paso.',
      });
      this.objetivo = null;
      this.setFase('llegado', 'Asiento alcanzado.');
      return;
    }

    // Regla #1: nunca afirmar libre si pasó a dudoso
    if (cambioADudoso) {
      const textoDudoso = sigueCandidato.motivo === 'objeto encima'
        ? `Cuidado, ahora veo ${sigueCandidato.objetoEncima || 'algo'} en el sitio ${direccion(this.objetivo.angulo)}: puede estar ocupado. Di «otro» para buscar otro.`
        : `Cuidado, ya no estoy seguro de que el sitio ${direccion(this.objetivo.angulo)} esté libre. Di «otro» si prefieres cambiar.`;
      this.feedback.anunciar(
        textoDudoso,
        {
          tipo: 'duda',
          prioridad: 'alta',
          earcon: 'duda',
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
        this.feedback.anunciar(`Para. Hay ${obs.nombre} en el camino: ve ${obs.rodear}.`, {
          tipo: 'aviso',
          prioridad: 'critica',
          earcon: 'aviso',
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
      });
      this.ultimoAvisoT = ahora;
    }
  }

  // Lee en voz alta las órdenes disponibles («ayuda», «qué puedo decir»)
  decirAyuda() {
    this.feedback.anunciar(
      'Puedes decir: dónde me siento, más lejos, sitio apartado, a la izquierda, a la derecha, sí, otro sitio, repite, qué ves, por qué, modo aula o calla.',
      { tipo: 'ok', prioridad: 'alta', earcon: 'ok', motivo: 'Has pedido la lista de órdenes de voz.' }
    );
  }

  // Intérprete tolerante de comandos transcritos por Whisper (español)
  procesarComando(textoBruto, origen = 'voz', onCambioModo = null) {
    const limpio = String(textoBruto || '').trim();
    if (!limpio) return { accion: 'vacio' };

    const normal = limpio
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[¿?¡!.,;:()\[\]«»"]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!normal || normal.length < 2) return { accion: 'ruido' };

    // Feria (grupos 6 y 10): a Whisper Tiny le cuesta reconocer algunas palabras. Se corrigen las
    // que se parecen mucho a una palabra de orden («isquierda» -> «izquierda», «asiendo» -> «asiento»).
    const t = corregirPalabras(normal);
    this.onEscenaLog(`[${origen}] «${limpio}»${t !== normal ? ` (corregido: «${t}»)` : ''}`);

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
    if (/\b(modo clase|modo aula|discreto|sin voz|solo vibracion)\b/.test(t)) {
      if (onCambioModo) onCambioModo('aula');
      return { accion: 'modo_aula', texto: limpio };
    }
    if (/\b(modo voz|con voz|habla|hablame|auricular)\b/.test(t)) {
      if (onCambioModo) onCambioModo('voz');
      return { accion: 'modo_voz', texto: limpio };
    }

    // 4) Qué sitio quiere (feria, grupo 8: «más acciones», p. ej. un sitio más alejado).
    //    Funciona solo («más lejos») o dentro de la frase («dónde me siento lejos de la gente»).
    const criterio =
      /\b(apartad\w*|tranquil\w*|sin gente|lejos de la gente|lejos de (las )?personas|sin nadie|nadie al lado|(sitio|asiento|silla) sol[oa])\b/.test(t) ? 'apartado'
        : /\b(lejo\w*|alejad\w*|lejan\w*|al fondo|del fondo|mas atras)\b/.test(t) ? 'lejos'
          : /\bizquierd\w*/.test(t) ? 'izquierda'
            : /\bderech\w*/.test(t) ? 'derecha'
              : /\b(cerca\w*|cercan\w*|proxim\w*)\b/.test(t) ? 'cercano'
                : null;
    if (criterio) {
      this.iniciarBusqueda({ criterio });
      return { accion: 'buscar', criterio, texto: limpio };
    }

    // «Otra vez» / «no te he oído» piden repetir, no rechazar el sitio (llevan «otra» y «no»)
    if (/\b(otra vez|repite|repetir|no te (he )?oido|no te oigo|no te entiendo|no te he entendido)\b/.test(t)) {
      this.repetirUltimaIndicacion();
      return { accion: 'repetir', texto: limpio };
    }

    // 5) Confirmación cuando hay asiento propuesto
    if (this.fase === 'confirmando') {
      if (/\b(si|sip|vale|adelante|guiame|guia|vamos|confirma|confirmar|ok|okey|okay|de acuerdo|claro|perfecto|dale|venga|bueno|correcto|exacto|afirmativo|por favor|yes)\b/.test(t)) {
        this.confirmarObjetivo();
        return { accion: 'confirmar', texto: limpio };
      }
      if (/\b(no|nope|otro|otra|siguiente|ese no|deshacer|cambiar|ignora|descarta|descartar|tampoco)\b/.test(t)) {
        this.descartarYBuscarOtro();
        return { accion: 'deshacer', texto: limpio };
      }
    }

    // 6) Repetir indicación
    if (/\b(de nuevo|como|perdona)\b/.test(t)) {
      this.repetirUltimaIndicacion();
      return { accion: 'repetir', texto: limpio };
    }

    // 7) Deshacer / cambiar de asiento
    if (/\b(otro sitio|otro asiento|otro|otra|siguiente|ese no|deshacer|cambia|cambiar|ignora|descarta)\b/.test(t)) {
      this.descartarYBuscarOtro();
      return { accion: 'deshacer', texto: limpio };
    }

    // 8) Reiniciar descartados
    if (/\b(reinicia|reiniciar|reset|todos)\b/.test(t)) {
      this.iniciarBusqueda({ limpiarDescartados: true });
      return { accion: 'reiniciar', texto: limpio };
    }

    // 9) Consultar entorno
    if (/\b(estado|que ves|cuantos|alrededor|que hay|resumen)\b/.test(t)) {
      this.describirEntorno();
      return { accion: 'estado', texto: limpio };
    }

    // 10) Ayuda: lista de órdenes
    if (/\b(ayuda|ayudame|que puedo decir|que digo|opciones|comandos|ordenes)\b/.test(t) &&
      !/(sient|sentar|asient|silla|sitio)/.test(t)) {
      this.decirAyuda();
      return { accion: 'ayuda', texto: limpio };
    }

    // 11) Buscar asiento
    // Tolerante con lo que Whisper Tiny suele oír mal o junta: «sentó», «siente», «mesiento», «asientos»…
    if (/(sient|sento|sente|sentar|asient|silla|sitio|hueco|plaza|libre|busca|dond|guiame|\bguia\b)/.test(t)) {
      this.iniciarBusqueda();
      return { accion: 'buscar', texto: limpio };
    }

    // No entendido. Si la persona lo pidió (botón, teclado) o hay un sitio pendiente de confirmar,
    // se dice en voz alta. En escucha automática, la clase habla y no se puede contestar a todo,
    // pero se da un tono corto y se muestra en pantalla: así sabe que la oyó (feria, grupos 6 y 10).
    if (origen !== 'vad' || this.fase === 'confirmando') {
      this.feedback.anunciar(
        `No entendí «${limpio}». Puedes decir: dónde me siento, más lejos, sí, otro sitio, qué ves, por qué, ayuda o calla.`,
        { tipo: 'duda', prioridad: 'alta', earcon: 'duda' }
      );
    } else if (normal.split(' ').length <= 6 && !this.feedback.hayHablaAmbiente()) {
      this.feedback.tocarTono('noEntendido');
      this.feedback.mostrarMensajeSilencioso(`Te oí («${limpio}») pero no es una orden. Di «ayuda» para oír las órdenes.`, 'duda');
    }
    return { accion: 'desconocido', texto: limpio };
  }
}
