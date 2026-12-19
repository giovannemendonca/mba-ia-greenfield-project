---
kind: phase
name: phase-03-video-upload
status: in-progress
---

# progress — phase-03-video-upload

| Step | Descrição | Status |
|------|-----------|--------|
| 1 | Infra Compose (redis, minio, minio-init, video-worker), portas +1000, FFmpeg na imagem | concluído |
| 2 | Storage (`src/storage/`): multipart, presign público/interno, GET com `attachment` | concluído |
| 3 | Fila (`src/video-queue/`): BullMQ + producer com `jobId` idempotente | concluído |
| 4 | Entidade `Video`, migration `1781000000000-CreateVideos`, `VideosService` | concluído |
| 5 | Controller e DTOs (`/videos`) | concluído |
| 6 | Worker (`src/video-processing/`, `src/worker.ts`): ffprobe, thumbnail, guarda de estado | concluído |
| 7 | E2E `test/videos.e2e-spec.ts`: multipart real, processamento, Range, download | concluído |
| 8 | Documentação: CLAUDE.md (raiz e nestjs), README, openapi.json regenerado | concluído |

## Verificação (última execução)

- `npx tsc --noEmit`: passou.
- Unit + integração (`jest --runInBand`): 31 suites, 187 testes, passou.
- E2E (`jest --config test/jest-e2e.json --runInBand`): 4 suites, 57 testes, passou.
- Lint nos arquivos da feature: sem erros.
- Lint do projeto inteiro: falha em 12 arquivos já existentes na base (`auth`, `channels`, `mail`, `users`, `common`, `test/auth.e2e-spec.ts`), fora do escopo desta fase. Ver relatório.

## Desvios registrados

- Branch da feature criada a partir de `origin/main`, e não de `origin/dev`: `dev` está defasada e não contém a base de auth da fase 02 da qual a fase 03 depende. PR direcionada a `dev`.
- Imagens do MinIO: `minio/minio` não está mais no Docker Hub e o Quay exige login. Usadas `chainguard/minio` (servidor) e `bitnamilegacy/minio-client` (`mc`).
- `@nestjs/bullmq` fixado em `^11` (CJS compatível com Jest/NestJS 11); a versão 12 é ESM puro.
