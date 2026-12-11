/*
 * Uso desde el móvil (Android / iPhone) — Rol Pruebas (Jorge)
 *   1. Código QR con el enlace público HTTPS de la app (GitHub Pages).
 *   2. Desbloqueo de audio en el primer toque (iOS/Safari no deja hablar ni sonar sin un gesto).
 *   3. Pantalla siempre encendida mientras la cámara está activa (Screen Wake Lock API).
 *
 * El QR se genera en el propio navegador: el enlace no se envía a ningún servicio externo.
 */

// Dirección pública de la app. La cámara y el micrófono del móvil solo funcionan con HTTPS,
// por eso desde «localhost» el QR apunta siempre a GitHub Pages.
export const URL_PUBLICA = 'https://javier-rmrz.github.io/hackathon_AmbI_g2/';

function esOrigenLocal() {
  const h = location.hostname;
  return location.protocol === 'file:' || h === 'localhost' || h === '127.0.0.1' || h === '[::1]' ||
    /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h);
}

export function urlParaMovil() {
  if (location.protocol === 'https:' && !esOrigenLocal()) {
    return location.origin + location.pathname.replace(/index\.html$/, '');
  }
  return URL_PUBLICA;
}

// ---------------------------------------------------------------------------
// 1) Diálogo con código QR
// ---------------------------------------------------------------------------
export function iniciarDialogoMovil({ boton, dialogo, onLog = () => {} }) {
  if (!boton || !dialogo) return;
  const elQr = dialogo.querySelector('#qrCodigo');
  const elUrl = dialogo.querySelector('#qrUrl');
  const elAviso = dialogo.querySelector('#qrAviso');
  const btnCopiar = dialogo.querySelector('#btnCopiarUrl');
  const btnDescargar = dialogo.querySelector('#btnDescargarQr');
  let ultimaUrlQr = '';

  function pintarQr(url) {
    elUrl.textContent = url;
    if (typeof window.qrcode !== 'function') {
      elQr.textContent = 'No se pudo cargar el generador de QR. Usa el enlace de abajo.';
      return;
    }
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    elQr.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
    ultimaUrlQr = url;
  }

  boton.addEventListener('click', () => {
    const url = urlParaMovil();
    pintarQr(url);
    if (esOrigenLocal()) {
      elAviso.hidden = false;
      elAviso.textContent =
        'Estás en una copia local. El QR apunta a la versión publicada en GitHub Pages: ' +
        'el móvil necesita HTTPS para usar la cámara y el micrófono.';
    } else {
      elAviso.hidden = true;
    }
    if (typeof dialogo.showModal === 'function') dialogo.showModal();
    else dialogo.setAttribute('open', '');
    onLog(`QR para móvil mostrado (${url}).`);
  });

  btnCopiar?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(ultimaUrlQr || urlParaMovil());
      btnCopiar.textContent = 'Enlace copiado';
    } catch {
      btnCopiar.textContent = 'Copia el enlace a mano';
    }
    setTimeout(() => { btnCopiar.textContent = 'Copiar enlace'; }, 2000);
  });

  // Descarga el QR como PNG de 1024 px (para imprimirlo en el puesto de la feria).
  // Se dibuja módulo a módulo en un canvas: no depende de cómo cada navegador rasteriza un SVG.
  btnDescargar?.addEventListener('click', () => {
    if (!ultimaUrlQr || typeof window.qrcode !== 'function') return;
    const qr = window.qrcode(0, 'M');
    qr.addData(ultimaUrlQr);
    qr.make();
    const n = qr.getModuleCount();
    const margen = 4;
    const celda = Math.floor(1024 / (n + margen * 2));
    const lado = celda * (n + margen * 2);
    const c = document.createElement('canvas');
    c.width = lado; c.height = lado;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, lado, lado);
    g.fillStyle = '#000';
    for (let fila = 0; fila < n; fila++) {
      for (let col = 0; col < n; col++) {
        if (qr.isDark(fila, col)) g.fillRect((col + margen) * celda, (fila + margen) * celda, celda, celda);
      }
    }
    const a = document.createElement('a');
    a.download = 'qr-donde-me-siento.png';
    a.href = c.toDataURL('image/png');
    a.click();
  });
}

// ---------------------------------------------------------------------------
// 2) Desbloqueo de audio en el primer gesto (necesario en iPhone/Safari y útil en Android)
// ---------------------------------------------------------------------------
export function desbloquearAudioEnPrimerGesto(feedback) {
  const desbloquear = () => {
    try { feedback.asegurarAudioCtx?.(); } catch { /* sin Web Audio */ }
    if ('speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      window.speechSynthesis.speak(u);
    }
    window.removeEventListener('pointerdown', desbloquear, true);
    window.removeEventListener('keydown', desbloquear, true);
  };
  window.addEventListener('pointerdown', desbloquear, true);
  window.addEventListener('keydown', desbloquear, true);
}

// ---------------------------------------------------------------------------
// 3) Pantalla encendida mientras se guía (si el móvil se bloquea, se pierde la cámara)
// ---------------------------------------------------------------------------
let wakeLock = null;
let quiereWakeLock = false;

export async function mantenerPantallaEncendida(activar) {
  quiereWakeLock = activar;
  if (!('wakeLock' in navigator)) return false;
  try {
    if (activar && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!activar && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
    return true;
  } catch {
    return false;
  }
}

// El navegador libera el bloqueo al cambiar de pestaña: se recupera al volver
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && quiereWakeLock && !wakeLock) {
    mantenerPantallaEncendida(true);
  }
});
