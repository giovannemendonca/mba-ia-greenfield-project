---
kind: phase
name: phase-03-videos
test_specs_aware: false
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T10:40:00-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-19T10:41:00-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T10:34:12.402319254-03:00"
---

# phase-03-videos — Upload e Processamento de Vídeos

## Objetivo

Permitir upload de vídeos de até 10GB sem que os bytes passem pela API, processar o vídeo em um worker FFmpeg assíncrono (duração, resolução, thumbnail), gerar URL única e servir streaming (HTTP Range) e download pelo MinIO.

## Decisões aplicadas

| TD | Escolha | Impacto |
|----|---------|---------|
| TD-01 | BullMQ + Redis | `VideoQueueModule` (producer), `VideoProcessingModule` (processor no worker) |
| TD-02 | Multipart S3 presigned direto ao MinIO | API nunca recebe os bytes; CORS do bucket expõe `ETag` |
| TD-03 | `spawn` de `ffprobe`/`ffmpeg` | `FfmpegService` sem shell, parse de JSON testável |
| TD-04 | URL presigned `GET` | Streaming via Range do MinIO; download com `attachment` |
| TD-05 | `public_id` base62 de 11 caracteres | Coluna única + retry em colisão |

Cada TD está justificada, com opções e trade-offs, em `docs/decisions/technical-decisions-phase-03-videos.md`.

## Modelo de dados

Tabela `videos`:

| Coluna | Tipo | Regra |
|--------|------|-------|
| `id` | uuid PK | `uuid_generate_v4()` |
| `public_id` | varchar(11) | único, usado na URL `/videos/:publicId` |
| `user_id` | uuid FK → users | `ON DELETE CASCADE`, índice |
| `title` | varchar(255) | default `Sem título` |
| `status` | enum `video_status` | `draft`, `uploading`, `processing`, `ready`, `failed` |
| `storage_key` | varchar | `videos/{id}/original` |
| `thumbnail_key` | varchar null | `thumbnails/{id}.jpg` |
| `upload_id` | varchar null | id do multipart no MinIO |
| `content_type` | varchar null | |
| `size_bytes` | bigint null | declarado no início do upload |
| `duration_seconds` | numeric(10,3) null | preenchido pelo worker |
| `width`, `height` | int null | preenchido pelo worker |
| `failure_reason` | text null | |
| `created_at`, `updated_at` | timestamp | |

Transições: `draft → uploading → processing → ready | failed`. O processor só age se `status = processing` (idempotência at-least-once).

## Contrato da API

| Método & Rota | Auth | Descrição | Resposta |
|---------------|------|-----------|----------|
| `POST /videos` | JWT | Cria rascunho (`{ title? }`) | `201 { id, publicId, status: "draft" }` |
| `POST /videos/:id/upload` | JWT (dono) | Inicia multipart (`{ fileSize, contentType }`); valida `fileSize ≤ 10GB` e `video/*` | `201 { uploadId, partSize, partCount, status: "uploading" }` |
| `POST /videos/:id/upload/parts` | JWT (dono) | URLs presigned para partes (`{ partNumbers: number[] }`) | `200 { parts: [{ partNumber, url }] }` |
| `POST /videos/:id/upload/complete` | JWT (dono) | Finaliza multipart (`{ parts: [{ partNumber, etag }] }`), move para `processing`, enfileira job | `202 { status: "processing" }` |
| `GET /videos/:publicId` | Público | Metadados e URLs somente de vídeo `ready`; qualquer outro estado (ou inexistente) responde 404 | `200 { publicId, title, status, durationSeconds, width, height, sizeBytes, streamUrl, thumbnailUrl }` |
| `GET /videos/:publicId/download` | Público | Redirect para URL presigned com `attachment`; só vídeo `ready`, senão 404 | `302` |

Erros usam `DomainException` e o envelope existente (`common/openapi/api-error-envelope.dto.ts`).

## Authorization Matrix

| Rota | Autenticação | Regra de autorização |
|------|--------------|----------------------|
| `POST /videos` | JWT global | Qualquer usuário autenticado; o vídeo nasce no canal do próprio usuário |
| `POST /videos/:id/upload` | JWT global | Somente o dono do vídeo (`user_id` do vídeo = usuário da sessão) |
| `POST /videos/:id/upload/parts` | JWT global | Somente o dono do vídeo |
| `POST /videos/:id/upload/complete` | JWT global | Somente o dono do vídeo |
| `GET /videos/:publicId` | `@Public()` | Qualquer visitante; só vídeo `ready` é exibido (demais estados → `VIDEO_NOT_FOUND`) |
| `GET /videos/:publicId/download` | `@Public()` | Qualquer visitante; redirect só com `status = ready` (demais → `VIDEO_NOT_FOUND`) |

## Error Catalog

Códigos vindos de `src/videos/videos.exceptions.ts` e do envelope comum.

| Código | HTTP | Quando |
|--------|------|--------|
| `VIDEO_NOT_FOUND` | 404 | `publicId` ou `id` inexistente, vídeo de outro dono (nos endpoints de upload) ou vídeo ainda não `ready` (nos endpoints públicos) |
| `VIDEO_INVALID_STATE` | 409 | Transição inválida (ex.: `upload/complete` fora de `uploading`) |
| `VIDEO_FILE_TOO_LARGE` | 400 | `fileSize` acima de `UPLOAD_MAX_SIZE_BYTES` (10GB) |
| `INVALID_VIDEO_CONTENT_TYPE` | 400 | `contentType` que não começa com `video/` |
| `INVALID_UPLOAD_PARTS` | 400 | Lista de partes incompleta, fora de ordem ou com `etag` ausente |
| `VALIDATION_ERROR` | 400 | Falha do `ValidationPipe` (DTOs) |

