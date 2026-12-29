[Private Topic](../README.md) / Guia do usuário

# Receber mensagens na Caixa Privada

Abra a [Caixa Privada](https://private-subscriber.aneety.com) e confira o endereço com o operador. Você vai precisar de internet, de um aparelho com bloqueio de tela e de alguns minutos para confirmar o cadastro com o operador.

## Vincular o aparelho

<img align="right" src="imagens/vincular.png" width="215" alt="Vincular aparelho no leitor protegido">

1. Confira o domínio antes de abrir a caixa. No **iPhone ou iPad**, abra no Safari e use **Compartilhar → Adicionar à Tela de Início**. No **Android**, use **Instalar aplicativo** no menu do Chrome.
2. Abra o app pelo ícone do sino. Se quiser configurar o servidor pela câmera, leia o [QR Code público](devops.md#operar-a-caixa-privada-no-cloudflare-workers). Depois, solicite o convite ao operador.
3. Toque na câmera e leia o QR Code ou digite os 32 caracteres em **Código do terminal**. O convite vence em **60 segundos**.
4. Toque em **Criar chave de acesso**. Confirme com o PIN ou a biometria do próprio aparelho.
5. Compare os oito grupos do identificador com o operador. Se todos coincidirem, aguarde a aprovação com o app aberto. O cadastro pendente vence em **cinco minutos**.

Se os identificadores forem diferentes, interrompa a vinculação. Mantenha o convite e seu QR Code em sigilo. O operador nunca precisa do seu PIN.

<br clear="right">

## Abrir uma mensagem

<p align="center">
  <a href="imagens/caixa.png"><img src="imagens/caixa.png" width="36%" alt="Caixa com os tópicos security e deploy"></a>
  <a href="imagens/leitura.png"><img src="imagens/leitura.png" width="36%" alt="Texto de uma entrega do tópico deploy"></a>
</p>

Após a aprovação, peça uma entrega de teste. Abra a caixa, toque na mensagem e confirme sua identidade. O operador recebe a confirmação no terminal quando você abre o teste.

| Tópico | Prazo para abrir | O que acontece ao abrir |
| --- | --- | --- |
| `recovery` | 60 segundos | A primeira abertura consome a entrega em toda a caixa. |
| `security` | 60 segundos | A entrega também é de leitura única. O teste vai apenas para o aparelho escolhido. |
| `application`, `deploy` e `grafana` | 60 segundos | Você pode reabrir até o vencimento ou excluir a cópia do seu aparelho. |

O prazo começa na publicação. Abrir a mensagem não renova o prazo. Para entregas de **leitura única**, espere até poder ler sem interrupções. Se a conexão cair durante a abertura, a entrega pode já ter sido consumida.

O texto aparece por até **30 segundos**. Se mudar de aplicativo ou de janela, ele some antes. Para copiar, toque no ícone de duas folhas e aguarde **Mensagem copiada**. Para excluir, toque na lixeira e confira se aparece **Mensagem excluída**. A exclusão não limpa a área de transferência do aparelho.

## Avisos e problemas frequentes

- **Sem aviso no celular** — abra a caixa e aguarde a atualização. O recebimento de mensagens funciona mesmo com avisos desativados. Para receber avisos, a instalação precisa ter Web Push configurado e o aparelho precisa permitir notificações.
- **Convite vencido** — peça outro código. Um novo convite invalida o anterior.
- **A câmera não abre** — autorize a câmera para o site ou digite o código.
- **O vínculo continua pendente** — confira os oito grupos com o operador e mantenha o app aberto. Evite limpar os dados do site, pois isso pode apagar a chave local.
- **Exclusão não confirmada** — consulte a caixa novamente antes de considerar a mensagem excluída.

## Trocar ou perder o aparelho

Solicite ao operador a [revogação no servidor](devops.md#terminal-privado) assim que perder o aparelho. Se ainda tiver acesso a ele, após a revogação toque em **Remover deste aparelho** e confirme. Essa opção apaga o vínculo local. Para o novo aparelho, solicite outro convite. As entregas anteriores não são transferidas ao novo cadastro.
