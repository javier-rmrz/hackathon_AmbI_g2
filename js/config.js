/*
 * Configuración central y persistencia local (todo en el dispositivo).
 * Rol Percepción (Javier): umbrales de detección, estabilidad, suavizado y geometría.
 * Rol Interacción (Martín): voz, faro estéreo, silencio en aula y autonomía.
 */

export const CFG_DEFAULT = {
  // Detección COCO-SSD
  minScore: 0.35,             // confianza mínima para considerar una detección
  scoreSeguro: 0.60,          // por debajo => asiento "dudoso" ("no estoy seguro")
  solapePersona: 0.25,        // fracción del asiento cubierta por una persona => ocupado
  solapeObjeto: 0.28,         // mochila/bolso encima => dudoso
  objetoDentroSilla: 0.60,    // objeto pequeño (móvil, vaso…) con >= 60 % de su caja dentro de la silla => dudoso

  // Estabilidad temporal y suavizado (falsos positivos y falsos negativos)
  ventanaEstableMs: 1000,     // el asiento debe verse libre al menos 1 s
  fraccionEstable: 0.70,      // ...en >= 70 % de los fotogramas de esa ventana
  minFramesEstable: 3,        // mínimo de fotogramas antes de confirmar estabilidad
  framesOcupadoConfirm: 3,    // fotogramas seguidos ocupado antes de abortar guiado
  framesDudosoConfirm: 3,     // fotogramas seguidos dudoso antes de avisar «ya no estoy seguro»
  framesObstaculoConfirm: 2,  // fotogramas seguidos viendo el mismo obstáculo antes de decir «para»
  perdidaObjetivoMs: 2200,    // tiempo tolerado sin ver el objetivo antes de rebuscar
  ttlDescartadoMs: 30000,     // tiempo que un asiento rechazado ("otro sitio") queda excluido
  emaAlpha: 0.38,             // suavizado exponencial de ángulo/distancia durante el guiado

  // Geometría (modelo pinhole con adaptación automática vertical/apaisada)
  fovHorizontal: 62,          // grados en orientación apaisada (W >= H)
  fovVertical: 46,            // grados en orientación apaisada
  alturaSillaM: 0.85,         // altura típica de silla de aula (m)
  anchoSillaM: 0.50,          // ancho típico de silla (mitigación si mesa tapa las patas)
  pasoM: 0.70,                // longitud aproximada de un paso
  distanciaLlegadaM: 0.90,    // distancia para anunciar llegada
  distanciaLlegadaClipM: 1.6, // si desaparece abajo estando más cerca de esto => llegada probable
  anchoPasillo: 0.09,         // medio ancho del corredor hacia el asiento (fracción de W)
  penalizacionObstaculoM: 1.4,// coste extra (m) al puntuar un asiento con obstáculo en el camino
  penalizacionObjetoEncimaM: 3,// sin libres, un dudoso con objeto encima va detrás de uno de confianza baja
  margenLadoGrados: 6,        // «a la izquierda/derecha»: el asiento tiene que estar al menos así de girado
  pesoApartado: 6,            // «sitio apartado»: cuánto pesa estar lejos de otras personas frente a la distancia

  // Calidad de imagen (estado perceptible si la cámara está tapada o muy oscura)
  brilloMinimo: 24,           // luma media [0..255] por debajo de la cual avisamos
  framesOscuroConfirm: 8,

  // Rendimiento y ritmo de avisos
  intervaloBucleMs: 160,      // escritorio (~6 FPS)
  intervaloBucleMovilMs: 280, // modo ligero/móvil (~3.5 FPS)
  intervaloRecordatorioMs: 6000,
  intervaloSinSitioMs: 6500,
  cooldownObstaculoMs: 2200,
  obstaculoDespejadoMs: 1300, // tiempo libre tras un obstáculo para anunciar "camino despejado"
  retardoBuscandoMs: 650,     // solo decir "Buscando sitio" si tarda en aparecer uno estable
  intervaloFaroMs: 1200,      // cadencia base del faro sonoro estéreo

  // Audio / Whisper / Silencio en aula ("cuándo NO actuar")
  vadUmbralRms: 0.022,        // energía RMS mínima para iniciar comando de voz
  vadSilencioMs: 700,         // silencio para cerrar una locución
  vadMinHablaMs: 320,         // duración mínima para filtrar golpes/clics
  vadMaxHablaMs: 5000,        // duración máxima de un comando
  pausaPostTtsMs: 420,        // margen anti-eco tras terminar de hablar el asistente
  colaPttMs: 350,             // se sigue grabando un poco tras soltar el botón (no cortar la última sílaba)
  hablaAmbienteUmbral: 0.026, // energía de voz ambiente sostenida en el aula
  hablaAmbienteVentanaMs: 2500,
};

