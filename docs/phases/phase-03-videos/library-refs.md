# library-refs — phase-03-videos

Bibliotecas novas fixadas nesta fase. Versões conforme `nestjs-project/package.json` e a imagem da API.

| Biblioteca | Versão fixada | Uso na fase | Decisão |
|------------|---------------|-------------|---------|
| `@aws-sdk/client-s3` | `^3.1194.0` | Multipart upload, `ListParts`/`CompleteMultipartUpload` e `GetObject` no MinIO (API S3) | TD-02 |
| `@aws-sdk/s3-request-presigner` | `^3.1194.0` | URLs presigned para partes de upload, streaming (`GET` com Range) e download (`attachment`) | TD-02, TD-04 |
| `@nestjs/bullmq` | `^11.0.5` | `BullModule.forRootAsync` e `registerQueue`, `@Processor` no worker | TD-01 |
| `bullmq` | `^5.81.6` | Fila `video-processing` sobre Redis, retentativas e backoff | TD-01 |
| FFmpeg / ffprobe | `5.1.9` (Debian 12, `apt install ffmpeg`) | Metadados (`ffprobe`) e thumbnail (`ffmpeg`) executados via `spawn`, sem shell | TD-03 |

## Serviços de infraestrutura

| Imagem | Papel |
|--------|-------|
| `chainguard/minio:latest` | Object storage compatível com S3 (bucket `S3_BUCKET`) |
| `bitnamilegacy/minio-client:latest` | Serviço `minio-init`: cria o bucket e aplica CORS (expõe `ETag`) |
| `redis:7-alpine` | Backend do BullMQ |

## Verificação de documentação

A regra do projeto pede consulta à documentação oficial (context7) antes de implementar com cada lib. O MCP context7 não estava disponível nesta sessão, então a verificação foi feita pelos testes de integração reais contra MinIO, Redis e FFmpeg (suítes `*.integration-spec.ts`), e não por leitura da documentação. Essa lacuna fica registrada aqui.
