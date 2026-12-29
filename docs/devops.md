[Private Topic](../README.md) / DevOps

# Implantar e operar a Caixa Privada

Este exemplo usa um host Linux com systemd, Python 3.12 com `venv`, SQLite 3.35+ com funções JSON, Caddy 2 e acesso ao DNS do domínio. Reserve um domínio HTTPS dedicado. Substitua `caixa.example.org` pelo nome definitivo antes de iniciar o serviço.

```mermaid
flowchart LR
    A["Private Subscriber"] -->|HTTPS| B["Caddy"]
    B -->|Arquivos do PWA| C["Diretório estático"]
    B -->|"/reader.json e /vault/*"| D["FastAPI"]
    D --> E[("SQLite persistente")]
    D --> F[("SQLite temporário")]
    G["Terminal privado"] --> E
    G --> F
    G -.->|Aviso opcional| H["ntfy"]
```

O serviço e o terminal rodam no mesmo host, com o mesmo usuário, configuração e arquivos SQLite. Só o Caddy deve aceitar conexões públicas. A API escuta em `127.0.0.1:9000`.

## Instalação

Use um checkout revisado deste repositório em `/opt/private-topic`, com permissão de leitura para a conta de serviço. Execute os comandos abaixo como administrador em uma instalação nova. Mantenha o código e o ambiente virtual sob controle do administrador.

```bash
cd /opt/private-topic
useradd --system --user-group --home-dir /var/lib/private-topic --shell /usr/sbin/nologin private-topic
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m pip check
install -d -o root -g private-topic -m 0750 /etc/private-topic
install -o root -g private-topic -m 0640 /dev/null /etc/private-topic/vault.env
```

Preencha `/etc/private-topic/vault.env`. Use uma atribuição por linha, sem `export`. O endereço deve ser idêntico a `location.origin` do navegador, em minúsculas, sem caminho, barra final ou porta padrão `:443`.

```dotenv
VAULT_ORIGIN=https://caixa.example.org
VAULT_STATE=/var/lib/private-topic/state.db
VAULT_TRANSIENT=/run/private-topic/inbox.db
VAULT_STORAGE=private-subscriber-prod
```

O backend deriva `rpId` do nome do host. Se definir `VAULT_RP_ID`, use exatamente esse nome. `VAULT_STORAGE` identifica o banco local do PWA. Preserve esse valor nas atualizações para que o navegador encontre a chave cadastrada.

### Armazenamento

| Arquivo | Conteúdo | Operação |
| --- | --- | --- |
| `VAULT_STATE` | Origem, aparelhos, convites e eventos | Mantenha em disco persistente com acesso restrito. A origem fica vinculada ao banco. |
| `VAULT_TRANSIENT` | Entregas cifradas, desafios e recibos | Use um diretório volátil como `/run` em tmpfs. A perda do arquivo descarta as entregas pendentes. |

Use dois caminhos absolutos diferentes e diretórios privados. A unidade do systemd abaixo cria esses diretórios com modo `0700` e preserva o diretório de execução entre reinícios do serviço. Confira com `findmnt /run` se o sistema descarta o conteúdo ao reiniciar o host.

### Configurar o serviço systemd

Salve o bloco abaixo em `/etc/systemd/system/private-topic.service` como administrador.

