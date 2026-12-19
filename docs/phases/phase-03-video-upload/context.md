---
kind: phase
name: phase-03-video-upload
sources_mtime:
  docs/project-plan.md: "2026-12-19T10:32:48.228625298-03:00"
  docs/decisions/technical-decisions-video-upload.md: "2026-12-19T10:34:12.402319254-03:00"
  CLAUDE.md: "2026-12-19T10:34:43.543041483-03:00"
  nestjs-project/CLAUDE.md: "2026-12-19T10:34:43.603351343-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-19T10:32:48.164627288-03:00"
---

# phase-03-video-upload — Context

## Scope

**Phase name:** Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** telas do frontend (`next-frontend/` não entra nesta fase; os endpoints são o contrato para a UI); edição de metadados do vídeo, listagem de vídeos do canal e página pública de visualização (Fases 04 e 05).

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/` (API, módulos storage/queue/videos, worker), Compose do `nestjs-project/`.

**Deferred subprojects:** `next-frontend/`.

**Sequencing notes:** depende das fases 01 (base) e 02 (auth: `JwtAuthGuard` global, `@CurrentUser`, `users`, `channels`). Base de código: `origin/main`, que contém a fase 02 (a `dev` local está defasada e não contém a base de auth).

**Neighbors (for boundary detection only):**

- **Phase 02:** cadastro, login, refresh, gerenciamento de conta (concluída).
- **Phase 04:** gerenciamento de vídeos e canal (edição, listagem, exclusão).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| video-upload/TD-01 | phase | Backend | Tecnologia de fila | decided | A (BullMQ + Redis) | bullmq, @nestjs/bullmq, ioredis |
| video-upload/TD-02 | phase | Cross-layer | Upload de 10GB | decided | B (multipart presigned direto ao MinIO) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| video-upload/TD-03 | phase | Backend | Metadados e thumbnail | decided | A (spawn ffprobe/ffmpeg) | ffmpeg (binário, apt) |
| video-upload/TD-04 | phase | Cross-layer | Streaming e download | decided | A (URL presigned GET com Range) | @aws-sdk/s3-request-presigner |
| video-upload/TD-05 | phase | Backend | URL única | decided | A (ID base62 de 11 caracteres) | — |

_Source files:_

- video-upload — `docs/decisions/technical-decisions-video-upload.md` (scope_type: phase)

## Decisions Detail

### video-upload/TD-01

**Recommendation:** BullMQ sobre Redis. Integração oficial `@nestjs/bullmq` (`@Processor` + `WorkerHost`), retries com backoff e progresso nativos; worker isolado em container próprio. Idempotência por estado do vídeo no banco.
**Libraries:** bullmq, @nestjs/bullmq, ioredis

### video-upload/TD-02

**Recommendation:** Multipart S3 com URLs presigned por parte de 64MB. A API cria a sessão, assina `UploadPart`, e finaliza com as ETags enviadas pelo cliente. Bytes nunca passam pela API. Bucket com CORS expondo `ETag`.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

### video-upload/TD-03

**Recommendation:** `spawn` direto de `ffprobe` (JSON de metadados) e `ffmpeg` (um frame via `-ss`), sem shell e sem wrapper.
**Libraries:** ffmpeg (binário)

### video-upload/TD-04

**Recommendation:** Presigned `GET` para o MinIO, com `response-content-disposition: attachment` no download. Só vídeos `ready` geram URL.
**Libraries:** @aws-sdk/s3-request-presigner

### video-upload/TD-05

**Recommendation:** `public_id` aleatório (CSPRNG, base62, 11 caracteres), coluna única com retry em colisão.
**Libraries:** —

## Inherited Decisions Detail

_No inherited TD details._

## Inherited Conventions

- Backend: rotas REST com substantivos no plural, códigos HTTP corretos, erros no envelope de `common/openapi/api-error-envelope.dto.ts` via `DomainException` _(from phase 02)_
- Autenticação global via `JwtAuthGuard`; opt-out com `@Public()`; usuário autenticado via `@CurrentUser()` _(from phase 02)_
- Configuração por `registerAs` + validação Joi em `config/env.validation.ts` _(from phase 02)_
- Migrations TypeORM em `src/database/migrations/` com `synchronize: false` _(from phase 02)_
- Testes: `*.spec.ts` (unit, sem I/O), `*.integration-spec.ts` (DB real), `*.e2e-spec.ts` em `nestjs-project/test/` com `--runInBand` _(from nestjs-project/CLAUDE.md)_
- Comandos npm/tsc/lint sempre dentro do container `nestjs-api` _(from nestjs-project/CLAUDE.md)_
- Hosts entre serviços pelo nome do serviço do Compose, nunca `localhost` _(from CLAUDE.md)_
- Código em inglês, prosa de documentação em português _(from docs/ existentes)_

## Inherited Deferred Capabilities

_No inherited deferred capabilities._

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, unicidade de `public_id` |
| Service com DB e ramificação | Unit (lógica, mocks) + Integration (contrato do DB) |
| Service com DB apenas | Integration |
| Service com lib configurada (S3, BullMQ) | Unit com lib real em config de teste |
| Service com efeito colateral (storage) | Integration com MinIO real (adaptador) |
| Module | Unit de compilação |
| Controller | E2E apenas |
| DTO | E2E (uma verificação de validação por endpoint) |
| Processor (worker) | Unit (dependências mockadas) + E2E (job real com FFmpeg) |
