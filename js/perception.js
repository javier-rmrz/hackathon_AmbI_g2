/*
 * Percepción visual en el dispositivo (COCO-SSD + geometría + estabilidad + ruta segura).
 * Rol Percepción (Javier): qué entra al modelo, qué sale, umbrales y estimación espacial.
 * Ningún fotograma sale del navegador.
 */

import { CFG, ASIENTOS, OBJETOS_EN_ASIENTO, OBSTACULOS_BASE, NOMBRES } from './config.js';

let modelo = null;
const brilloCanvas = document.createElement('canvas');
brilloCanvas.width = 32;
brilloCanvas.height = 24;
const brilloCtx = brilloCanvas.getContext('2d', { willReadFrequently: true });

export async function cargarModeloVision(onEstado) {
  if (modelo) return modelo;
  if (onEstado) onEstado('Cargando modelo de visión local (COCO-SSD)…');
  modelo = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
  return modelo;
}

export function modeloVisionListo() {
  return Boolean(modelo);
}

export async function detectarFrame(fuente) {
  if (!modelo) throw new Error('Modelo de visión no cargado');
  return modelo.detect(fuente, 30, CFG.minScore);
}

// Estima brillo medio [0..255] en un muestreo 32x24 para detectar cámara tapada o aula a oscuras
export function estimarBrillo(fuente) {
  try {
    brilloCtx.clearRect(0, 0, brilloCanvas.width, brilloCanvas.height);
    brilloCtx.drawImage(fuente, 0, 0, brilloCanvas.width, brilloCanvas.height);
    const { data } = brilloCtx.getImageData(0, 0, brilloCanvas.width, brilloCanvas.height);
    let suma = 0;
    let pixeles = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      pixeles++;
      suma += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return pixeles ? suma / pixeles : null;
  } catch {
    return null;
  }
}

