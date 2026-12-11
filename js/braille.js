/*
 * Utilidades para línea Braille refrescable de 40 celdas (estándar en aula universitaria).
 * - Compacta mensajes críticos para que quepan sin desplazamiento en 40 celdas.
 * - Genera vista previa Unicode Braille (español grado 1) para el equipo y la demo.
 */

export const CELDAS_BRAILLE = 40;

// Mapeo básico español grado 1 a puntos Braille Unicode (U+2800..U+28FF)
const MAPA_BRAILLE = {
  ' ': '\u2800',
  a: '⠁', b: '⠃', c: '⠉', d: '⠙', e: '⠑', f: '⠋', g: '⠛', h: '⠓', i: '⠊', j: '⠚',
  k: '⠅', l: '⠇', m: '⠍', n: '⠝', ñ: '⠻', o: '⠕', p: '⠏', q: '⠟', r: '⠗', s: '⠎',
  t: '⠞', u: '⠥', v: '⠧', w: '⠺', x: '⠭', y: '⠽', z: '⠵',
  á: '⠷', é: '⠮', í: '⠌', ó: '⠬', ú: '⠾', ü: '⠳',
  '0': '⠚', '1': '⠁', '2': '⠃', '3': '⠉', '4': '⠙', '5': '⠑',
  '6': '⠋', '7': '⠛', '8': '⠓', '9': '⠊',
  '.': '⠄', ',': '⠂', ';': '⠆', ':': '⠒', '?': '⠢', '¿': '⠢', '!': '⠖', '¡': '⠖',
  '-': '⠤', '·': '⠐', '/': '⠸', '(': '⠣', ')': '⠜',
};

const SIGNO_NUM = '⠼';
const SIGNO_MAYUS = '⠨';

// Convierte una cadena a vista previa Braille Unicode limitada a 40 celdas
export function aBrailleUnicode(texto, maxCeldas = CELDAS_BRAILLE) {
  const str = String(texto || '').trim();
  let out = '';
  let enNumero = false;

  for (const ch of str) {
    if (out.length >= maxCeldas) break;
    const esDigito = ch >= '0' && ch <= '9';
    const esMayus = ch !== ch.toLowerCase() && ch === ch.toUpperCase();
    const low = ch.toLowerCase();

    if (esDigito && !enNumero) {
      if (out.length + 1 >= maxCeldas) break;
      out += SIGNO_NUM;
      enNumero = true;
    } else if (!esDigito) {
      enNumero = false;
    }

    if (esMayus && !esDigito && MAPA_BRAILLE[low]) {
      if (out.length + 1 >= maxCeldas) break;
      out += SIGNO_MAYUS;
    }

    out += MAPA_BRAILLE[low] || '⠿';
  }
  return out;
}

// Formatea hora de reloj y lado de forma ultracompacta ("12h", "1h der", "11h izq")
export function direccionCorta(angulo) {
  if (Math.abs(angulo) < 8) return '12h frente';
  const hora = Math.round(12 + angulo / 30);
  const horaTxt = hora <= 0 ? hora + 12 : hora > 12 ? hora - 12 : hora;
  const lado = angulo < 0 ? 'izq' : 'der';
  return `${horaTxt}h ${lado}`;
}

export function pasosCortos(distancia, pasoM = 0.7) {
  const n = Math.max(1, Math.round(distancia / pasoM));
  return `${n}p`;
}

// Garantiza que cualquier texto compacto no pase de 40 celdas
export function ajustar40Celdas(texto) {
  const limpio = String(texto || '').replace(/\s+/g, ' ').trim();
  if (limpio.length <= CELDAS_BRAILLE) return limpio;
  return limpio.slice(0, CELDAS_BRAILLE - 1).trimEnd() + '…';
}
