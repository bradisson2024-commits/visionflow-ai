# VisionFlow AI · Radar Brasil + creador de ebooks

Detecta qué ebooks y PDFs se están vendiendo en Brasil y te ayuda a crear **tu propia versión original en español**:
mismo problema, contenido nuevo, listo para vender.

> ⚠️ El replicador **no copia ni traduce** el producto de otro autor (eso infringe derechos de autor y las
> plataformas cierran cuentas por ello). Toma el *problema* que resuelve y escribe un ebook nuevo, adaptado al público hispano.
> Si quiere traducir un producto concreto, pida permiso o una licencia a su autor.

## Actualizar

Cierre la ventana del programa y haga doble clic en **`actualizar`**: descarga la última versión y la copia encima, sin tocar su `.env` ni sus ebooks. Después abra **`iniciar`**.

## Qué hace

1. **🇧🇷 Radar Brasil con datos reales**: abre desde su ordenador el ranking de **más vendidos de Amazon Brasil (Kindle)**
   y páginas de venta reales de **Hotmart, Kiwify y Eduzz** (encontradas con DuckDuckGo/Bing, sin clave). La IA solo
   resume lo que dicen esas páginas: cada producto lleva el enlace a su página real y nunca se inventan productos. A cada uno le da una **puntuación de oportunidad**
   y una idea de producto original en español. También puede **analizar una página de venta** concreta (URL o texto).
2. **✍️ Creador de ebooks**: tema → 3 enfoques → título y subtítulo → extensión (15–150 páginas) → estructura →
   capítulos → ilustraciones → **3 portadas para elegir** → **PDF maquetado** (índice, capítulos, consejos, ejercicios, tablas).
3. **🎁 Bonos en PDF replicados del original**: el radar y el analizador anotan los bonos que ofrece el producto
   de Brasil (planillas, checklists, recetarios, videoclases…). Antes de crear el ebook puede marcar, desmarcar o añadir
   bonos, y el programa crea **cada bono equivalente en español**: mismo propósito y formato, título adaptado y
   contenido propio. Los bonos que no son PDF (videoclases, grupos, planillas de Excel) se entregan como su
   equivalente escrito. Si el ebook no viene del radar, se crean 4 bonos estándar (checklist, plantilla, reto de 30 días y guía rápida).
4. **🛒 Página de venta** en HTML con su precio y enlace de pago (Hotmart, Mercado Pago…).
5. **📚 Mis ebooks**: todo se guarda en la carpeta `salida/` y no se pierde al cerrar la página.

## Portadas profesionales

Hay 3 formas de conseguir la portada, de mejor a más sencilla:

1. **Automática con Gemini Image** (`COVER_MODE=ia`): la IA diseña la portada **completa con el título escrito**,
   con un sujeto protagonista del tema y 3 estilos (foto cálida con título serif, impacto con letras gruesas,
   minimalista luminosa). El programa **lee la portada para comprobar que el título está bien escrito**; si no, reintenta
   y, si vuelve a fallar, usa el plan B. Requiere que su clave de Gemini tenga acceso al modelo de imágenes
   (puede tener costo: unos US$ 0,04 por imagen).
2. **Creada por usted en Flow** (gratis): el programa le da **3 prompts en inglés** solo para la portada
   (foto cálida con título elegante, impacto con letras gruesas, minimalista luminosa), con el título y el subtítulo
   exactos en español. Cópielo, créela en Flow (labs.google/flow) en formato vertical 3:4, descárguela y súbala con
   "Subir mi portada". Se coloca en el ebook y el PDF se vuelve a montar. Los prompts están en la pantalla de portadas
   y también cuando el ebook ya está listo, junto al botón "Descargar portada".
3. **Automática y gratis con fotos del tema**: si no hay Gemini Image, el programa busca una **foto profesional
   del tema** de cada ebook (un gato para un ebook de gatos, un pastel para uno de repostería) en **Pexels**
   (clave gratis) u **Openverse** (sin clave, solo fotos de dominio público) y le pone el título con diseño de portada.
   Las ilustraciones de cada capítulo se buscan igual, sin repetir fotos.

