/*
 * Escenarios interactivos de casos de fallo (Rol Pruebas — Jorge).
 * Alimentan exactamente el mismo pipeline analizarEscena() + MotorGuia que la cámara real,
 * permitiendo demostrar en 5 segundos en la feria cómo responde el sistema a cada fallo previsto.
 */

export const ESCENARIOS_PRUEBA = {
  aula_normal: {
    titulo: '1. Aula normal (2 libres + 1 ocupado)',
    descripcion: 'Permite probar confirmación y deshacer («otro sitio») saltando del 1.º al 2.º asiento.',
    W: 1280,
    H: 720,
    brillo: 135,
    hablaAmbiente: false,
    preds: [
      { class: 'chair', score: 0.88, bbox: [730, 310, 140, 210] }, // libre más cercano (a la 1)
      { class: 'chair', score: 0.85, bbox: [220, 330, 125, 185] }, // 2.º libre (a las 11)
      { class: 'chair', score: 0.90, bbox: [980, 315, 130, 195] }, // ocupado por persona
      { class: 'person', score: 0.94, bbox: [965, 175, 155, 340] },
    ],
  },

  mochila_dudoso: {
    titulo: '2. Falso positivo: mochila encima',
    descripcion: 'Única silla con mochila encima: el sistema NUNCA afirma que está libre y dice «no estoy seguro».',
    W: 1280,
    H: 720,
    brillo: 130,
    hablaAmbiente: false,
    preds: [
      { class: 'chair', score: 0.89, bbox: [570, 310, 145, 210] },
      { class: 'backpack', score: 0.84, bbox: [590, 330, 105, 120] },
    ],
  },

  camino_seguro: {
    titulo: '3. Ruta segura vs ruta bloqueada',
    descripcion: 'Silla a la 1 algo más cerca pero con persona bloqueando; silla a las 11 despejada. Elige la segura.',
    W: 1280,
    H: 720,
    brillo: 135,
    hablaAmbiente: false,
    preds: [
      { class: 'chair', score: 0.88, bbox: [760, 260, 135, 195] },  // libre más cerca, pero con persona delante en su pasillo
      { class: 'person', score: 0.93, bbox: [690, 435, 110, 230] }, // persona bloqueando el pasillo derecho
      { class: 'chair', score: 0.86, bbox: [220, 290, 125, 178] },  // ligeramente más lejos, pasillo izquierdo 100 % despejado
    ],
  },

  ocupacion_subita: {
    titulo: '4. Alguien se sienta en tu sitio',
    descripcion: 'Simula que una persona ocupa la silla elegida durante el guiado y el sistema recalcula otra.',
    W: 1280,
    H: 720,
    brillo: 135,
    hablaAmbiente: false,
    preds: [
      { class: 'chair', score: 0.88, bbox: [730, 310, 140, 210] }, // ahora ocupada
      { class: 'person', score: 0.94, bbox: [715, 175, 165, 340] },
      { class: 'chair', score: 0.86, bbox: [220, 330, 125, 185] }, // alternativa libre
    ],
  },

  obstaculo_dinamico: {
    titulo: '5. Obstáculo cruzándose en el pasillo',
    descripcion: 'Persona frente al asiento libre; pulsar de nuevo cambia el lado o despeja el pasillo.',
    W: 1280,
    H: 720,
    brillo: 135,
    hablaAmbiente: false,
    preds: [
      { class: 'chair', score: 0.90, bbox: [575, 250, 130, 190] },
      { class: 'person', score: 0.92, bbox: [620, 410, 135, 285] }, // persona algo a la derecha -> rodea izquierda
    ],
  },

  camara_oscura: {
    titulo: '6. Cámara tapada / aula a oscuras',
    descripcion: 'Comprueba estado perceptible: avisa explícitamente de que no puede ver los asientos.',
    W: 1280,
    H: 720,
    brillo: 9,
    hablaAmbiente: false,
    preds: [],
  },
};
