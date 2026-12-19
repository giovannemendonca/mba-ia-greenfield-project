---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-19
scope_description: "Upload de vídeos até 10GB com pré-cadastro em rascunho, fila de processamento, worker FFmpeg (metadados e thumbnail), URL única por vídeo, streaming e download via object storage (MinIO)."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — API (criação de rascunho, sessão de upload multipart, conclusão, metadados de streaming/download), módulos de fila e storage, migration de `videos`.
- `worker/` (novo, mesmo código-fonte do `nestjs-project`, entrypoint próprio) — consome a fila, roda FFmpeg/FFprobe, grava duração/metadados/thumbnail no storage e atualiza o banco.
- `docker/compose` do `nestjs-project/` — serviços `minio`, `redis`, `video-worker` com portas remapeadas (+1000) para não colidir com o desafio 12.
- `next-frontend/` — fora do escopo desta fase (sem telas nesta entrega; os endpoints são o contrato para a UI futura).

---

## TD-01: Tecnologia de fila de processamento

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** O processamento (FFprobe, FFmpeg para thumbnail) pode levar minutos por vídeo e não pode bloquear a requisição HTTP. Precisamos de: enfileiramento durável, retries com backoff, concorrência configurável no worker, progresso e visibilidade de falhas. O projeto já usa PostgreSQL 17 e NestJS 11.

**Options:**

### Option A: BullMQ sobre Redis
- Fila baseada em Redis com `bullmq` e integração oficial `@nestjs/bullmq` (`@Processor` + `WorkerHost`). Retries, backoff exponencial, concorrência por worker, eventos de progresso e de falha nativos.
- **Pros:** integração oficial com NestJS; API madura para jobs de longa duração; worker isolado (container próprio) consumindo a mesma fila; retries e DLQ simples via `attempts` e `failed` set.
- **Cons:** adiciona um serviço (Redis) ao Compose; a garantia é "at-least-once", então o job precisa ser idempotente.

### Option B: pg-boss sobre PostgreSQL
- Fila implementada em tabelas do próprio PostgreSQL, com `SKIP LOCKED`.
- **Pros:** nenhum serviço novo; enfileirar pode ocorrer na mesma transação do banco (evita job órfão quando o registro do vídeo muda de estado).
- **Cons:** carga de polling no banco; menos recursos prontos de observabilidade (progresso, rate limit) do que BullMQ; acopla throughput da fila ao banco transacional.

### Option C: RabbitMQ
- Broker AMQP com `@nestjs/microservices` (transport `RMQ`).
- **Pros:** semântica de roteamento e acknowledgement madura; DLQ nativa.
- **Cons:** mais um serviço pesado; mais configuração do que o volume desta fase justifica; menos integrado ao ecossistema NestJS do que BullMQ para jobs com progresso.

**Recommendation:** **Option A (BullMQ + Redis)** — é a opção com integração oficial NestJS, retries/backoff e progresso prontos, e isola o trabalho pesado de FFmpeg em um worker separado sem sobrecarregar o PostgreSQL com polling. O custo de um container Redis é aceitável no Compose. A idempotência do job é tratada por estado do vídeo no banco (`processing` só avança uma vez).

**Decision:** A (BullMQ + Redis). Escolha feita pelo operador conforme pedido do desafio ("Escolher e justificar").

---

## TD-02: Estratégia de upload de arquivos de até 10GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** Um arquivo de 10GB não pode trafegar pelo processo da API (memória, timeouts, bloqueio do event loop e custo de banda duplicado). A API precisa autorizar e coordenar o upload, mas não receber os bytes.

**Options:**

### Option A: Proxy de stream pela API (multipart/form-data)
- O cliente envia o arquivo para `POST /videos/:id/file`; a API repassa o stream ao MinIO.
- **Pros:** simples; um único endpoint; validação centralizada.
- **Cons:** viola o requisito (10GB passam pela API); sem retomada; timeouts de proxy e pressão de memória/CPU na API.

### Option B: Multipart S3 com URLs presigned por parte (cliente envia direto ao MinIO)
- A API cria a sessão (`CreateMultipartUpload`), assina URLs de `UploadPart` por parte de 64MB (até 160 partes para 10GB) e finaliza com `CompleteMultipartUpload` recebendo as ETags do cliente. Os bytes nunca passam pela API.
- **Pros:** API só troca metadados; permite retomada por parte; escala com o storage; limite de parte do S3 (10.000 partes) é folgado.
- **Cons:** exige CORS no MinIO com `ExposeHeaders: ETag`; a URL presigned deve usar o endpoint acessível pelo navegador (host), separado do endpoint interno do Compose.

