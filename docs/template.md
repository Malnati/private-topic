[Private Topic](../README.md) / [Documentação](README.md) / Template

# Instalar em outra conta Cloudflare

O botão **Deploy to Cloudflare** cria uma cópia do repositório, publica a API e provisiona o Durable Object SQLite. O leitor é um segundo Worker da mesma conta. Ele serve o PWA e acessa a entrada privada `Reader` por Service Binding. A API pública não aceita chamadas de leitura em `/vault/*`.

Para atualizar a instância existente, siga [Operar a Aneety](#operar-a-aneety). Os comandos de instalação abaixo são para uma caixa nova.

## 1. Escolher os dois endereços

Escolha nomes disponíveis na conta e confira o subdomínio em **Workers & Pages**. Para usar `workers.dev`, substitua `sua-conta` pelo subdomínio real.

| Componente | Nome sugerido | Origem HTTPS |
| --- | --- | --- |
| API | `private-topic-api` | `https://private-topic-api.sua-conta.workers.dev` |
| Leitor | `private-topic-reader` | `https://private-topic-reader.sua-conta.workers.dev` |

Para usar domínios próprios, configure [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) em cada Worker e use os endereços finais desde o início. Reserve uma origem exclusiva para o PWA. Informe as origens sem barra final, caminho, credenciais ou parâmetros. **Alterar `READER_ORIGIN` seleciona outra caixa e exige nova vinculação WebAuthn.**

## 2. Gerar credenciais uma única vez

Use Git e Node.js 22.19 ou superior. Em um checkout novo de [Malnati/private-topic](https://github.com/Malnati/private-topic), execute `npm run setup`. O comando usa apenas o Node.js, cria `.dev.vars` com permissão 0600 e recusa sobrescrever um arquivo existente. O Git ignora esse arquivo. Guarde os três valores em um gerenciador de segredos.

| Secret da API | Conteúdo |
| --- | --- |
| `ADMIN_TOKEN` | Token do operador |
| `PUBLISHERS` | Lista JSON com um token independente para o ID `monitoramento` |
| `VAPID_KEYS` | Par de chaves do Web Push |

No formulário, copie apenas os valores, sem as aspas simples externas do arquivo dotenv. Preserve as aspas duplas internas do JSON. Entregue ao publicador apenas o token do seu ID. Mantenha os secrets fora do leitor, do Git e dos logs.

## 3. Publicar a API

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Malnati/private-topic)

Selecione a conta e o nome da API. Substitua `READER_ORIGIN` pela origem do **leitor** e `VAPID_SUBJECT` por um contato público válido, como um endereço `mailto:`. Informe os três secrets, confirme a publicação e confira os valores em **Settings → Variables and Secrets**. Continue no checkout da cópia criada pelo instalador. Confira se [wrangler.jsonc](../wrangler.jsonc) contém o nome correto e as variáveis públicas da instalação antes de enviar futuras alterações ao GitHub.

### Alternativa pela linha de comando

Na sua cópia do projeto, ajuste `name`, `vars.READER_ORIGIN` e `vars.VAPID_SUBJECT` em `wrangler.jsonc`. Substitua os exemplos antes de publicar. Execute na pasta onde gerou `.dev.vars`.

```bash
npm ci
npx wrangler login
npx wrangler whoami
npm run deploy -- --dry-run
npm run deploy
npx wrangler secret bulk .dev.vars
```

O último comando define os três secrets na API de uma instalação nova. Não o repita com chaves novas em uma instalação existente.

## 4. Conectar o leitor

Em [wrangler.subscriber.jsonc](../wrangler.subscriber.jsonc), ajuste os três campos.

| Campo | Valor |
| --- | --- |
| `name` | Nome do Worker do leitor que corresponde a `READER_ORIGIN` |
| `vars.TOPIC_ORIGIN` | Origem HTTPS da **API** publicada no passo 3 |
| `services[0].service` | Nome exato do Worker da **API**, sem URL |

Mantenha `binding: READER` e `entrypoint: Reader`. Na cópia criada pelo botão, execute `npm ci`, `npx wrangler login` e `npx wrangler whoami`. Confira se a conta é a mesma da API e publique o leitor.

```bash
npm run prepare:subscriber
npm run deploy:subscriber -- --dry-run
npm run deploy:subscriber
```

O preparo busca a revisão fixa do [Private Subscriber](https://github.com/Malnati/private-subscriber) indicada em [prepare-subscriber.js](../scripts/prepare-subscriber.js). Somente os arquivos do PWA e as regras de cabeçalho vão para `.wrangler/subscriber`. Para usar sua marca, mantenha um checkout personalizado em `../private-subscriber`, faça commit das mudanças no manifesto, HTML e ícones em `frontend/standalone/push` e use `node scripts/prepare-subscriber.js` no lugar de `npm run prepare:subscriber`. Esse modo lê o commit local, sem incluir alterações pendentes.

## 5. Conferir a entrega

Substitua as duas origens abaixo pelas suas e execute em um terminal privado.

```bash
export PRIVATE_TOPIC_URL=https://private-topic-api.sua-conta.workers.dev
export READER_ORIGIN=https://private-topic-reader.sua-conta.workers.dev
curl -fsSi "$READER_ORIGIN/reader.json"
printf '%s/?provider=%s/\n' "$READER_ORIGIN" "$PRIVATE_TOPIC_URL"
```

Confira HTTP 200, `origin` igual a `READER_ORIGIN` e `X-Private-Topic-Server` igual a `PRIVATE_TOPIC_URL`. A raiz da API retorna 404 por projeto. Abra o link gerado no leitor, crie a passkey, [vincule e aprove um aparelho](devops.md#terminal-privado) e [libere o ID monitoramento](devops.md#liberar-a-primeira-publicação) no tópico `private`. [Envie uma mensagem](../README.md#publicar-uma-mensagem) e confirme HTTP 201 e leitura no aparelho.

## Operar a Aneety

O repositório mantém as configurações públicas da instalação original. Os secrets permanecem na Cloudflare. **Antes de integrar esta mudança**, ajuste qualquer automação de produção que execute `npm run deploy` ou `wrangler deploy` sem configuração explícita. Esses comandos agora usam o template. Em Workers Builds, confira também o arquivo Wrangler selecionado e o nome do Worker de destino.

| Worker | Configuração | Comando de simulação |
| --- | --- | --- |
| `private-topic` | [wrangler.aneety.jsonc](../wrangler.aneety.jsonc) | `npm run deploy:aneety -- --dry-run` |
| `private-subscriber` | [wrangler.subscriber.aneety.jsonc](../wrangler.subscriber.aneety.jsonc) | `npm run deploy:subscriber:aneety -- --dry-run` |

Prepare os arquivos do leitor antes da segunda simulação. Confira conta, domínios, bindings e eventuais Providers adicionais. Para publicar, retire `-- --dry-run` do comando correspondente. No terminal administrativo da Aneety, defina `export PRIVATE_TOPIC_URL=https://private-topic.aneety.com`.

Preserve o nome do Worker, a conta, `MAILBOX`, o histórico de migrações, `READER_ORIGIN`, as chaves VAPID e os tokens. O domínio do leitor continua associado à instalação existente. O [guia de atualização](devops.md#atualizar-uma-instalação-existente) detalha as verificações.

## Atualizar uma cópia do template

As cópias do GitHub não recebem atualizações automaticamente. Revise o diff de cada versão, mantenha as configurações da sua plataforma e execute `npm ci`, `npm test`, `npm run test:e2e` e as simulações dos dois Workers. Para testar o PWA preparado com Chromium, execute `PWA_DIR=.wrangler/subscriber npm run test:pwa`. Publique a API antes do leitor.
