/*
 * Dibujo de depuración sobre el canvas (solo para el equipo y la feria de demos;
 * la persona ciega usa voz/earcons, línea braille aria-live y vibración).
 */

import { CFG } from './config.js';
import { estaDescartado } from './perception.js';

export function dibujarEscena(ctx, lienzo, esc, guia, espejoActivo, ahora) {
  const { W, H } = esc;
  if (lienzo.width !== W || lienzo.height !== H) {
    lienzo.width = W;
    lienzo.height = H;
  }
  ctx.clearRect(0, 0, W, H);

  const grosor = Math.max(2, W / 300);
  ctx.lineWidth = grosor;
  ctx.font = `600 ${Math.max(13, Math.round(W / 46))}px system-ui, sans-serif`;

  const m = (b) => (espejoActivo ? [W - b[0] - b[2], b[1], b[2], b[3]] : b);
  const mx = (x) => (espejoActivo ? W - x : x);

  const caja = (b, color, etiqueta) => {
    const [bx, by, bw, bh] = m(b);
    ctx.strokeStyle = color;
    ctx.lineWidth = grosor;
    ctx.strokeRect(bx, by, bw, bh);

    if (etiqueta) {
      const pad = 4;
      const anchoTxt = ctx.measureText(etiqueta).width + pad * 2;
      const altoTxt = Math.max(18, Math.round(W / 38));
      const ty = Math.max(altoTxt, by);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(bx, ty - altoTxt, anchoTxt, altoTxt);
      ctx.fillStyle = color;
      ctx.fillText(etiqueta, bx + pad, ty - 4);
    }
  };

  // 1) Obstáculos (personas en azul, resto en naranja; omitimos sillas que se pintan abajo)
  for (const o of esc.obstaculos) {
    if (o.class === 'chair' || o.class === 'couch') continue;
    caja(o.bbox, o.class === 'person' ? '#42a5f5' : '#ff9800', o.class);
  }

  // 2) Asientos clasificados
  for (const a of esc.asientos) {
    const descartado = estaDescartado(a, guia.descartados, W, ahora);
    let color = '#4caf50';
    let etiqueta = `libre ${Math.round(a.score * 100)}%`;

    if (descartado) {
      color = '#9e9e9e';
      etiqueta = 'descartado';
    } else if (a.estado === 'ocupado') {
      color = '#ef5350';
      etiqueta = `ocupado ${Math.round(a.score * 100)}%`;
    } else if (a.estado === 'dudoso') {
      color = '#ffb300';
      etiqueta = `dudoso (${a.motivo})`;
    }

    caja(a.bbox, color, etiqueta);
  }

  // 3) Objetivo activo + corredor de obstáculos
  if (guia.objetivo) {
    const o = guia.objetivo;
    const [bx, by, bw, bh] = m(o.bbox);
    const tx = mx(o.cx);
    const medio = CFG.anchoPasillo * W;

    // Corredor semitransparente desde los pies hasta el asiento
    ctx.fillStyle = guia.fase === 'confirmando' ? 'rgba(255, 235, 59, 0.14)' : 'rgba(76, 175, 80, 0.16)';
    ctx.beginPath();
    ctx.moveTo(W / 2 - medio, H);
    ctx.lineTo(tx - medio, o.base);
    ctx.lineTo(tx + medio, o.base);
    ctx.lineTo(W / 2 + medio, H);
    ctx.closePath();
    ctx.fill();

    // Recuadro destacado + línea guía
    ctx.strokeStyle = guia.fase === 'confirmando' ? '#ffeb3b' : '#ffffff';
    ctx.lineWidth = grosor * 2;
    ctx.strokeRect(bx, by, bw, bh);

    ctx.setLineDash([10, 8]);
    ctx.beginPath();
    ctx.moveTo(W / 2, H);
    ctx.lineTo(tx, o.base);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 4) Aviso visual si la imagen está demasiado oscura
  if (esc.oscura) {
    ctx.fillStyle = 'rgba(183, 28, 28, 0.78)';
    ctx.fillRect(0, 0, W, 38);
    ctx.fillStyle = '#fff';
    ctx.fillText('Cámara demasiado oscura o tapada', 12, 25);
  }
}
