# VisionFlow AI

Plataforma para crear vídeos narrados con IA de principio a fin —nicho → tema → estilo → guion → voz → imágenes → montaje → MP4— y para encontrar canales y vídeos virales de YouTube y recrearlos con contenido original.

## Puesta en marcha

Requisitos: Node.js ≥ 22.13, Python ≥ 3.10, FFmpeg/FFprobe en el `PATH`.

```bash
npm run setup      # dependencias, modelo Kokoro (con verificación SHA-256) y compilación de la interfaz
cp .env.example .env   # opcional: claves para activar proveedores rápidos y YouTube
npm start          # http://localhost:5180  (también desde el móvil: http://IP-del-equipo:5180)
```

Sin ninguna clave la plataforma funciona entera y **gratis**, pero las imágenes van lentas (límite de Pollinations, abajo). Para llegar al objetivo de velocidad, configura un proveedor de imágenes rápido en `.env`.

## Cómo se usa

1. **Crear vídeo**: eliges nicho, escribes el tema (o pulsas «💡 Ideas»), haces clic en un estilo (se resalta al instante, se crea o actualiza tu canal y aparece el panel inferior), y eliges formato, duración y voz (▶ para oír la muestra).
2. **🎬 Crear vídeo automáticamente**: un solo clic. Se abre el proyecto y lo ves avanzar en tiempo real: guion → voz e imágenes **a la vez** → cada escena se monta en cuanto tiene su imagen y su voz → MP4 final. La galería se rellena conforme llega cada imagen.
3. **Editor** (en el mismo proyecto): cambias texto (se guarda solo), regeneras o subes una imagen, reordenas, añades o borras escenas, fijas una duración mínima, cambias voz o velocidad, transición, movimiento de cámara y música. Solo se rehace lo afectado.
4. **Descargas**: MP4, voz en MP3 y WAV, subtítulos SRT y el guion en texto.
5. **Subtítulos automáticos** (pestaña Montaje): abajo, centrados estilo Shorts o sin ellos. Se queman en el MP4 con la fuente incluida (DejaVu Sans Bold) y se sincronizan con el inicio y fin reales de la voz de cada escena (el texto se reparte por longitud y pausas; no es alineación palabra a palabra).
6. **Publicar**: genera 5 títulos, descripción, 15 etiquetas, hashtags y textos de miniatura. Los capítulos usan los tiempos reales de cada escena y solo se añaden si cumplen las reglas de YouTube (primero en 0:00, ≥ 3, cada uno ≥ 10 s, vídeo ≥ 30 s); si no, se indica. Miniaturas 1280×720 con texto grande y degradado, a partir de una escena (instantáneo) o de una imagen nueva generada con IA.
7. **Buscador**: canales ganadores (jóvenes, con muchas vistas por suscriptor) y vídeos virales, con filtros de idioma, país, fecha, vistas y suscriptores.
8. **Analizador**: pega un enlace de YouTube o sube un vídeo; obtienes gancho, estructura, ritmo y una idea mejorada, y con un clic se produce un vídeo **nuevo y original**.

## Arquitectura

| Parte | Tecnología | Notas |
|---|---|---|
| Servidor | Node 22 + Express 5, SQLite (`node:sqlite`), Server-Sent Events | Claves solo en el servidor. Usuarios con sesión (cada uno ve sus proyectos). |
| Interfaz | React 19 + Vite | Responsive, instalable en el móvil (manifest). |
| Guion | Gemini (`GEMINI_API_KEY`, gratis) o Pollinations texto (sin clave) | Gancho, introducción, desarrollo, cierre; cada escena con narración, descripción visual, prompt y duración. |
| Voz | **Kokoro-82M** en local (ONNX, CPU), voces españolas reales `ef_dora`, `em_alex`, `em_santa` | Sin coste por narración. Pool de procesos siempre cargados. ElevenLabs eliminado: no hay ninguna llamada a servicios de voz comerciales. |
| Imágenes | fal.ai FLUX.1 schnell · Cloudflare Workers AI FLUX.1 schnell · Pollinations | Se elige el más rápido configurado. |
| Montaje | FFmpeg | Zoom/paneo suave por escena, fundido encadenado o a negro, música opcional con volumen, H.264/AAC. |
| YouTube | YouTube Data API v3 | Caché de 6 h para ahorrar cuota. |

### Motor de producción (`server/pipeline.js`)

Cada recurso (voz, imagen, segmento de vídeo, MP4) tiene una **clave** calculada a partir de lo que lo define (texto+voz+velocidad, prompt+estilo+semilla+tamaño, …). Un reconciliador compara claves y lanza solo lo que falta:

- Voz e imágenes empiezan a la vez; las imágenes se piden **en paralelo** (cola con concurrencia por proveedor, reintentos con espera exponencial, sin duplicados en vuelo, reutilización de imágenes idénticas).
- El guion largo se escribe por bloques de 8 escenas y **cada bloque entra en producción en cuanto llega**.
- Cada escena se renderiza como segmento en cuanto tiene imagen + voz (+ la imagen siguiente, para el fundido). El MP4 final es una concatenación **sin recodificar** el vídeo: tarda 0,5–3 s.
- La narración se coloca muestra a muestra (960 muestras por fotograma) → sincronía exacta audio/imagen.
- Cambiar una opción del montaje no regenera ni imágenes ni voz; editar una frase solo rehace esa voz y sus segmentos.
- Tras un reinicio del servidor, las tareas pendientes se reanudan.

### Personajes consistentes

