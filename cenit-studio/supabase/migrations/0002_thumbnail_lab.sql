-- Cenit Studio · Thumbnail Lab
-- Un «laboratorio» por vídeo del usuario: subida por partes, análisis real del vídeo (fotogramas + narración),
-- investigación de miniaturas en YouTube basada en ese análisis, tres propuestas y la miniatura final 1280×720.

create table if not exists thumb_labs (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references app_users(id) on delete cascade,
  title         text not null default 'Mi vídeo',
  notes         text,                                 -- contexto opcional que escribe el usuario (título provisional, nicho…)
  -- subiendo | subido | analizando | analizado | investigando | investigado | creando | listo | cancelado | error
  status        text not null default 'subiendo',
  video         jsonb not null default '{}',          -- archivo: nombre, tamaño, recibido, ruta, duración, resolución, audio
  frames        jsonb not null default '[]',          -- fotogramas extraídos [{i, t, key}] en orden temporal
  transcript    jsonb,                                -- {segments:[{start,end,text}], language}
  coverage      jsonb,                                -- qué se analizó realmente (muestreo, tramos de audio)
  analysis      jsonb,                                -- informe del vídeo (FUENTE A)
  research      jsonb,                                -- investigación de YouTube (FUENTE B)
  proposals     jsonb not null default '[]',          -- 3 propuestas con su imagen
  selected      integer,                              -- propuesta elegida para editar
  final         jsonb,                                -- miniatura final exportada {key, edit, bytes}
  job_id        bigint,                               -- trabajo en curso (análisis, investigación o creación)
  cancel        boolean not null default false,       -- petición de cancelación del trabajo en curso
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists thumb_labs_owner on thumb_labs(owner_id, updated_at desc);
