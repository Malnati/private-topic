# Como contribuir com o Private Topic

Comece pelo [código de conduta](CODE_OF_CONDUCT.md). Para discutir uma ideia antes de implementar, use [Ideias](https://github.com/Malnati/private-topic/discussions/categories/ideas). Para uma correção ou proposta definida, pesquise nas [issues](https://github.com/Malnati/private-topic/issues) e descreva a mudança desejada ou o erro com um exemplo mínimo. Se houver risco de exposição de dados ou acesso indevido, siga a [política de segurança](SECURITY.md).

## Preparar e testar

Crie uma branch a partir de `main` no seu fork ou no repositório, se tiver permissão. Execute os comandos na raiz do projeto.

Use Node.js 22.19 ou superior e npm. Para os testes de ponta a ponta, ajuste `CHROMIUM` ao caminho do Chromium. Os testes locais usam SQLite em memória, Miniflare e credenciais efêmeras.

```sh
npm ci
npm test --silent
CHROMIUM=/usr/bin/chromium npm run test:e2e --silent
```

Cubra recusas de autorização e expiração além do caminho de sucesso. Para mudanças na caixa, teste leituras concorrentes e a separação entre publicador, administrador e leitor. Preserve o histórico de migrações. O terminal administrativo pode atingir produção. Use a suíte simulada para reproduzir falhas. Consulte também a [preparação do ambiente](docs/devops.md#preparação).

## Enviar a mudança

1. Mantenha o pull request focado em um problema. Para corrigir um erro, adicione um teste que o reproduza e mostre que passa com a correção.
2. Atualize os exemplos afetados. Para mudanças visíveis, siga as [verificações de acessibilidade](ACCESSIBILITY.md) e descreva o resultado em texto.
3. Revise o diff e remova dados reais, inclusive de capturas e logs. Não é preciso publicar uma versão nem usar credenciais de produção.
4. Abra o pull request para `main`, explique o impacto e informe os comandos executados, os resultados e o que ficou sem teste. Para alterações só de documentação, verifique os links e a precisão das instruções.