export function areaInterseccion(a, b) {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

export function iou(a, b) {
  const inter = areaInterseccion(a, b);
  if (inter <= 0) return 0;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

// Ángulo horizontal y distancia aproximada con corrección por orientación (vertical/apaisada)
// y mitigación cuando una mesa oculta la parte inferior de la silla.
export function situar(bbox, W, H) {
  const [x, y, w, h] = bbox;
  const esVertical = H > W;
  const fovH = esVertical ? CFG.fovVertical : CFG.fovHorizontal;
  const fovV = esVertical ? CFG.fovHorizontal : CFG.fovVertical;

  const fx = (W / 2) / Math.tan((fovH / 2) * Math.PI / 180);
  const fy = (H / 2) / Math.tan((fovV / 2) * Math.PI / 180);

  const cx = x + w / 2;
  const cy = y + h / 2;
  const angulo = Math.atan((cx - W / 2) / fx) * 180 / Math.PI; // negativo = izquierda

  const distPorAltura = (CFG.alturaSillaM * fy) / Math.max(h, 1);
  const distPorAncho = (CFG.anchoSillaM * fx) / Math.max(w, 1);

  // Si la caja es muy achatada (h < 0.85 * w), suele haber una mesa tapando las patas:
  // promediamos altura y ancho para no sobrestimar el doble los pasos.
  const parcialmenteOculta = h < w * 0.85;
  const distancia = parcialmenteOculta
    ? Math.min(distPorAltura, (distPorAltura + distPorAncho) / 2)
    : distPorAltura;

  const tocaBordeInferior = (y + h) >= H * 0.93;

  return {
    cx,
    cy,
    base: y + h,
    angulo,
    distancia,
    parcialmenteOculta,
    tocaBordeInferior,
  };
}

// Suavizado exponencial (EMA) para estabilizar ángulo y distancia durante el seguimiento
export function suavizarObjetivo(previo, actual) {
  if (!previo) return actual;
  const a = CFG.emaAlpha;
  return {
    ...actual,
    angulo: previo.angulo * (1 - a) + actual.angulo * a,
    distancia: previo.distancia * (1 - a) + actual.distancia * a,
  };
}

// Dirección en lenguaje de reloj + lado, nunca "allí" ni "por ahí"
export function direccion(angulo) {
  if (Math.abs(angulo) < 8) return 'justo delante de ti, a las 12';
  const hora = Math.round(12 + angulo / 30);
  const horaTxt = hora <= 0 ? hora + 12 : hora > 12 ? hora - 12 : hora;
  const lado = angulo < 0 ? 'a tu izquierda' : 'a tu derecha';
  return `${horaTxt === 1 ? 'a la 1' : 'a las ' + horaTxt}, ${lado}`;
}

export function pasos(distancia) {
  const n = Math.max(1, Math.round(distancia / CFG.pasoM));
  return n === 1 ? 'a un paso' : `a unos ${n} pasos`;
}

// Analiza las predicciones de COCO-SSD separando estrictamente libres, dudosos y ocupados.
export function analizarEscena(preds, W, H, brillo = 128) {
  const personas = preds.filter(p => p.class === 'person');
  const objetos = preds.filter(p => OBJETOS_EN_ASIENTO.has(p.class));

  const asientos = preds.filter(p => ASIENTOS.has(p.class)).map((p, idx) => {
    const area = Math.max(p.bbox[2] * p.bbox[3], 1);
    const cubiertoPersona = Math.max(0, ...personas.map(q => areaInterseccion(p.bbox, q.bbox) / area));
    // Objeto encima de la silla (para poder decir qué hay: «parece tener un portátil encima»).
    // Cuenta si tapa buena parte de la silla (mochila) o si el objeto está casi entero dentro
    // de la silla (móvil, vaso, libro: son pequeños y apenas tapan superficie).
    let cubiertoObjeto = 0;
    let objetoEncima = null;
    for (const q of objetos) {
      const inter = areaInterseccion(p.bbox, q.bbox);
      if (inter <= 0) continue;
      const fSilla = inter / area;
      const fObjeto = inter / Math.max(q.bbox[2] * q.bbox[3], 1);
      const f = fObjeto >= CFG.objetoDentroSilla ? Math.max(fSilla, CFG.solapeObjeto + 0.01) : fSilla;
      if (f > cubiertoObjeto) { cubiertoObjeto = f; objetoEncima = q.class; }
    }

    let estado = 'libre';
    let motivo = 'despejado';
    if (cubiertoPersona > CFG.solapePersona) {
      estado = 'ocupado';
      motivo = 'persona';
    } else if (cubiertoObjeto > CFG.solapeObjeto) {
      estado = 'dudoso';
      motivo = 'objeto encima';
    } else if (p.score < CFG.scoreSeguro) {
      estado = 'dudoso';
      motivo = 'confianza baja';
    }

    return {
      id: idx,
      ...p,
      ...situar(p.bbox, W, H),
      estado,
      motivo,
      objetoEncima: motivo === 'objeto encima' ? (NOMBRES[objetoEncima] || objetoEncima) : null,
    };
  });

  // Obstáculos: personas, mesas, mochilas y otras sillas (filtraremos la silla objetivo al trazar corredor)
  const obstaculos = preds
    .filter(p => OBSTACULOS_BASE.has(p.class) || p.class === 'chair' || p.class === 'couch')
    .map(p => ({ ...p, base: p.bbox[1] + p.bbox[3], cx: p.bbox[0] + p.bbox[2] / 2 }));

  const libres = asientos.filter(a => a.estado === 'libre');
  const dudosos = asientos.filter(a => a.estado === 'dudoso');
  const ocupados = asientos.filter(a => a.estado === 'ocupado');

  return {
    W,
    H,
    brillo,
    oscura: brillo < CFG.brilloMinimo,
    asientos,
    libres,
    dudosos,
    ocupados,
    candidatos: [...libres, ...dudosos],
    obstaculos,
  };
}

// Emparejamiento espacial robusto entre frames (combina IoU y proximidad de centroide)
export function esMismoAsiento(a, b, W) {
  if (a.bbox && b.bbox && iou(a.bbox, b.bbox) >= 0.25) return true;
  const tol = Math.max(0.14 * W, a.bbox ? Math.max(a.bbox[2], a.bbox[3]) * 0.65 : 0);
  return Math.abs(a.cx - b.cx) < tol && Math.abs(a.cy - b.cy) < tol;
}

// Con varias sillas juntas, varias pueden «parecerse» al objetivo. Se queda solo con la mejor:
// la que más se solapa con él o, si ninguna se solapa, la de centro más cercano.
// Así no se confunde con la silla de al lado (ni se cree que «se ha ocupado» por la de al lado).
export function buscarCorrespondencia(lista, objetivo, W) {
  let mejor = null;
  let mejorPuntos = -Infinity;
  for (const a of lista) {
    if (!esMismoAsiento(a, objetivo, W)) continue;
    const solape = a.bbox && objetivo.bbox ? iou(a.bbox, objetivo.bbox) : 0;
    const dist = Math.hypot(a.cx - objetivo.cx, a.cy - objetivo.cy) / Math.max(W, 1);
    const puntos = solape - dist;
    if (puntos > mejorPuntos) { mejorPuntos = puntos; mejor = a; }
  }
  return mejor;
}

// Comprueba si un asiento está en la lista temporal de descartados ("otro sitio" / deshacer)
export function estaDescartado(asiento, descartados, W, ahora) {
  return descartados.some(d => (ahora - d.t < CFG.ttlDescartadoMs) && esMismoAsiento(asiento, d, W));
}

// Estabilidad temporal: exige presencia consistente durante 1 s (>= 70% de los frames)
export function esEstable(asiento, historial, W, ahora, soloSeguro = true) {
  const ventana = historial.filter(f => ahora - f.t <= CFG.ventanaEstableMs);
  if (ventana.length < CFG.minFramesEstable) return false;

  const vistos = ventana.filter(f => {
    const lista = soloSeguro ? f.libres : f.candidatos;
    return lista.some(l => esMismoAsiento(l, asiento, W));
  }).length;

  return (vistos / ventana.length) >= CFG.fraccionEstable;
}

// Primer obstáculo en el corredor entre la persona (abajo, centro) y el asiento objetivo.
export function obstaculoEnCamino(esc, objetivo) {
  const { W, H } = esc;
  const x0 = W / 2;
  const y0 = H;
  const x1 = objetivo.cx;
  const y1 = objetivo.base;
  const medio = CFG.anchoPasillo * W;

  let peor = null;
  for (const o of esc.obstaculos) {
    if (o.base <= y1 + 0.03 * H) continue;
    if (objetivo.bbox && iou(o.bbox, objetivo.bbox) > 0.35) continue;
    if (objetivo.bbox && areaInterseccion(o.bbox, objetivo.bbox) > 0.5 * o.bbox[2] * o.bbox[3]) continue;

    const t = (H - o.base) / Math.max(H - y1, 1); // 0 = a tus pies, 1 = en el asiento
    const xc = x0 + (x1 - x0) * Math.min(Math.max(t, 0), 1);
    const [ox, , ow] = o.bbox;

    if (ox < xc + medio && ox + ow > xc - medio) {
      if (!peor || o.base > peor.base) {
        peor = { ...o, xc };
      }
    }
  }

  if (!peor) return null;
  const centro = peor.bbox[0] + peor.bbox[2] / 2;
  const rodear = centro > peor.xc ? 'por la izquierda' : 'por la derecha';
  const nombre = NOMBRES[peor.class] || peor.class;
  return {
    nombre,
    rodear,
    clave: `${nombre}|${rodear}`,
    bbox: peor.bbox,
  };
}

// Calcula coste de seguridad de un candidato: prioriza caminos despejados frente a caminos bloqueados
export function puntuarCandidato(esc, asiento) {
  const obs = obstaculoEnCamino(esc, asiento);
  const coste = asiento.distancia + (obs ? CFG.penalizacionObstaculoM : 0);
  return { asiento, obs, coste };
}
