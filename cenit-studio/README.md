# Cenit Studio

Plataforma web para investigar YouTube y crear vídeos con IA:

- **Investigación:** Radar Viral, Radar de Canales con estado de monetización según la evidencia, análisis de canales e investigación semanal automática.
- **Generador de vídeos:** cuatro modalidades de creación, 14 estilos visuales, guion, escenas, casting con referencias, imágenes, animación, voz, subtítulos, música, edición y exportación MP4.

Proyecto nuevo e independiente: no usa código, marca ni recursos de otras plataformas ni de otros proyectos del repositorio.

## Arquitectura

| Capa | Tecnología |
|---|---|
| Interfaz | React 19 + Vite (`web/`), diseño propio azul marino, adaptable a móvil |
| API | Node 22 + Fastify (`server/app.js`) |
| Base de datos | PostgreSQL / Supabase (`supabase/migrations/0001_cenit.sql`) |
| Autenticación | Supabase Auth (el servidor verifica el JWT con el JWKS del proyecto) o cuentas locales para pruebas |
| Almacenamiento | Supabase Storage (bucket privado) o disco local |
| Trabajos en segundo plano | Cola en PostgreSQL (`FOR UPDATE SKIP LOCKED`) y planificador semanal (`server/core/jobs.js`, `server/modules/weekly.js`); se puede separar con `npm run worker` |
| IA | Gemini: texto, análisis de vídeos públicos de YouTube, transcripción de audio, Imagen con referencias, TTS y animación Veo |
| Voz | Gemini TTS · Microsoft Edge (gratis) · ElevenLabs (opcional) |
| YouTube | YouTube Data API v3: `search.list`, `videos.list`, `channels.list`, `playlistItems.list` |
| Vídeo | FFmpeg: transiciones, subtítulos ASS (libass), mezcla con ducking, comprobación del MP4 |

## Puesta en marcha

Requisitos: Node 22.13 o superior, FFmpeg y una base de datos PostgreSQL (Supabase o local).

```bash
cd cenit-studio
npm install
npm --prefix web install
cp .env.example .env        # rellena las claves (ver la tabla siguiente)
npm run build               # compila la interfaz
npm run migrate             # crea las tablas, los 14 estilos y la biblioteca de música
npm start                   # http://localhost:8080
```

Para desarrollar la interfaz con recarga en caliente: `npm run dev` y `npm --prefix web run dev`.

### Qué configurar

| Variable | Dónde se obtiene | Para qué |
|---|---|---|
| `DATABASE_URL` | Supabase → Project Settings → Database (Session pooler) | Base de datos |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API | Inicio de sesión y almacenamiento de archivos. Crea un bucket **privado** llamado `cenit` |
| `YOUTUBE_API_KEY` | Google Cloud → APIs y servicios → YouTube Data API v3 → Credenciales | Radar Viral, Radar de Canales, análisis de canales. Cuota gratuita: 10.000 unidades/día |
| `GEMINI_API_KEY` | aistudio.google.com/apikey | Guiones, análisis, imágenes, voz y Veo. Imágenes y Veo pueden requerir facturación |
| `ELEVENLABS_API_KEY` | elevenlabs.io (opcional) | Voces adicionales |

Sin Supabase, deja vacíos `SUPABASE_*` y pon un `LOCAL_JWT_SECRET` largo: se usarán cuentas locales.

En **Ajustes** hay un botón «Probar conexión real» para cada servicio. Ahí se configuran también:
- las tarifas de créditos por operación;
- los umbrales del Radar;
- el RPM para las estimaciones de ingresos;
- los modelos de Gemini;
- la imagen de ejemplo de cada estilo.

## Funciones

**Crear vídeo**
- Paso 1, modo: Desde Guion, Desde Idea, Desde URL (YouTube o página web: se analiza la estructura, nunca se descarga ni se copia) o Desde Audio (se transcribe con tiempos y se usa como narración).
- Paso 2: formato (9:16, 16:9 o 1:1) y estilo visual.
- Hay 14 estilos. Cada uno es un perfil real que se añade a cada prompt: base, paleta, iluminación, cámara, personajes y elementos a evitar. Se pueden crear estilos nuevos.

**Editor**
- **Contenido:**
  - Plantillas rápidas (Top 5, Dato curioso, True Crime, Tutorial, Conspiración, Storytelling, Documental, Historia bíblica, Misterio, Ciencia). Cada una impone una estructura narrativa y una planificación visual.
  - Generar guion con IA, Mejorar idea y editor del guion con contador de caracteres y palabras.
  - Ritmo de cortes: rápido 4 s, normal 5 s o lento configurable, con estimación de escenas y créditos.
  - División en escenas por ideas visuales: se comprueba que el texto se conserva íntegro y en orden.
  - **Casting y Referencias:** detección automática del reparto; nombre, descripción, vestimenta, rasgos y papel; generar, subir o ampliar la referencia. La referencia se envía al generador en cada escena donde aparece el personaje.
  - Escenas con **Prompt Img**, **Prompt anim**, generación individual, «Generar todas», progreso por escena y reintento sin perder las demás.
