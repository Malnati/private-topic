// Never print assertion values, request bodies, environment variables or stacks.
export default async function* report(events) {
  const failures = new Set();
  let passed = 0;
  for await (const event of events) {
    const { name, file, line } = event.data;
    if (event.type === "test:pass") passed++;
    if (event.type === "test:fail") {
      const cause = event.data.details?.error?.cause;
      const location = cause?.stack?.match(
        /(?:tests|src)\/[a-z.]+js:\d+:\d+/,
      )?.[0];
      const kind = cause?.name ?? "Falha";
      const status =
        Number.isInteger(cause?.actual) &&
        Number.isInteger(cause?.expected) &&
        cause?.message?.startsWith("/")
          ? " HTTP " +
            cause.actual +
            " em " +
            cause.message
              .split("\n")[0]
              .replace(/[^a-z0-9/_-]/gi, "")
              .slice(0, 80)
          : "";
      failures.add(
        `${kind}${status} • ${location ?? file?.split("/").pop() + ":" + line} • ${name}`,
      );
    }
  }
  if (failures.size || !passed) {
    yield `ERRO — ${passed} teste(s) aprovado(s). Revise os casos abaixo, confira as dependências e execute a suíte novamente.\n${[...failures].join("\n")}\n`;
  } else {
    yield `OK — ${passed} teste(s) aprovado(s). Confira o relatório antes de promover a versão do Worker.\n`;
  }
}