## Events/Messages

Fila BullMQ `video-processing` (constante `VIDEO_PROCESSING_QUEUE` em `src/video-queue/video-queue.constants.ts`).

| Item | Valor |
|------|-------|
| Produtor | API, em `POST /videos/:id/upload/complete` (`VideoProcessingQueue.enqueueProcessing`) |
| Consumidor | `VideoProcessingProcessor`, processo `video-worker` (entrypoint `src/worker.ts`) |
| Nome do job | `process-video` |
| Payload | `{ videoId: string }` (`VideoProcessingJobData`) |
| `jobId` | `video-{videoId}` (enfileiramento idempotente enquanto o job está pendente) |
| Retentativas | `attempts: 3`, backoff exponencial de 5000 ms |
| Retenção | `removeOnComplete: 500`, `removeOnFail: 1000` |
| Idempotência do consumidor | Só processa se `status = processing`; em falha definitiva, `markFailed` com `failure_reason` |

## Configuração (env, validada em `config/env.validation.ts`)

| Variável | Exemplo | Uso |
|----------|---------|-----|
| `REDIS_HOST` | `redis` | BullMQ |
| `REDIS_PORT` | `6379` | BullMQ |
| `S3_ENDPOINT` | `http://minio:9000` | operações server-side (API e worker) |
| `S3_PUBLIC_ENDPOINT` | `http://localhost:10000` | apenas para assinar URLs que o navegador usa |
| `S3_REGION` | `us-east-1` | |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `streamtube` / `streamtube-secret` | credenciais locais do MinIO |
| `S3_BUCKET` | `streamtube-media` | criado no bootstrap, com CORS |
| `UPLOAD_PART_SIZE_MB` | `64` | tamanho da parte (mín. 5MB) |
| `UPLOAD_MAX_SIZE_BYTES` | `10737418240` | 10GB |
| `VIDEO_PROCESSING_CONCURRENCY` | `2` | concorrência do worker |

## Compose — remapeamento de portas (+1000)

Porta do host = porta padrão + 1000, para não colidir com o ambiente do desafio 12 (8000, 8090, 8091, 5432, 16686).

| Serviço | Porta host | Porta container |
|---------|-----------|-----------------|
| nestjs-api | 4000 | 3000 |
| db (postgres) | 6432 | 5432 |
| mailpit SMTP | 2025 | 1025 |
| mailpit UI | 9025 | 8025 |
| minio API | 10000 | 9000 |
| minio console | 10001 | 9001 |
| redis | 7379 | 6379 |

Serviços novos: `minio`, `minio-init` (cria bucket e CORS), `redis`, `video-worker` (mesma imagem da API, entrypoint do worker).

## Steps de implementação

### SI-03.1 — Infra Compose e imagem com FFmpeg
- `Dockerfile.dev`: instalar `ffmpeg` (apt).
- `compose.yaml`: portas remapeadas; serviços `redis`, `minio`, `minio-init`, `video-worker`.
- `.env.example`: variáveis do quadro acima.
- Scripts: `start:worker:dev` (`nest start --watch --entryFile worker`).

### SI-03.2 — Storage (`src/storage/`)
- `StorageService`: `createMultipartUpload`, `presignUploadPart`, `completeMultipartUpload`, `presignGetObject({ download? })` (endpoint interno e público), `putObject`, `ensureBucketWithCors`.
- Unit: presign com endpoint público; Integration: multipart real no MinIO.

### SI-03.3 — Fila (`src/video-queue/`)
- `VideoQueueModule`: `BullModule.forRootAsync` (Redis) + `registerQueue('video-processing')`.
- `VideoProcessingQueue.enqueueProcessing(videoId)` conforme a seção Events/Messages.

### SI-03.4 — Entidade, migration e domínio (`src/videos/`)
- `Video` entity + migration `1781000000000-CreateVideos.ts`.
- `VideosService`: draft, start upload, presign parts, complete, get by public id, markProcessing/markReady/markFailed (com guarda de estado).
- Unit: transições de estado e limites (10GB, content type). Integration: unicidade de `public_id`, FK, defaults.

### SI-03.5 — Controller e DTOs
- `VideosController` com as rotas da tabela; DTOs com `class-validator`.
- E2E: uma verificação de validação por endpoint.

### SI-03.6 — Worker (`src/video-processing/`, entrypoint `src/worker.ts`)
- `FfmpegService`: `probe(url)` → JSON do ffprobe (parse puro, unit); `extractThumbnail(url, seconds, outPath)`.
- `VideoProcessingProcessor` (`@Processor('video-processing')`): carrega vídeo, guarda de estado, probe, thumbnail, upload da thumbnail, `markReady`; em erro, `markFailed`.
- Unit com dependências mockadas; Integration com ffmpeg real em arquivo gerado.

### SI-03.7 — Testes e2e
- `test/videos.e2e-spec.ts`: rascunho → upload em 2 partes de 5MB presigned → complete → espera `ready` (worker in-process) → `streamUrl` com `Range` retorna 206 → download 302 com `attachment`.

### SI-03.8 — Documentação
- `CLAUDE.md` (raiz) e `nestjs-project/CLAUDE.md`: fila decidida (BullMQ), serviços novos, exceção documentada para `S3_PUBLIC_ENDPOINT` (único host `localhost` permitido, porque é usado pelo navegador, não por serviços).
- `README.md`: fase 03 e novas portas.

## Dependency Map

SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8.

## Deliverables

- Upload multipart de 10GB sem passar pela API.
- Processamento automático com worker FFmpeg e thumbnail.
- URL única, streaming por Range e download.
- Testes unit, integration e e2e; `npx tsc --noEmit` e `npm run lint` passando.