- **Voz:** catálogo con filtros de género, idioma y acento; vista previa real; velocidad; tono (voces Edge); generación y regeneración por fragmento. Cada escena dura lo que dura su voz.
- **Subtítulos:** automáticos sincronizados con la voz y edición manual. Se puede cambiar tipografía, tamaño, posición, colores, contorno, caja, animaciones (fundido, pop, karaoke, giro) y estilos predefinidos.
- **Música:** biblioteca propia (pistas originales libres de derechos), subida de audio con su licencia, volumen, fundidos, tramo de escenas, ducking bajo la voz y efectos por escena.
- **Edición:** vista previa, orden de escenas, duración, transiciones (corte, fundido, deslizar, zoom, disolver, barrido, círculo), brillo, contraste, saturación, acercamiento lento, volumen de voz, pausas y exportación a 720p, 1080p o 1440p. El MP4 se comprueba antes de ofrecerse: flujos, duración y decodificación completa.

**Animación** (Prompt anim)
- **Veo:** anima personajes, objetos, cámara y entorno a partir de la imagen. Cobra créditos por segundo. En 1:1 se recorta, porque Veo no genera cuadrado.
- **Movimiento de cámara:** gratis con FFmpeg, pero no mueve a los personajes.

**Thumbnail Lab** (subir mi vídeo → miniatura)
1. **Subir mi vídeo para analizar** (MP4, MOV, M4V o WEBM, también desde el móvil). Se comprueba el formato y el tamaño antes de subir, se sube por partes de 8 MB con barra de progreso, reintentos y cancelación, y se puede reanudar volviendo a elegir el mismo archivo. Al terminar, FFprobe confirma que es un vídeo legible y mide su duración, resolución y audio. Se muestran el nombre, la duración, la vista previa, el estado y los botones Iniciar análisis, Cambiar vídeo y Eliminar vídeo.
2. **Análisis real del contenido (fuente A):**
   - Se extraen fotogramas repartidos por **todo** el vídeo en orden temporal (de 8 a `THUMB_MAX_FRAMES`; si un fotograma sale negro o en una transición, se prueba otro del mismo tramo).
   - La narración se transcribe por tramos de 10 minutos con sus tiempos.
   - Gemini recibe cada fotograma con su número y minuto, junto con la transcripción.
   - El informe incluye tema, idea principal, historia, problema, promesa, emoción, momentos de impacto, tensión y sorpresa, elementos, mejor concepto, qué no mostrar y texto recomendado.
   - **El servidor descarta todo momento, elemento o concepto que no apunte a un fotograma o a un tiempo real del vídeo** y lo indica.
   - El informe dice siempre qué se analizó: cuántos fotogramas se tomaron (muestreo, no el vídeo fotograma a fotograma) y si la narración se transcribió entera o sólo por tramos.
3. **Investigación de YouTube (fuente B):**
   - Las búsquedas salen del tema real del vídeo y se pueden editar.
   - Se mide el rendimiento público de cada resultado: vistas, vistas por día y vistas por suscriptor. **YouTube no publica el CTR** y la app no lo afirma.
   - Gemini analiza visualmente las miniaturas: estilo, emoción, composición, texto y colores. Descarta los vídeos que no tratan el mismo tema.
   - Un patrón sólo cuenta si se repite en al menos 2 miniaturas relacionadas.
   - Cada referencia se puede abrir en YouTube.
4. **CREAR MINIATURAS BASADAS EN MI VÍDEO + YOUTUBE:** se crean 3 propuestas, **1 · Máxima curiosidad**, **2 · Máximo impacto emocional** y **3 · Concepto visual ganador**.
   - Antes de generar las imágenes, el servidor comprueba que cada propuesta cite fotogramas reales, que la 3 use un patrón encontrado y que no se parezcan entre sí. Si algo falla, se pide de nuevo.
   - Cada imagen se genera con los fotogramas citados como referencia y sin texto incrustado; el texto se añade en el editor.
   - Si la IA de imágenes no está disponible, la base es el fotograma real y la app lo dice.
   - Se puede volver a generar todo (con indicaciones), pedir otra imagen o usar cualquier fotograma.
5. **Editar y descargar:**
   - Lienzo 1280×720: texto arrastrable con tipografía, contorno, caja y sombra; brillo, contraste, saturación, viñeta y encuadre.
   - Vista previa al tamaño de la lista de YouTube.
   - La descarga se verifica en el servidor: 1280×720 en JPEG por debajo de 2 MB.

Límites (configurables en `.env`): `THUMB_MAX_MB` (2048), `THUMB_MAX_MINUTES` (180), `THUMB_MAX_FRAMES` (36), `THUMB_MAX_AUDIO_MINUTES` (60; si el audio es más largo se transcriben tramos repartidos y se indica). El vídeo original se guarda en el disco del servidor (`STORAGE_DIR`) y se borra al eliminarlo o cambiarlo.