### Option C: Protocolo tus (servidor tus no Nest)
- Servidor tus implementa retomada; os bytes passam pelo servidor tus.
- **Pros:** padrão aberto de upload retomável.
- **Cons:** bytes continuam passando pelo Node; mais uma biblioteca de protocolo; ganho sobre B não compensa.

**Recommendation:** **Option B** — é a única que atende "10GB sem passar pela API" com retomada por parte, usando apenas o SDK S3 já compatível com MinIO. A configuração de CORS (`ExposeHeaders: ETag`, método `PUT`) entra no bootstrap do bucket.

**Decision:** B (multipart presigned direto ao MinIO).

---

## TD-03: Extração de metadados e geração de thumbnail

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** O worker precisa de duração, resolução, codec e um frame representativo. O FFmpeg é o padrão de fato; a questão é como o Node o invoca.

**Options:**

### Option A: Spawn direto de `ffprobe` e `ffmpeg` (child_process) com argumentos tipados
- Dois comandos fixos: `ffprobe -print_format json -show_format -show_streams` para metadados e `ffmpeg -ss <t> -i <input> -frames:v 1` para thumbnail.
- **Pros:** zero dependência de wrapper; comportamento explícito; fácil de testar com mock do spawn.
- **Cons:** precisa tratar parsing de JSON e timeouts manualmente.

### Option B: Wrapper `fluent-ffmpeg`
- API fluente sobre o binário.
- **Pros:** API conhecida.
- **Cons:** pacote descontinuado/sem manutenção ativa; esconde os argumentos reais.

### Option C: Worker em outra linguagem (ex.: Python com `ffmpeg-python`)
- **Pros:** ecossistema de mídia maduro.
- **Cons:** segundo runtime no projeto; quebra o padrão TypeScript do monorepo.

**Recommendation:** **Option A** — dois comandos fixos com `spawn` (sem shell) são suficientes, mantêm a imagem do worker pequena (`ffmpeg` via apt) e permitem testes unitários com spawn mockado.

**Decision:** A.

---

## TD-04: Streaming e download

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** O player precisa de HTTP Range para reprodução progressiva. O download exige `Content-Disposition: attachment`. Servir os bytes pela API reproduziria o problema do TD-02.

**Options:**

### Option A: URL presigned `GET` para o MinIO, com `response-content-disposition` no download
- A API devolve uma URL assinada por tempo curto; o MinIO atende `Range` nativamente.
- **Pros:** API não toca nos bytes; suporte a Range e seek sem código extra.
- **Cons:** URL expira (precisa de nova chamada); o endpoint de presign precisa ser o público.

### Option B: Proxy de stream pela API com suporte a `Range`
- **Pros:** URLs não expostas; controle de autorização a cada byte.
- **Cons:** bytes passam pela API; mais código de Range/206.

### Option C: CDN na frente do storage
- **Pros:** cache.
- **Cons:** fora do escopo do Compose local; complexidade operacional sem ganho no desafio.

**Recommendation:** **Option A** — mantém a API fora do caminho dos bytes e reaproveita o suporte nativo a Range do MinIO. Vídeos `ready` são públicos pela URL única; vídeos em rascunho/processamento não geram URL de streaming.

**Decision:** A.

---

## TD-05: Formato da URL única do vídeo

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** A URL pública (`/watch/:id`) precisa ser curta, não previsível e sem colisão. O ID interno continua sendo chave primária do banco.

**Options:**

### Option A: ID público aleatório de 11 caracteres base62 (CSPRNG), coluna única
- Gerado com `crypto.randomBytes`; coluna `public_id` com índice único; retry em caso de colisão.
- **Pros:** curto, não enumerável, sem dependência extra.
- **Cons:** colisão teoricamente possível (tratada por índice único + retry).

### Option B: UUID v4 como identificador público
- **Pros:** padrão; sem código próprio.
- **Cons:** 36 caracteres na URL.

### Option C: Slug derivado do título
- **Pros:** legível.
- **Cons:** colisões frequentes e alteração de título muda a URL.

**Recommendation:** **Option A** — URL curta, não enumerável e sem colisões na prática, com unicidade garantida pelo banco.

**Decision:** A.

---

## Decisions Summary

| ID | Decision | Recommendation | Choice |
|----|----------|---------------|--------|
| TD-01 | Tecnologia de fila | BullMQ + Redis | A (BullMQ + Redis) |
| TD-02 | Upload de 10GB | Multipart presigned direto ao MinIO | B |
| TD-03 | Metadados e thumbnail | spawn de ffprobe/ffmpeg | A |
| TD-04 | Streaming e download | URL presigned GET com Range | A |
| TD-05 | URL única | ID base62 de 11 caracteres com índice único | A |
