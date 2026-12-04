// Las claves son el texto en español; aquí van las traducciones.
const EN = {
  '¿De qué quieres tu vídeo?': 'What do you want your video about?',
  'Elige un tema y después una idea: entras a la app con esa idea y haces tu vídeo paso a paso.': 'Pick a topic and then an idea: you enter the app with that idea and make your video step by step.',
  'ideas': 'ideas', 'o empieza con tu propio guion': 'or start with your own script',
  'Categorías': 'Categories', 'Otras categorías': 'Other categories', 'Usar esta idea': 'Use this idea', 'min': 'min',
  'Contenido': 'Content', 'Estilo': 'Style', 'Generar': 'Generate',
  '¿De qué trata tu vídeo?': 'What is your video about?',
  'Pega tu guion o empieza con una idea. Nosotros nos encargamos del resto.': 'Paste your script or start with an idea. We take care of the rest.',
  'Idea': 'Idea', 'Cambiar idea': 'Change idea', 'Formato': 'Format', 'Vídeo largo': 'Long video', 'Short': 'Short',
  'Pegar guion': 'Paste script', 'Desde una idea': 'From an idea', 'Desde YouTube': 'From YouTube', 'Subir audio': 'Upload audio',
  'Idioma del guion': 'Script language', 'Tu idea o tema': 'Your idea or topic', 'Duración': 'Duration', 'Escribir guion': 'Write script',
  'Guion': 'Script', 'Restaurar original': 'Restore original', 'Volver a generar': 'Regenerate', 'caracteres': 'characters', 'palabras': 'words',
  'Voz': 'Voice', 'Generar voz y continuar': 'Generate voice and continue', 'Guion listo': 'Script ready', 'Continuar': 'Continue', 'Atrás': 'Back',
  'Elige cómo se ve': 'Choose how it looks',
  'Elige el estilo, la duración de cada imagen y el personaje. Para no repetirlo en cada vídeo, guárdalo como canal.': 'Choose the style, how long each image lasts and the character. Save it as a channel so you don’t repeat it in every video.',
  'Voz lista': 'Voice ready', 'Ver todos los estilos': 'See all styles', 'Crear estilo con IA': 'Create style with AI',
  'Duración de cada imagen': 'Duration of each image', 'segundos por imagen': 'seconds per image', 'Duración total': 'Total duration', 'Escenas': 'Scenes', 'Imágenes': 'Images',
  'Personaje': 'Character', 'Automático': 'Automatic', 'Subir el mío': 'Upload mine', 'De tus canales': 'From your channels', 'Sin personaje': 'No character',
  'Configurar personaje': 'Set up character', 'Cambiar': 'Change', 'Generar muestras': 'Generate samples', 'Regenerar muestras': 'Regenerate samples',
  'Muestra': 'Sample', '¿Qué le cambiamos a la muestra?': 'What should we change in the sample?', 'Aplicar cambio': 'Apply change', 'Nombre': 'Name',
  'Guardar para próximos vídeos': 'Save for future videos', 'Muestras listas': 'Samples ready', 'Usar este personaje': 'Use this character',
  'Todo listo. Revisa y genera.': 'All set. Review and generate.', 'Revisa lo que va en tu vídeo y genéralo.': 'Review what goes into your video and generate it.',
  'Revisar las imágenes antes de montar': 'Review images before assembling', '¿Quién crea las imágenes?': 'Who creates the images?', 'Prompts para Google Flow': 'Prompts for Google Flow', 'Al instante': 'Instant', 'Listos en segundos, con la narración, el estilo y el personaje de cada escena.': 'Ready in seconds, built from each scene narration, style and character.', 'Detallados con IA': 'Detailed with AI', 'La IA describe cada escena (encuadre, luz, acción). Tarda varios minutos.': 'AI describes every scene (framing, light, action). Takes several minutes.', 'Automático con IA': 'Automatic with AI', '3 Clics crea todas las imágenes por ti (Gemini).': '3 Clics creates every image for you (Gemini).', 'Tú las creas en Flow con los prompts de 3 Clics y se importan solas desde tu carpeta de Descargas.': 'You create them in Flow with the 3 Clics prompts and they are imported automatically from your Downloads folder.', 'Generar vídeo': 'Generate video', 'Título': 'Title',
  'Resolución': 'Resolution', 'Relación de aspecto': 'Aspect ratio', 'Música de fondo': 'Background music',
  'GENERANDO': 'GENERATING', 'REVISIÓN': 'REVIEW', 'ERROR': 'ERROR', 'LISTO': 'READY', 'Tiempo': 'Time', 'Escenas preparadas': 'Scenes prepared', 'En proceso': 'In progress', 'Completadas': 'Completed', 'Pendientes': 'Pending', 'Errores': 'Errors', 'Reintentar': 'Retry', 'Montar vídeo': 'Assemble video',
  'Tu vídeo está listo': 'Your video is ready', 'Hacer otro vídeo': 'Make another video', 'Descargar MP4': 'Download MP4', 'Publicar tu vídeo': 'Publish your video',
  'Guardar como canal': 'Save as channel', 'Tus canales': 'Your channels',
  'Preparación': 'Preparation', 'Narración': 'Narration', 'Transcripción': 'Transcription', 'Prompts': 'Prompts', 'Montaje': 'Assembly',
};
const DICTS = { en: EN };
let lang = (() => { try { return localStorage.getItem('ui-lang') || 'es'; } catch { return 'es'; } })();
export const getLang = () => lang;
export function setLang(l) { lang = l; try { localStorage.setItem('ui-lang', l); } catch {} document.documentElement.lang = l; }
export const t = s => (DICTS[lang] && DICTS[lang][s]) || s;
document.documentElement.lang = lang;
