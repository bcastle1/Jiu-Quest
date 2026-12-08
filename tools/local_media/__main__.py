import argparse
import json
from .config import load_config, valid_id
from .server import create_server, public_job
from .store import Store
from .worker import reconcile, work


def main():
    parser = argparse.ArgumentParser(description='Private JiuQuest media queue; no cloud fallback.')
    parser.add_argument('--config', required=True, help='Absolute path to private operator JSON configuration')
    commands = parser.add_subparsers(dest='command', required=True)
    serve = commands.add_parser('serve', help='Authenticated loopback API')
    serve.add_argument('--port', type=int, default=8190)
    worker = commands.add_parser('work', help='Single render worker; waits for capacity reservation')
    worker.add_argument('--once', action='store_true')
    repair = commands.add_parser('reconcile', help='Attach a completed Comfy prompt to an unknown submission')
    repair.add_argument('--job-id', required=True, type=valid_id)
    repair.add_argument('--prompt-id', required=True)
    args = parser.parse_args()
    cfg = load_config(args.config)
    store = Store(cfg['data_root'])
    if args.command == 'serve':
        server = create_server(store, cfg, args.port)
        try:
            server.serve_forever()
        finally:
            server.server_close()
    elif args.command == 'reconcile':
        print(json.dumps(public_job(reconcile(store, cfg, args.job_id, args.prompt_id))))
    else:
        result = work(store, cfg, args.once)
        if result is not None:
            print(json.dumps(public_job(result) if 'spec' in result else result))


if __name__ == '__main__':
    main()