export const CFG = { ...CFG_DEFAULT };

export function restaurarCFG() {
  Object.assign(CFG, CFG_DEFAULT);
}

export const ASIENTOS = new Set(['chair', 'couch', 'bench']);
// Objetos que, encima de una silla, indican que puede estar reservada (=> "dudoso", nunca "libre").
// COCO-SSD no tiene la clase «abrigo»: cubrimos lo que sí reconoce y, para la ropa, la silla queda
// tapada (confianza baja => dudoso) y al llegar siempre se pide comprobar con la mano o el bastón.
export const OBJETOS_EN_ASIENTO = new Set([
  'backpack', 'handbag', 'suitcase', 'laptop', 'book', 'umbrella', 'bottle', 'cup', 'cell phone', 'teddy bear',
]);
export const OBSTACULOS_BASE = new Set([
  'person', 'dining table', 'backpack', 'suitcase', 'handbag', 'bench', 'potted plant',
]);

export const NOMBRES = {
  person: 'una persona',
  'dining table': 'una mesa',
  chair: 'otra silla',
  couch: 'un sofá',
  backpack: 'una mochila',
  suitcase: 'una maleta',
  handbag: 'un bolso',
  bench: 'un banco',
  'potted plant': 'una planta',
  laptop: 'un portátil',
  book: 'un libro',
  umbrella: 'un paraguas',
  bottle: 'una botella',
  cup: 'un vaso',
  'cell phone': 'un móvil',
  'teddy bear': 'un peluche',
};

export function esDispositivoMovil() {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '') ||
    (typeof window !== 'undefined' && window.innerWidth < 760);
}

const STORAGE_KEY = 'donde_me_siento_prefs_v3';

export function crearPrefsDefault() {
  const movil = esDispositivoMovil();
  return {
    velocidad: 1.25,
    tono: 1.0,
    voz: '',
    vibrar: true,
    tonos: true,
    faroEstereo: true,          // pulso sonoro estéreo paneado hacia el asiento en auriculares
    modoSalida: 'voz',          // 'voz' (auricular) | 'aula' (texto + vibración + tonos, sin TTS)
    autoSilencioAula: true,     // suprime recordatorios TTS si detecta habla continua en el aula
    autonomia: 'confirmar',     // 'confirmar' (Nivel Avanzado) | 'directo'
    // Escucha automática también en el móvil: una persona ciega no tiene que buscar ni mantener
    // pulsado un botón para hablar. «Pulsar para hablar» queda como opción para sitios muy ruidosos.
    modoMicro: 'vad',
    versionPrefs: 4,
    modoLigero: movil,          // 640x480 y pausa de visión durante Whisper
    ruidoBaseRms: 0.008,        // calibrado dinámicamente para el ruido del aula/feria
  };
}

export function cargarPrefs() {
  const base = crearPrefsDefault();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const guardadas = JSON.parse(raw);
    // Móviles que ya abrieron la app guardaron «pulsar para hablar» por defecto: se pasa a automática
    if ((guardadas.versionPrefs || 0) < 4) {
      delete guardadas.modoMicro;
      delete guardadas.versionPrefs;
    }
    return { ...base, ...guardadas };
  } catch {
    return base;
  }
}

export function guardarPrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Modo privado o cuota agotada: ignorar
  }
}
