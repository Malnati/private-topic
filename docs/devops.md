[Private Topic](../README.md) / [Documentação](README.md) / DevOps

# Operar a Caixa Privada no Cloudflare Workers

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

No painel da Cloudflare, abra **Workers & Pages → private-topic → Settings → Variables and Secrets**. Adicione os dois valores abaixo como **Secret** e publique a alteração. Use um gerador de senhas para criar valores aleatórios independentes. Uma opção é executar `openssl rand -hex 32` uma vez para cada token em um terminal privado.

| Secret | Conteúdo |
| --- | --- |
| `ADMIN_TOKEN` | Um token de administração, sem aspas. Permite emitir convites, aprovar, testar e revogar aparelhos. |
| `PUBLISHERS` | Uma lista JSON com um token exclusivo por publicador e os tópicos permitidos para cada um. |

Exemplo de `PUBLISHERS` para duas aplicações. Substitua os dois marcadores antes de salvar.

```json
[
  {"token":"<token-do-deploy>","topics":["deploy"]},
  {"token":"<token-da-aplicacao>","topics":["application","grafana","security","recovery"]}
]
```

Os tokens devem ter de 32 a 256 caracteres ASCII visíveis, sem espaços. Use um valor diferente para cada entrada. Para restringir ou revogar um publicador, edite a lista, preserve as demais entradas e publique a nova configuração. Sem uma credencial válida, a operação correspondente fica bloqueada.

Guarde o token de administração somente no terminal do operador. Entregue a cada publicador apenas o seu token. O nome `PRIVATE_TOPIC_TOKEN` nos exemplos é uma variável local do publicador. As credenciais da conta Cloudflare são exclusivas da implantação. Nunca envie tokens ao navegador, ao Git ou a registros de execução.

## Terminal privado

