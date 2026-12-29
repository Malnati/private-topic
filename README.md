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
  <a href="https://private-subscriber.aneety.com"><strong>Abrir caixa</strong></a>
</p>

**Private Topic** recebe mensagens por HTTPS e cria uma cópia cifrada para cada aparelho aprovado. No [Private Subscriber](https://github.com/Malnati/private-subscriber), o destinatário confirma a identidade com uma chave de acesso antes de ler. O aviso Web Push informa apenas que há atividade.

## Publicar uma mensagem

Com um aparelho aprovado e um [token autorizado](docs/devops.md#credenciais) para `deploy`, execute no terminal do publicador.

```bash
curl --fail-with-body https://private-topic.aneety.com/deploy \
  -H "Authorization: Bearer $PRIVATE_TOPIC_TOKEN" \
  -H 'Content-Type: text/plain' \
  --data-binary 'Versão publicada com sucesso.'
```

O servidor responde com HTTP 201, o identificador da entrega e o horário de expiração. O prazo de 60 segundos começa na publicação. A resposta confirma o armazenamento. O recebimento do aviso depende do navegador e da permissão no aparelho.

| Tópico | Prazo | Leitura |
| --- | --- | --- |
| `security` | 60 segundos | Única para a caixa inteira |
| `recovery` | 60 segundos | Única para a caixa inteira |
| `application`, `deploy`, `grafana` | 60 segundos | Cada aparelho pode reabrir ou excluir a própria cópia |

## Da vinculação à leitura

<p align="center">
  <a href="docs/imagens/vincular.png"><img width="32%" src="docs/imagens/vincular.png" alt="Vinculação por código do terminal ou câmera"></a>
  <a href="docs/imagens/caixa.png"><img width="32%" src="docs/imagens/caixa.png" alt="Caixa com duas mensagens, uma de segurança e outra de implantação"></a>
  <a href="docs/imagens/leitura.png"><img width="32%" src="docs/imagens/leitura.png" alt="Mensagem aberta com botões para copiar e excluir"></a>
</p>

*Capturas do Private Subscriber conectado a este backend em Chromium, com dados fictícios e avisos simulados.*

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
