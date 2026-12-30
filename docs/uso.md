[Private Topic](../README.md) / Guia do usuário

# Receber mensagens na Caixa Privada

Abra o link do leitor da sua plataforma (na Aneety, [Caixa Privada](https://private-subscriber.aneety.com)) e confira o endereço com o operador. Você vai precisar de internet, de um aparelho com bloqueio de tela e de alguns minutos para confirmar o cadastro com o operador.

## Vincular o aparelho

<img align="right" src="imagens/vincular.png" width="215" alt="Vincular aparelho no leitor protegido">

1. Confira o domínio antes de abrir a caixa. No **iPhone ou iPad**, abra no Safari e use **Compartilhar → Adicionar à Tela de Início**. No **Android**, use **Instalar aplicativo** no menu do Chrome.
2. Abra **Private Messagens** pelo ícone do sino. Libere a câmera e confirme a criação da chave de acesso ou use sua chave atual. Se quiser configurar o servidor pela câmera, leia o [QR Code público](devops.md#operar-a-caixa-privada-no-cloudflare-workers). Depois, solicite o convite ao operador.
3. Toque na câmera e leia o QR Code ou digite os 32 caracteres em **Código do terminal**. O convite vence em **60 segundos**.
4. Toque em **Vincular Provider**. Uma única passkey abre o aplicativo e as caixas vinculadas.
5. Compare os oito grupos do identificador com o operador. Se todos coincidirem, aguarde a aprovação com o app aberto. O cadastro pendente vence em **cinco minutos**.

Se os identificadores forem diferentes, interrompa a vinculação. Mantenha o convite e seu QR Code em sigilo. O operador nunca precisa do seu PIN.

<br clear="right">

## Abrir uma mensagem

<p align="center">
  <a href="imagens/caixa.png"><img src="imagens/caixa.png" width="36%" alt="Caixa com dois tópicos personalizados"></a>
  <a href="imagens/leitura.png"><img src="imagens/leitura.png" width="36%" alt="Texto de uma entrega de exemplo"></a>
</p>

Após a aprovação, peça uma entrega de teste. Abra a caixa, toque na mensagem e confirme sua identidade. O operador recebe a confirmação no terminal quando você abre o teste.

A caixa começa com o tópico **private**. O operador pode criar outros e mudar as regras de cada um. A validade começa na publicação e varia de **1 segundo a 24 horas**. O padrão inicial de **private** é de 24 horas com releitura. O teste administrativo é individual, de leitura única, e vence em **120 segundos**.

| Modo | Ao abrir |
| --- | --- |
| Leitura única | A primeira abertura consome a mensagem em todos os aparelhos. |
| Releitura | Você pode reabrir até o vencimento ou excluir a cópia do seu aparelho. |

As capturas ilustram tópicos configurados pelo operador. O prazo exibido em cada entrega começa na publicação. Uma indicação de 24 h significa que a mensagem vence 24 horas depois do horário mostrado. Desativar um tópico mantém as mensagens pendentes até o vencimento original.

Abrir a mensagem não renova o prazo. Para entregas de **leitura única**, espere até poder ler sem interrupções. Se a conexão cair durante a abertura, a entrega pode já ter sido consumida.

O texto aparece por até **30 segundos**. Se mudar de aplicativo ou de janela, ele some antes. Para copiar, toque no ícone de duas folhas e aguarde **Mensagem copiada**. Para excluir, toque na lixeira e confira se aparece **Mensagem excluída**. A exclusão não limpa a área de transferência do aparelho.

## Avisos e problemas frequentes

- **Sem aviso no celular** — abra a caixa e aguarde a atualização. O recebimento de mensagens funciona mesmo com avisos desativados. Para receber avisos, a instalação precisa ter Web Push configurado e o aparelho precisa permitir notificações.
- **Convite vencido** — peça outro código. Um novo convite invalida o anterior.
- **A câmera não abre** — autorize a câmera para o site ou digite o código.
- **O vínculo continua pendente** — confira os oito grupos com o operador e mantenha o app aberto. Evite limpar os dados do site, pois isso pode apagar a chave local.
- **Exclusão não confirmada** — consulte a caixa novamente antes de considerar a mensagem excluída.

## Trocar ou perder o aparelho

Solicite ao operador a [revogação no servidor](devops.md#terminal-privado) assim que perder o aparelho. Se ainda tiver acesso a ele, após a revogação toque em **Remover deste aparelho** e confirme. Essa opção apaga o vínculo local. Para o novo aparelho, solicite outro convite. As entregas anteriores não são transferidas ao novo cadastro.