## Todo gratis

| Pieza | Herramienta |
|---|---|
| Texto y búsqueda | Gemini API, nivel gratuito |
| Imágenes | Gemini Image → fotos del tema de Pexels (clave gratis) → Openverse (sin clave) → Pollinations → relleno |
| PDF | Chrome (Puppeteer), en su computadora |

## Instalación (Windows, Mac o Linux)

1. Instale **Node.js 20 o superior** desde https://nodejs.org
2. Descargue este repositorio y, en una terminal dentro de la carpeta:
   ```bash
   npm install
   ```
   La instalación descarga Chrome para generar los PDF; tarda unos minutos.
3. Saque su clave gratuita de Gemini en https://aistudio.google.com → **Get API key** (no pide tarjeta).
4. Copie `.env.example` con el nombre `.env` y pegue las claves:
   ```
   GEMINI_API_KEY=su_clave_aquí
   PEXELS_API_KEY=su_clave_de_pexels   (opcional, gratis: pexels.com/api)
   ```
   Sin clave, el programa funciona en **MODO DEMO** con contenido de ejemplo.
5. Arranque:
   ```bash
   npm start
   ```
   y abra **http://localhost:3210**

## Configuración (`.env`)

| Variable | Para qué |
|---|---|
| `GEMINI_API_KEY` | Su clave gratuita de Gemini |
| `GEMINI_TEXT_MODEL` | Modelo de texto (por defecto `gemini-3.5-flash-lite`; si Google lo retira, el programa busca otro solo) |
| `GEMINI_IMAGE_MODEL` | Modelo de imágenes (por defecto `gemini-2.5-flash-image`) |
| `IMAGE_PROVIDER` | `auto` (todo en orden), `fotos` (solo bancos de fotos), `gemini`, `pollinations` o `none` |
| `PIXABAY_API_KEY` | Clave gratuita de Pixabay para fotos profesionales de cada capítulo (https://pixabay.com/api/docs/) |
| `PEXELS_API_KEY` | Clave gratis de Pexels (pexels.com/api) para fotos del tema |
| `COVER_MODE` | `ia` (portada completa hecha por la IA) o `diseno` (arte + título rotulado) |
| `CHROME_PATH` | Ruta a Chrome, si quiere usar uno ya instalado |
| `PORT` | Puerto (por defecto 3210, para no chocar con otros programas en el 3000) |

## Límites a tener en cuenta

- Las plataformas **no publican cifras de ventas**: el radar mide la demanda con las señales reales que aparecen
  en las páginas (posición en el ranking de Amazon, reseñas, notas, "mais vendido"). Amazon o los buscadores pueden
  bloquear consultas muy seguidas: si no sale nada, espere unos minutos. Verifique antes de invertir.
- El nivel gratuito de Gemini limita las peticiones por minuto y por día. El programa espera y reintenta,
  pero un ebook largo (100+ páginas) puede tardar o agotar la cuota del día.
- La generación de imágenes con Gemini puede no estar incluida en el nivel gratuito; en ese caso se usa Pollinations,
  que ahora limita mucho el uso anónimo (error 402) y añade marca de agua (el programa la recorta).

## Estructura

```
server.js        servidor y API
lib/ai.js        cliente de Gemini (JSON, búsqueda en Google, imágenes) + modo demo
lib/radar.js     Radar Brasil y analizador de páginas de venta
lib/fuentes.js   lectura de páginas reales (Amazon Brasil, Hotmart/Kiwify/Eduzz vía buscador)
lib/ebook.js     creación del ebook, bonos y página de venta
lib/pdf.js       maquetación y PDF
lib/images.js    imágenes con respaldo
public/          interfaz web
salida/          ebooks generados (no se sube a git)
```
