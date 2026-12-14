/*
 * Dibujo de depuración sobre el canvas (solo para el equipo y la feria de demos;
 * la persona ciega usa voz/faro estéreo, lector de pantalla y vibración).
 */

import { CFG } from './config.js';
import { estaDescartado, obstaculoEnCamino } from './perception.js';

// Formatea hora de reloj y lado de forma ultracompacta ("12h", "1h der", "11h izq")
function direccionCorta(angulo) {
  if (Math.abs(angulo) < 8) return '12h frente';
  const hora = Math.round(12 + angulo / 30);
  const horaTxt = hora <= 0 ? hora + 12 : hora > 12 ? hora - 12 : hora;
  const lado = angulo < 0 ? 'izq' : 'der';
  return `${horaTxt}h ${lado}`;
}

function pasosCortos(distancia, pasoM = 0.7) {
  const n = Math.max(1, Math.round(distancia / pasoM));
  return `${n}p`;
}

export function dibujarEscena(ctx, lienzo, esc, guia, espejoActivo, ahora, fondoSintetico = null) {
  const { W, H } = esc;
  if (lienzo.width !== W || lienzo.height !== H) {
    lienzo.width = W;
    lienzo.height = H;
  }
  ctx.clearRect(0, 0, W, H);

  // Fondo limpio cuando se demuestra un escenario de fallo sin cámara
  if (fondoSintetico) {
    ctx.fillStyle = esc.oscura ? '#050608' : '#111622';
    ctx.fillRect(0, 0, W, H);
    if (!esc.oscura) {
      ctx.strokeStyle = 'rgba(130, 160, 210, 0.12)';
      ctx.lineWidth = 1;
      for (let x = 0; x < W; x += 80) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = 0; y < H; y += 80) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
    }
    ctx.fillStyle = 'rgba(20, 42, 71, 0.88)';
    ctx.fillRect(14, 14, Math.min(W - 28, 620), 34);
    ctx.fillStyle = '#90caf9';
    ctx.font = '600 16px system-ui, sans-serif';
    ctx.fillText(`Escenario de prueba: ${fondoSintetico}`, 24, 36);
  }

  const grosor = Math.max(2, W / 300);
  ctx.lineWidth = grosor;
  ctx.font = `600 ${Math.max(13, Math.round(W / 46))}px system-ui, sans-serif`;

  const m = (b) => (espejoActivo ? [W - b[0] - b[2], b[1], b[2], b[3]] : b);
  const mx = (x) => (espejoActivo ? W - x : x);

  const caja = (b, color, etiqueta, relleno = null) => {
    const [bx, by, bw, bh] = m(b);
    if (relleno) {
      ctx.fillStyle = relleno;
      ctx.fillRect(bx, by, bw, bh);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = grosor;
    ctx.strokeRect(bx, by, bw, bh);

    if (etiqueta) {
      const pad = 5;
      const anchoTxt = ctx.measureText(etiqueta).width + pad * 2;
      const altoTxt = Math.max(20, Math.round(W / 36));
      const ty = Math.max(altoTxt, by);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
      ctx.fillRect(bx, ty - altoTxt, anchoTxt, altoTxt);
      ctx.fillStyle = color;
      ctx.fillText(etiqueta, bx + pad, ty - 5);
    }
  };

  // 1) Obstáculos (personas en azul, resto en naranja)
  for (const o of esc.obstaculos) {
    if (o.class === 'chair' || o.class === 'couch') continue;
    caja(
      o.bbox,
      o.class === 'person' ? '#42a5f5' : '#ff9800',
      o.class,
      fondoSintetico ? (o.class === 'person' ? 'rgba(66,165,245,0.14)' : 'rgba(255,152,0,0.14)') : null
    );
  }

  // 2) Asientos clasificados
  for (const a of esc.asientos) {
    const descartado = estaDescartado(a, guia.descartados, W, ahora);
    let color = '#4caf50';
    let etiqueta = `libre ${Math.round(a.score * 100)}% · ${pasosCortos(a.distancia, CFG.pasoM)}`;

    if (descartado) {
      color = '#9e9e9e';
      etiqueta = 'descartado (30s)';
    } else if (a.estado === 'ocupado') {
      color = '#ef5350';
      etiqueta = `ocupado ${Math.round(a.score * 100)}%`;
    } else if (a.estado === 'dudoso') {
      color = '#ffb300';
      etiqueta = `dudoso (${a.motivo})`;
    }

    caja(a.bbox, color, etiqueta, fondoSintetico ? `${color}22` : null);
  }

  // 3) Objetivo activo + corredor de obstáculos
  if (guia.objetivo) {
    const o = guia.objetivo;
    const [bx, by, bw, bh] = m(o.bbox);
    const tx = mx(o.cx);
    const medio = CFG.anchoPasillo * W;
    const obs = obstaculoEnCamino(esc, o);

    ctx.fillStyle = obs
      ? 'rgba(239, 83, 80, 0.20)'
      : guia.fase === 'confirmando'
      ? 'rgba(255, 235, 59, 0.16)'
      : 'rgba(76, 175, 80, 0.18)';
    ctx.beginPath();
    ctx.moveTo(W / 2 - medio, H);
    ctx.lineTo(tx - medio, o.base);
    ctx.lineTo(tx + medio, o.base);
    ctx.lineTo(W / 2 + medio, H);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = guia.fase === 'confirmando' ? '#ffeb3b' : '#ffffff';
    ctx.lineWidth = grosor * 2;
    ctx.strokeRect(bx, by, bw, bh);

    ctx.setLineDash([10, 8]);
    ctx.beginPath();
    ctx.moveTo(W / 2, H);
    ctx.lineTo(tx, o.base);
    ctx.stroke();
    ctx.setLineDash([]);

    // Etiqueta de objetivo en la parte inferior del corredor
    const tag = `${guia.fase === 'confirmando' ? 'PROPUESTO' : 'OBJETIVO'} · ${direccionCorta(o.angulo)} · ${pasosCortos(o.distancia, CFG.pasoM)}`;
    const tw = ctx.measureText(tag).width + 14;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
    ctx.fillRect(W / 2 - tw / 2, H - 34, tw, 26);
    ctx.fillStyle = guia.fase === 'confirmando' ? '#ffeb3b' : '#ffffff';
    ctx.fillText(tag, W / 2 - tw / 2 + 7, H - 16);
  }

  // 4) Aviso visual si la imagen está demasiado oscura
  if (esc.oscura) {
    ctx.fillStyle = 'rgba(183, 28, 28, 0.88)';
    ctx.fillRect(0, H / 2 - 26, W, 52);
    ctx.fillStyle = '#fff';
    ctx.font = '700 20px system-ui, sans-serif';
    ctx.fillText('Cámara demasiado oscura o tapada', 24, H / 2 + 7);
  }
}
