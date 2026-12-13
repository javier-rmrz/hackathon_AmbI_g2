/*
 * Web Worker para Whisper en local (@huggingface/transformers v3).
 * Todo el reconocimiento de voz ocurre en el navegador (WASM). Ningún audio sale del dispositivo.
 */

import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';

env.allowLocalModels = false;
env.useBrowserCache = true;

let transcriber = null;
let cargando = null;

// Alucinaciones típicas de Whisper-tiny cuando recibe silencio o ruido ambiental corto
const ALUCINACIONES = [
  /^\[.*\]$/,
  /^\(.*\)$/,
  /^subt[ií]tulos/i,
  /^amara\.org/i,
  /^gracias por ver/i,
  /^¡?gracias[.!]*$/i,
  /^(thank you|thanks for watching|you)[.!]*$/i,
  /^suscr[ií]bete/i,
  /^m[uú]sica$/i,
  /^silencio$/i,
  /^blank_audio$/i,
  /^\.+$/,
];

function limpiarTranscripcion(texto) {
  const limpio = String(texto || '').trim();
  if (!limpio) return '';
  if (ALUCINACIONES.some(rx => rx.test(limpio))) return '';
  return limpio;
}

async function obtenerPipeline() {
  if (transcriber) return transcriber;
  if (cargando) return cargando;

  const progress_callback = (p) => {
    self.postMessage({
      tipo: 'progreso',
      archivo: p.file || '',
      progreso: typeof p.progress === 'number' ? Math.round(p.progress) : null,
      estado: p.status || '',
    });
  };

  cargando = (async () => {
    try {
      self.postMessage({ tipo: 'estado', mensaje: 'Cargando Whisper Tiny local (q8)…' });
      transcriber = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny', {
        device: 'wasm',
        dtype: 'q8',
        progress_callback,
      });
    } catch (errPrimario) {
      self.postMessage({
        tipo: 'estado',
        mensaje: 'Reintentando con Xenova/whisper-tiny en local…',
      });
      transcriber = await pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', {
        device: 'wasm',
        progress_callback,
      });
    }
    self.postMessage({ tipo: 'listo' });
    return transcriber;
  })();

  try {
    return await cargando;
  } catch (e) {
    cargando = null;
    throw e;
  }
}

self.addEventListener('message', async (event) => {
  const { tipo, audio, id, origen } = event.data || {};

  if (tipo === 'cargar') {
    try {
      await obtenerPipeline();
    } catch (e) {
      self.postMessage({ tipo: 'error', mensaje: e?.message || 'Error al cargar Whisper local.' });
    }
    return;
  }

  if (tipo === 'transcribir') {
    try {
      const pipe = await obtenerPipeline();
      self.postMessage({ tipo: 'procesando', id });
      const t0 = performance.now();
      const salida = await pipe(audio, {
        language: 'spanish',
        task: 'transcribe',
        chunk_length_s: 15,
        stride_length_s: 3,
      });
      const texto = limpiarTranscripcion(salida?.text || '');
      const ms = Math.round(performance.now() - t0);
      self.postMessage({ tipo: 'resultado', id, texto, ms, origen });
    } catch (e) {
      self.postMessage({
        tipo: 'error',
        id,
        mensaje: e?.message || 'Error transcribiendo el audio en local.',
      });
    }
  }
});
