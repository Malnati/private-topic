[Private Topic](../README.md) / Documentação

# Documentação da Caixa Privada

Para receber mensagens no Private Subscriber, siga o [guia do usuário](uso.md). Para instalar o servidor ou administrar a caixa pelo terminal, consulte o [guia de DevOps](devops.md).

## Usar o aplicativo

- [Instalar o aplicativo e vincular o aparelho](uso.md#vincular-o-aparelho)
- [Ler, copiar e excluir mensagens](uso.md#abrir-uma-mensagem)
- [Resolver problemas com avisos, câmera ou convites](uso.md#avisos-e-problemas-frequentes)
- [Solicitar a revogação de um aparelho perdido ou substituído](uso.md#trocar-ou-perder-o-aparelho)

## Implantar o servidor

1. [Instalar as dependências e configurar o ambiente](devops.md#instalação)
2. [Separar os dados persistentes das entregas temporárias](devops.md#armazenamento)
3. [Configurar o serviço systemd](devops.md#configurar-o-serviço-systemd)
4. [Publicar o aplicativo e a API](devops.md#publicar-o-aplicativo-e-a-api) com o [exemplo do Caddy](devops.md#exemplo-de-configuração-do-caddy)
5. [Validar a publicação](devops.md#validar-a-publicação)

## Administrar a caixa

- [Aprovar ou revogar aparelhos, enviar mensagens e confirmar a leitura de um teste](devops.md#terminal-privado)
- [Configurar tópicos e avisos via Web Push](devops.md#tópicos-e-avisos)
- [Diagnosticar falhas, fazer backup e atualizar o serviço](devops.md#manutenção)
