# visionflow-ai · 3 Clics

Plataforma de creación de vídeos narrados con IA en tres etapas guiadas: **Contenido → Estilo → Generar**.
Eliges una categoría y una idea, la IA escribe el guion, se genera la voz, eliges estilo y personaje, y la
plataforma produce las imágenes escena a escena y monta un **MP4 1080p real** con ffmpeg.

## Requisitos

- Node.js 22 o superior
- `ffmpeg` y `ffprobe` en el `PATH`
- Claves de API de los proveedores (ver abajo)

## Puesta en marcha

```bash
npm install
cp .env.example .env    # rellena las claves
npm start               # http://localhost:3000
```

### Proveedores

| Función | Proveedor | Variable |
|---|---|---|
| Guion, escenas, prompts, personajes, metadatos | Anthropic (Claude) · Gemini · OpenAI | `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY` |
| Voz (TTS) con muestras | Gemini (30 voces, gratis con límite) · ElevenLabs · OpenAI TTS | `GEMINI_API_KEY` / `ELEVENLABS_API_KEY` / `OPENAI_API_KEY` |
| Transcripción con tiempos por palabra (si no hay, se estiman) | ElevenLabs Scribe · alternativa: Whisper | `ELEVENLABS_API_KEY` / `OPENAI_API_KEY` |
| Imágenes (con referencia de personaje) | Gemini (modelo «flash image» más reciente, detectado automáticamente) · OpenAI `gpt-image-1` · fal.ai | `GEMINI_API_KEY` / `OPENAI_API_KEY` / `FAL_KEY` |

La voz «Candela» se preselecciona si existe una voz con ese nombre en tu cuenta de ElevenLabs (`DEFAULT_VOICE_NAME`).

Combinación recomendada: `GEMINI_API_KEY` (guion e imágenes) + `ELEVENLABS_API_KEY` (voz y transcripción).
Con solo `OPENAI_API_KEY` también funciona todo el flujo. Con `ANTHROPIC_API_KEY` + `ELEVENLABS_API_KEY` + `OPENAI_API_KEY`
tienes la mejor calidad de guion, voces con muestras y transcripción precisa.

### Miniaturas

Las tarjetas de estilos usan imágenes reales generadas por el motor de imágenes (se crean y cachean la primera vez,
`AUTO_STYLE_THUMBS=1`). Para generar de una vez las de estilos e ideas: `npm run thumbs` (o `npm run thumbs styles`).
Mientras no existan, se muestra una ilustración vectorial de reserva.

## Flujo

1. **Inicio** — «¿De qué quieres tu vídeo?»: 8 categorías → catálogo de ideas (`server/catalog.js`, ampliable).
2. **Contenido** — formato 16:9 / 9:16 y cuatro métodos: pegar guion, desde una idea (idioma, 3.000 caracteres,
   duración 5–60 min; los vídeos largos se escriben por secciones), desde YouTube (subtítulos públicos, tal cual o
   reescritos como guion original) y subir audio (se usa como narración y se transcribe). Guion editable con
   contador, restaurar original y regenerar. Selector de voces con muestra. «Generar voz y continuar» genera el audio real.
3. **Estilo** — 8 estilos destacados + galería completa + «Crear estilo con IA»; segundos por imagen con cálculo de
   escenas; personaje (Automático con 2 muestras, modificar, ampliar, regenerar · Subir el mío · De tus canales ·
   Sin personaje); guardar personaje y guardar todo como **canal**.
4. **Generar** — revisión con datos reales del proyecto, música opcional e interruptor «Revisar las imágenes antes de montar».
5. **Producción** — 8 etapas reales (Preparación, Narración, Transcripción, Escenas, Personaje, Prompts, Imágenes,
   Montaje) con estado por etapa, porcentaje ponderado por el trabajo hecho, tiempo transcurrido y cuadrícula de
   escenas que se rellena en vivo. Si algo falla, «Reintentar» continúa desde donde se quedó.
6. **Final** — reproductor del MP4, panel de escenas que salta al momento de cada una, datos, descarga del MP4,
   guion desplegable y metadatos de publicación generados con IA.

La subida directa a YouTube **no** está conectada: la pantalla final lo indica y ofrece título, descripción y etiquetas para subirlo desde YouTube Studio.

## Cómo se sincronizan las imágenes con la voz

- La narración se transcribe con marcas de tiempo por palabra (si no hay STT, se estiman a partir de la duración
  real de cada fragmento de voz).
- `N = duración / segundos por imagen` escenas; los cortes se ajustan a pausas entre palabras, preferentemente a finales de frase.
- La IA crea una «biblia visual» del vídeo y describe las escenas por lotes y en orden, con la escena anterior como contexto.
- Cada prompt incluye estilo, escena, acción, fondo, elementos, composición, iluminación, personaje y continuidad.
  Las escenas con personaje usan su imagen de referencia.
- El montaje renderiza cada escena con movimiento Ken Burns y fundidos, con sus tiempos exactos, y mezcla la narración (+ música).

## Velocidad de generación

La producción no es una cadena de pasos que esperan unos a otros, sino tareas solapadas:

1. **Preparación**: la «biblia visual» del vídeo se pide a la IA nada más pulsar «Generar», en paralelo con la narración y la transcripción.
2. **División del guion**: local e instantánea; la cuadrícula muestra todas las escenas desde el principio.
3. **Descripción de escenas**: por lotes que se envían **en paralelo** (`TEXT_CONCURRENCY`, 4 por defecto). El primer lote es
   pequeño para que las imágenes empiecen cuanto antes. Se usa razonamiento reducido del modelo en estas tareas estructuradas.