**Radar Viral**
- Filtros: nicho, subnicho, palabra clave, idiomas (hasta 4, el español primero), país, periodo (24 h, 3 días, 7 días, 30 días), duración, Shorts o vídeos largos, vistas mínimas, suscriptores, canales pequeños y canales nuevos.
- Cada vídeo se compara con la mediana de las subidas recientes de su canal.
- La velocidad se mide con **capturas sucesivas** que guarda la app («Nueva captura»). Mientras sólo haya una, se indica que la velocidad es la media desde la publicación.
- Categorías con umbrales configurables y explicados: Despegando, Crecimiento acelerado, Viral, Viral extraordinario, Canal pequeño con vídeo gigante, Rendimiento excepcional y Tendencia emergente.
- Un vídeo con más días que el límite configurado nunca se etiqueta como viral.
- «¿Hueco en español?» comprueba si el formato tiene poca competencia en español.
- **Crear vídeo inspirado en esta oportunidad** ejecuta los 15 pasos: análisis del vídeo, idea original, guion propio, escenas, imágenes, voz y MP4.

**Radar de Canales**
- Filtros de suscriptores (menos de 1.000 / 5.000 / 10.000 / 50.000 / 100.000), antigüedad, fecha de creación, nicho, idioma, país y crecimiento reciente.
- La fecha de creación es la que publica YouTube; si no está, no se afirma que el canal sea nuevo.
- La monetización se separa en tres grupos:
  - **A · confirmada:** sólo con evidencia directa que registras con su fuente.
  - **B · señales públicas:** enlace de membresías del canal, promociones pagadas declaradas.
  - **C · potencial:** requisitos de YouTube estimados con hipótesis visibles.
- YouTube no publica el estado del Programa de Socios, y los anuncios no prueban que el creador cobre.

**Análisis de canales**
- Suscriptores, visualizaciones, ingresos mensuales (**estimación**, con su fórmula), duración media y frecuencia.
- Rendimiento: mediana, largos frente a Shorts, interacción, mejores y peores.
- Galería ordenable y monetización según la evidencia.

**Investigación semanal**
- Nichos, idiomas, país, día y hora.
- Ejecuta los radares, guarda informes, compara con el historial (`weekly_seen`) para no repetir novedades y detecta nichos emergentes.
- Si no hay novedades verificadas, lo dice.

**Créditos**
- Libro de movimientos, indicador en la barra lateral con el coste de cada operación y reembolso automático si una operación falla.
- Por defecto, 1 crédito = 0,001 USD de coste del proveedor; las tarifas se ajustan en Ajustes.

## Pruebas

```bash
npm test                    # backend: PostgreSQL real, FFmpeg real, cola real
node tests/ui.e2e.mjs       # interfaz en Chromium (necesita Playwright)
node tests/thumbnails.e2e.mjs  # Thumbnail Lab completo en Chromium, escritorio y móvil
```

Ambas pruebas crean su propia base de datos (`cenit_test` / `cenit_e2e`) con el usuario `postgres`. YouTube y Gemini se sustituyen por **dobles de pruebas** (`tests/fakes.js`) con el formato real de sus respuestas.

Lo que las pruebas **no** cubren, porque requiere tus cuentas:
- las respuestas reales de YouTube, Gemini, Veo y ElevenLabs;
- Supabase Auth y Storage reales.

Para comprobarlos usa «Probar conexión real» en Ajustes.

## Imágenes con Google Flow (gratis con tu cuenta de Google)

Si tu clave de Gemini no tiene facturación, Google no genera imágenes por API. Usa Google Flow:

**Automático (extensión «Cenit · Flow»)**
1. En Chrome abre `chrome://extensions`, activa **Modo de desarrollador** → **Cargar descomprimida** → carpeta `cenit-studio/extension-flow`.
2. Abre `flow.google.com`, inicia sesión y abre un proyecto en modo imagen.
3. En Cenit pulsa **Auto Flow** (una escena o un personaje), **Crear todas en Flow (auto)** o **Referencias en Flow (auto)**.

La extensión escribe y pulsa en Flow con teclado y ratón reales (Chrome muestra el aviso «Cenit · Flow está depurando este navegador» mientras trabaja), espera cada imagen y la sube a su escena. Si no reconoce el cuadro o el botón de Flow, pide un clic en cada uno la primera vez y lo recuerda; pulsar el icono de la extensión en Flow olvida lo aprendido. Si la imagen no se puede descargar, la captura en alta resolución.

**Manual**: **Prompt en inglés** copia el prompt, **Flow** abre Google Flow y **Subir imagen** coloca la imagen descargada.

Prueba: `node tests/flow-ext.e2e.mjs` (Chromium con la extensión y dos dobles de Flow que sólo aceptan teclado y ratón reales).

## Windows: abrir con un icono
Ejecuta una vez `windows\Crear accesos directos.bat`. Crea en el Escritorio **Cenit Studio** (enciende el servidor sin ventanas y abre la página) y **Detener Cenit Studio**, y hace que el servidor se encienda solo al iniciar Windows. Si el servidor se cierra por un error, se vuelve a arrancar; el registro queda en `windows\cenit.log`.
