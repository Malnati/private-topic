[Private Topic](../README.md) / Documentação

# Documentação da Caixa Privada

O [Private Subscriber](https://private-subscriber.aneety.com) é o aplicativo de leitura. O Private Topic recebe publicações, administra os aparelhos e processa as entregas.

## Usar o aplicativo

- [Instalar o aplicativo e vincular o aparelho](uso.md#vincular-o-aparelho)
- [Ler, copiar e excluir mensagens](uso.md#abrir-uma-mensagem)
- [Resolver problemas com os avisos](uso.md#avisos-e-problemas-frequentes)
- [Trocar ou perder o aparelho](uso.md#trocar-ou-perder-o-aparelho)

## Publicar e administrar

- [Configurar tokens e permissões por tópico](devops.md#credenciais)
- [Cadastrar tópicos e controlar permissões](devops.md#administrar-tópicos)
- [Atualizar uma instalação existente](devops.md#atualizar-uma-instalação-existente)
- [Vincular, aprovar, testar e revogar aparelhos](devops.md#terminal-privado)
- [Enviar mensagens por HTTPS e interpretar as respostas](devops.md#publicar-mensagens)

## Implantar no Cloudflare Workers

[Instalar o template na sua conta](template.md) · [Operar a Aneety](template.md#operar-a-aneety)

1. [Preparar o ambiente e executar os testes](devops.md#preparação)
2. [Publicar o Worker e criar o Durable Object com SQLite](devops.md#worker-e-durable-object)
3. [Configurar o Web Push direto com VAPID](devops.md#web-push)
4. [Conectar o Private Subscriber pelo Service Binding](devops.md#conectar-o-leitor)
5. [Verificar a publicação](devops.md#verificação)

Consulte também [armazenamento e expiração](devops.md#armazenamento) e [limites do plano gratuito](devops.md#limites-do-plano-gratuito).
