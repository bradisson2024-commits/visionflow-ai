// MODO DEMO: respuestas de ejemplo para probar todo el flujo sin clave de Gemini.
// Los datos del radar son FICTICIOS y se marcan como tales.

const pick = (prompt, re, fallback) => (prompt.match(re)?.[1] || fallback).trim();

function capitulo(n, titulo) {
  return {
    bloques: [
      { tipo: 'p', texto: `Este es un texto de ejemplo del capítulo ${n}, "${titulo}". Con su clave de Gemini, aquí aparecerá contenido original escrito para su lector, con ejemplos concretos y **pasos claros**.` },
      { tipo: 'h3', texto: 'Por qué esto importa' },
      { tipo: 'p', texto: 'La mayoría de las personas no falla por falta de ganas, sino por falta de un sistema sencillo. En este capítulo verás uno que puedes aplicar hoy mismo, aunque tengas poco tiempo.' },
      { tipo: 'pasos', items: ['Anota tu situación actual en una hoja.', 'Elige una sola meta para los próximos 30 días.', 'Programa 15 minutos diarios en tu calendario.', 'Revisa tu avance cada domingo.'] },
      { tipo: 'consejo', texto: 'Empieza tan pequeño que te dé risa. La constancia vale más que la intensidad.' },
      { tipo: 'tabla', filas: [['Semana', 'Acción', 'Resultado esperado'], ['1', 'Diagnóstico', 'Saber dónde estás'], ['2', 'Primer cambio', 'Una victoria rápida'], ['3', 'Rutina', 'Hábito en marcha'], ['4', 'Ajuste', 'Sistema propio']] },
      { tipo: 'cita', texto: 'Lo que se mide, mejora.' },
      { tipo: 'ejercicio', texto: 'Antes de pasar al siguiente capítulo:', items: ['Escribe tu meta en una frase.', 'Identifica tu mayor obstáculo.', 'Define tu primera acción para mañana.'] },
    ],
    puntos_clave: ['Un sistema simple supera a la motivación.', 'Mide tu punto de partida.', 'Avanza en pasos pequeños y constantes.'],
  };
}

