[Private Topic](../README.md) / [Documentação](README.md) / DevOps

# Operar a Caixa Privada no Cloudflare Workers

[Instale o template na sua conta](template.md) ou consulte os [comandos de produção da Aneety](template.md#operar-a-aneety). O QR e os endereços a seguir pertencem à Aneety. Para outra plataforma, [gere o link da sua instalação](template.md#5-conferir-a-entrega).

<p align="center">
  <img src="imagens/servidor.svg" width="296" alt="QR Code para configurar https://private-topic.aneety.com no Private Subscriber">
  <br>
  <strong>Servidor da Caixa Privada</strong><br>
  <code>https://private-topic.aneety.com</code>
</p>

Na tela **Vincular aparelho** do [Private Subscriber](https://private-subscriber.aneety.com), toque na câmera e leia o QR Code acima. Aguarde a confirmação **Servidor configurado**. Para vincular o aparelho, leia em seguida o convite de 60 segundos gerado no [terminal privado](#terminal-privado). O QR público configura apenas o servidor e não concede acesso à caixa.

| Endereço | Responsabilidade |
| --- | --- |
| [private-subscriber.aneety.com](https://private-subscriber.aneety.com) | Serve o PWA, a configuração pública e as chamadas do leitor. |
| `https://private-topic.aneety.com` | Recebe publicações e comandos administrativos por POST autenticado. A raiz responde com HTTP 404. |

O Worker do aplicativo encaminha `/reader.json` e `/vault/*` pelo Service Binding `READER`. A entrada `Reader` do Worker de tópicos valida a origem e atende ao protocolo do PWA. A entrada pública de publicação não expõe essas rotas.

## Credenciais

No painel **Workers & Pages → seu Worker da API → Settings → Variables and Secrets**, cadastre os dois valores abaixo como **Secret**. Para executar o [teste com credenciais temporárias](#verificação), faça isso somente após o teste.

- `ADMIN_TOKEN` autoriza apenas administração de tópicos e aparelhos.
- `PUBLISHERS` é uma lista JSON de identidades. Apenas os IDs entram nas permissões da caixa. No exemplo abaixo, substitua os marcadores antes de salvar.

```json
[
  {"id":"monitoramento","token":"<token-exclusivo-de-monitoramento>"},
  {"id":"infraestrutura","token":"<token-exclusivo-de-infraestrutura>"}
]
```

Gere cada token com um gerador criptográfico, por exemplo `openssl rand -hex 32`. São aceitos 32 a 256 caracteres ASCII visíveis, sem espaços. IDs únicos e estáveis seguem `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`. Não reutilize IDs de integrações antigas. Rotacione o token mantendo o ID para preservar as permissões. Um token repetido, inclusive o administrativo, é recusado.

O Worker verifica o Bearer e repassa à caixa a identidade verificada. O corpo e os cabeçalhos do cliente não selecionam o ID. O cadastro de uma nova credencial exige atualizar o secret. Criar tópicos, alterar políticas e conceder ou revogar acesso de IDs existentes são operações imediatas, sem deploy.

Defina `export PRIVATE_TOPIC_URL=https://api.example.org` nos terminais privados correspondentes, substituindo o exemplo pela origem real da API sem barra final. O administrador usa apenas `ADMIN_TOKEN`. Cada publicador usa somente seu `PUBLISHER_TOKEN`. Use um gerenciador de segredos ou `read -rs`, sem rastreamento de comandos. Nunca salve tokens no repositório nem os envie ao leitor.

## Administrar tópicos

Na primeira abertura de cada caixa, a caixa recebe um único tópico com a seguinte configuração.

```json
{"name":"private","ttlSeconds":86400,"once":false,"enabled":true,"publisherIds":[]}
```

O nome imutável segue `^[a-z][a-z0-9_-]{0,63}$`. Os nomes `admin` e `vault` são reservados. O TTL é inteiro, de 1 a 86.400 segundos inclusive. O limite de um dia restringe a permanência das cópias. Use booleanos JSON em `once` e `enabled`. A criação exige exatamente os cinco campos. A atualização exige `name` e ao menos uma alteração. IDs devem existir no secret e não se repetir. Uma lista nova substitui a anterior. Omitir a lista preserva as permissões. Uma lista vazia bloqueia todos os envios comuns.

Em Bash, configure o terminal administrativo uma vez. O exemplo passa o cabeçalho por entrada padrão para manter o token fora da lista de processos.

```bash
: "${PRIVATE_TOPIC_URL:?Defina a origem HTTPS da sua API}"
read -rs -p 'Token administrativo ' ADMIN_TOKEN
echo
export ADMIN_TOKEN
admin_post() {
  printf 'Authorization: Bearer %s\n' "$ADMIN_TOKEN" |
    curl --fail-with-body -sS -X POST "$PRIVATE_TOPIC_URL/admin/$1" \
      -H @- -H 'Content-Type: application/json' --data-binary "$2"
}
```

### Liberar a primeira publicação

Provisione `monitoramento` em `PUBLISHERS`, [aprove um aparelho](#terminal-privado) e autorize o ID em `private`. Consulte a lista antes de substituir permissões.

```bash
admin_post topics/list '{}'
admin_post topics/update '{"name":"private","publisherIds":["monitoramento"]}'
```

### Cadastrar e configurar

```bash
admin_post topics/create '{"name":"alertas","ttlSeconds":300,"once":true,"enabled":true,"publisherIds":["monitoramento"]}'
admin_post topics/list '{}'
admin_post topics/update '{"name":"alertas","ttlSeconds":600,"once":false,"publisherIds":["monitoramento","infraestrutura"]}'
admin_post topics/disable '{"name":"alertas"}'
admin_post topics/update '{"name":"alertas","enabled":true}'
# Revogue monitoramento e preserve infraestrutura
admin_post topics/update '{"name":"alertas","publisherIds":["infraestrutura"]}'
# Bloqueie todos os publicadores
admin_post topics/update '{"name":"alertas","publisherIds":[]}'
```

`POST /admin/topics/list` devolve `{"topics":[...]}` com as políticas e os IDs autorizados. As demais operações de tópicos retornam `{"ok":true}`. Desativar impede novas publicações. As mensagens pendentes mantêm o vencimento e o modo de leitura originais. Reativar preserva as permissões ainda cadastradas.

## Terminal privado

Com Node.js e as [dependências instaladas](#preparação), defina `PRIVATE_TOPIC_URL` com a origem HTTPS da API e `ADMIN_TOKEN` na sessão local por meio do seu gerenciador de segredos. Em Bash, também é possível ler o valor sem exibição na tela.

```bash
read -rs -p 'Token de administração ' ADMIN_TOKEN
echo
export ADMIN_TOKEN
node scripts/mailbox.js pair
```

Peça ao destinatário que siga o [guia de vinculação](uso.md#vincular-o-aparelho). O QR Code do convite e o código de 32 caracteres valem por 60 segundos. O cadastro pendente expira em cinco minutos. Compare os oito grupos do identificador nos dois dispositivos antes de aprovar.

| Comando | Ação |
| --- | --- |
| `node scripts/mailbox.js pair` | Gera um convite e invalida o código anterior. |
| `node scripts/mailbox.js list` | Lista os identificadores e o estado de cada aparelho. |
| `node scripts/mailbox.js approve ID` | Aprova um cadastro confirmado pelo PWA. Digite novamente o ID quando solicitado. |
| `node scripts/mailbox.js test ID` | Envia um teste ao aparelho selecionado e aguarda o recibo por até 120 segundos. |
| `node scripts/mailbox.js revoke ID` | Revoga o aparelho, remove suas cópias e cancela convites e cadastros pendentes da caixa. |

Substitua `ID` pelos 32 caracteres sem espaços. Ao sair, execute `unset ADMIN_TOKEN`. A caixa aceita até 12 aparelhos, incluindo os pendentes. As entregas anteriores ao cadastro não são copiadas para o novo aparelho.

### Operar aparelhos com curl

Use a mesma função `admin_post`, em ambiente privado. O convite é confidencial. Antes de aprovar, aguarde a confirmação do aparelho e compare o identificador. Execute a revogação apenas quando quiser remover o aparelho.

```bash
admin_post pair '{}'
admin_post list '{}'
read -r -p 'ID confirmado do aparelho ' DEVICE_ID
admin_post approve "{\"device\":\"$DEVICE_ID\"}"
admin_post test "{\"device\":\"$DEVICE_ID\"}"
read -r -p 'ID retornado pelo teste ' MESSAGE_ID
admin_post receipt "{\"device\":\"$DEVICE_ID\",\"id\":\"$MESSAGE_ID\"}"
# Somente para revogar
admin_post revoke "{\"device\":\"$DEVICE_ID\"}"
unset ADMIN_TOKEN
```

`/admin/test` cria uma entrega `private` exclusiva para o aparelho escolhido, com leitura única e 120 segundos de validade, mesmo com o tópico desativado ou sem publicadores. `/admin/receipt` informa `opened` após o leitor devolver a prova de abertura.

## Publicar mensagens

No terminal do publicador, use o ID autorizado na [primeira publicação](#liberar-a-primeira-publicação). A rota `POST /{topico}` aceita de 1 a 16.384 bytes UTF-8 e exige `text/plain`. Não há criação automática.

```bash
: "${PRIVATE_TOPIC_URL:?Defina a origem HTTPS da sua API}"
read -rs -p 'Token do publicador ' PUBLISHER_TOKEN
echo
TOPIC=private
printf 'Authorization: Bearer %s\n' "$PUBLISHER_TOKEN" |
  curl --fail-with-body -sS -X POST "$PRIVATE_TOPIC_URL/$TOPIC" \
    -H @- -H 'Content-Type: text/plain' --data-binary 'Mensagem de monitoramento'
unset PUBLISHER_TOKEN
```

Para publicar em `alertas`, use `TOPIC=alertas` enquanto o tópico estiver ativo e o ID autorizado. A resposta contém `id` e `expires` em segundos Unix. Ela confirma a gravação. O aviso Web Push é assíncrono.

| HTTP | Resultado ou ação |
| --- | --- |
| 200 | Consulta, alteração, desativação ou comando administrativo concluído. |
| 201 | Tópico, publicação ou teste criado. |
| 400 | Confira os campos JSON, o TTL, os IDs, a codificação e a ausência de parâmetros na URL. |
| 401 | Envie um Bearer no formato indicado. |
| 403 | Confira o token, o papel, a permissão, a origem e o estado do tópico ou da entrega. |
| 404 | Confira o método, a rota e o nome cadastrado. |
| 409 | Consulte o tópico duplicado ou aprove um aparelho antes de publicar. |
| 413 ou 415 | Reduza o corpo ou corrija o Content-Type. |
| 500 | Confira o formato e a unicidade das credenciais e a configuração do Worker. |

## Preparação

Use Node.js 22.19 ou superior, npm e Chromium. Execute na raiz de `private-topic`.

```bash
npm ci
npm test --silent
npm run test:coverage --silent
CHROMIUM=/usr/bin/chromium npm run test:e2e --silent
npm run deploy --silent -- --dry-run
```

Use `npm test --silent` para a suíte local ou `npm run test:coverage --silent` para incluir os percentuais de linhas, ramificações e funções em `src/` e `scripts/`. Em caso de falha, confira o arquivo e a linha indicados, corrija o caso e repita o comando. Os relatórios omitem pilhas de execução e valores das asserções.

Os testes unitários usam SQLite em memória e simulam o armazenamento do Worker, o relógio, WebAuthn, Web Push, a API Cloudflare e os comandos externos. A suíte também executa o Worker no Miniflare. Nenhuma dessas verificações requer credenciais de produção.

O teste de ponta a ponta gera credenciais efêmeras e exercita o protocolo do Service Binding com dois autenticadores WebAuthn virtuais. Ele cria `alertas`, concede e revoga acesso, testa disputas de leitura, recibos e expiração. Não precisa do checkout do aplicativo. Para testes manuais, use secrets descartáveis em `.dev.vars` e `npm run dev --silent`. Acesse `http://localhost:8787` ou defina a porta com `-- --port 8788`. Encerre com Ctrl+C para ver o resumo. O terminal `scripts/mailbox.js` usa o domínio de produção.

## Worker e Durable Object

A conta Cloudflare precisa ter acesso aos dois Workers e aos domínios indicados. Faça login com `npx wrangler login` ou configure as credenciais de deploy do Wrangler no ambiente de implantação. Siga o [guia do template](template.md) para escolher a configuração correta da API e do leitor. Cadastre as [credenciais](#credenciais) no Worker da API.

A primeira implantação usa a migração `v1` com `new_sqlite_classes` para a classe `Mailbox`. Preserve o histórico das migrações. O binding `MAILBOX` seleciona a caixa pelo valor de `READER_ORIGIN`, que também define a origem WebAuthn. Mudar esse domínio seleciona outra caixa e exige nova vinculação.

### Armazenamento

O Durable Object `Mailbox` é a fonte de verdade da caixa. O Worker seleciona o objeto por origem e valida as credenciais. O objeto serializa as operações. Ele verifica a existência do tópico, o estado e a autorização no mesmo trecho crítico que grava a entrega. Um envio recusado não gera cópia nem aviso.

| Tabela SQLite | Dados e política |
| --- | --- |
| `topics` | `name` como chave primária, `ttlSeconds`, `once` e `enabled`. |
| `topic_publishers` | Chave composta `(topic, publisherId)` com referência ao tópico. Guarda apenas IDs. |
| `copies` | Uma linha por `(id, device)` com `topic`, `created`, `expires` absoluto, `once` e `envelope` cifrado. |
| `devices` | Chaves públicas, estado da aprovação e inscrição Web Push por aparelho. |
| `invite` e `challenge` | Convite, desafios WebAuthn e operações de uso único com validade. |
| `app_access` | Desafios e autorizações temporárias para instalações sem vínculo. O alarme remove as entradas vencidas. |
| `access_session` | Identificador do aparelho, resumo SHA-256 do token e vencimento. A revogação do aparelho remove a sessão. |
| `receipt` e `deletion` | Prova de abertura do teste e autorização de exclusão individual. |

As alterações de política e permissões são transacionais. A publicação protege o texto com AES-GCM e a chave com RSA-OAEP por aparelho. `once: true` consome todas as cópias na primeira abertura autorizada, inclusive em uma disputa entre aparelhos. Com `false`, a cópia pode ser reaberta e excluída individualmente. A consulta e a leitura verificam o vencimento mesmo antes da limpeza por alarme. A expiração lógica não garante remoção imediata de cópias de recuperação da plataforma.

### Atualizar uma instalação existente

1. Preserve `READER_ORIGIN`, `MAILBOX`, `VAPID_KEYS` e a migração `v1`. Prepare a troca das credenciais em uma janela de manutenção.
2. Troque cada entrada `{"token":"…","topics":[...]}` por `{"id":"…","token":"…"}` no secret `PUBLISHERS`. Não mantenha `topics` no JSON. Publique o Worker atualizado com o novo formato. Credenciais antigas não recebem acesso automático.
3. Ao abrir a caixa, a inicialização cria as tabelas ausentes e insere `private` somente se ele não existir. O registro de tópicos e as permissões sobrevivem a reinicializações. Não há importação de dados externos. Se a tabela antiga existir, o Worker adiciona `copies.once` uma vez. Apenas nessa etapa, as cópias pendentes de `security` e `recovery` recebem leitura única. As de `application`, `grafana` e `deploy` mantêm releitura. Todos os vencimentos são preservados.
4. Consulte `topics/list` e conceda explicitamente acesso a `private`. Cadastre outros nomes pela API conforme necessário. Inclusive nos nomes reutilizados, vale a política escolhida para as novas mensagens.

## Web Push

O [serviço](../src/protocol.js) usa Web Push com VAPID e `aes128gcm` para enviar somente um aviso genérico aos serviços de entrega da Apple, Google e Mozilla. Para o domínio `jmt17.google.com` usado pelo Chromium, somente o caminho HTTPS `/fcm/send/{identificador}` é aceito. As respostas 404 ou 410 removem inscrições obsoletas. Sem inscrição, o usuário ainda pode consultar a caixa.

O comando abaixo usa o template. Para a Aneety, substitua `wrangler.jsonc` por `wrangler.aneety.jsonc`. Na primeira instalação, confira se `VAPID_KEYS` já existe em **Secrets** do Worker da API. Execute o comando abaixo **somente se estiver ausente**. Ele envia o par P-256 diretamente ao Wrangler. Preserve esse segredo nas atualizações para manter as inscrições.

```bash
node scripts/vapid.js | npx wrangler secret put VAPID_KEYS --config wrangler.jsonc
```

`VAPID_SUBJECT` contém o endereço de contato público. Somente a chave pública é enviada ao leitor por `POST /vault/config`.

## Conectar o leitor

O [adaptador](../src/subscriber.js) roda no Worker do leitor. A [configuração do leitor](../wrangler.subscriber.jsonc) vincula `READER` à entrada `Reader` do Worker da API. Mantenha `TOPIC_ORIGIN` igual à origem pública da API. Os arquivos estáticos têm prioridade. O adaptador atende aos caminhos da API e devolve 404 para os demais caminhos sem arquivo.

O contrato de `/vault/status` mantém `topics` como lista de nomes e `items[].once` como booleano. A caixa inclui tópicos ativos e nomes com entregas válidas para aquele aparelho, mesmo que desativados. Nenhuma permissão é enviada ao leitor. Na resposta cifrada, `items[].expires` e `items[].created` são instantes Unix em segundos. O leitor exibe a diferença entre eles como validade original da entrega. Se o servidor não informar o vencimento, o leitor indica somente o modo de leitura.

### Autenticação de abertura

Publique primeiro o Worker de tópicos e, em seguida, o leitor compatível. As tabelas `access_session` e `app_access` são criadas automaticamente sem substituir os vínculos. Para reverter, restaure as versões compatíveis dos dois Workers. Não apague as tabelas de aparelhos.

- Antes do primeiro vínculo, `/vault/app-start` gera um desafio de uso único válido por 120 segundos e `/vault/app-finish` verifica a criação ou o uso da passkey. O leitor padrão mantém até 256 desafios e autorizações ativos. O cliente pode encerrar a autorização com `/vault/app-logout`.
- A autorização de até 15 minutos permite apenas solicitar um novo vínculo em `/vault/enroll`. O adaptador consulta o leitor padrão por RPC e encaminha a identidade pública ao Provider autorizado. O destino exige convite, confirmação e aprovação. As credenciais de uma instalação sem vínculo não podem abrir uma caixa existente.
- Com vínculo, o PWA solicita um desafio em `/vault/unlock`. O serviço verifica a resposta em `/vault/session` com WebAuthn e exige verificação do usuário. A criação verificada da credencial também inicia uma sessão, que permite confirmar a persistência da chave enquanto a aprovação está pendente.
- Há uma sessão ativa por aparelho nesta caixa. O servidor emite um token aleatório de 32 bytes, armazena apenas o resumo e aplica validade absoluta de 900 segundos. Uma nova autenticação substitui a sessão anterior. O servidor exige uma sessão para listar os tópicos do aparelho.
- O cliente envia o token em `X-Private-Session`. O leitor verifica a sessão ao preparar e ao concluir uma leitura ou alteração de avisos. A operação expira em 60 segundos e é consumida na primeira tentativa. A leitura continua exigindo aparelho aprovado e entrega válida. A API preserva também a verificação WebAuthn individual para operações assinadas.
- O app descarta o token ao bloquear e solicita `/vault/logout`. Se o aparelho estiver offline, a sessão remota expira no prazo original. Nunca registre cabeçalhos de sessão, respostas WebAuthn ou corpos de entrega.

### Uma passkey para todos os Providers

Depois do primeiro desbloqueio, o PWA usa `POST /vault/connect` para cada outra caixa. O adaptador resolve `X-Private-Source` e `X-Private-Topic-Server` apenas no catálogo autorizado. A entrada privada `Reader.identity` verifica a origem, o aparelho de `X-Private-Device`, sua aprovação e o token de `X-Private-Session`. O adaptador envia à entrada privada `Reader.connectApp` apenas a identidade pública verificada, o contador e o prazo, junto com o pedido de vínculo ou o identificador de destino. O token e a resposta WebAuthn ficam restritos à origem.

O destino exige a mesma credencial e chave pública no vínculo existente. Para um novo vínculo, exige convite, confirmação e aprovação local. O token de cada caixa é diferente, chega cifrado para a chave local daquela caixa e expira até o vencimento da sessão original. Cada operador revoga apenas os vínculos sob sua administração. Para bloquear um aparelho perdido, revogue-o em todos os servidores.

Autorize apenas Workers confiáveis que implementem ambas as operações RPC e usem o mesmo domínio do PWA. Atualize todos antes de publicar o adaptador. Um vínculo antigo com passkey diferente exige novo convite após a revogação. Avise o usuário para ler as mensagens antes de revogar.

### Autorizar outros Providers

A instalação inicial usa somente `READER`. Para adicionar um servidor sem alterar os vínculos existentes, mantenha o binding original e o domínio do PWA. O Worker adicional precisa expor a entrada `Reader`, ter uma caixa independente e usar o mesmo `READER_ORIGIN` para o WebAuthn.

Em `wrangler.subscriber.jsonc`, acrescente o binding e associe a origem HTTPS canônica ao nome do binding em `vars.TOPIC_PROVIDERS`. Este exemplo considera um segundo Worker fictício já implantado na mesma conta.

```json
{
  "vars": {
    "TOPIC_ORIGIN": "https://api.example.org",
    "TOPIC_PROVIDERS": { "https://avisos.example.org": "READER_AVISOS" }
  },
  "services": [
    { "binding": "READER", "service": "private-topic-api", "entrypoint": "Reader" },
    { "binding": "READER_AVISOS", "service": "avisos", "entrypoint": "Reader" }
  ]
}
```

1. Use um binding diferente por servidor, com prefixo `READER_` e letras maiúsculas, números ou sublinhados. Use a origem HTTPS sem barra final, caminho, consulta ou credenciais. Mantenha o domínio de cada servidor associado à mesma caixa.
2. Com o checkout do PWA em `../private-subscriber`, execute `node scripts/prepare-subscriber.js` e `npm run --silent deploy -- --config wrangler.subscriber.jsonc --dry-run`. Confira os arquivos e os bindings. Para publicar o leitor, repita o último comando sem `--dry-run`.
3. Confira na resposta de `GET /reader.json` o cabeçalho `X-Private-Topic-Servers` com a lista de origens e `X-Private-Topic-Server` com a origem padrão. Distribua o QR da nova origem, por exemplo `https://avisos.example.org`. O aparelho ainda precisa de um convite e da aprovação naquele servidor.
4. Valide em **Topics** os dois grupos de tópicos. O adaptador usa o endereço em `X-Private-Topic-Server` para escolher exclusivamente o binding autorizado. Um destino desconhecido recebe HTTP 403. A ausência do cabeçalho mantém o comportamento padrão para clientes antigos.

Retirar uma origem do catálogo interrompe o acesso pelo adaptador. Revogue também as chaves no servidor quando necessário. O PWA conserva os dados locais para evitar perder o vínculo em uma indisponibilidade de configuração.

## Verificação

Para a validação real, use somente uma caixa de teste dedicada e vazia, sem convites pendentes, aparelhos, `ADMIN_TOKEN` ou `PUBLISHERS`. Execute depois de publicar a versão atual e **antes de cadastrar as credenciais permanentes**. O teste opera no domínio real e troca temporariamente a versão ativa. Não o execute durante outro deploy. A credencial Cloudflare precisa gerenciar versões e deployments do Worker.

```bash
# Disponibilize CLOUDFLARE_API_TOKEN ou CLOUDFLARE_KEY pelo gerenciador de secrets.
export CLOUDFLARE_ACCOUNT_ID='<id-da-conta>'
export PRIVATE_TOPIC_WORKER=api-de-teste
export PRIVATE_TOPIC_URL=https://api-de-teste.example.org
export READER_ORIGIN=https://leitor-de-teste.example.org
CHROMIUM=/usr/bin/chromium npm run test:cloudflare --silent
```

O script recusa secrets de administração ou publicação existentes e uma versão pendente de ativação. Ele gera tokens aleatórios em memória, instala `ADMIN_TOKEN` e `PUBLISHERS` como secrets em uma versão temporária e prepara outra versão limpa. Aguarda 90 segundos e exige oito consultas administrativas consecutivas com sucesso para confirmar a propagação. Usa `private` para evitar deixar tópicos de teste. Durante a execução valida a política, a entrega em dois aparelhos virtuais, a leitura, o recibo, a revogação e a expiração, sem mudar a versão entre as operações. O teste restaura a política inicial e revoga os aparelhos de teste. Ao final, o script ativa a versão sem os secrets temporários. Não reative a versão temporária no histórico.

Se o processo for interrompido, confira **Deployments** no painel. Ative a versão limpa previamente preparada caso a temporária ainda esteja em uso. Verifique a política de `private` e os aparelhos com credenciais administrativas próprias antes de liberar o uso. Nunca apague os dados da caixa para repetir o teste.

Use estas consultas para conferir o leitor já conectado sem alterar configurações.

```bash
url="${READER_ORIGIN:?Defina a origem HTTPS do leitor}"
curl -fsS "$url/reader.json"
curl -fsS "$url/vault/config" -H "Origin: $url" -H 'Content-Type: application/json' -d '{}'
```

Confira `origin`, `rpId` e `storage` no primeiro retorno e a chave pública em `key` no segundo. O POST sem `Origin` deve devolver 403.

### Validar a entrega pelo painel

Para validar um publicador existente, confira no painel se o ID está autorizado e se há um aparelho aprovado. Com a caixa sem aparelhos, um envio autorizado retorna HTTP 409. Publique um texto fictício pelo [procedimento de publicação](#publicar-mensagens). O HTTP 201 confirma a gravação. Confira o recebimento na caixa, abra a mensagem e compare o conteúdo. Se o tópico permitir releitura, recarregue o leitor e abra a mesma entrega novamente. O recibo administrativo se aplica somente ao teste direcionado a um aparelho.

Para repetir o cenário local com o ID de exemplo `principal`, mantenha o checkout do leitor em `../private-subscriber` e execute `npm run test:pwa --silent`. A suíte usa credenciais efêmeras e serviços de push simulados. Também vincula um único aparelho a dois Workers locais via QR, reabre as duas caixas, confere leitura e exclusão em tópicos homônimos e remove apenas o segundo vínculo. Não altera as permissões em produção.

## Limites do plano gratuito

O Worker usa Durable Objects com SQLite, disponíveis no [Workers Free](https://developers.cloudflare.com/durable-objects/platform/pricing/). A conta compartilha as cotas de uso. O plano inclui 100 mil requisições diárias de [Workers](https://developers.cloudflare.com/workers/platform/pricing/) e 100 mil de Durable Objects, além de limites de CPU, duração, armazenamento e linhas processadas.

O leitor vinculado consulta o estado a cada cinco segundos enquanto visível. Uma hora aberta gera cerca de 720 consultas por aparelho. Acompanhe o consumo no painel. Atingir limites pode interromper operações. As cotas diárias reiniciam à meia-noite UTC.
