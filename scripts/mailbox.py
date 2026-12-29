"""Private operator commands, separate from the public device endpoints."""

import os
import sqlite3
import sys
import time
from getpass import getpass

import segno

from src.backend.mailbox import Mailbox, Options, require


def terminal() -> bool:
    return all(stream.isatty() for stream in (sys.stdin, sys.stdout, sys.stderr))


def run(args: list[str]) -> int:
    if not args or args == ["--help"]:
        print(
            """python -m scripts.mailbox · use somente em terminal privado.
pair | list | approve ID | revoke ID | test ID | send [TÓPICO]
Compare os 32 caracteres do identificador antes de aprovar o aparelho.
test aguarda o recibo por até 120 segundos.
send usa o tópico de recuperação por padrão. Use send application para uma entrega normal."""
        )
        return 0
    try:
        require(terminal())
        vault = Mailbox(Options())
        if args == ["pair"]:
            code = vault.issue()[0]
            print(
                f"[LOG] Abra {vault.options.origin} e leia o código em 60 segundos. Compare o identificador antes de aprovar."
            )
            print(code)
            segno.make_qr(code).terminal(compact=True, border=4)
        elif args == ["list"]:
            print(
                "[LOG] Dispositivos registrados. Compare os identificadores e revogue aparelhos desconhecidos."
            )
            for identifier, active in vault.devices().items():
                print(identifier, "ativo" if active else "pendente")
        elif args[0] == "send" and len(args) in (1, 2):
            topic = args[1] if len(args) == 2 else vault.options.recovery
            require(topic in vault.options.topics)
            notified = vault.send(
                getpass(
                    "Digite a mensagem privada ou pressione Ctrl+C para cancelar. "
                ),
                topic=topic,
            )
            print(
                "Entrega preparada e aviso enviado."
                if notified
                else "Entrega preparada sem confirmação de push."
            )
        elif len(args) == 2 and args[0] == "test":
            mid = vault.send_test(args[1])
            print("Teste armazenado. Abra a entrega no aparelho indicado.")
            for _ in range(120):
                if vault.receipt(args[1], mid):
                    print("Leitura confirmada pelo destinatário.")
                    return 0
                time.sleep(1)
            print("Tempo esgotado sem confirmação de leitura.", file=sys.stderr)
            return 1
        elif len(args) == 2 and args[0] in ("approve", "revoke"):
            require(
                input(
                    "[AVISO] Confirme digitando o identificador completo exibido no aparelho ou Enter para cancelar.\n"
                )
                == args[1]
            )
            vault.manage(args[0], args[1])
            print(
                "[LOG] Cadastro atualizado. Consulte list e confirme os aparelhos ativos."
            )
        else:
            raise ValueError
    except (ValueError, OSError, sqlite3.Error, EOFError, KeyboardInterrupt):
        print(
            "[ERRO] Operação não confirmada. Revise a configuração, o terminal privado e a lista de dispositivos antes de repetir.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(run(sys.argv[1:]))