```ini
[Unit]
Description=Private Topic - Caixa Privada
After=network.target

[Service]
User=private-topic
Group=private-topic
WorkingDirectory=/opt/private-topic
EnvironmentFile=/etc/private-topic/vault.env
ExecStart=/opt/private-topic/.venv/bin/python -B -m uvicorn src.backend.mailbox:create_app --factory --host 127.0.0.1 --port 9000 --no-access-log --no-proxy-headers
StateDirectory=private-topic
StateDirectoryMode=0700
RuntimeDirectory=private-topic
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Ajuste as permissões, valide a unidade e inicie o serviço.

```bash
chmod 0644 /etc/systemd/system/private-topic.service
systemd-analyze verify /etc/systemd/system/private-topic.service
systemctl daemon-reload
systemctl enable --now private-topic
systemctl status private-topic --no-pager
curl -fsS http://127.0.0.1:9000/reader.json
```

## Publicar o aplicativo e a API

Publique o conteúdo de [frontend/standalone/push](https://github.com/Malnati/private-subscriber/tree/main/frontend/standalone/push) em `/srv/private-subscriber/current`. O Caddy precisa ler o `index.html` diretamente nessa pasta. Deixe o código Python, os bancos e os segredos fora dela.

### Exemplo de configuração do Caddy

Adapte o bloco abaixo ao seu domínio e inclua-o em `/etc/caddy/Caddyfile`, preservando os demais sites. Para substituir os valores padrão, defina `CAIXA_HOST`, `CAIXA_ROOT` e `CAIXA_API` no ambiente do Caddy.

```caddyfile
{$CAIXA_HOST:caixa.example.org} {
	root * {$CAIXA_ROOT:/srv/private-subscriber/current}
	header {
		X-Content-Type-Options nosniff
		Referrer-Policy no-referrer
		Content-Security-Policy "frame-ancestors 'none'"
	}

	@api path /reader.json /vault/*
	handle @api {
		reverse_proxy {$CAIXA_API:127.0.0.1:9000}
	}

	handle {
		header Cache-Control "no-cache"
		@manifest path /app.webmanifest
		header @manifest Content-Type application/manifest+json
		file_server
	}
}
```

Encaminhe **tanto `/reader.json` quanto `/vault/*`** à API sem remover os prefixos. Se já usa o exemplo do Private Subscriber, substitua a regra que serve um `reader.json` estático. Evite cache nessas rotas e preserve o cabeçalho `Origin`.

### Validar a publicação

Aponte o DNS para o host e permita as portas 80 e 443 para o Caddy. Valide antes de recarregar.

```bash
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
url=https://caixa.example.org
curl -fsS "$url/reader.json"
curl -fsS "$url/vault/config" -H "Origin: $url" -H 'Content-Type: application/json' -d '{}'
```

O primeiro pedido retorna a configuração pública abaixo. O segundo retorna `{"key":null}` quando os avisos estão desligados. Sem o cabeçalho `Origin`, o POST deve devolver HTTP 403.

```json
{"origin":"https://caixa.example.org","rpId":"caixa.example.org","storage":"private-subscriber-prod"}
```

## Terminal privado

Use um terminal interativo no servidor. Abra uma sessão como a conta do serviço. Carregue apenas o arquivo controlado pelo administrador, com valores compatíveis com o shell e com `EnvironmentFile`. Coloque segredos entre aspas simples e evite registrar a sessão.

```bash
sudo -u private-topic -H /bin/bash --noprofile --norc
cd /opt/private-topic
set -a
. /etc/private-topic/vault.env
set +a
caixa() { .venv/bin/python -B -m scripts.mailbox "$@"; }
caixa --help
```

| Comando na sessão | Resultado |
| --- | --- |
| `caixa pair` | Mostra o convite e o QR Code por meio do terminal. O convite vale por 60 segundos. |
| `caixa list` | Lista os identificadores e informa se estão ativos ou pendentes. |
| `caixa approve ID` | Aprova o aparelho após confirmar os 32 caracteres. O cadastro pendente vale por cinco minutos. |
| `caixa test ID` | Envia um teste só para esse aparelho e aguarda até 120 segundos pelo recibo. Peça ao usuário que abra a caixa. |
| `caixa send application` | Solicita o texto sem exibi-lo e envia aos aparelhos ativos. Limite de 16.384 bytes em UTF-8. |
| `caixa send` | Usa `recovery` por padrão. A entrega permite um único resgate em até dois minutos. |
| `caixa revoke ID` | Revoga o aparelho e remove suas cópias. Também invalida convites e cadastros pendentes da caixa. |

Troque `ID` pelo identificador completo sem espaços. Para aprovar ou revogar, compare todos os grupos e digite novamente o identificador quando solicitado. Para validar a primeira instalação, faça o pareamento com o [guia do usuário](uso.md), confirme o recibo do teste e envie uma mensagem fictícia com `caixa send application`. Confira a leitura e a exclusão. Encerre a sessão com `exit`.

## Tópicos e avisos

Os nomes padrão são `security`, `recovery`, `application`, `grafana` e `deploy`. Para personalizá-los, use respectivamente `VAULT_SECURITY`, `VAULT_RECOVERY`, `VAULT_DEFAULT`, `VAULT_GRAFANA` e `VAULT_DEPLOY`. Escolha cinco nomes diferentes de 1 a 64 caracteres com letras ASCII, números, hífen ou sublinhado. Use o nome configurado ao executar `caixa send` com um tópico explícito.

`VAULT_RETENTION` define em segundos o prazo das entregas comuns. O padrão de `86400` corresponde às 24 horas indicadas pelo PWA. A [tabela de prazos](uso.md#abrir-uma-mensagem) explica as entregas de leitura única.

Para ativar avisos, configure as três variáveis juntas em `vault.env`. Sem elas, a caixa continua disponível para consulta manual.

| Variável | Valor |
| --- | --- |
| `VAULT_PUSH` | Origem HTTPS de um servidor ntfy com Web Push, diferente da origem do leitor. |
| `VAULT_READER` | Senha do usuário `reader` para configuração e inscrições. |
| `VAULT_WRITER` | Senha distinta do usuário `writer` para publicar avisos. |

Restrinja as permissões aos tópicos de segurança e recuperação. O aviso contém uma frase genérica. A mensagem privada permanece no fluxo da caixa. **Entrega preparada sem confirmação de push** indica que o serviço já armazenou a entrega. Confira a caixa antes de repetir o envio.

## Manutenção

- **Configuração** — após editar `vault.env`, reinicie com `systemctl restart private-topic` e abra uma nova sessão de terminal com as mesmas variáveis.
- **Diagnóstico** — consulte `journalctl -u private-topic -n 50 --no-pager`. Para HTTP 403, confira origem, tipo JSON, ausência de parâmetros na URL e validade do convite. Se o leitor não carregar, confira o domínio e a resposta de `/reader.json`.
- **Backup** — use a operação `.backup` do SQLite no arquivo persistente, com destino protegido. Exclua o banco temporário do backup. Valide a cópia em ambiente isolado. Restaurar um estado antigo pode reativar aparelhos revogados.
- **Atualização** — preserve a configuração e o estado, guarde a versão anterior, instale as dependências da nova revisão e repita a validação HTTP e o teste de recibo. Em caso de falha, volte ao código e às dependências anteriores após conferir a compatibilidade do banco.
