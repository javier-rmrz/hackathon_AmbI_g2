/*
 * Configuración central y persistencia local (todo en el dispositivo).
 * Rol Percepción: ajusta umbrales de detección, estabilidad y geometría.
 * Rol Interacción: ajusta intervalos de voz, silencio en aula y autonomía.
 */

export const CFG = {
  // Detección COCO-SSD
  minScore: 0.35,             // confianza mínima para considerar una detección
  scoreSeguro: 0.60,          // por debajo => asiento "dudoso" ("no estoy seguro")
  solapePersona: 0.25,        // fracción del asiento cubierta por una persona => ocupado
  solapeObjeto: 0.28,         // mochila/bolso encima => dudoso

  // Estabilidad temporal (gestión de falsos positivos y falsos negativos)
  ventanaEstableMs: 1000,     // el asiento debe verse libre al menos 1 s
  fraccionEstable: 0.70,      // ...en >= 70 % de los fotogramas de esa ventana
  minFramesEstable: 3,        // mínimo de fotogramas antes de confirmar estabilidad
  framesOcupadoConfirm: 3,    // fotogramas seguidos ocupado antes de abortar guiado
  perdidaObjetivoMs: 2200,    // tiempo tolerado sin ver el objetivo antes de rebuscar
  ttlDescartadoMs: 30000,     // tiempo que un asiento rechazado ("otro sitio") queda excluido

  // Geometría (modelo pinhole con adaptación automático vertical/horizontal)
  fovHorizontal: 62,          // grados en orientación apaisada (W >= H)
  fovVertical: 46,            // grados en orientación apaisada
  alturaSillaM: 0.85,         // altura típica de silla de aula (m)
  anchoSillaM: 0.50,          // ancho típico de silla (fallback si está parcialmente oculta por mesa)
  pasoM: 0.70,                // longitud aproximada de un paso
  distanciaLlegadaM: 0.90,    // distancia para anunciar llegada
  distanciaLlegadaClipM: 1.6, // si desaparece abajo estando más cerca de esto => llegada probable
  anchoPasillo: 0.09,         // medio ancho del corredor hacia el asiento (fracción de W)

  // Calidad de imagen (estado perceptible si la cámara está tapada o muy oscura)
  brilloMinimo: 24,           // luma media [0..255] por debajo de la cual avisamos
  framesOscuroConfirm: 8,

  // Ritmo de avisos (evitar sobrecarga cognitiva / pesadez)
  intervaloBucleMs: 150,
  intervaloRecordatorioMs: 5500,
  intervaloSinSitioMs: 6500,
  cooldownObstaculoMs: 2200,
  retardoBuscandoMs: 650,     // solo decir "Buscando sitio" si tarda en aparecer uno estable

  // Audio / Whisper / Silencio en aula ("cuándo NO actuar")
  vadUmbralRms: 0.022,        // energía RMS para inicio de comando de voz
  vadSilencioMs: 700,         // silencio para cerrar una locución
  vadMinHablaMs: 350,         // duración mínima para evitar clics/golpes
  vadMaxHablaMs: 5000,        // duración máxima de un comando
  pausaPostTtsMs: 400,        // margen anti-eco tras terminar de hablar el asistente
  hablaAmbienteUmbral: 0.026, // energía de voz ambiente sostenida en el aula
  hablaAmbienteVentanaMs: 2500,
};

export const ASIENTOS = new Set(['chair', 'couch', 'bench']);
export const OBJETOS_EN_ASIENTO = new Set(['backpack', 'handbag', 'suitcase']);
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
};

const STORAGE_KEY = 'donde_me_siento_prefs_v2';

export const PREFS_DEFAULT = {
  velocidad: 1.25,
  tono: 1.0,
  voz: '',
  vibrar: true,
  tonos: true,
  modoSalida: 'voz',          // 'voz' (auricular) | 'aula' (braille + vibración + tonos, sin TTS)
  autoSilencioAula: true,     // suprime recordatorios TTS si detecta habla continua en el aula
  autonomia: 'confirmar',     // 'confirmar' (Nivel Avanzado) | 'directo'
  modoMicro: 'vad',           // 'vad' (escucha continua) | 'ptt' (pulsar para hablar)
};

export function cargarPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...PREFS_DEFAULT, ...JSON.parse(raw) } : { ...PREFS_DEFAULT };
  } catch {
    return { ...PREFS_DEFAULT };
  }
}

export function guardarPrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Modo privado o cuota agotada: ignorar sin romper el flujo
  }
}
