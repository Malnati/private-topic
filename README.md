<h1 align="center">
  <img src="docs/imagens/capa.svg" width="100%" alt="Private Topic — Servidor de mensagens por tópico da Caixa Privada">
</h1>

<p align="center">
  <a href="wrangler.jsonc"><img src="docs/badges/api.svg" alt="API em Cloudflare Workers"></a>
  <a href="docs/devops.md#armazenamento"><img src="docs/badges/dados.svg" alt="Durable Objects com SQLite"></a>
  <a href="docs/uso.md#vincular-o-aparelho"><img src="docs/badges/acesso.svg" alt="Acesso por WebAuthn"></a>
  <a href="docs/devops.md#web-push"><img src="docs/badges/push.svg" alt="Web Push com VAPID"></a>
</p>

<p align="center">
  <a href="docs/README.md"><strong>Documentação</strong></a> ·
  <a href="docs/devops.md#publicar-mensagens"><strong>API de publicação</strong></a> ·
  <a href="docs/devops.md#terminal-privado"><strong>Terminal</strong></a> ·
  <a href="docs/uso.md"><strong>Guia do usuário</strong></a> ·
  <a href="https://private-subscriber.aneety.com"><strong>Abrir caixa da Aneety</strong></a>
</p>

**Private Topic** recebe mensagens por HTTPS e cria uma cópia cifrada para cada aparelho aprovado. No [Private Subscriber](https://github.com/Malnati/private-subscriber), o destinatário confirma a identidade com uma chave de acesso antes de ler. O aviso Web Push informa apenas que há atividade.

## Instalar na sua conta

**Do terminal ao PWA** · [Guia interativo](https://malnati.github.io/private-cli/docs/setup.html) · [Guia em Markdown](https://github.com/Malnati/private-cli/blob/main/docs/setup.md)

Também disponível como [imagem Docker opcional com GHCR](docs/docker.md).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Malnati/private-topic)

[Escolha as origens e gere os secrets](docs/template.md) antes de iniciar. O botão publica a API com SQLite. Depois, [conecte o leitor](docs/template.md#4-conectar-o-leitor) na mesma conta. Para manter a instalação existente, use os [comandos da Aneety](docs/template.md#operar-a-aneety).

## Instância da Aneety

<p align="center">
  <a href="https://private-subscriber.aneety.com/?provider=https://private-topic.aneety.com/">
    <img src="docs/imagens/qr-provedor.svg" alt="QR Code para configurar private-topic.aneety.com no Private Subscriber"><br>
    <strong>Configurar o Private Topic no Private Subscriber</strong>
  </a>
</p>

Abra o link ou leia o QR Code pela câmera em **Providers**. Quando aparecer **Servidor configurado**, peça o convite ao operador para concluir a vinculação. O administrador pode [autorizar outros Providers](docs/devops.md#autorizar-outros-providers) para o mesmo PWA.

## Publicar uma mensagem

Cada caixa começa apenas com `private`, ativo, com releitura por até **86.400 segundos** e sem publicadores autorizados. [Libere o primeiro publicador](docs/devops.md#liberar-a-primeira-publicação) e aprove um aparelho. Defina `PUBLISHER_TOKEN` no terminal do publicador e execute o comando abaixo.

```bash
: "${PRIVATE_TOPIC_URL:?Defina a origem HTTPS da sua API}"
printf 'Authorization: Bearer %s\n' "$PUBLISHER_TOKEN" |
  curl --fail-with-body -sS "$PRIVATE_TOPIC_URL/private" \
    -H @- -H 'Content-Type: text/plain' \
    --data-binary 'Mensagem de monitoramento'
```

A resposta HTTP 201 traz o identificador da entrega e o vencimento absoluto. O aviso Web Push é assíncrono.

## Administrar sem novo deploy

O administrador [configura os tópicos pela API](docs/devops.md#administrar-tópicos). Cada caixa mantém suas políticas e permissões no SQLite do Durable Object. Tokens ficam nos secrets da Cloudflare.

| POST autenticado com `ADMIN_TOKEN` | Resultado |
| --- | --- |
| `/admin/topics/create` | Cadastra nome, TTL de 1 a 86.400 segundos, modo de leitura, estado e IDs autorizados. |
| `/admin/topics/list` | Lista políticas e IDs sem expor tokens. |
| `/admin/topics/update` | Altera os campos enviados, substitui permissões ou reativa o tópico. |
| `/admin/topics/disable` | Interrompe novos envios e mantém entregas pendentes. |

A política registrada na publicação acompanha cada mensagem. A revogação de um publicador vale para novos envios. Para atualizar uma caixa, consulte o [guia de transição](docs/devops.md#atualizar-uma-instalação-existente).

## Da vinculação à leitura

<p align="center">
  <a href="docs/imagens/vincular.png"><img width="32%" src="docs/imagens/vincular.png" alt="Vinculação por código do terminal ou câmera"></a>
  <a href="docs/imagens/caixa.png"><img width="32%" src="docs/imagens/caixa.png" alt="Caixa com duas mensagens, uma de segurança e outra de implantação"></a>
  <a href="docs/imagens/leitura.png"><img width="32%" src="docs/imagens/leitura.png" alt="Mensagem aberta com botões para copiar e excluir"></a>
</p>

*Capturas do Private Subscriber conectado a este backend em Chromium, com exemplos de tópicos personalizados e avisos simulados. O prazo real depende da política do servidor.*

1. **Vincule** o aparelho com o código de 60 segundos. Confira o identificador com o operador.
2. **Escolha** uma entrega por tópico. A indicação de leitura única vale para todos os aparelhos da caixa.
3. **Confirme** sua identidade para abrir a mensagem. O aplicativo oculta o texto após 30 segundos ou ao sair da tela.

## Como a caixa funciona

```mermaid
flowchart LR
  A[Publicador] -->|HTTPS + token| B[private-topic]
  C[Private Subscriber] -->|"/vault/*"| D[private-subscriber]
  D -->|Service Binding| B
  B --> E[("Durable Object · SQLite")]
  E -->|Web Push + VAPID| F[Avisos do navegador]
```

O [Worker](src/worker.js) separa os tokens de publicação e administração. O leitor usa a entrada interna `Reader` e WebAuthn. O [Durable Object](src/mailbox.js) controla o acesso, a leitura única e a expiração em SQLite.

A configuração usa recursos do **Workers Free**. Consulte os [limites e cuidados de operação](docs/devops.md#limites-do-plano-gratuito) antes de dimensionar a caixa.

## Comunidade

Conheça a comunidade na [mensagem de boas-vindas](https://github.com/Malnati/private-topic/discussions/19). Use o [GitHub Discussions](https://github.com/Malnati/private-topic/discussions) para [tirar dúvidas](https://github.com/Malnati/private-topic/discussions/categories/q-a) ou [debater ideias](https://github.com/Malnati/private-topic/discussions/categories/ideas).

Consulte o [guia de suporte](SUPPORT.md) e a [declaração de acessibilidade](ACCESSIBILITY.md). Se uma barreira dificultar uma tarefa, [relate o problema](https://github.com/Malnati/private-topic/issues/new?template=acessibilidade.yml).

Para propor mudanças, leia [como contribuir](CONTRIBUTING.md) e o [código de conduta](CODE_OF_CONDUCT.md).

**Suspeita de vulnerabilidade?** Siga a [política de segurança](SECURITY.md) antes de abrir uma issue.