Los estilos «Con personaje» tienen una **ficha maestra** (stickman: siempre la misma) que se inserta en cada prompt; el guion se escribe diciendo «the main character» donde aparece. El formato es de imágenes fijas: el movimiento es de cámara (zoom/paneo) y transiciones, sin animar personajes.

## Pruebas y resultados reales (4 vCPU, sin GPU)

`npm test` — 12 pruebas unitarias (colas, deduplicación, sincronía de audio, buscador de YouTube con respuestas en formato de la API, caché de cuota, subtítulos/SRT y reglas de capítulos).
`node test/e2e-publish.mjs` — subtítulos, SRT, SEO y miniaturas en navegador sobre un proyecto existente.
`npm run bench -- 3 5 10 20` — flujo completo con tiempos. `npm run e2e` — navegador real (Chromium), también `--mobile` (iPhone 13) y `--editor`.

**Voz (Kokoro, medido):** modelo fp32 con 4 hilos, 7,6 s de audio en 1,6 s (0,21× tiempo real); el int8 era 4,4× más lento y se descartó. Pool de 2 procesos: +11 % de rendimiento.

**Flujo completo con proveedores reales y gratuitos** (navegador, 5 escenas, vídeo de 37 s, estilo Stickman): **211–223 s** hasta el MP4. Cada imagen tarda 3,5–5 s en generarse, pero Pollinations anónimo solo permite **1 imagen cada 45 s por IP** (lo devuelve su propia API con `402 FREE_LIMIT`), y eso domina el tiempo. Voz completa en 14,6 s, guion en 7,5 s.

**Mecánica del motor con imágenes de ~1,5 s** (servidor local que imita la API de fal; guion, voz y montaje **reales**). Tiempo desde que el guion está listo hasta el MP4:

| Escenas | Vídeo | Imágenes (todas, en paralelo) | Voz | MP4 tras guion | Bloqueo máx. del servidor |
|---|---|---|---|---|---|
| 3 | 24 s | 1,7 s | 5,4 s | 7,9 s | 26 ms |
| 5 | 32 s | 1,7 s | 6,4 s | 10,0 s | 19 ms |
| 10 | 75 s | 1,8 s | 15,0 s | 24,0 s | 21 ms |
| 20 | 2 min 38 s | 1,7 s por bloque | — | 14,4 s* | 39 ms |

\* Con 20 escenas la producción avanza mientras se escribe el guion; el guion tardó 53,7 s por el límite de 1 respuesta/45 s de la IA de texto gratuita (total 68 s). Con Gemini los bloques se escriben en paralelo. Un guion nuevo de 5–10 escenas tarda 6–10 s.

**Objetivo de 17 s para las imágenes:** con un proveedor rápido todas las imágenes de 3–20 escenas llegan en ~2 s tras el guion (dentro del objetivo; las cifras de fal.ai son estimadas con su latencia publicada, no medidas, porque no hay clave configurada). Con el modo gratuito sin clave es imposible por el límite de Pollinations.

**Editor (medido en navegador):** editar texto → MP4 nuevo en 6,5 s (solo esa voz) · reordenar 3,5 s · añadir escena 8,5 s · borrar 6,3 s · regenerar 1 imagen 4,7 s · cambiar voz (todas) 11 s, imágenes intactas · cambiar transición 5,7 s · añadir música 1,3 s.

**Subtítulos, SEO y miniaturas (medido en navegador, proyecto real de 5 escenas, 37 s):** activar o cambiar subtítulos → MP4 nuevo en 8,4 s, imágenes y voz intactas · SEO completo en 7,5–8,4 s (Pollinations texto) · miniatura desde escena 0,1–0,2 s · miniatura con imagen IA nueva 3,4 s (si no hay espera por el límite de 45 s). «Regenerar SEO» usa una semilla nueva para no recibir la respuesta cacheada. Sin errores de consola, también en móvil (Pixel 7).

**Móvil (iPhone 13 emulado):** flujo completo hasta reproducir y descargar el MP4, sin errores de consola.

## Costes

| Servicio | Coste |
|---|---|
| Voz Kokoro | 0 (CPU propia). |
| Guion: Pollinations / Gemini | 0 (cuotas gratuitas). |
| Imágenes Pollinations anónimo / Cloudflare (cuota diaria) | 0 |
| Imágenes fal.ai FLUX schnell | ~0,003 USD por imagen → ~0,03 USD un vídeo de 10 escenas. Solo si pones `FAL_KEY`. |
| YouTube Data API | 0 (10.000 unidades/día; una búsqueda ≈ 100–300). |
| Servidor | No se ha contratado nada. Para alojarla hace falta un VPS de ≥ 4 vCPU / 4 GB (Kokoro usa ~1 GB). |

El panel **Estado** muestra el proveedor activo, las colas y el consumo y coste acumulados.

## Limitaciones conocidas

- Sin clave de imágenes, la calidad y la velocidad dependen del modelo anónimo de Pollinations (lleva su marca de agua y respeta peor estilos como stickman). Con FLUX schnell (fal/Cloudflare) mejora mucho.
- El buscador y el analizador de enlaces necesitan `YOUTUBE_API_KEY`. La transcripción pública requiere acceso a youtube.com.
- La monetización de un canal **no es pública**: se muestra solo una estimación (umbral público de 1.000 suscriptores), nunca como dato confirmado.
- El análisis de un vídeo subido mide de verdad (duración, cambios de plano, silencios, volumen, fotogramas); los fotogramas solo se inspeccionan con IA visual si hay `GEMINI_API_KEY`, y el informe lo indica.
- Modelos Kokoro: `npm run setup:kokoro` los descarga de Hugging Face; si la red lo bloquea usa espejos de npm y **solo los acepta si el SHA-256 coincide con el oficial**.