4. **Prompts e imágenes**: cada lote descrito genera sus prompts y entra **al momento** en la cola de imágenes.
   La cola envía varias solicitudes simultáneas (`IMAGE_CONCURRENCY`; por defecto Gemini 6 · OpenAI 4 · fal 8), empieza en 4,
   sube sola mientras todo va bien y, ante un 429, baja a la mitad y espera lo que indica la API. La cuota diaria agotada o la
   falta de cuota de imágenes detienen la generación con un mensaje claro en lugar de reintentar sin fin.
5. **Montaje adelantado**: cada imagen guardada renderiza su clip con movimiento en segundo plano (`MONTAGE_CONCURRENCY`);
   al final solo queda unir los clips y la narración. Si regeneras una escena, solo se vuelve a renderizar la suya.

La interfaz recibe el progreso **en tiempo real** (Server-Sent Events) y cada imagen aparece en su casilla en cuanto se guarda,
con escenas preparadas, en proceso, completadas, pendientes y errores. Al terminar, la consola muestra las métricas reales
de cada etapa (`[métricas …]`).

## Imágenes gratis y rápidas con Cloudflare

Con `CLOUDFLARE_ACCOUNT_ID` y `CLOUDFLARE_API_TOKEN` en `.env`, las imágenes se generan con **FLUX.1 schnell** en Cloudflare Workers AI (plan gratuito: 10.000 «neurons» al día, unas 170 imágenes; se renueva a las 00:00 UTC). Se envían hasta 24 a la vez (la cola baja sola si Cloudflare pide esperar).

Medido con 3 Clics real y un simulador del API de Cloudflare (1,8 s por imagen), 4 núcleos de CPU, sin GPU:

| Escenas | Imágenes listas | Vídeo completo |
|---|---|---|
| 33 | ~12 s | 45 s |
| 165 | ~26 s | 191 s |

El montaje (clips 1080p con movimiento) depende de la CPU: ~1,5 s por escena. FLUX.1 schnell no admite imagen de referencia: el personaje se mantiene con su ficha escrita en cada prompt.

## Imágenes con Google Flow

Google Flow **no tiene API pública**, así que 3 Clics no se conecta a él ni lo automatiza (las herramientas que lo hacen usan su web interna sin autorización). En su lugar:

1. En el paso *Generar* elige **Google Flow**. Con «Prompts al instante» (por defecto) 3 Clics escribe en segundos un prompt por escena con su narración, el estilo, el mundo y la ficha del personaje; con «Detallados con IA» la IA describe cada escena (encuadre, luz, acción), lo que tarda varios minutos. Ninguno gasta cuota de imágenes.
2. En la pantalla de generación: **Abrir Google Flow**, **Vigilar esta carpeta** (por defecto tu carpeta de Descargas) y **Copiar prompt · escena N**. Pegas el prompt en Flow, generas y pulsas *Descargar*.
3. El servidor vigila la carpeta (y sus subcarpetas, donde guardan las extensiones de descarga automática de Flow): cada imagen nueva que termina de descargarse (ignora `.crdownload` y lo que ya había en la carpeta) se coloca sola en su escena. Si el nombre empieza por un número (`7.png`, `escena-7.jpg`) va a esa escena; si no, a la primera escena vacía, en orden de descarga.
4. También puedes arrastrar todas las imágenes de una vez o importar una carpeta entera.
5. Se descartan duplicados (huella SHA-256) y archivos que no son imagen. Cada escena guarda nombre original, fecha de importación, huella, tamaño, su prompt y su texto narrado.
6. En la cuadrícula puedes revisar el orden, reemplazar, quitar o intercambiar imágenes. «Montar vídeo» solo se activa cuando todas las escenas tienen imagen.

## Estructura

```
server/
  index.js        API HTTP y estáticos
  pipeline.js     producción en 8 etapas, solapadas y reanudable
  queue.js        cola con concurrencia adaptativa (límites de uso y 429)
  flow.js         importación de imágenes de Google Flow (vigilancia de carpeta, subida masiva, duplicados)
  scenes.js       división en escenas y composición de prompts
  montage.js      render con ffmpeg
  ai.js           guion, estilos, personajes, planificación, metadatos
  providers/      llm, tts, stt, image
  catalog.js      categorías e ideas
  styles.js       estilos visuales
public/           interfaz (HTML/CSS/JS sin compilación)
data/             proyectos, audios, imágenes y vídeos generados (ignorado por git)
```

## 3 Clics en el celular (app)

3 Clics se puede instalar en el celular como una app (icono en la pantalla de inicio).
El vídeo se sigue creando en el portátil: el celular es el control remoto.

1. En el portátil abre 3 Clics (`npm start`). La ventana negra muestra
   `En el celular (mismo Wi-Fi) → http://192.168.x.x:3000`.
2. Si Windows pregunta por el firewall, marca **Redes privadas** y pulsa **Permitir**.
3. En el celular (mismo Wi-Fi) abre esa dirección en Chrome (Android) o Safari (iPhone).
4. Menú ⋮ → **Agregar a la pantalla de inicio** (iPhone: Compartir → **Añadir a pantalla de inicio**).