export function demoResponder(task, prompt) {
  switch (task) {
    case 'radar':
      return { productos: [
        { nombre: '[DEMO] Planner Financeiro Casal', plataforma: 'Hotmart', url: 'sin dato', problema: 'Parejas que discuten por dinero y no logran ahorrar juntas', promesa: 'Organizar las finanzas de pareja en 30 días', publico: 'Parejas jóvenes', formato: 'planner', precio: 'R$ 27', senales: ['Dato ficticio de demostración'], bonos: [{ nombre: 'Planilha de Gastos do Casal', tipo: 'planilla', descripcion: 'Planilla para anotar los gastos de ambos' }, { nombre: 'Checklist da Reunião Financeira', tipo: 'checklist', descripcion: 'Guía para la reunión mensual de dinero en pareja' }, { nombre: 'Aulas Bônus em Vídeo', tipo: 'videoclases', descripcion: 'Clases para negociar sin pelear' }], demanda_brasil: 5, competencia_es: 2, interes_hispano: 4, oportunidad: 86, por_que: 'Ejemplo: alta demanda en Brasil y pocas opciones en español.', idea_es: 'Guía y planner en español para que las parejas organicen su dinero sin pelear, con plantillas de presupuesto compartido.' },
        { nombre: '[DEMO] Receitas Low Carb para Iniciantes', plataforma: 'Kiwify', url: 'sin dato', problema: 'Bajar de peso sin dietas complicadas', promesa: '60 recetas fáciles y baratas', publico: 'Adultos que empiezan una dieta', formato: 'ebook', precio: 'R$ 19', senales: ['Dato ficticio de demostración'], demanda_brasil: 5, competencia_es: 4, interes_hispano: 5, oportunidad: 62, por_que: 'Ejemplo: mucha demanda, pero también mucha competencia en español.', idea_es: 'Recetario low carb con ingredientes de supermercado latino y menú semanal con lista de compras.' },
        { nombre: '[DEMO] Sono do Bebê em 7 Dias', plataforma: 'Hotmart', url: 'sin dato', problema: 'Bebés que no duermen y padres agotados', promesa: 'Rutina de sueño en 7 días', publico: 'Padres primerizos', formato: 'guía', precio: 'R$ 37', senales: ['Dato ficticio de demostración'], demanda_brasil: 4, competencia_es: 2, interes_hispano: 4, oportunidad: 78, por_que: 'Ejemplo: problema urgente y poca oferta en español.', idea_es: 'Guía respetuosa en español para crear rutinas de sueño del bebé, con diario de seguimiento imprimible.' },
      ] };
    case 'analizar':
      return { nombre: '[DEMO] Producto analizado', problema: 'Ejemplo de problema detectado', promesa: 'Ejemplo de promesa', publico: 'Ejemplo de público', formato: 'ebook', precio: 'sin dato', estructura_visible: ['Módulo 1', 'Módulo 2'], bonos: ['Checklist'], puntos_fuertes: ['Promesa clara'], puntos_debiles: ['Pocos ejemplos prácticos'], idea_es: 'Versión original en español con más ejemplos prácticos y plantillas.' };
    case 'angulos': {
      const tema = pick(prompt, /"""([\s\S]*?)"""/, 'tu tema').slice(0, 60);
      return { angulos: [
        { titulo: 'La guía completa paso a paso', subtitulo: `Todo lo que necesitas saber sobre ${tema}, en 30 días`, publico: 'Principiantes', promesa: 'Resultados visibles en un mes', por_que_vende: 'Promesa clara y plazo concreto.' },
        { titulo: 'Sal del problema en 5 pasos', subtitulo: 'Un método simple con plantillas listas para usar', publico: 'Personas con poco tiempo', promesa: 'Un sistema que funciona en 15 minutos al día', por_que_vende: 'Ataca el dolor inmediato.' },
        { titulo: 'Empieza desde cero', subtitulo: 'El plan para quien nunca lo ha intentado', publico: 'Personas que se sienten perdidas', promesa: 'Claridad y primer avance en una semana', por_que_vende: 'Quita el miedo a empezar.' },
      ] };
    }
    case 'estructura': {
      const titulos = ['Dónde estás hoy', 'El método en 5 pasos', 'Tu plan semanal', 'Errores que debes evitar', 'Herramientas y plantillas', 'Cómo mantener el resultado'];
      return { introduccion_idea: '', cierre_idea: '', capitulos: titulos.map((t) => ({
        titulo: t, resumen: `Ejemplo de resumen: ${t.toLowerCase()}.`, secciones: ['Idea central', 'Ejemplo práctico', 'Aplicación'],
        prompt_ilustracion: 'person working at a desk with a notebook',
      })) };
    }
    case 'introduccion':
      return { bloques: [{ tipo: 'p', texto: 'Esta es una introducción de ejemplo (MODO DEMO). Ponga su clave gratuita de Gemini en el archivo .env para generar contenido real y original.' }, { tipo: 'p', texto: 'Este libro está pensado para leerse en orden y aplicarse capítulo a capítulo.' }] };
    case 'capitulo': {
      const n = pick(prompt, /capítulo (\d+)/, '1');
      const t = pick(prompt, /capítulo \d+: "([^"]+)"/, 'Capítulo');
      return capitulo(n, t);
    }
    case 'cierre':
      return { bloques: [{ tipo: 'p', texto: 'Conclusión de ejemplo. Tu plan de 7 días: un pequeño paso cada día.' }, { tipo: 'pasos', items: ['Día 1: diagnóstico', 'Día 2: meta', 'Día 3: primer cambio', 'Día 4: rutina', 'Día 5: medir', 'Día 6: ajustar', 'Día 7: celebrar'] }], fuentes: ['(Ejemplo) Fuentes reales aparecerán con la clave de Gemini.'] };
    case 'portadas':
      {
      // Sin Gemini no se puede traducir el tema: la escena se describe a partir del título (Flow entiende español).
      const t = pick(prompt, /Ebook "([^"]+)"/, 'the book topic');
      const tema = `the main subject of a book titled "${t}" (choose the most iconic, concrete object, animal, person or place for this topic)`;
      return { categoria: 'Ejemplo', sujeto: tema, busqueda_foto: [], prompts: [
        `warm cinematic close-up photograph of ${tema}, rich details, soft vignette`,
        `dramatic high-contrast scene of ${tema} on a dark background, bold lighting, energy and impact`,
        `bright airy minimal lifestyle photograph of ${tema}, soft natural light, beige and cream tones, lots of white space`,
      ] };
    }
    case 'bonos':
      return { bonos: ['Checklist de inicio', 'Plantilla de seguimiento', 'Reto de 30 días', 'Guía rápida'].map((t) => ({ titulo: t, descripcion: `Bono de ejemplo: ${t.toLowerCase()}.`, bloques: capitulo(1, t).bloques.slice(2) })) };
    case 'bono': {
      const nombre = pick(prompt, /(?:incluye este bono|Crea el bono): "([^"]+)"/, 'Bono');
      return { titulo: `[DEMO] Bono en español: ${nombre}`, descripcion: `Versión original en español del bono "${nombre}".`, bloques: capitulo(1, nombre).bloques.slice(2) };
    }
    case 'venta':
      return { titular: 'Titular de ejemplo para tu página de venta', subtitular: 'Subtítulo con la promesa principal del ebook.', problema: 'Descripción del problema que vive tu cliente (ejemplo).', beneficios: ['Beneficio 1', 'Beneficio 2', 'Beneficio 3'], para_quien: ['Quien quiere empezar hoy'], no_es_para: ['Quien busca soluciones mágicas'], garantia: 'Garantía de ejemplo de 7 días.', faq: [{ p: '¿Cómo lo recibo?', r: 'Descarga inmediata en PDF.' }], cta: 'Quiero mi ebook' };
    default:
      return {};
  }
}
