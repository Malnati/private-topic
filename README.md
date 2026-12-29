<h1 align="center">
  <img src="docs/imagens/capa.svg" width="100%" alt="Private Topic — Servidor de mensagens por tópico da Caixa Privada">
</h1>

<p align="center">
  <a href="requirements.txt"><img src="docs/badges/python.svg" alt="Python 3.12"></a>
  <a href="src/backend/mailbox.py"><img src="docs/badges/api.svg" alt="API em FastAPI"></a>
  <a href="docs/devops.md#armazenamento"><img src="docs/badges/dados.svg" alt="Dados em SQLite"></a>
  <a href="docs/uso.md#vincular-o-aparelho"><img src="docs/badges/acesso.svg" alt="Acesso por WebAuthn"></a>
</p>

<p align="center">
  <a href="docs/uso.md"><strong>Guia do usuário</strong></a> ·
  <a href="docs/devops.md"><strong>Implantação e operação</strong></a> ·
  <a href="docs/devops.md#terminal-privado"><strong>Comandos</strong></a> ·
  <a href="https://github.com/Malnati/private-subscriber"><strong>Aplicativo</strong></a>
</p>

**Private Topic** é o backend da Caixa Privada. Pelo terminal, o operador autoriza aparelhos e envia mensagens. No [Private Subscriber](https://github.com/Malnati/private-subscriber), o destinatário usa uma chave de acesso para ler cada entrega. Os avisos opcionais informam apenas que há atividade.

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

## Como começar

| Objetivo | Guia |
| --- | --- |
| Instalar o app e receber a primeira mensagem | [Vincular o aparelho](docs/uso.md#vincular-o-aparelho) |
| Publicar o serviço junto ao PWA | [Configurar Python, systemd e HTTPS](docs/devops.md) |
| Aprovar um aparelho ou conferir um recibo | [Operar pelo terminal](docs/devops.md#terminal-privado) |
| Recuperar o acesso após perder o celular | [Revogar o aparelho](docs/uso.md#trocar-ou-perder-o-aparelho) |

## O que o servidor publica

| Rota | Função |
| --- | --- |
| `GET /reader.json` | Informa a origem, o domínio da chave de acesso e o nome do armazenamento local do leitor. |
| `POST /vault/{action}` | Atende à vinculação, consulta, leitura, confirmação, exclusão e inscrição em avisos. |

O [serviço](src/backend/mailbox.py) atende a uma caixa com cinco tópicos configuráveis. O [terminal privado](scripts/mailbox.py) administra a caixa no servidor. Os [arquivos do PWA](https://github.com/Malnati/private-subscriber/tree/main/frontend/standalone/push) são publicados separadamente, no mesmo domínio HTTPS da API.
