// Never print assertion values, request bodies, environment variables or stacks.
export default async function* report(events) {
  const failures = new Set();
  let passed = 0;
  let coverage = "";
  for await (const event of events) {
    const { name, file, line } = event.data;
    if (event.type === "test:pass") passed++;
    if (event.type === "test:coverage") {
      const totals = event.data.summary.totals;
      coverage =
        " Cobertura de linhas " +
        totals.coveredLinePercent.toFixed(2) +
        "%, ramificações " +
        totals.coveredBranchPercent.toFixed(2) +
        "% e funções " +
        totals.coveredFunctionPercent.toFixed(2) +
        "%.";
    }
    if (event.type === "test:fail") {
      const cause = event.data.details?.error?.cause;
      const location = cause?.stack?.match(
        /(?:tests|src|scripts)\/[a-z.-]+js:\d+:\d+/,
      )?.[0];
      const kind = [
        "AssertionError",
        "TypeError",
        "TimeoutError",
        "Error",
      ].includes(cause?.name)
        ? cause.name
        : "Falha";
      const route = cause?.message?.split("\n")[0];
      const status =
        Number.isInteger(cause?.actual) &&
        cause.actual >= 100 &&
        cause.actual <= 599 &&
        Number.isInteger(cause?.expected) &&
        /^\/(?:admin\/(?:topics\/)?|vault\/)?[a-z][a-z0-9_-]{0,63}$/.test(route)
          ? " HTTP " + cause.actual + " em " + route
          : "";
      failures.add(
        `${kind}${status} • ${location ?? file?.split("/").pop() + ":" + line} • ${name}`,
      );
    }
  }
  if (failures.size || !passed) {
    yield `ERRO — ${passed} teste(s) aprovado(s).${coverage} Revise os casos abaixo, confira as dependências e execute a suíte novamente.\n${[...failures].join("\n")}\n`;
  } else {
    yield `OK — ${passed} teste(s) aprovado(s).${coverage} Confira o relatório antes de promover a versão do Worker.\n`;
  }
}
