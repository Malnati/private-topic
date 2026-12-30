# Acessibilidade no Private Topic

## Nosso compromisso

Queremos que pessoas com deficiência possam configurar o servidor, interpretar as respostas da API e administrar a caixa pelo terminal sem depender de imagens, cores ou QR Codes. A documentação e os canais de contribuição também devem ser acessíveis.

Usamos as [WCAG 2.2, nível AA](https://www.w3.org/TR/WCAG22/) como meta para o conteúdo web. Ainda não há uma avaliação completa de conformidade.

## Encontrou uma barreira?

[Abra um relato de acessibilidade](https://github.com/Malnati/private-topic/issues/new?template=acessibilidade.yml) e conte qual tarefa tentou fazer, onde encontrou dificuldade e o que ajudaria. Se quiser, inclua a versão do aplicativo, o sistema, o navegador ou terminal e a tecnologia assistiva utilizada. Basta uma descrição em texto. Imagens são opcionais e você não precisa informar deficiência ou diagnóstico.

A issue é pública. Use dados fictícios. Se a barreira também expuser informações privadas, siga a [política de segurança](SECURITY.md).

A manutenção prioriza barreiras que impedem a tarefa e considera as alternativas disponíveis. Acompanhe o andamento na própria issue e, se puder, confirme se a correção resolveu o problema.

## Ambientes de uso e testes

O [terminal administrativo](docs/devops.md#terminal-privado) usa Node.js 22.19 ou posterior. A suíte local executa o Worker em Miniflare e testa o fluxo de ponta a ponta em Chromium com autenticadores virtuais. A interface de leitura é mantida pelo [Private Subscriber](https://github.com/Malnati/private-subscriber/blob/main/ACCESSIBILITY.md).

Os testes automatizados verificam o funcionamento do projeto. A compatibilidade com leitores de tela precisa de verificação manual em cada ambiente.

## Limitações conhecidas e alternativas

- O convite de vinculação expira em 60 segundos. Quem não puder ler o QR Code pode digitar no aplicativo os 32 caracteres exibidos no terminal. Combine o horário antes de gerar o convite e mantenha o código em privado.
- Se o prazo acabar, um novo convite invalida o anterior. Após o cadastro, o operador tem cinco minutos para comparar os identificadores e aprovar o aparelho. Evite iniciar a vinculação sem tempo para concluir essa etapa.

## Como verificar mudanças

Ao alterar o terminal ou a API, confira se um erro indica a operação e o próximo passo em texto simples, sem depender de símbolos ou cores. Teste a ordem de leitura de exemplos e tabelas com um leitor de tela. Forneça comandos copiáveis, links em texto e descrições para diagramas.

Use títulos em ordem lógica, links descritivos e alternativas em texto para imagens e diagramas. Confira se a informação continua compreensível sem cor. Registre no pull request o ambiente, as etapas verificadas e as limitações do teste. Ao mudar os requisitos ou resolver uma barreira, atualize esta declaração com a manutenção do projeto.