Com Node.js e as [dependências instaladas](#preparação), defina `ADMIN_TOKEN` na sessão local por meio do seu gerenciador de segredos. Em Bash, também é possível ler o valor sem exibição na tela.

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
| `node scripts/mailbox.js test ID` | Envia um teste ao aparelho selecionado e aguarda o recibo por até 60 segundos. |
| `node scripts/mailbox.js revoke ID` | Revoga o aparelho, remove suas cópias e cancela convites e cadastros pendentes da caixa. |

Substitua `ID` pelos 32 caracteres sem espaços. Ao sair, execute `unset ADMIN_TOKEN`. A caixa aceita até 12 aparelhos, incluindo os pendentes. As entregas anteriores ao cadastro não são copiadas para o novo aparelho.

## Publicar mensagens

Envie um POST para `https://private-topic.aneety.com/TÓPICO`. O corpo deve conter de 1 a 16.384 bytes de texto UTF-8. Use `text/plain` e o token de publicação no cabeçalho. O exemplo lê o texto da entrada padrão.

```bash
printf '%s' 'Implantação concluída.' | curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer $PRIVATE_TOPIC_TOKEN" \
  -H 'Content-Type: text/plain; charset=utf-8' \
  --data-binary @- https://private-topic.aneety.com/deploy
```

| Caminho | Validade | Abertura |
| --- | --- | --- |
| `/security` | 60 segundos | Leitura única na caixa |
| `/recovery` | 60 segundos | Leitura única na caixa |
| `/application`, `/deploy`, `/grafana` | 60 segundos | Releitura e exclusão por aparelho |

HTTP 201 retorna `id` e `expires`, em segundos Unix, após gravar as cópias cifradas. O aviso é enviado separadamente. Uma nova publicação gera outra entrega, mesmo que o texto seja igual.

| HTTP | O que verificar |
| --- | --- |
| 400 | Corpo vazio, UTF-8 inválido ou parâmetros na URL. |
| 401 ou 403 | Token ausente, inválido, repetido ou sem permissão para o tópico. |
| 404 | Nome do tópico, método ou domínio incorreto. |
| 409 | Nenhum aparelho aprovado para receber a mensagem. |
| 413 ou 415 | Tamanho do corpo ou tipo de conteúdo. |
| 500 | Confira o JSON de `PUBLISHERS` e a configuração do Worker. |

## Preparação

Use Node.js 22.19 ou superior e npm. Para o teste completo e a publicação do leitor, mantenha o checkout de [private-subscriber](https://github.com/Malnati/private-subscriber) ao lado deste repositório. Execute na raiz de `private-topic`.

```bash
npm ci
npm test
CHROMIUM=/usr/bin/chromium npm run test:pwa
npx wrangler deploy --dry-run
```

O teste de integração usa o PWA compilado, dois autenticadores virtuais e um provedor de push simulado. O ambiente local usa SQLite do Miniflare e tokens temporários. Para testar o publicador manualmente, defina `ADMIN_TOKEN` e `PUBLISHERS` de teste em `.dev.vars` e execute `npm run dev`. Aponte o curl ao endereço local mostrado pelo Wrangler. O terminal administrativo deste projeto usa o domínio de produção.

## Worker e Durable Object

A conta Cloudflare precisa ter acesso aos dois Workers e aos domínios indicados. Faça login com `npx wrangler login` ou configure as credenciais de deploy do Wrangler no ambiente de implantação. Revise [wrangler.jsonc](../wrangler.jsonc) e execute `npm run deploy`. Cadastre as [credenciais](#credenciais) no Worker `private-topic`.

A primeira implantação usa a migração `v1` com `new_sqlite_classes` para a classe `Mailbox`. Preserve o histórico das migrações. O binding `MAILBOX` seleciona a caixa pelo valor de `READER_ORIGIN`, que também define a origem WebAuthn. Mudar esse domínio seleciona outra caixa e exige nova vinculação.

### Armazenamento

O Durable Object serializa as operações da caixa em SQLite. Ao publicar, o serviço processa o texto em memória, cifra cada cópia com AES-GCM e protege a chave com RSA-OAEP do aparelho. A leitura exige verificação do usuário por WebAuthn. O primeiro resgate de uma entrega de leitura única remove todas as cópias.

Todas as mensagens, inclusive as de teste, expiram **60 segundos após a publicação**. A partir desse instante, a caixa bloqueia a leitura mesmo que o alarme de limpeza ainda não tenha executado.

O serviço mantém os cadastros e inscrições até a revogação ou remoção. Valida a expiração durante as operações e agenda alarmes para limpar convites, desafios, cópias, recibos e autorizações de exclusão. A expiração lógica não garante eliminação imediata de cópias de recuperação da plataforma. Os bancos locais da versão anterior não são importados.

## Web Push

O [serviço](../src/protocol.js) usa Web Push com VAPID e `aes128gcm` para enviar somente um aviso genérico aos serviços de entrega da Apple, Google e Mozilla. As respostas 404 ou 410 removem inscrições obsoletas. Sem inscrição, o usuário ainda pode consultar a caixa.

Na primeira instalação, confira se `VAPID_KEYS` já existe em **Secrets** do Worker `private-topic`. Execute o comando abaixo **somente se estiver ausente**. Ele envia o par P-256 diretamente ao Wrangler. Preserve esse segredo nas atualizações para manter as inscrições.

```bash
node scripts/vapid.js | npx wrangler secret put VAPID_KEYS
```

`VAPID_SUBJECT` contém o endereço de contato público. Somente a chave pública é enviada ao leitor por `POST /vault/config`.

## Conectar o leitor

O [adaptador](../src/subscriber.js) roda no Worker `private-subscriber`. A [configuração do leitor](../wrangler.subscriber.jsonc) vincula `READER` à entrada `private-topic#Reader`. Os arquivos estáticos têm prioridade. O adaptador atende aos caminhos da API e devolve 404 para os demais caminhos sem arquivo.

Para instalar a integração ou atualizar o PWA, confira o commit do checkout vizinho. Os comandos abaixo preparam os arquivos versionados em `.wrangler/subscriber` e publicam uma versão do Worker do leitor. Atualizações exclusivas do backend dispensam essa etapa.

```bash
git -C ../private-subscriber log -1 --oneline
node scripts/prepare-subscriber.js
npx wrangler deploy --config wrangler.subscriber.jsonc --dry-run
npx wrangler versions upload --config wrangler.subscriber.jsonc
```

Confira a versão enviada e ative-a no painel **Deployments** de `private-subscriber`. Preserve o domínio do aplicativo, o Service Binding e o nome `private-subscriber-prod` do IndexedDB. Publicar apenas os arquivos estáticos sem o adaptador interrompe o acesso à API.

## Verificação

```bash
url=https://private-subscriber.aneety.com
curl -fsS "$url/reader.json"
curl -fsS "$url/vault/config" -H "Origin: $url" -H 'Content-Type: application/json' -d '{}'
```

Confira `origin`, `rpId` e `storage` no primeiro retorno e a chave pública em `key` no segundo. O POST sem `Origin` deve devolver 403. Após configurar os tokens, vincule um aparelho de teste, confirme o recibo, publique uma mensagem fictícia em `deploy` e verifique o aviso com o aplicativo em segundo plano.

## Limites do plano gratuito

O Worker usa Durable Objects com SQLite, disponíveis no [Workers Free](https://developers.cloudflare.com/durable-objects/platform/pricing/). A conta compartilha as cotas de uso. O plano inclui 100 mil requisições diárias de [Workers](https://developers.cloudflare.com/workers/platform/pricing/) e 100 mil de Durable Objects, além de limites de CPU, duração, armazenamento e linhas processadas.

O leitor vinculado consulta o estado a cada cinco segundos enquanto visível. Uma hora aberta gera cerca de 720 consultas por aparelho. Acompanhe o consumo no painel. Atingir limites pode interromper operações. As cotas diárias reiniciam à meia-noite UTC.
