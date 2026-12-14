"""Keep GPU containers warm for a demonstration, then release them.

    .venv-modal\\Scripts\\python.exe scripts/modal-warm-pool.py up --containers 3 --hours 2
    .venv-modal\\Scripts\\python.exe scripts/modal-warm-pool.py down
    .venv-modal\\Scripts\\python.exe scripts/modal-warm-pool.py status

`up --hours N` stays running, then releases the pool when the time ends or on Ctrl+C.
Without --hours it returns at once and the pool stays warm until `down` is run or the
app is redeployed. Warm containers bill GPU time even while idle.
Uses Modal's runtime autoscaler override; it needs no redeploy and changes no code.
"""
import argparse
import sys
import time

import modal

DEFAULT_APP = "ltx25-fyp-api"
CLASS_NAME = "VideoWorker"
MAX_CONTAINERS = 10


def worker(app_name: str, class_name: str):
    return modal.Cls.from_name(app_name, class_name)()


def show(settings) -> None:
    print(f"min_containers={settings.min_containers} max_containers={settings.max_containers} "
          f"scaledown_window={settings.scaledown_window}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["up", "down", "status"])
    parser.add_argument("--app", default=DEFAULT_APP, help="Deployed Modal app name (default: %(default)s).")
    parser.add_argument("--cls", default=CLASS_NAME, help="Worker class name (default: %(default)s).")
    parser.add_argument("--containers", type=int, default=3, help="Containers to keep warm (default: %(default)s).")
    parser.add_argument("--hours", type=float, default=0, help="Hold the pool this long, then release it.")
    args = parser.parse_args()
    if not 1 <= args.containers <= MAX_CONTAINERS:
        parser.error(f"--containers must be between 1 and {MAX_CONTAINERS}.")
    if not 0 <= args.hours <= 12:
        parser.error("--hours must be between 0 and 12.")
    target = worker(args.app, args.cls)

    if args.action == "status":
        show(target.update_autoscaler())
        return 0
    if args.action == "down":
        show(target.update_autoscaler(min_containers=0))
        print("Warm pool released; idle containers will stop after their scaledown window.")
        return 0

    show(target.update_autoscaler(min_containers=args.containers,
                                  max_containers=max(args.containers, 3)))
    print(f"{args.containers} GPU containers are starting and will stay warm.")
    if not args.hours:
        print("Run the `down` action when the demonstration ends to stop GPU billing.")
        return 0
    deadline = time.monotonic() + args.hours * 3600
    print(f"Holding for {args.hours:g} h. Press Ctrl+C to release early.")
    try:
        while time.monotonic() < deadline:
            time.sleep(min(30, max(0, deadline - time.monotonic())))
    except KeyboardInterrupt:
        pass
    finally:
        show(target.update_autoscaler(min_containers=0))
        print("Warm pool released.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
