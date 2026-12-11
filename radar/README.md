# 📡 Radar Viral

Pega el link de un video (YouTube, TikTok, Instagram, X, etc.) y el radar te devuelve **clips verticales 9:16 listos para subir**, con subtítulos animados, puntuación viral, título, gancho, descripción y hashtags.

## Cómo funciona

1. **Descarga** el video (`yt-dlp`).
2. **Transcribe** el audio con marcas de tiempo por palabra (`faster-whisper`, corre en tu PC, gratis).
3. Elige los momentos con más potencial viral:
   - **Modo gratis** (sin clave): usa las partes *más repetidas* por los espectadores de YouTube y los picos de energía y ritmo del audio. No cuesta nada.
   - **Modo Claude** (opcional, de pago): si pones una clave `ANTHROPIC_API_KEY` con saldo, Claude (`claude-opus-5-5`) lee la transcripción y elige los momentos con más gancho, y escribe títulos, descripciones y hashtags mejores. Si la clave falla o no tiene saldo, usa el modo gratis automáticamente.
4. **Corta** cada clip en formato vertical con fondo desenfocado y subtítulos estilo karaoke (`ffmpeg`).

## Instalación

Necesitas Python 3.10+ y [ffmpeg](https://ffmpeg.org/download.html).

```bash
cd radar
pip install -r requirements.txt
uvicorn app:app --port 8000
```

Abre **http://localhost:8000**, pega el link y pulsa **Escanear**.

Con Docker:

```bash
cd radar
docker build -t radar-viral .
docker run -p 8000:8000 -e ANTHROPIC_API_KEY=tu_clave radar-viral
```

## Opciones

| En la página | Qué hace |
|---|---|
| Clips | Cuántos clips quieres (1–10) |
| Duración | Mínimo y máximo de segundos por clip |
| Subtítulos | Quema subtítulos animados en el video |
| ¿Qué buscar? | Instrucción extra, ej. «las partes más polémicas» |

Variables de entorno opcionales: `WHISPER_MODEL` (`small` por defecto; `medium` o `large-v3` = más preciso pero más lento), `MAX_VIDEO_MINUTES` (90), `RADAR_MODEL`.

## Notas

- Los clips se guardan en `radar/jobs/<id>/`.
- Descarga solo videos que sean tuyos o que tengas permiso para reutilizar.
