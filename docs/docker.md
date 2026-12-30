[Private Topic](../README.md) / Docker

# Executar a API e o leitor em Docker

A imagem opcional inclui a API, o PWA e o vínculo interno `Reader`. Os dois domínios chegam à mesma porta. O cabeçalho `Host` seleciona o serviço. O endereço da API não expõe o protocolo de leitura. A imagem inclui um provedor padrão e usa a versão do PWA fixada em [prepare-subscriber.js](../scripts/prepare-subscriber.js).

## Obter a imagem

Após a primeira publicação no GHCR, use a tag da versão ou um digest. Se o pacote for privado, autentique o Docker no GHCR antes do download.

```bash
docker pull ghcr.io/malnati/private-topic:latest
export IMAGE=ghcr.io/malnati/private-topic:latest
```

Para compilar a partir deste repositório, use Git, Node.js 22.19+ e Docker com BuildKit. O preparo baixa o leitor antes de construir a imagem. Para testar uma versão personalizada, use o [modo com checkout local](template.md#4-conectar-o-leitor).

```bash
npm run prepare:subscriber
docker build -t private-topic:local .
export IMAGE=private-topic:local
bash docker/check.sh "$IMAGE"
```

## Configurar uma instalação nova

1. Escolha duas origens HTTPS exclusivas. Encaminhe ambas pelo proxy reverso até `127.0.0.1:8080`, preservando o `Host` original e o cabeçalho `Origin`. Desative o cache das APIs e exclua corpos e credenciais dos logs. A aplicação recusa domínios desconhecidos com HTTP 421.
2. Gere [as credenciais](template.md#2-gerar-credenciais-uma-única-vez) com `npm run setup` e guarde uma cópia segura. Monte `.dev.vars` somente para leitura. O arquivo deve estar acessível ao usuário `node` do contêiner (UID 1000). Em um host com outro UID, use um gerenciador de secrets ou ajuste a propriedade do arquivo, preservando o acesso restrito.
3. Substitua os exemplos e inicie o serviço. A porta HTTP fica limitada ao host local.

```bash
docker run -d --name private-topic --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -v private-topic-data:/data \
  --mount "type=bind,source=$PWD/.dev.vars,target=/run/secrets/topic,readonly" \
  -e SECRETS_FILE=/run/secrets/topic \
  -e TOPIC_ORIGIN=https://api.example.org \
  -e READER_ORIGIN=https://caixa.example.org \
  -e VAPID_SUBJECT=mailto:admin@example.org \
  "$IMAGE"
```

Confira `curl -fsSi https://caixa.example.org/reader.json`, a origem e o cabeçalho `X-Private-Topic-Server`. Depois, [vincule um aparelho e envie uma mensagem](template.md#5-conferir-a-entrega). Para administrar pelo [Private Dashboard](https://github.com/Malnati/private-dashboard), use a versão Docker do painel e forneça a ela somente o mesmo `ADMIN_TOKEN`. O Web Push exige saída HTTPS para os serviços de entrega.

## Dados e limites

A imagem executa o código dos Workers no runtime local Miniflare/workerd em Linux amd64. Use uma única instância por volume. O SQLite local é independente do armazenamento da Cloudflare. Usar o mesmo domínio ou token não transfere caixas, mensagens ou vínculos. Evite apontar domínios de produção para um volume novo. Preserve `READER_ORIGIN`, as credenciais e o volume ao atualizar. Pare o processo antes de copiar o volume para backup.

O runtime local é indicado para testes e instalações controladas. A operação em Docker exige gerenciar HTTPS, atualizações, backups, disponibilidade e proteção de rede. Use o [template Workers](template.md) para implantação gerenciada.

## Publicar no GitHub Container Registry

O [workflow Docker](../.github/workflows/ghcr.yml) compila e testa a imagem em pull requests, sem publicar. Ao integrar o workflow à branch padrão, use **Actions → Docker (GHCR) → Run workflow** para publicar uma imagem `sha-<commit>` com o token do GitHub Actions. Uma release publicada também recebe a tag da versão e atualiza `latest` se for estável. Use tags compatíveis com Docker, como `v1.0.0`.

O caminho segue `ghcr.io/<proprietário>/<repositório>` em minúsculas, inclusive em cópias do template. O workflow precisa da permissão `packages: write`. Depois da primeira publicação, confira o vínculo com o repositório e a visibilidade em **Packages → Package settings**. Um repositório público pode ter pacote privado. Não há publicação automática a cada commit nem deploy na Cloudflare por esse workflow.
